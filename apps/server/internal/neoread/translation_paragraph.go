package neoread

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// The physical blocks remain the units of work, billing and invalidation.
// Only the first member stores the natural paragraph's sentences.
type pdfParagraphGroup struct {
	Generation string   `json:"generation"`
	Members    []string `json:"members"`
}

type pdfSentencePart struct {
	BlockID    string `json:"blockId"`
	Text       string `json:"text"`
	SourceHash string `json:"sourceHash"`
	Page       int    `json:"page"`
	Start      int    `json:"start"`
	End        int    `json:"end"`
}

// A view of the original manifest starting at one block. Check only actual
// cuts and proposed merges, including gaps hidden by selections or retries.
type pdfOrder []PDFBlock

func isPDFContinuationSkippable(from, b PDFBlock) bool {
	if isPDFPageDecoration(b) || isImageAsset(b) {
		return true
	}
	switch b.Label {
	case "text":
		return false
	case "paragraph_title", "doc_title":
		// Real section headings break a paragraph; short running headers or
		// mislabeled diagram labels (e.g. "Article", "ChatGPT") do not.
		text := strings.TrimSpace(b.Text)
		return len(text) <= 24 && len(strings.Fields(text)) <= 2
	default:
		// Skip all non-text floating/annotation blocks (figures, captions, footnotes,
		// vision_footnote, tables, formulas, charts, etc.) regardless of label name.
		return true
	}
}

func (order pdfOrder) followedBy(id string) bool {
	if len(order) < 2 || order[0].OCR || isImageAsset(order[0]) || isPDFPageDecoration(order[0]) {
		return false
	}
	for _, b := range order[1:] {
		if b.Page > order[0].Page+2 {
			return false
		}
		if b.ID == id {
			return !b.OCR && !isImageAsset(b) && !isPDFPageDecoration(b) && b.Page >= order[0].Page
		}
		if isPDFContinuationSkippable(order[0], b) {
			continue
		}
		// Allow skipping intervening blocks on the same page (e.g. formula/diagram
		// fragments between two halves of a sentence), but never skip unrelated
		// body paragraphs across pages.
		if b.Page == order[0].Page {
			continue
		}
		return false
	}
	return false
}

func (b translationBatch) multiBlockPDF() bool {
	return len(b.Paragraphs) > 1 && b.Paragraphs[0].order != nil
}

const pdfParagraphPrompt = `只翻译 batch.paragraphs。按原文语义判断相邻正文块是否属于同一自然段，跨栏、跨页也可接续。标题、图题、列表项和语义独立的段落必须分开。batch 之外的标题、作者、上下文和 frontMatter 只供参考。
只输出 JSONL，每个自然段一行，blockId 是首块 ID。每块恰好归入一行。若多个自然段共享同一物理块，须在同一行输出这些段，后续自然段首句加 "paragraphStart":true。按原句分割 sentences，跨界续句必须一次译成完整的一句，不分块翻译。例：
{"blockId":"A","sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。","parts":[{"blockId":"A","text":"We study users’"},{"blockId":"B","text":"epistemic activity."}]},{"source":"Next.","target":"下一项。","parts":[{"blockId":"B","text":"Next."}]}]}
每个自然段必须按原文句子拆分，不能把整段放进一个元素。不沿用已输出行的格式。独立公式由其他任务处理，不要输出 $$ 公式块。相邻公式间保留空格，按 JSON 转义，例如 \ll 写作 \\ll，\$ 写作 \\$。
parts 按序逐字复制本句涉及的每块原始片段（有 extracted 时从 extracted 复制，否则从 source 复制），完整无遗漏、无重复。source 写完整原句，保留原文、单位、数字和引文，可修复跨块断词。source 和 target 中的行内公式使用完全相同的 $...$ KaTeX，保留上下标，[[cite:…]] 在两侧对应位置原样各写一次。普通美元符写成 \$。保留术语、代码和图题，不补充解释。按 JSON 转义反斜杠、引号和换行，不输出围栏或示例。
`

func (d *translationJSONL) pdfLine(raw string, source translationParagraph) error {
	var row struct {
		Sentences []TranslationSentence `json:"sentences"`
	}
	pending := d.partial
	d.partial = nil
	err := json.Unmarshal([]byte(raw), &row)
	if err != nil || len(row.Sentences) == 0 {
		d.invalid[source.BlockID] = "模型未返回有效的句子列表，请重试此段"
		return nil
	}
	if pending == nil || pending.input[pending.at].BlockID != source.BlockID {
		// A gap must not prevent later independent paragraphs from succeeding.
		if d.ordered != nil {
			pending = &pdfParagraphDecoder{input: d.ordered[source.position:]}
		} else {
			pending = &pdfParagraphDecoder{input: []translationParagraph{source}}
		}
	} else {
		row.Sentences[0].ParagraphStart = true
	}
	records := pending.decode(row.Sentences)
	if len(records) == 0 {
		if pending.offset != 0 {
			d.partial = pending
		}
		check := pending.check
		check.Line = d.lines
		if d.checks == nil {
			d.checks = make(map[string]pdfValidation)
		}
		d.checks[source.BlockID] = check
		d.invalid[source.BlockID] = check.description()
		return nil
	}
	if slices.ContainsFunc(records, func(r TranslationBlock) bool { return d.completed[r.BlockID] }) {
		return nil
	}
	for _, record := range records {
		if err := d.emit(record); err != nil {
			return err
		}
		d.completed[record.BlockID] = true
		delete(d.invalid, record.BlockID)
		delete(d.checks, record.BlockID)
	}
	return nil
}

// Never replace just part of an old merged paragraph. A new merge can link
// multiple old groups, so propagate gaps through both sets of memberships.
func (d *translationJSONL) completePDFGroups(staged []*TranslationBlock) []*TranslationBlock {
	groups := map[string]*pdfParagraphGroup{}
	if !slices.ContainsFunc(d.ordered, func(p translationParagraph) bool { return p.priorGroup != nil }) {
		return staged
	}
	for _, row := range staged {
		groups[row.BlockID] = row.Group
	}
	var exclude func(string)
	exclude = func(id string) {
		for _, group := range []*pdfParagraphGroup{d.expected[id].priorGroup, groups[id]} {
			if group == nil {
				continue
			}
			for _, member := range group.Members {
				if d.completed[member] {
					delete(d.completed, member)
					exclude(member)
				}
			}
		}
	}
	for _, p := range d.ordered {
		if !d.completed[p.BlockID] {
			exclude(p.BlockID)
		}
	}
	if len(d.completed) == len(staged) {
		return staged
	}
	ready := make([]*TranslationBlock, 0, len(d.completed))
	for _, row := range staged {
		if d.completed[row.BlockID] {
			ready = append(ready, row)
		}
	}
	return ready
}

// Fold only mathematical alphabet styles, never exponents or unit symbols.
func pdfLetter(r rune) rune {
	if r >= 0x1d400 && r <= 0x1d7ff && unicode.IsLetter(r) {
		folded, _ := utf8.DecodeRuneInString(norm.NFKC.String(string(r)))
		return folded
	}
	return r
}

// Keep original UTF-16 coordinates even when the model repairs a word split
// across lines ("ver- sion"). Never skip a lexical hyphen, a sign or a digit.
func consumePDFPart(source, text string) (string, bool) {
	end := 0
	for _, r := range text {
		if unicode.IsSpace(r) {
			continue
		}
		for {
			c, n := utf8.DecodeRuneInString(source[end:])
			if n == 0 {
				return "", false
			}
			end += n
			if unicode.IsSpace(c) {
				continue
			}
			if c == '-' && unicode.IsLetter(r) && end > 1 && end < len(source) {
				before, _ := utf8.DecodeLastRuneInString(source[:end-1])
				after, _ := utf8.DecodeRuneInString(source[end:])
				if unicode.IsLetter(before) && unicode.IsSpace(after) {
					continue
				}
			}
			if c != r && pdfLetter(c) != pdfLetter(r) {
				return "", false
			}
			break
		}
	}
	return source[:end], end > 0
}

// Keep the exact matcher for legacy annotation recovery. For new translations
// compare the model's text with a prefix of the unconsumed original block.
// Never search past a missing sentence for a similar substring elsewhere.
func (v *pdfValidation) matchPDFText(source, text string, whole bool) (string, bool) {
	return v.matchPDFTextTail(source, text, whole, true)
}

func (v *pdfValidation) matchPDFTextTail(source, text string, whole, swallowTail bool) (string, bool) {
	v.Matched, v.Compared = 0, 0
	if exact, ok := consumePDFPart(source, text); ok {
		if len(exact) == len(source) {
			return exact, true
		}
		if !whole {
			span := pdfSpanEnd(source, len(exact), swallowTail)
			if len(span) == len(source) || !insidePDFWord(source, len(span)) {
				return span, true
			}
		}
	}
	model := pdfProse(text)
	if len(model) == 0 {
		return "", v.reject("source_mismatch", "缺少可匹配的原文")
	}
	// A candidate longer than 125% cannot reach 80% agreement.
	limit := len(model) * 5 / 4
	original := make([]rune, 0, min(limit, len(source)))
	ends := make([]int, 0, cap(original))
	for i, r := range source {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			continue
		}
		if len(original) == limit {
			if whole {
				return "", v.reject("source_length", "返回的原文长度不足原文的 80%")
			}
			break
		}
		original = append(original, unicode.ToLower(pdfLetter(r)))
		ends = append(ends, i+utf8.RuneLen(r))
	}
	if len(original)*5 < len(model)*4 {
		return "", v.reject("source_length", "返回的原文超出可匹配范围")
	}
	// Drop the shared prefix before computing ordered matches. Most layout
	// differences disappear entirely when punctuation and spaces are removed.
	prefix := 0
	for prefix < min(len(original), len(model)) && original[prefix] == model[prefix] {
		prefix++
	}
	best := prefix
	if (len(original)-prefix)*(len(model)-prefix) > alignmentCells {
		return "", v.reject("alignment_limit", "原文过长，超出匹配计算上限")
	}
	if whole {
		best = len(original)
		if !v.agreement(citationMatches(original, model), max(len(original), len(model))) {
			return "", false
		}
	} else if prefix < len(model) {
		lengths := make([]int, len(model)-prefix+1)
		matched := prefix
		for i, r := range original[prefix:] {
			diagonal := 0
			for j, c := range model[prefix:] {
				old := lengths[j+1]
				if r == c {
					lengths[j+1] = diagonal + 1
				} else {
					lengths[j+1] = max(old, lengths[j])
				}
				diagonal = old
			}
			n := prefix + i + 1
			score := prefix + lengths[len(lengths)-1]
			if score*max(best, len(model)) > matched*max(n, len(model)) || n <= len(model) && score == matched {
				best, matched = n, score
			}
		}
		if !v.agreement(matched, max(best, len(model))) {
			return "", false
		}
	}
	// A clipped final letter should not strand the rest of the same word.
	for best < len(original) && insidePDFWord(source, ends[best-1]) {
		best++
	}
	if !whole && best > len(model) && !v.agreement(citationMatches(original[:best], model), best) {
		return "", false
	}
	return pdfSpanEnd(source, ends[best-1], swallowTail), true
}

func pdfProse(text string) []rune {
	var out []rune
	for _, r := range text {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			out = append(out, unicode.ToLower(pdfLetter(r)))
		}
	}
	return out
}

func insidePDFWord(source string, end int) bool {
	left, _ := utf8.DecodeLastRuneInString(source[:end])
	right, _ := utf8.DecodeRuneInString(source[end:])
	return unicode.In(left, unicode.Latin) && unicode.In(right, unicode.Latin)
}

func pdfSpanEnd(source string, end int, swallowTail bool) string {
	for _, r := range source[end:] {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsSpace(r) {
			break
		}
		end += utf8.RuneLen(r)
	}
	if swallowTail && strings.TrimFunc(source[end:], func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) == "" {
		return source
	}
	return source[:end]
}

// Matches model-invented [[cite:...]] wrappers around ordinary bracketed citations
// (e.g. [36], [KS14], [DFHPRR15a; RRST16]), excluding internal [[cite:blockId:n]] markers.
var plainPDFCitation = regexp.MustCompile(`\[\[cite:([^:\]\n]+)\]\]`)

func (v *pdfValidation) pdfSentenceValid(s *TranslationSentence, anchor string) bool {
	if strings.TrimSpace(s.Source) == "" && strings.TrimSpace(anchor) != "" {
		s.Source = anchor
	}
	if strings.TrimSpace(s.Target) == "" || strings.TrimSpace(s.Source) == "" {
		return v.reject("empty_sentence", "原文或译文为空")
	}
	return true
}

// Only alignment uses extracted citation numbers. Keep the sentence markers
// intact for paired source and target restoration after decoding.
func (p translationParagraph) citationNumbers(text string) string {
	if len(p.citations) != 0 && strings.Contains(text, "[[cite:") {
		for _, ref := range p.citations {
			text = strings.ReplaceAll(text, ref.marker, ref.number)
		}
	}
	return text
}

// fallbackPDFSpan allocates a contiguous slice of trimmed when exact/LCS
// matching cannot align a heavily repaired formula or OCR fragment.
func fallbackPDFSpan(trimmed, partText string, restParts []string) string {
	if trimmed == "" || len(restParts) == 0 {
		return trimmed
	}
	total := utf8.RuneCountInString(partText)
	for _, r := range restParts {
		total += utf8.RuneCountInString(r)
	}
	runes := utf8.RuneCountInString(trimmed)
	if runes <= len(restParts) {
		_, size := utf8.DecodeRuneInString(trimmed)
		return trimmed[:size]
	}
	want := max(1, runes*max(1, utf8.RuneCountInString(partText))/max(1, total))
	if want > runes-len(restParts) {
		want = runes - len(restParts)
	}
	end := 0
	for range want {
		_, size := utf8.DecodeRuneInString(trimmed[end:])
		end += size
	}
	for end < len(trimmed) && insidePDFWord(trimmed, end) {
		_, size := utf8.DecodeRuneInString(trimmed[end:])
		if utf8.RuneCountInString(trimmed[end+size:]) < len(restParts) {
			break
		}
		end += size
	}
	return trimmed[:end]
}

// One physical block may span several consecutive output lines. Retain only
// the open group, with a byte cursor for matching and UTF-16 offsets for marks.
type pdfParagraphDecoder struct {
	check             pdfValidation
	input             []translationParagraph
	at, offset, units int
	evidence          translationParagraph
	members           []string
	memberParagraphs  []translationParagraph
	sentences         []TranslationSentence
}

func (d *pdfParagraphDecoder) decode(sentences []TranslationSentence) []TranslationBlock {
	input := d.input
	at, offset, units := d.at, d.offset, d.units
	d.offset = 0 // Only a valid prefix can be continued by the next line.
	evidence := &d.evidence
	members := d.members
	memberParagraphs := d.memberParagraphs
	if len(sentences) == 0 || at >= len(input) {
		d.check.reject("invalid_output", "模型返回的段落为空或超出范围")
		return nil
	}
	lineBlock := input[at].BlockID
	for i := range sentences {
		s := &sentences[i]
		d.check = pdfValidation{Sentence: len(d.sentences) + i + 1}
		// A one-block sentence's exact source is itself an unambiguous part.
		if len(s.Parts) == 0 {
			s.Parts = []pdfSentencePart{{BlockID: lineBlock, Text: s.Source}}
		}
		// A model can split a hyphenated word or a reference within one block.
		// Match the joined fragment once so it cannot advance the cursor twice.
		var anchor string
		parts := s.Parts[:0]
		for k := 0; k < len(s.Parts); {
			j, part := len(parts), s.Parts[k]
			k++
			d.check.Part, d.check.Offset = j+1, units
			if at >= len(input) {
				d.check.reject("extra_output", "包含超出段落范围的片段")
				return nil
			}
			p := input[at]
			if offset == 0 && p.BlockID != part.BlockID && len(memberParagraphs) > 0 {
				// Allow skipping intervening floats (figure captions, mislabeled running headers)
				// so those blocks remain intact for their own JSONL lines.
				for next := at + 1; next < len(input); next++ {
					if input[next].BlockID == part.BlockID {
						if memberParagraphs[len(memberParagraphs)-1].order.followedBy(part.BlockID) {
							at = next
							p = input[at]
						}
						break
					}
				}
			}
			d.check.Block = p.BlockID
			if p.BlockID != part.BlockID {
				d.check.reject("block_order", "原文块编号或顺序错误")
				return nil
			}
			if offset == 0 {
				if len(memberParagraphs) > 0 && !memberParagraphs[len(memberParagraphs)-1].order.followedBy(p.BlockID) {
					d.check.reject("invalid_merge", "跨越了不能合并的原文块")
					return nil
				}
				members = append(members, p.BlockID)
				memberParagraphs = append(memberParagraphs, p)
				evidence.citations = append(evidence.citations, p.citations...)
				if p.Prompt != "" {
					evidence.Prompt += p.Prompt + " "
				} else {
					evidence.Prompt += p.Source + " "
				}
			}
			rest := p.Source[offset:]
			trimmed := strings.TrimLeftFunc(rest, unicode.IsSpace)
			units += utf16Length(rest[:len(rest)-len(trimmed)])
			d.check.Offset = units
			if k < len(s.Parts) && s.Parts[k].BlockID == part.BlockID {
				var joined strings.Builder
				joined.WriteString(part.Text)
				for k < len(s.Parts) && s.Parts[k].BlockID == part.BlockID {
					joined.WriteByte(' ')
					joined.WriteString(s.Parts[k].Text)
					k++
				}
				part.Text = joined.String()
			}
			// Collect any remaining parts in this line that still belong to p.BlockID
			// so trailing non-alphanumeric symbols (e.g. a trailing "□" checkbox that
			// the model emitted as its own sentence) are not swallowed early.
			var restParts []string
			for _, next := range sentences[i+1:] {
				nextParts := next.Parts
				if len(nextParts) == 0 {
					nextParts = []pdfSentencePart{{BlockID: lineBlock, Text: next.Source}}
				}
				for _, np := range nextParts {
					if np.BlockID == p.BlockID {
						restParts = append(restParts, np.Text)
					}
				}
			}
			aligned := p.citationNumbers(part.Text)
			text, ok := d.check.matchPDFTextTail(trimmed, aligned, false, len(restParts) == 0)
			if !ok {
				for i, rest := range restParts {
					restParts[i] = p.citationNumbers(rest)
				}
				text = fallbackPDFSpan(trimmed, aligned, restParts)
				d.check.Code, d.check.Message = "", ""
			}
			end := units + utf16Length(text)
			parts = append(parts, pdfSentencePart{BlockID: p.BlockID, Text: text, SourceHash: p.SourceHash, Page: p.Page, Start: units, End: end})
			if j > 0 {
				anchor += " "
			}
			anchor += text
			units = end
			offset = len(p.Source) - len(trimmed) + len(text)
			if offset == len(p.Source) {
				at++
				offset, units = 0, 0
			}
		}
		s.Parts = parts
		s.Anchor = anchor
		if !strings.Contains(anchor, "[[cite:") && (strings.Contains(s.Source, "[[cite:") || strings.Contains(s.Target, "[[cite:")) {
			s.Source = plainPDFCitation.ReplaceAllString(s.Source, `[$1]`)
			s.Target = plainPDFCitation.ReplaceAllString(s.Target, `[$1]`)
		}
		if !d.check.pdfSentenceValid(s, anchor) {
			return nil
		}
	}
	if len(d.sentences) > 0 {
		sentences = append(d.sentences, sentences...)
	}
	if offset != 0 {
		d.at, d.offset, d.units = at, offset, units
		d.members, d.memberParagraphs, d.sentences = members, memberParagraphs, sentences
		d.check.Uncovered, d.check.Offset = true, units
		d.check.reject("incomplete_coverage", "之后仍有未翻译的原文")
		return nil
	}
	if len(memberParagraphs) == 0 {
		d.check = pdfValidation{Block: lineBlock}
		d.check.reject("invalid_output", "模型返回的段落为空或超出范围")
		return nil
	}
	if !evidence.restoreCitations(sentences) {
		evidence.restoreCitationsBestEffort(sentences)
	}
	for i, s := range sentences {
		if s.Source == s.Anchor {
			sentences[i].Anchor = ""
		}
	}
	var group *pdfParagraphGroup
	if len(memberParagraphs) > 1 {
		group = &pdfParagraphGroup{Generation: id(), Members: members}
	}
	rows := make([]TranslationBlock, len(memberParagraphs))
	for i, p := range memberParagraphs {
		rows[i] = TranslationBlock{BlockID: p.BlockID, SourceHash: p.SourceHash, Status: "complete", Group: group, Sentences: []TranslationSentence{}}
	}
	rows[0].Sentences = sentences
	return rows
}

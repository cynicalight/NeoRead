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
		// Empty regions left by figure extraction contain no intervening prose.
		return strings.TrimSpace(b.Text) == ""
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

// Float text has its own translation even when prose continues around it.
func pdfFloatRole(b PDFBlock) string {
	switch b.Label {
	case "figure_title", "table_title", "footnote", "vision_footnote":
		return b.Label
	case "text":
		// Some first-page author addresses are classified as body text.
		if b.Page == 1 && strings.Contains(b.Text, "@") && strings.HasPrefix(b.Text, "Author") && strings.Contains(b.Text, "address") {
			return "address"
		}
	}
	return ""
}

func (order pdfOrder) followedBy(id string) bool {
	next := order.continuationIndex(id)
	if next < 0 {
		return false
	}
	role := pdfFloatRole(order[0])
	return role == pdfFloatRole(order[next]) && (role == "" || next == 1 && order[0].Page == order[next].Page)
}

// Saved groups must still follow the physical source, even if a newer
// translation policy would put their captions in separate groups.
func (order pdfOrder) continuationIndex(id string) int {
	if len(order) < 2 || order[0].OCR || isImageAsset(order[0]) || isPDFPageDecoration(order[0]) {
		return -1
	}
	for i, b := range order[1:] {
		if b.Page > order[0].Page+2 {
			return -1
		}
		if b.ID != id {
			continue
		}
		if b.OCR || isImageAsset(b) || isPDFPageDecoration(b) || b.Page < order[0].Page {
			return -1
		}
		for _, gap := range order[1 : i+1] {
			if gap.Page == order[0].Page || isPDFContinuationSkippable(order[0], gap) {
				continue
			}
			// A narrow margin note alongside the same wide body column on
			// both pages is not intervening prose. Equal columns still block.
			a, side, next := order[0].Bounds, gap.Bounds, b.Bounds
			if gap.Page != b.Page || gap.Label != "text" || side.Width <= 0 ||
				side.Width*2 >= min(a.Width, next.Width) ||
				max(side.Y, next.Y) >= min(side.Y+side.Height, next.Y+next.Height) ||
				!(side.X+side.Width <= min(a.X, next.X) || side.X >= max(a.X+a.Width, next.X+next.Width)) {
				return -1
			}
		}
		return i + 1
	}
	return -1
}

func (b translationBatch) multiBlockPDF() bool {
	return len(b.Paragraphs) > 1 && b.Paragraphs[0].order != nil
}

const pdfFloatPrompt = `只翻译 batch.paragraphs 中的图题、表题、脚注和地址。每个块都是必须翻译的独立内容，按输入顺序每个 blockId 单独输出一行 JSONL，禁止合并或遗漏。单字母、编号、引文和无需翻译的内容也要原样输出。保留所有数值、单位和术语。上下文仅供参考，不得翻译。
每行 blockIds 只含该块的一个 ID，sentences 逐句列出完整原文与译文。不输出说明或围栏。示例：
{"blockIds":["A"],"sentences":[{"source":"Fig. 1. Results.","target":"图 1. 结果。"}]}
`

const pdfParagraphPrompt = `只翻译 batch.paragraphs。按原文语义判断相邻正文块是否属于同一自然段，跨栏、跨页也可接续。标题、图题、列表项和语义独立的段落必须分开。batch 之外的标题、作者、上下文和 frontMatter 只供参考。遇到批次边界的半句，仅翻译本批包含的部分，不从 contextBefore 或 contextAfter 补写。独立公式前后的条件和限定语必须完整保留。
带 role 的图表题、脚注和作者地址单独翻译，不得混入正文。正文可跳过它们接续；同类图题只有在同一个图题被拆开时才合并。
只输出 JSONL，每个自然段一行。blockIds 按阅读顺序列出本段涉及的原文块 ID，每块恰好归入一行。一个物理块含多个自然段时仍在同一行输出，后续自然段首句加 "paragraphStart":true。按原句分割 sentences，每句只输出一次 source 和 target，跨块续句合为完整一句。例：
{"blockIds":["A","B"],"sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。"},{"source":"Next.","target":"下一项。"}]}
每个自然段必须按原文句子拆分，不能把整段放进一个元素。不沿用已输出行的格式。保留所有正文、术语、代码、图题、数字和引文，不补充解释。独立公式由其他任务处理，不要输出 $$ 公式块。相邻公式间保留空格，按 JSON 转义，例如 \ll 写作 \\ll，\$ 写作 \\$。不输出围栏或示例。
`

func (d *translationJSONL) pdfLine(raw string, source translationParagraph, ids []string) error {
	var row struct {
		Sentences []TranslationSentence `json:"sentences"`
	}
	if err := json.Unmarshal([]byte(raw), &row); err != nil || len(row.Sentences) == 0 {
		d.invalid[source.BlockID] = "模型未返回有效的句子列表，请重试此段"
		return nil
	}
	members := []translationParagraph{source}
	for _, key := range ids[1:] {
		p, ok := d.expected[key]
		prev := members[len(members)-1]
		if !ok || d.completed[key] || p.position <= prev.position || !prev.order.followedBy(key) {
			check := pdfValidation{Line: d.lines, Block: source.BlockID, Code: "block_order", Message: "原文块编号或顺序错误"}
			if d.checks == nil {
				d.checks = make(map[string]pdfValidation)
			}
			d.checks[source.BlockID] = check
			d.invalid[source.BlockID] = check.description()
			return nil
		}
		members = append(members, p)
	}
	records := decodePDFParagraph(members, row.Sentences)
	if len(records) == 0 {
		d.invalid[source.BlockID] = "模型未返回有效译文，请重试此段"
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

// A single backslash in a model's JSON can decode as a control character
// instead of a TeX command. Leave prose and ordinary line breaks untouched.
// TeX subscripts can immediately follow a command. Go treats '_' as a word character.
var mathControl = regexp.MustCompile(`(?:\x08(?:eta|ar|oldsymbol|egin)|\frac|\n(?:abla|eq|u|otin)|\r(?:ight|ho|angle)|\t(?:au|ext|heta|imes|op|ilde|an))(?:\b|_)`)

func restorePDFMath(text string) string {
	if !strings.ContainsAny(text, "\b\f\n\r\t") {
		return text
	}
	var out strings.Builder
	for {
		start := strings.IndexByte(text, '$')
		if start < 0 {
			break
		}
		end := strings.IndexByte(text[start+1:], '$')
		if end < 0 {
			break
		}
		end += start + 1
		out.WriteString(text[:start+1])
		out.WriteString(mathControl.ReplaceAllStringFunc(text[start+1:end], func(command string) string {
			return `\` + string("bfnrt"[strings.IndexByte("\b\f\n\r\t", command[0])]) + command[1:]
		}))
		out.WriteByte('$')
		text = text[end+1:]
	}
	if out.Len() == 0 {
		return text
	}
	out.WriteString(text)
	return out.String()
}

// Ownership has already been checked. Model text can affect highlighting,
// never the decision to save a nonempty translation.
func decodePDFParagraph(members []translationParagraph, sentences []TranslationSentence) []TranslationBlock {
	var evidence translationParagraph
	var original strings.Builder
	var group *pdfParagraphGroup
	if len(members) > 1 {
		group = &pdfParagraphGroup{Generation: id(), Members: make([]string, len(members))}
	}
	rows := make([]TranslationBlock, len(members))
	for i, p := range members {
		if i > 0 {
			original.WriteByte(' ')
		}
		original.WriteString(p.Source)
		evidence.citations = append(evidence.citations, p.citations...)
		if group != nil {
			group.Members[i] = p.BlockID
		}
		rows[i] = TranslationBlock{BlockID: p.BlockID, SourceHash: p.SourceHash, Status: "complete", Group: group, Sentences: []TranslationSentence{}}
	}
	literalCitation := strings.Contains(original.String(), "[[cite:")
	valid := sentences[:0]
	for _, s := range sentences {
		if strings.TrimSpace(s.Target) == "" {
			continue
		}
		s.Parts = nil
		s.Anchor = ""
		s.Source = restorePDFMath(s.Source)
		s.Target = restorePDFMath(s.Target)
		if !literalCitation && (strings.Contains(s.Source, "[[cite:") || strings.Contains(s.Target, "[[cite:")) {
			s.Source = plainPDFCitation.ReplaceAllString(s.Source, `[$1]`)
			s.Target = plainPDFCitation.ReplaceAllString(s.Target, `[$1]`)
		}
		valid = append(valid, s)
	}
	if len(valid) == 0 {
		return nil
	}
	aligned := len(valid) == len(sentences) && alignPDFSentences(members, original.String(), evidence, valid)
	evidence.restoreCitationsBestEffort(valid)
	if aligned {
		for i := range valid {
			if valid[i].Source == valid[i].Anchor {
				valid[i].Anchor = ""
			}
		}
		rows[0].Sentences = valid
	} else {
		// One actual paragraph span, never proportional guesses at sentence cuts.
		var target strings.Builder
		for i, s := range valid {
			if i > 0 {
				if s.ParagraphStart {
					target.WriteString("\n\n")
				} else {
					target.WriteByte(' ')
				}
			}
			target.WriteString(s.Target)
		}
		paragraph := TranslationSentence{Source: original.String(), Target: target.String()}
		for _, p := range members {
			paragraph.Parts = append(paragraph.Parts, pdfSentencePart{BlockID: p.BlockID, Text: p.Source, SourceHash: p.SourceHash, Page: p.Page, End: utf16Length(p.Source)})
		}
		rows[0].Sentences = []TranslationSentence{paragraph}
	}
	return rows
}

// Match the next prefix only. Split a verified span at the original block
// boundaries, retaining block-local UTF-16 offsets for the PDF text layer.
func alignPDFSentences(members []translationParagraph, original string, evidence translationParagraph, sentences []TranslationSentence) bool {
	var check pdfValidation
	at, base, offset, units := 0, 0, 0, 0
	for i := range sentences {
		s := &sentences[i]
		start := len(original) - len(strings.TrimLeftFunc(original[offset:], unicode.IsSpace))
		if start == len(original) {
			return false
		}
		last := i == len(sentences)-1
		span, ok := check.matchPDFTextTail(original[start:], evidence.citationNumbers(s.Source), false, last)
		if !ok || span == "" {
			return false
		}
		end := start + len(span)
		s.Anchor = span
		for start < end {
			p := members[at]
			limit := base + len(p.Source)
			if start >= limit {
				at++
				base = limit + 1
				start = max(start, base)
				offset = base
				units = 0
				continue
			}
			units += utf16Length(original[offset:start])
			offset = min(limit, end)
			text := original[start:offset]
			next := units + utf16Length(text)
			s.Parts = append(s.Parts, pdfSentencePart{BlockID: p.BlockID, Page: p.Page, SourceHash: p.SourceHash, Text: text, Start: units, End: next})
			units = next
			start = offset
		}
	}
	return offset == len(original)
}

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

// The physical blocks remain the units of work and invalidation.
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

func (order pdfOrder) followedBy(id string) bool {
	if len(order) < 2 || order[0].Label != "text" || order[0].OCR || isImageAsset(order[0]) {
		return false
	}
	for _, b := range order[1:] {
		if isPDFPageDecoration(b) || b.Label == "footnote" {
			continue
		}
		return b.ID == id && b.Label == "text" && !b.OCR && !isImageAsset(b) && (b.Page == order[0].Page || b.Page == order[0].Page+1)
	}
	return false
}

func (b translationBatch) multiBlockPDF() bool {
	return len(b.Paragraphs) > 1 && b.Paragraphs[0].order != nil
}

const pdfParagraphPrompt = `只翻译 batch.paragraphs。按原文语义判断相邻正文块是否属于同一自然段，跨栏、跨页也可接续。标题、图题、列表项和语义独立的段落必须分开。batch 之外的标题、作者、上下文和 frontMatter 只供参考。
只输出 JSONL，每个自然段一行，blockId 是首块 ID。每块恰好归入一行。若多个自然段共享同一物理块，须在同一行输出这些段，后续自然段首句加 "paragraphStart":true。按原句分割 sentences，跨界续句必须一次译成完整的一句，不分块翻译。例：
{"blockId":"A","sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。","parts":[{"blockId":"A","text":"We study users’"},{"blockId":"B","text":"epistemic activity."}]},{"source":"Next.","target":"下一项。","parts":[{"blockId":"B","text":"Next."}]}]}
公式示例：原文为「Let 𝑋 𝑖 be a record.」时，只有 parts.text 保留提取字形。source 和 target 必须同时写相同的公式，禁止只在译文一侧写公式：
{"blockId":"C","sentences":[{"source":"Let $X_i$ be a record.","target":"设 $X_i$ 为一条记录。","parts":[{"blockId":"C","text":"Let 𝑋 𝑖 be a record."}]}]}
每个自然段必须按原文句子拆分，不能把整段放进一个元素。不沿用已输出行的格式。独立公式由其他任务处理，不要输出 $$ 公式块。相邻公式间保留空格，按 JSON 转义，例如 \ll 写作 \\ll，\$ 写作 \\$。
parts 按序逐字复制本句涉及的每块原始片段（有 extracted 时从 extracted 复制，否则从 source 复制），完整无遗漏、无重复。source 写完整原句，保留原文、单位、数字和引文，可修复跨块断词。source 和 target 中的行内公式使用完全相同的 $...$ KaTeX，保留上下标，[[cite:…]] 在两侧对应位置原样各写一次。普通美元符写成 \$。保留术语、代码和图题，不补充解释。按 JSON 转义反斜杠、引号和换行，不输出围栏或示例。
`

const pdfCoverageError = "原文句子未完整对应或段落顺序错误，请重试"

func (d *translationJSONL) pdfLine(raw, blockID string) error {
	var row struct {
		Sentences []TranslationSentence `json:"sentences"`
		Targets   map[int]string        `json:"targets"`
	}
	err := json.Unmarshal([]byte(raw), &row)
	if source := d.expected[blockID]; err == nil && row.Targets != nil && len(source.segments) > 0 {
		row.Sentences = source.retrySentences(row.Targets)
	}
	if err != nil && blockID == "" {
		if id := translationRowID.FindStringSubmatch(raw); id != nil {
			blockID = id[1]
		}
	}
	start, known := d.positions[blockID]
	pending := d.partial
	d.partial = nil
	if d.ordered == nil {
		start, known = 0, true
	}
	if known && start >= d.next && err == nil && len(row.Sentences) > 0 {
		if pending == nil || pending.input[pending.at].BlockID != blockID {
			if d.ordered != nil {
				pending = &pdfParagraphDecoder{input: d.ordered[start:]}
			} else {
				pending = &pdfParagraphDecoder{input: []translationParagraph{d.expected[blockID]}}
			}
		} else {
			row.Sentences[0].ParagraphStart = true
		}
		records := pending.decode(row.Sentences)
		if len(records) == 0 {
			check := pending.check
			check.Line = d.lines
			if d.checks == nil {
				d.checks = make(map[string]pdfValidation)
			}
			d.checks[blockID] = check
		}
		if pending.offset != 0 {
			d.partial = pending
			return nil
		}
		if len(records) > 0 {
			if d.ordered == nil {
				if err := d.emit(records[0]); err != nil {
					return err
				}
				d.completed[blockID] = true
				delete(d.invalid, blockID)
				return nil
			}
			start = d.positions[records[0].BlockID]
			// A gap can be a skipped row. A later backtrack invalidates the
			// entire inverted range, including any rows already previewed.
			if start > d.next {
				d.broken = true
			}
			d.next = start + len(records)
			for _, record := range records {
				if err := d.emit(record); err != nil {
					return err
				}
				d.completed[record.BlockID] = true
			}
			return nil
		}
	}
	if d.ordered == nil {
		d.invalid[blockID] = pdfCoverageError
		return nil
	}
	d.broken = true
	if known {
		end := start + 1
		if !d.completed[blockID] && d.invalid[blockID] == "" {
			end = max(end, d.next)
		}
		for _, p := range d.ordered[start:end] {
			d.invalid[p.BlockID] = pdfCoverageError
		}
		d.next = max(d.next, start+1)
	}
	// Never commit another line that claims part of this rejected paragraph.
	for _, sentence := range row.Sentences {
		for _, part := range sentence.Parts {
			if _, ok := d.positions[part.BlockID]; ok {
				d.invalid[part.BlockID] = pdfCoverageError
			}
		}
	}
	return nil
}

// Groups are contiguous in reading order. The union of old and new internal
// boundaries forms the smallest atomic replacement units, including A+B -> B+C.
func (d *translationJSONL) acceptPDFGroups(staged []*TranslationBlock) []*TranslationBlock {
	joined := make([]bool, len(d.ordered))
	for i, p := range d.ordered {
		joined[i] = i > 0 && p.previousGroup != "" && p.previousGroup == d.ordered[i-1].previousGroup
	}
	for _, r := range staged {
		if r.Group != nil && r.BlockID != r.Group.Members[0] {
			joined[d.positions[r.BlockID]] = true
		}
	}
	for start := 0; start < len(joined); {
		end := start + 1
		for end < len(joined) && joined[end] {
			end++
		}
		group := d.ordered[start:end]
		if slices.ContainsFunc(group, func(p translationParagraph) bool {
			return !d.completed[p.BlockID] || d.invalid[p.BlockID] != ""
		}) {
			for _, p := range group {
				delete(d.completed, p.BlockID)
				d.invalid[p.BlockID] = pdfCoverageError
			}
		}
		start = end
	}
	if len(d.completed) == len(staged) {
		return staged
	}
	// Keep staged intact so the deferred rollback withdraws rejected previews.
	accepted := make([]*TranslationBlock, 0, len(d.completed))
	for _, row := range staged {
		if d.completed[row.BlockID] {
			accepted = append(accepted, row)
		}
	}
	return accepted
}

// Fold only mathematical alphabet styles, never exponents or unit symbols.
func pdfLetter(r rune) rune {
	// Each of the five Unicode mathematical Greek alphabets has 58 entries.
	// Strip only the font style: recursive NFKC also erases symbol variants.
	if r >= 0x1d6a8 && r <= 0x1d7c9 {
		switch (r - 0x1d6a8) % 58 {
		case 17:
			return 'ϴ'
		case 52, 53, 54, 55, 56, 57:
			return [...]rune{'ϵ', 'ϑ', 'ϰ', 'ϕ', 'ϱ', 'ϖ'}[(r-0x1d6a8)%58-52]
		}
	}
	if r >= 0x1d400 && r <= 0x1d7ff && unicode.IsLetter(r) {
		folded, _ := utf8.DecodeRuneInString(norm.NFKC.String(string(r)))
		return folded
	}
	return r
}

// Keep original UTF-16 coordinates even when the model repairs a word split
// across lines ("ver- sion"). Never skip a lexical hyphen, a sign or a digit.
func consumePDFPart(source, text string) (string, bool) {
	return consumePDFRun(source, text, false)
}

// Only expand Latin presentation ligatures. General compatibility folding
// would also collapse exponents, unit symbols and distinct Greek variables.
var pdfLigatures = [...]string{"ff", "fi", "fl", "ffi", "ffl", "st", "st"}

func expandPDFLigatures(text string) string {
	var out strings.Builder
	start := 0
	for i, r := range text {
		if r >= 'ﬀ' && r <= 'ﬆ' {
			out.WriteString(text[start:i])
			out.WriteString(pdfLigatures[r-'ﬀ'])
			start = i + utf8.RuneLen(r)
		}
	}
	if start == 0 {
		return text
	}
	out.WriteString(text[start:])
	return out.String()
}

func consumePDFRun(source, text string, math bool) (string, bool) {
	end := 0
	pending := ""
	for _, r := range expandPDFLigatures(text) {
		if unicode.IsSpace(r) || r == '\u00ad' {
			continue
		}
		if pending != "" {
			if rune(pending[0]) != pdfLetter(r) {
				return "", false
			}
			pending = pending[1:]
			continue
		}
		for {
			c, n := utf8.DecodeRuneInString(source[end:])
			if n == 0 {
				return "", false
			}
			end += n
			if unicode.IsSpace(c) || c == '\u00ad' {
				continue
			}
			if math && (r == '-' || r == '−') && (c == '-' || c == '−') {
				break
			}
			if !math && c == '-' && unicode.IsLetter(r) && end > 1 && end < len(source) {
				before, _ := utf8.DecodeLastRuneInString(source[:end-1])
				after, _ := utf8.DecodeRuneInString(source[end:])
				if unicode.IsLetter(before) && unicode.IsSpace(after) {
					continue
				}
			}
			if c >= 'ﬀ' && c <= 'ﬆ' {
				letters := pdfLigatures[c-'ﬀ']
				c, pending = rune(letters[0]), letters[1:]
			}
			if c != r && pdfLetter(c) != pdfLetter(r) {
				return "", false
			}
			break
		}
	}
	// A discretionary break at a block boundary belongs to the preceding
	// word. Include its original bytes even if the model dropped the glyph.
	for end > 0 && strings.HasPrefix(source[end:], "\u00ad") {
		end += len("\u00ad")
	}
	// A sentence or part cannot end inside a single extracted glyph.
	return source[:end], end > 0 && pending == ""
}

// Keep the exact matcher for legacy annotation recovery. For new translations
// compare the model's text with a prefix of the unconsumed original block.
// Never search past a missing sentence for a similar substring elsewhere.
func (v *pdfValidation) matchPDFText(source, text string, whole bool) (string, bool) {
	v.Matched, v.Compared = 0, 0
	if exact, ok := consumePDFPart(source, text); ok {
		if len(exact) == len(source) {
			return exact, true
		}
		if !whole {
			span := pdfSpanEnd(source, len(exact))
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
	span := pdfSpanEnd(source, ends[best-1])
	if !slices.Equal(pdfNumbers.FindAllString(span, -1), pdfNumbers.FindAllString(text, -1)) {
		return "", v.reject("number_mismatch", "与原文的数字不一致")
	}
	return span, true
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

func pdfSpanEnd(source string, end int) string {
	for _, r := range source[end:] {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsSpace(r) {
			break
		}
		end += utf8.RuneLen(r)
	}
	if strings.TrimFunc(source[end:], func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) == "" {
		return source
	}
	return source[:end]
}

var pdfNumbers = regexp.MustCompile(`[0-9]+(?:\.[0-9]+)?`)
var plainPDFCitation = regexp.MustCompile(`\[\[cite:([0-9]+)\]\]`)

var pdfMath = regexp.MustCompile(`\$[^$\n]+\$`)
var pdfUnit = regexp.MustCompile(`[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?(?:\s*|[-‐‑])(?:[kMGmunµ]?Hz|[kMGT]?B|[munµ]?s|[kcmµn]?m|[kmµ]?g|[mMk]?W|[mMk]?V|Pa|K|mol)\b|\[[0-9]+(?:[, –-]+[0-9]+)*\]`)
var mathWrapper = regexp.MustCompile(`\\(?:text|mathrm|mathbf|mathit)\b`)

func pdfLiteral(s string) string {
	return strings.Join(strings.Fields(s), "")
}

var pdfMathCommand = regexp.MustCompile(`\\[a-zA-Z]+`)
var pdfMathSymbols = map[string]string{
	`\alpha`: "α", `\beta`: "β", `\gamma`: "γ", `\delta`: "δ", `\epsilon`: "ϵ", `\varepsilon`: "ε", `\zeta`: "ζ",
	`\varsigma`: "ς", `\vartheta`: "ϑ", `\varrho`: "ϱ", `\varpi`: "ϖ", `\varkappa`: "ϰ",
	`\eta`: "η", `\theta`: "θ", `\iota`: "ι", `\kappa`: "κ", `\lambda`: "λ", `\mu`: "μ", `\nu`: "ν", `\xi`: "ξ",
	`\pi`: "π", `\rho`: "ρ", `\sigma`: "σ", `\tau`: "τ", `\upsilon`: "υ", `\phi`: "ϕ", `\varphi`: "φ", `\chi`: "χ", `\psi`: "ψ", `\omega`: "ω",
	`\Gamma`: "Γ", `\Delta`: "Δ", `\Theta`: "Θ", `\Lambda`: "Λ", `\Xi`: "Ξ", `\Pi`: "Π", `\Sigma`: "Σ", `\Upsilon`: "Υ", `\Phi`: "Φ", `\Psi`: "Ψ", `\Omega`: "Ω",
	`\ell`: "ℓ", `\ll`: "≪", `\gg`: "≫", `\sum`: "∑", `\prod`: "∏", `\int`: "∫",
	`\cdot`: "·", `\times`: "×", `\sqrt`: "√", `\infty`: "∞", `\leq`: "≤", `\geq`: "≥", `\neq`: "≠", `\pm`: "±",
}
var pdfMathMarkup = strings.NewReplacer("$", "", "^", "", "_", "", "{", "", "}", "", `\,`, "")

// This byte cannot occur in a decoded JSON string. A fraction bar may be
// extracted as a slash or as whitespace between stacked operands, but never
// silently turn a number such as 12 into a fraction.
const pdfFractionBar = "\xff"

var pdfFractionToken = regexp.MustCompile(`\\(?:[dt]?frac)\s*\{|[{}]`)

func pdfFractionText(text string) string {
	if !strings.Contains(text, "frac") {
		return text
	}
	var out strings.Builder
	var numerators []int
	depth, start := 0, 0
	for _, pos := range pdfFractionToken.FindAllStringIndex(text, -1) {
		switch text[pos[0]] {
		case '\\':
			out.WriteString(text[start:pos[0]])
			start = pos[1]
			depth++
			numerators = append(numerators, depth)
		case '{':
			depth++
		case '}':
			if n := len(numerators); n > 0 && numerators[n-1] == depth {
				rest := strings.TrimLeftFunc(text[pos[1]:], unicode.IsSpace)
				denominator, ok := strings.CutPrefix(rest, "{")
				if !ok || strings.HasPrefix(strings.TrimLeftFunc(denominator, unicode.IsSpace), "}") || strings.TrimSpace(text[start:pos[0]]) == "" {
					return text
				}
				out.WriteString(text[start:pos[0]])
				out.WriteString(pdfFractionBar)
				start = pos[1]
				numerators = numerators[:n-1]
			}
			depth--
		}
	}
	if depth != 0 || start == 0 {
		return text
	}
	out.WriteString(text[start:])
	return out.String()
}

// Keep literal dollars out of delimiter matching. As with pdfFractionBar,
// the temporary byte cannot collide with text decoded from JSON.
const pdfLiteralDollar = "\xfe"

const pdfMathBoundary = "\xfd"

func pdfFormulaText(s, boundary string) string {
	s = strings.ReplaceAll(s, `\$`, pdfLiteralDollar)
	s = pdfMath.ReplaceAllStringFunc(s, func(formula string) string {
		text := pdfMathCommand.ReplaceAllStringFunc(mathWrapper.ReplaceAllString(formula, ""), func(command string) string {
			switch command {
			case `\log`, `\ln`, `\lg`, `\exp`, `\sin`, `\cos`, `\tan`, `\cot`, `\sec`, `\csc`, `\arcsin`, `\arccos`, `\arctan`, `\sinh`, `\cosh`, `\tanh`, `\lim`, `\max`, `\min`, `\sup`, `\inf`, `\det`, `\dim`, `\gcd`:
				return command[1:]
			}
			if symbol, ok := pdfMathSymbols[command]; ok {
				return symbol
			}
			return command
		})
		return boundary + pdfMathMarkup.Replace(pdfFractionText(text)) + boundary
	})
	return strings.ReplaceAll(s, pdfLiteralDollar, "$")
}

// Normalize only the model's repaired sentence. Explicit parts must still
// match the extracted text and all offsets refer to that original string.
func consumePDFSource(source, sentence string) (string, bool) {
	// Match each operator independently. A TeX minus may be extracted as
	// ASCII or U+2212, but a line-break hyphen is only removable in prose.
	rest := source
	math := false
	for run := range strings.SplitSeq(pdfFormulaText(sentence, pdfMathBoundary), pdfMathBoundary) {
		if math || strings.TrimSpace(run) != "" {
			matched, ok := consumePDFFormulaText(rest, run, math)
			if !ok {
				return "", false
			}
			rest = rest[len(matched):]
		}
		math = !math
	}
	return source[:len(source)-len(rest)], len(rest) < len(source)
}

func consumePDFFormulaText(source, text string, math bool) (string, bool) {
	rest := source
	for {
		part, tail, bar := strings.Cut(text, pdfFractionBar)
		matched, ok := consumePDFRun(rest, part, math)
		if !ok {
			return "", false
		}
		rest = rest[len(matched):]
		if !bar {
			return source[:len(source)-len(rest)], true
		}
		trimmed := strings.TrimLeftFunc(rest, unicode.IsSpace)
		if c, n := utf8.DecodeRuneInString(trimmed); c == '/' || c == '⁄' || c == '∕' {
			rest = trimmed[n:]
		} else if len(trimmed) == len(rest) {
			return "", false
		}
		text = tail
	}
}
func (v *pdfValidation) pdfSentenceValid(s TranslationSentence, anchor string) bool {
	part, ok := consumePDFSource(anchor, s.Source)
	if !ok || len(part) != len(anchor) {
		if strings.ContainsAny(s.Source+anchor, "$−^_\\") {
			return v.reject("source_mismatch", "原文公式或符号不匹配")
		}
		if _, ok := v.matchPDFText(anchor, s.Source, true); !ok {
			return false
		}
	}
	return v.pdfSentencePairValid(s)
}

func (v *pdfValidation) pdfSentencePairValid(s TranslationSentence) bool {
	if strings.TrimSpace(s.Target) == "" || strings.TrimSpace(s.Source) == "" {
		return v.reject("empty_sentence", "原文或译文为空")
	}
	source, target := strings.ReplaceAll(s.Source, `\$`, pdfLiteralDollar), strings.ReplaceAll(s.Target, `\$`, pdfLiteralDollar)
	// Chinese word order may move a variable within its sentence. Require the
	// same formulas with the same multiplicities; citations were checked in order.
	formulas := func(text string) []string {
		values := pdfMath.FindAllString(text, -1)
		slices.Sort(values)
		return values
	}
	if strings.Contains(source, "$$") || strings.Contains(target, "$$") || strings.Count(source, "$")%2 != 0 || strings.Count(target, "$")%2 != 0 || !slices.Equal(formulas(source), formulas(target)) {
		return v.reject("formula_mismatch", "行内公式格式错误或原译文公式不一致")
	}
	// Quantities may move with word order. Numbered citations stay ordered.
	units := func(text string) (quantities, citations []string) {
		for _, token := range pdfUnit.FindAllString(text, -1) {
			if token[0] == '[' {
				citations = append(citations, pdfLiteral(token))
			} else {
				quantities = append(quantities, strings.Map(func(r rune) rune {
					if r == ',' || r == '-' || r == '‐' || r == '‑' {
						return -1
					}
					return r
				}, pdfLiteral(token)))
			}
		}
		slices.Sort(quantities)
		return quantities, citations
	}
	values, refs := units(s.Source)
	translated, translatedRefs := units(s.Target)
	if !slices.Equal(values, translated) || !slices.Equal(refs, translatedRefs) {
		return v.reject("unit_mismatch", "原译文单位或引用编号不一致")
	}
	return true
}

var pdfLayoutScript = regexp.MustCompile(`[_^]\{([^{}]+)\}`)

// Some providers copy the model-facing layout instead of extracted text into
// parts. Only unwrap scripts present at this exact position in the supplied
// prompt. Both the prefix and the returned span must still match the PDF.
func (p translationParagraph) consumeLayoutPart(offset int, text string) (string, bool) {
	if p.Prompt == "" || !pdfLayoutScript.MatchString(text) {
		return "", false
	}
	prompt := p.Prompt
	for _, ref := range p.citations {
		prompt = strings.Replace(prompt, ref.marker, ref.number, 1)
	}
	prefix := pdfLiteral(p.Source[:offset])
	part := pdfLiteral(text)
	marked := pdfLiteral(prompt)
	for i := 0; i < len(marked); {
		pos := strings.Index(marked[i:], part)
		if pos < 0 {
			break
		}
		i += pos
		if pdfLayoutScript.ReplaceAllString(marked[:i], "$1") == prefix {
			return consumePDFPart(p.Source[offset:], pdfLayoutScript.ReplaceAllString(text, "$1"))
		}
		i += len(part)
	}
	return "", false
}

var pdfSingleScript = regexp.MustCompile(`([_^])(?:\{([^{}])\}|([\pL\pN]))`)

// PDF text extraction can place a run of script glyphs after the baseline
// text. Only the supplied layout may relocate them, never model inference.
// Parts have already consumed the original block in order, including the run.
func (p translationParagraph) confirmsMovedScripts(sentences []TranslationSentence) bool {
	if p.Prompt == "" || len(p.citations) != 0 {
		return false
	}
	matches := pdfLayoutScript.FindAllStringSubmatch(p.Prompt, -1)
	if len(matches) == 0 {
		return false
	}
	var restored, scripts strings.Builder
	for _, match := range matches {
		if utf8.RuneCountInString(match[1]) != 1 {
			return false
		}
		scripts.WriteString(match[1])
	}
	for _, s := range sentences {
		if !new(pdfValidation).pdfSentencePairValid(s) {
			return false
		}
		// Preserve script direction and position through formula normalization.
		marked := pdfMath.ReplaceAllStringFunc(s.Source, func(math string) string {
			return pdfSingleScript.ReplaceAllStringFunc(math, func(script string) string {
				return strings.NewReplacer("_", "₋", "^", "⁺", "{", "", "}", "").Replace(script)
			})
		})
		restored.WriteString(pdfFormulaText(marked, ""))
	}
	if pdfLiteral(restored.String()) != pdfLiteral(strings.NewReplacer("_{", "₋", "^{", "⁺", "}", "").Replace(p.Prompt)) {
		return false
	}
	base := pdfLiteral(pdfLayoutScript.ReplaceAllString(p.Prompt, ""))
	// The only extra text in the raw block must be exactly these isolated
	// glyphs, in layout order, following the last affected base character.
	last := strings.LastIndex(p.Prompt, matches[len(matches)-1][0])
	minPos := len(pdfLiteral(pdfLayoutScript.ReplaceAllString(p.Prompt[:last], "")))
	fields := strings.Fields(p.Source)
	for i, pos := 0, 0; i+len(matches) <= len(fields); i++ {
		if pos >= minPos && fields[i] == matches[0][1] && strings.Join(fields[i:i+len(matches)], "") == scripts.String() && strings.Join(fields[:i], "")+strings.Join(fields[i+len(matches):], "") == base {
			return true
		}
		pos += len(fields[i])
	}
	return false
}

// One physical block may span several consecutive output lines. Retain only
// the open group, with a byte cursor for matching and UTF-16 offsets for marks.
type pdfParagraphDecoder struct {
	check             pdfValidation
	input             []translationParagraph
	at, offset, units int
	evidence          translationParagraph
	members           []string
	sentences         []TranslationSentence
}

func (d *pdfParagraphDecoder) decode(sentences []TranslationSentence) []TranslationBlock {
	input := d.input
	at, offset, units := d.at, d.offset, d.units
	d.offset = 0 // Only a valid prefix can be continued by the next line.
	evidence := &d.evidence
	members := d.members
	if len(sentences) == 0 || at >= len(input) {
		return nil
	}
	lineBlock := input[at].BlockID
	for i := range sentences {
		s := &sentences[i]
		d.check = pdfValidation{Sentence: len(d.sentences) + i + 1}
		explicit := len(s.Parts) != 0
		consume := consumePDFPart
		if !explicit {
			consume = consumePDFSource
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
			d.check.Block = p.BlockID
			if p.BlockID != part.BlockID {
				d.check.reject("block_order", "原文块编号或顺序错误")
				return nil
			}
			if offset == 0 {
				if at > 0 && !input[at-1].order.followedBy(p.BlockID) {
					d.check.reject("invalid_merge", "跨越了不能合并的原文块")
					return nil
				}
				members = append(members, p.BlockID)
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
				if _, ok := consumePDFPart(trimmed, part.Text); !ok {
					d.check.reject("repeated_part", "同一原文块的多个片段不能连续对应")
					return nil
				}
			}
			text, ok := consume(trimmed, part.Text)
			if !ok && explicit {
				text, ok = p.consumeLayoutPart(len(p.Source)-len(trimmed), part.Text)
			}
			if !strings.ContainsAny(s.Source, "$−^_\\") && !pdfLayoutScript.MatchString(p.Prompt) && (!ok || len(text) < len(trimmed)) {
				text, ok = d.check.matchPDFText(trimmed, part.Text, false)
			}
			if !ok {
				if d.check.Code == "" {
					d.check.reject("source_mismatch", "原文片段不匹配")
				}
				return nil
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
			ordinary := func(marker string) string {
				ref := "[" + marker[len("[[cite:"):len(marker)-2] + "]"
				if strings.Contains(anchor, ref) {
					return ref
				}
				return marker
			}
			s.Source = plainPDFCitation.ReplaceAllStringFunc(s.Source, ordinary)
			s.Target = plainPDFCitation.ReplaceAllStringFunc(s.Target, ordinary)
		}
	}
	if len(d.sentences) > 0 {
		sentences = append(d.sentences, sentences...)
	}
	if offset != 0 {
		d.check.Uncovered, d.check.Offset = true, units
		d.check.reject("incomplete_coverage", "之后仍有未翻译的原文")
		d.at, d.offset, d.units = at, offset, units
		d.members, d.sentences = members, sentences
		return nil
	}
	if at == 0 || !evidence.restoreCitations(sentences) {
		d.check = pdfValidation{Block: lineBlock}
		d.check.reject("citation_mismatch", "上标引用缺失、错位或顺序错误")
		return nil
	}
	for i, s := range sentences {
		d.check = pdfValidation{Sentence: i + 1, Block: s.Parts[0].BlockID, Offset: s.Parts[0].Start}
		if !d.check.pdfSentenceValid(s, s.Anchor) {
			if at != 1 || !input[0].confirmsMovedScripts(sentences) {
				return nil
			}
			break
		}
	}
	for i, s := range sentences {
		if s.Source == s.Anchor {
			sentences[i].Anchor = ""
		}
	}
	var group *pdfParagraphGroup
	if at > 1 {
		group = &pdfParagraphGroup{Generation: id(), Members: members}
	}
	rows := make([]TranslationBlock, at)
	for i, p := range input[:at] {
		rows[i] = TranslationBlock{BlockID: p.BlockID, SourceHash: p.SourceHash, Status: "complete", Group: group, Sentences: []TranslationSentence{}}
	}
	rows[0].Sentences = sentences
	return rows
}

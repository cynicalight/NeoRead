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

func pdfReadingEdges(m layoutManifest) map[string]string {
	blocks := m.readingOrder
	if blocks == nil {
		blocks = m.Blocks
	}
	edges := make(map[string]string)
	var previous *PDFBlock
	for i := range blocks {
		b := &blocks[i]
		if isPDFPageDecoration(*b) || b.Label == "footnote" {
			continue
		}
		if b.Label != "text" || isImageAsset(*b) || b.OCR || strings.TrimSpace(b.Text) == "" {
			previous = nil
			continue
		}
		if previous != nil && (b.Page == previous.Page || b.Page == previous.Page+1) {
			edges[b.ID] = previous.ID
		}
		previous = b
	}
	return edges
}

func (b translationBatch) hasEdges() bool {
	for i, p := range b.Paragraphs {
		if i > 0 && p.Previous != "" && p.Previous == b.Paragraphs[i-1].BlockID {
			return true
		}
	}
	return false
}

const pdfParagraphPrompt = `只翻译 batch.paragraphs，按输入顺序判断跨栏、跨页或同栏的相邻块是否属于同一自然段。仅当 mayContinueFrom 等于上一块 blockId 时才允许延续；语义独立的段落、列表项必须分开。标题、作者、上下文和 frontMatter 只供参考。
只输出 JSONL，每个自然段一行，blockId 是首块 ID。每块恰好归入一行。若多个自然段共享同一物理块，须在同一行输出这些段，后续自然段首句加 "paragraphStart":true。按原句分割 sentences，跨界续句必须一次译成完整的一句，不分块翻译。例：
{"blockId":"A","sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。","parts":[{"blockId":"A","text":"We study users’"},{"blockId":"B","text":"epistemic activity."}]},{"source":"Next.","target":"下一项。","parts":[{"blockId":"B","text":"Next."}]}]}
每个自然段必须按原文句子拆分，不能把整段放进一个元素。不沿用已输出行的格式。独立公式由其他任务处理，不要输出 $$ 公式块。相邻公式间保留空格，按 JSON 转义，例如 \ll 写作 \\ll，\$ 写作 \\$。
parts 按序逐字复制本句涉及的每块原始片段（有 extracted 时从 extracted 复制，否则从 source 复制），完整无遗漏、无重复。source 写完整原句，保留原文、单位、数字和引文，可修复跨块断词。source 和 target 中的行内公式使用完全相同的 $...$ KaTeX，保留上下标，[[cite:…]] 在两侧对应位置原样各写一次。普通美元符写成 \$。保留术语、代码和图题，不补充解释。按 JSON 转义反斜杠、引号和换行，不输出围栏或示例。
`

func (d *translationJSONL) pdfLine(raw, blockID string) error {
	if d.broken {
		return nil
	}
	remaining := d.ordered[len(d.completed):]
	var row struct {
		Sentences []TranslationSentence `json:"sentences"`
	}
	if len(remaining) > 0 && remaining[0].BlockID == blockID && json.Unmarshal([]byte(raw), &row) == nil {
		if records := decodePDFParagraph(remaining, row.Sentences); len(records) > 0 {
			for _, record := range records {
				if err := d.emit(record); err != nil {
					return err
				}
				d.completed[record.BlockID] = true
			}
			return nil
		}
	}
	d.broken = true
	for _, p := range d.ordered {
		d.invalid[p.BlockID] = "原文句子未完整对应或段落顺序错误，请重试"
	}
	return nil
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
	end := 0
	for _, r := range text {
		if unicode.IsSpace(r) || r == '\u00ad' {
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
	// A discretionary break at a block boundary belongs to the preceding
	// word. Include its original bytes even if the model dropped the glyph.
	for end > 0 && strings.HasPrefix(source[end:], "\u00ad") {
		end += len("\u00ad")
	}
	return source[:end], end > 0
}

var pdfMath = regexp.MustCompile(`\$[^$\n]+\$`)
var pdfUnit = regexp.MustCompile(`\b[0-9]+(?:\.[0-9]+)?\s*(?:[kMGmunµ]?Hz|[kMGT]?B|[munµ]?s|[kcmµn]?m|[kmµ]?g|[mMk]?W|[mMk]?V|Pa|K|mol)\b|\[[0-9]+(?:[, –-]+[0-9]+)*\]`)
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

func pdfFormulaText(s string) string {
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
		return pdfMathMarkup.Replace(pdfFractionText(text))
	})
	return strings.ReplaceAll(s, pdfLiteralDollar, "$")
}

// Normalize only the model's repaired sentence. Explicit parts must still
// match the extracted text and all offsets refer to that original string.
func consumePDFSource(source, sentence string) (string, bool) {
	text := pdfFormulaText(sentence)
	rest := source
	for {
		part, tail, bar := strings.Cut(text, pdfFractionBar)
		matched, ok := consumePDFPart(rest, part)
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
func pdfSentenceValid(s TranslationSentence, anchor string) bool {
	if strings.TrimSpace(s.Target) == "" || strings.TrimSpace(s.Source) == "" {
		return false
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
		return false
	}
	units := func(text string) []string {
		tokens := pdfUnit.FindAllString(text, -1)
		for i, token := range tokens {
			tokens[i] = pdfLiteral(token)
		}
		return tokens
	}
	if !slices.Equal(units(s.Source), units(s.Target)) {
		return false
	}
	part, ok := consumePDFSource(anchor, s.Source)
	return ok && len(part) == len(anchor)
}

func decodePDFParagraph(input []translationParagraph, sentences []TranslationSentence) []TranslationBlock {
	if len(sentences) == 0 || len(input) == 0 {
		return nil
	}
	at, offset, units := 0, 0, 0
	var evidence translationParagraph
	var members []string
	for i := range sentences {
		s := &sentences[i]
		consume := consumePDFPart
		if len(s.Parts) == 0 {
			consume = consumePDFSource
			s.Parts = []pdfSentencePart{{BlockID: input[0].BlockID, Text: s.Source}}
		}
		var anchor string
		for j, part := range s.Parts {
			if at >= len(input) {
				return nil
			}
			p := input[at]
			if p.BlockID != part.BlockID {
				return nil
			}
			if offset == 0 {
				if at > 0 && p.Previous != input[at-1].BlockID {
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
			text, ok := consume(trimmed, part.Text)
			if !ok {
				return nil
			}
			end := units + utf16Length(text)
			s.Parts[j] = pdfSentencePart{BlockID: p.BlockID, Text: text, SourceHash: p.SourceHash, Page: p.Page, Start: units, End: end}
			if j > 0 {
				if s.Parts[j-1].BlockID == p.BlockID {
					return nil
				}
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
		s.Anchor = anchor
		if len(evidence.citations) == 0 && !pdfSentenceValid(*s, anchor) {
			return nil
		}
	}
	if offset != 0 || at == 0 || !evidence.restoreCitations(sentences) {
		return nil
	}
	for i, s := range sentences {
		if len(evidence.citations) > 0 && !pdfSentenceValid(s, s.Anchor) {
			return nil
		}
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

package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"math/rand/v2"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const translationBatchCharacters = 10000
const pdfBatchCharacters = 3000
const (
	defaultTextConcurrency = 3
	minTextConcurrency     = 1
	maxTextConcurrency     = 5
)

// textConcurrency is the number of text batches in flight; batches are
// independent, so a paper's paragraphs translate in parallel.
func (s *Server) textConcurrency() int {
	var body string
	var settings struct {
		TextConcurrency *int `json:"textTranslationConcurrency"`
	}
	if s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&body) == nil {
		_ = json.Unmarshal([]byte(body), &settings)
	}
	if v := settings.TextConcurrency; v != nil && *v >= minTextConcurrency && *v <= maxTextConcurrency {
		return *v
	}
	return defaultTextConcurrency
}

const translationBatchTimeout = 20 * time.Minute

type translationParagraph struct {
	Page       int `json:"page,omitempty"`
	order      pdfOrder
	priorGroup *pdfParagraphGroup
	position   int
	BlockID    string `json:"blockId"`
	// The model returns only blockId; the server keeps the hash of the text it
	// sent, so a miscopied hash can never fail a paragraph.
	SourceHash string `json:"-"`
	// Replies are checked and aligned against the extracted paragraph.
	// MarshalJSON writes Prompt here when set.
	Source string `json:"source"`
	// What the model reads instead of Source, when set: the PDF paragraph with
	// layout sub- and superscripts marked as _{…} and ^{…}.
	Prompt    string `json:"-"`
	citations []pdfCitation
}

func (p translationParagraph) MarshalJSON() ([]byte, error) {
	source := p.Source
	if p.Prompt != "" {
		source = p.Prompt
	}
	var role string
	if len(p.order) > 0 {
		role = pdfFloatRole(p.order[0])
	}
	return json.Marshal(struct {
		BlockID string `json:"blockId"`
		Source  string `json:"source"`
		Page    int    `json:"page,omitempty"`
		Role    string `json:"role,omitempty"`
	}{p.BlockID, source, p.Page, role})
}

type translationContext struct {
	Source string `json:"source"`
	Page   int    `json:"page,omitempty"`
}

func toTranslationContext(paragraphs []translationParagraph) []translationContext {
	out := make([]translationContext, len(paragraphs))
	for i, p := range paragraphs {
		source := p.Source
		if p.Prompt != "" {
			source = p.Prompt
		}
		out[i] = translationContext{Source: source, Page: p.Page}
	}
	return out
}

type translationBatch struct {
	attemptID  string
	Before     []translationParagraph `json:"-"`
	Paragraphs []translationParagraph `json:"paragraphs"`
	After      []translationParagraph `json:"-"`
}

func (b translationBatch) MarshalJSON() ([]byte, error) {
	// Omit blockId from contextBefore/contextAfter so the model never references
	// neighbouring batches' blockIds in its output.
	return json.Marshal(struct {
		Before     []translationContext   `json:"contextBefore"`
		Paragraphs []translationParagraph `json:"paragraphs"`
		After      []translationContext   `json:"contextAfter"`
	}{
		Before:     toTranslationContext(b.Before),
		Paragraphs: b.Paragraphs,
		After:      toTranslationContext(b.After),
	})
}

func endsSentence(source string) bool {
	last, _ := utf8.DecodeLastRuneInString(strings.TrimRight(source, `"'”’）)]】》」』`))
	return strings.ContainsRune(".!?。！？:：", last)
}

// Keep one continuation with the last body block, even when the target
// falls inside intervening captions. Never grow an ordinary batch past 150%.
const pdfBatchLimit = pdfBatchCharacters * 3 / 2

func pdfContinuationEnd(ps []translationParagraph, start, end, size int) int {
	last := end - 1
	for last >= start && pdfFloatRole(ps[last].order[0]) != "" {
		last--
	}
	if last < start || ps[last].order[0].Label != "text" || endsSentence(ps[last].Source) {
		return end
	}
	for next := end; next < len(ps) && ps[next].Page <= ps[last].Page+2; next++ {
		p := ps[next]
		size += utf8.RuneCountInString(p.Source)
		if pdfFloatRole(p.order[0]) != "" {
			continue
		}
		if p.order[0].Label != "text" || !ps[last].order.followedBy(p.BlockID) {
			break
		}
		if size <= pdfBatchLimit {
			return next + 1
		}
		if last > start {
			return last
		}
		break
	}
	return end
}

// Count whole blocks. A single oversized block or a saved group stays intact.
// Batch boundaries are stable across retries; only their pending members change.
func translationBatches(m translationInput, items []TranslationBlock, target int) []translationBatch {
	paragraphs := m.translationParagraphs()
	pending := map[string]bool{}
	owners := map[string]*pdfParagraphGroup{}
	for _, t := range items {
		if t.Conversion == "" {
			pending[t.BlockID+":"+t.SourceHash] = t.Status == "pending" || t.Status == "running"
			if t.Group != nil {
				owners[t.BlockID] = t.Group
			}
		}
	}
	batches := []translationBatch{}
	_, pdf := m.(layoutManifest)
	// Keep prose adjacent in the prompt as well as in the physical order
	// check. A historical mixed group must still be replaced atomically.
	var floats []translationParagraph
	if pdf {
		bodyGroups := map[string]bool{}
		if len(owners) != 0 {
			for _, p := range paragraphs {
				if g := owners[p.BlockID]; g != nil && pdfFloatRole(p.order[0]) == "" {
					bodyGroups[g.Generation] = true
				}
			}
		}
		body := paragraphs[:0]
		for _, p := range paragraphs {
			g := owners[p.BlockID]
			if pdfFloatRole(p.order[0]) != "" && (g == nil || !bodyGroups[g.Generation]) {
				floats = append(floats, p)
			} else {
				body = append(body, p)
			}
		}
		paragraphs = body
	}
	batches = appendTranslationBatches(batches, paragraphs, pending, owners, target, pdf)
	if len(floats) != 0 {
		batches = appendTranslationBatches(batches, floats, pending, owners, target, pdf)
	}
	return batches
}

func appendTranslationBatches(batches []translationBatch, paragraphs []translationParagraph, pending map[string]bool, owners map[string]*pdfParagraphGroup, target int, pdf bool) []translationBatch {
	var groupEnds map[string]int
	if len(owners) != 0 {
		groupEnds = make(map[string]int)
		for i, p := range paragraphs {
			if g := owners[p.BlockID]; g != nil {
				groupEnds[g.Generation] = i + 1
			}
		}
	}
	for start := 0; start < len(paragraphs); {
		end, characters := start, 0
		for end < len(paragraphs) {
			p := paragraphs[end]
			n := utf8.RuneCountInString(p.Source)
			if pdf && end > start && characters+n > pdfBatchLimit {
				end = pdfContinuationEnd(paragraphs, start, end, characters)
				break
			}
			characters += n
			end++
			if characters < target {
				continue
			}
			if pdf && end < len(paragraphs) {
				end = pdfContinuationEnd(paragraphs, start, end, characters)
			}
			break
		}
		for i := start; groupEnds != nil && i < end; i++ {
			if g := owners[paragraphs[i].BlockID]; g != nil {
				end = max(end, groupEnds[g.Generation])
			}
		}
		batch := translationBatch{Before: paragraphs[max(0, start-2):start], After: paragraphs[end:min(len(paragraphs), end+2)], Paragraphs: []translationParagraph{}}
		for _, paragraph := range paragraphs[start:end] {
			if pending[paragraph.BlockID+":"+paragraph.SourceHash] {
				paragraph.priorGroup = owners[paragraph.BlockID]
				batch.Paragraphs = append(batch.Paragraphs, paragraph)
			}
		}
		if len(batch.Paragraphs) > 0 {
			batches = append(batches, batch)
		}
		start = end
	}
	return batches
}
func translationPrompt(doc Document, m translationInput, batch translationBatch, instructions string) string {
	frontMatter := m.translationFrontMatter()
	sourceRule := `source 默认逐字保留原文，仅修正确定的 PDF 提取错误，如多余空格、断词和错位上下标；不确定时保持原样。行内数学是例外：source 与 target 中对应的数学须写成相同的 $...$ KaTeX，恢复可确定的上下标，公式以外不改写。输入段落中的 ^{…} 和 _{…} 标记 PDF 版面上的上标和下标，用于还原公式。[[cite:…]] 是上标引用，必须在同一句的 source 和 target 对应位置原样各写一次，保持顺序，不包进公式，不另写编号。句末引用紧跟前句标点，作者名后的引用跟随作者名，et al. 后仍可接谓语。`
	if doc.Type == "epub" {
		sourceRule = "EPUB 的 sentences.source 必须逐字保留，禁止修正、改写、增删或重排；source 不写成 LaTeX。"
	}
	data, _ := json.Marshal(struct {
		Title       string           `json:"title"`
		Author      string           `json:"author"`
		FrontMatter []string         `json:"frontMatter"`
		Batch       translationBatch `json:"batch"`
	}{doc.Title, doc.Author, frontMatter, batch})
	if _, pdf := m.(layoutManifest); pdf && doc.Type != "epub" {
		prompt := pdfParagraphPrompt
		if len(batch.Paragraphs) > 0 && !slices.ContainsFunc(batch.Paragraphs, func(p translationParagraph) bool {
			return len(p.order) == 0 || pdfFloatRole(p.order[0]) == ""
		}) {
			prompt = pdfFloatPrompt
		}
		return prompt + sourceRule + "\n" + translationStyle(instructions) + "输入资料：\n" + string(data) + "\n检查每个输入块 ID 在 blockIds 中恰好出现一次，多句段落必须输出多个元素。"
	}
	return `翻译输入 JSON 中 batch.paragraphs 列出的段落。
只输出 JSONL，每段一行，顺序与输入一致，不输出说明、代码围栏或外层数组。以下两行只示范格式，blockId 为示意，不要输出示例行：
{"blockId":"示例-多句段落","sentences":[{"source":"Functions are first-class objects.","target":"函数是一等对象。"},{"source":"You can assign them to variables.","target":"你可以把它们赋给变量。"},{"source":"You can also return them from other functions.","target":"也可以从其他函数中返回它们。"}]}
{"blockId":"示例-代码","sentences":[{"source":"let total = sum(1, 2)\nconsole.log(total)","target":"let total = sum(1, 2)\nconsole.log(total)"}]}
1. 原样保留 blockId。每个输入段落恰好输出一行，不合并、不遗漏段落。
2. 输入段落一般包含多个句子，必须按原文句子拆分：sentences 数组的每个元素对应原文的一句，多句段落返回包含多个元素的数组，不能把整段放进一个元素。sentences 按原文顺序完整覆盖该段。只有一句的段落，或代码等无法分句的内容，才只有一个元素。一句原文的译文可以写成多句中文，放在同一元素的 target 中。
3. 每段独立判断句数，不沿用已输出行的格式：前面连续几段是标题、单句或代码而只有一个元素，不代表后面的段落也只输出一个元素。
4. ` + sourceRule + `
5. target 中的行内数学使用 $...$ KaTeX，不用 Unicode 数学斜体或上下标代替。相邻公式间保留空格，如 $x$ $^{25}$，禁止 $x$$^{25}$。保留符号含义，不猜测不确定的公式。普通美元符号写成 \$。
6. 保留术语、数值、代码和引用标记。图题只翻译图题，不补写图表内部内容。独立公式由其他任务处理，不要输出 $$ 公式块。
7. 按 JSON 语法转义引号、反斜杠和换行，例如 \ll 写作 \\ll，\$ 写作 \\$。每完成一段立即输出换行，字符串内部换行使用 JSON 转义。
8. title、author、frontMatter、contextBefore、contextAfter 仅供参考，不为它们额外输出译文。
` + translationStyle(instructions) + `输入资料：
` + string(data) + `
输出前再次确认：逐段按原文句子拆分 sentences，多句段落必须输出多个元素，不能把整段放进一个元素。`
}

func translationStyle(instructions string) string {
	if strings.TrimSpace(instructions) == "" {
		return ""
	}
	// User preferences affect translated wording, never the output protocol,
	// source alignment, or the boundary between instructions and document data.
	return "用户的翻译风格与术语偏好（仅调整译文措辞，不改变上述格式、原文对应关系和资料处理规则）：\n" + jsonText(instructions) + "\n"
}

type translationJSONL struct {
	pdf     bool
	ordered []translationParagraph

	strictSource bool
	buffer       string
	multiline    strings.Builder
	// lines counts non-empty output lines; malformed ones no paragraph could claim.
	lines          int
	malformed      int
	firstMalformed string
	expected       map[string]translationParagraph
	completed      map[string]bool
	invalid        map[string]string
	checks         map[string]pdfValidation
	emit           func(TranslationBlock) error
}

var translationRowID = regexp.MustCompile(`"(?:blockId"\s*:\s*|blockIds"\s*:\s*\[\s*)"([^"\\]+)"`)

func repairInvalidJSONEscapes(line string) (string, bool) {
	var repaired strings.Builder
	repaired.Grow(len(line))
	inString, changed := false, false
	isHex := func(c byte) bool {
		return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
	}
	for i := 0; i < len(line); {
		c := line[i]
		if c == '"' {
			inString = !inString
			repaired.WriteByte(c)
			i++
			continue
		}
		if inString && c == '\\' && i+1 < len(line) {
			next := line[i+1]
			if strings.ContainsRune(`"\/bfnrt`, rune(next)) {
				repaired.WriteString(line[i : i+2])
				i += 2
				continue
			}
			if next == 'u' && i+5 < len(line) && isHex(line[i+2]) && isHex(line[i+3]) && isHex(line[i+4]) && isHex(line[i+5]) {
				repaired.WriteString(line[i : i+6])
				i += 6
				continue
			}
			repaired.WriteString(`\\`)
			changed = true
			i++
			continue
		}
		repaired.WriteByte(c)
		i++
	}
	if !changed {
		return line, false
	}
	return repaired.String(), true
}

func newTranslationJSONL(batch translationBatch, emit func(TranslationBlock) error) *translationJSONL {
	d := &translationJSONL{expected: map[string]translationParagraph{}, completed: map[string]bool{}, invalid: map[string]string{}, emit: emit}
	if batch.multiBlockPDF() || batch.attemptID != "" {
		d.ordered = batch.Paragraphs
	}
	for i, p := range batch.Paragraphs {
		p.position = i
		d.expected[p.BlockID] = p
	}
	return d
}
func (d *translationJSONL) feed(text string) error {
	d.buffer += text
	for {
		i := strings.IndexByte(d.buffer, '\n')
		if i < 0 {
			break
		}
		line := d.buffer[:i]
		d.buffer = d.buffer[i+1:]
		if d.pdf || d.ordered != nil {
			trimmed := strings.TrimSpace(line)
			if d.multiline.Len() != 0 && strings.HasPrefix(line, `{"blockId`) {
				// A truncated object must not consume the next independent row.
				if err := d.line(d.multiline.String()); err != nil {
					return err
				}
				d.multiline.Reset()
			}
			if d.multiline.Len() != 0 || trimmed == "{" {
				d.multiline.WriteString(line)
				d.multiline.WriteByte('\n')
				if d.multiline.Len() > 1<<20 {
					return errors.New("译文单行超过大小限制")
				}
				if trimmed != "}" && !strings.HasSuffix(trimmed, "]}") {
					continue
				}
				if !json.Valid([]byte(d.multiline.String())) && line != "}" {
					continue
				}
				line = d.multiline.String()
				d.multiline.Reset()
			}
		}
		if err := d.line(line); err != nil {
			return err
		}
	}
	if len(d.buffer) > 1<<20 {
		return errors.New("译文单行超过大小限制")
	}
	return nil
}
func (d *translationJSONL) line(line string) error {
	if strings.TrimSpace(line) == "" {
		return nil
	}
	d.lines++
	var row struct {
		BlockID  string   `json:"blockId"`
		BlockIDs []string `json:"blockIds"`
	}
	parsedLine := line
	err := json.Unmarshal([]byte(parsedLine), &row)
	if err != nil {
		if repaired, changed := repairInvalidJSONEscapes(line); changed {
			if repairedErr := json.Unmarshal([]byte(repaired), &row); repairedErr == nil {
				parsedLine, err = repaired, nil
			}
		}
	}
	if err != nil {
		message := fmt.Sprintf("第 %d 行不是合法的 JSON，请重试此段", d.lines)
		// A broken row still names its paragraph when the blockId is readable.
		if id := translationRowID.FindStringSubmatch(line); id != nil {
			if _, ok := d.expected[id[1]]; ok && !d.completed[id[1]] {
				d.invalid[id[1]] = message
				return nil
			}
		}
		d.malformed++
		if d.firstMalformed == "" {
			d.firstMalformed = message
		}
		return nil
	} // Missing rows are failed at batch completion.
	pdf := d.pdf || d.ordered != nil
	if pdf {
		if row.BlockIDs == nil {
			row.BlockIDs = []string{row.BlockID}
		} else if len(row.BlockIDs) == 0 || row.BlockID != "" && row.BlockID != row.BlockIDs[0] {
			d.malformed++
			return nil
		}
		row.BlockID = row.BlockIDs[0]
	}
	source, ok := d.expected[row.BlockID]
	if !ok || d.completed[row.BlockID] {
		return nil
	}
	if pdf {
		return d.pdfLine(parsedLine, source, row.BlockIDs)
	}
	sentences, err := parseTranslationSource(parsedLine, source, !d.strictSource)
	if err != nil {
		d.invalid[row.BlockID] = err.Error()
		return nil
	}
	t := TranslationBlock{BlockID: row.BlockID, SourceHash: source.SourceHash, Status: "complete", Sentences: sentences}
	if err = d.emit(t); err != nil {
		return err
	}
	d.completed[row.BlockID] = true
	delete(d.invalid, row.BlockID)
	return nil
}

// translationAttempt is one provider request for a batch and what it returned.
type translationAttempt struct {
	paragraphs int
	decoder    *translationJSONL

	err error
}

// Diagnostic files kept per document; older ones are removed.
const translationFailureLogs = 10

// Extra attempts after a network interruption, on top of the first request.
const translationNetworkRetries = 2

// translationRetryDelay waits about 2s, then 4s, each scaled by a random factor
// in [0.5, 1.5) so concurrent batches spread out. Tests replace it.
var translationRetryDelay = func(retry int) time.Duration {
	base := time.Second << retry
	return base/2 + time.Duration(rand.Int64N(int64(base)))
}

func (s *Server) translationAttempt(ctx context.Context, doc Document, m translationInput, batch translationBatch, service *GenerationService, progress func()) (*translationAttempt, error) {
	a := &translationAttempt{paragraphs: len(batch.Paragraphs)}
	previous, err := s.translationPrevious(doc.ID)
	if err != nil {
		return nil, err
	}
	var replacements []*TranslationBlock
	defer func() { s.withdrawTranslationPreviews(doc.ID, replacements) }()
	awaitCompletion := false
	a.decoder = newTranslationJSONL(batch, func(t TranslationBlock) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if a.decoder.ordered != nil || awaitCompletion || previous[t.BlockID+":"+t.SourceHash] {
			replacements = append(replacements, &t)
			s.previewTranslation(doc.ID, &t)
			if len(replacements) == 1 {
				s.diagnosticEvent(slog.LevelInfo, "translation.preview_started", "requestId", requestID(ctx), "documentId", doc.ID, "phase", "text")
			}
			return nil
		}
		if err := s.saveTranslation(doc.ID, t, m); err != nil {
			return err
		}
		progress()
		return nil
	})
	a.decoder.strictSource = doc.Type == "epub"
	_, a.decoder.pdf = m.(layoutManifest)
	var capture *translationCapture
	if s.translationDebugEnabled() {
		capture = &translationCapture{}
		defer s.saveTranslationDebug(ctx, doc.ID, batch, a, capture)
	}
	service.usageSink = s.processingUsageSink(doc.ID, "translating", batch.Paragraphs[0].BlockID+"…"+batch.Paragraphs[len(batch.Paragraphs)-1].BlockID)
	_, a.err = service.Generate(ctx, AIInput{Prompt: translationPrompt(doc, m, batch, service.translationInstructions), SystemPrompt: translationSystemPrompt}, false, func(event ProviderEvent) error {
		if event.Text == "" {
			return nil
		}
		if capture != nil {
			capture.append(event.Text)
		}
		awaitCompletion = event.awaitCompletion
		return a.decoder.feed(event.Text)
	})
	if errorKind(a.err) == ErrorSave {
		return nil, a.err
	}
	// A successful EOF may terminate the final JSONL record without a newline.
	// Cancellation/truncation never promotes an unfinished line to a saved record.
	if a.err == nil && a.decoder.multiline.Len() != 0 {
		a.decoder.buffer = a.decoder.multiline.String() + a.decoder.buffer
		a.decoder.multiline.Reset()
	}
	if a.err == nil && strings.TrimSpace(a.decoder.buffer) != "" {
		a.err = a.decoder.line(a.decoder.buffer)
	}
	// A refusal can arrive after apparently valid rows on other protocols too.
	// Mark those rows failed rather than treating a blocked batch as complete.
	if kind := errorKind(a.err); kind == ErrorContent || kind == ErrorRefusal {
		clear(a.decoder.completed)
	}
	if a.decoder.ordered != nil {
		if a.err != nil || ctx.Err() != nil {
			clear(a.decoder.completed)
			return a, nil
		}
		ready := replacements
		if len(a.decoder.completed) != len(batch.Paragraphs) {
			ready = a.decoder.completePDFGroups(replacements)
			for _, p := range batch.Paragraphs {
				if !a.decoder.completed[p.BlockID] {
					s.diagnosticEvent(slog.LevelWarn, "translation.paragraph_rejected", "documentId", doc.ID, "requestId", requestID(ctx), "phase", "text", "paragraphs", len(batch.Paragraphs)-len(ready), "blockId", p.BlockID, "reasonCode", "incomplete_paragraph")
					break
				}
			}
		}
		if len(ready) == 0 {
			return a, nil
		}
		if err := s.savePDFParagraphs(ctx, doc.ID, m, ready, batch.attemptID); err != nil {
			return nil, err
		}
		progress()
		return a, nil
	}
	// Both Responses rows and replacements wait for provider completion.
	// Failed/cancelled streams must not replace it even with complete JSONL rows.
	for _, item := range replacements {
		delete(a.decoder.completed, item.BlockID)
	}
	if a.err == nil && ctx.Err() == nil {
		for _, item := range replacements {
			if err := ctx.Err(); err != nil {
				a.err = err
				break
			}
			if err := s.saveTranslation(doc.ID, *item, m); err != nil {
				return nil, err
			}
			a.decoder.completed[item.BlockID] = true
			progress()
		}
	}
	return a, nil
}

// reason explains why a paragraph of this attempt has no saved translation.
func (a *translationAttempt) reason(blockID string) string {
	if a.err != nil {
		return translationFailure(a.err)
	}
	if message := a.decoder.invalid[blockID]; message != "" {
		return message
	}
	reason := fmt.Sprintf("请求 %d 个原文块，%d 个通过校验", a.paragraphs, len(a.decoder.completed))
	for _, p := range a.decoder.ordered {
		if message := a.decoder.invalid[p.BlockID]; message != "" {
			reason += "，同批校验失败（" + message + "）"
			break
		}
	}
	if a.decoder.malformed > 0 {
		reason += fmt.Sprintf("，另有 %d 行无法解析（%s）", a.decoder.malformed, a.decoder.firstMalformed)
	}
	return reason
}

func (s *Server) translateBatch(ctx context.Context, doc Document, m translationInput, batch translationBatch, service *GenerationService, progress func()) error {
	if requestID(ctx) == "" {
		ctx = context.WithValue(ctx, diagnosticRequestKey{}, id())
	}
	service.timeout = translationBatchTimeout
	first, err := s.translationAttempt(ctx, doc, m, batch, service, progress)
	if err != nil {
		return err
	}
	attempts := []*translationAttempt{first}
	unfinished := func() []translationParagraph {
		out := []translationParagraph{}
		for _, paragraph := range batch.Paragraphs {
			if !slices.ContainsFunc(attempts, func(a *translationAttempt) bool { return a.decoder.completed[paragraph.BlockID] }) {
				out = append(out, paragraph)
			}
		}
		return out
	}
	// A dropped connection or cut stream usually succeeds on a fresh request.
	// Retry the paragraphs still missing a few times with jittered backoff so
	// batches that failed together at the start of a burst do not retry in step.
	prefix := ""
	for retries := 1; retries <= translationNetworkRetries && errorKind(attempts[len(attempts)-1].err) == ErrorNetwork && ctx.Err() == nil; retries++ {
		missing := unfinished()
		if len(missing) == 0 {
			break
		}
		s.diagnosticEvent(slog.LevelWarn, "translation.batch_retry", "requestId", requestID(ctx), "documentId", doc.ID, "phase", "text", "reasonCode", "network", "attempt", retries+1, "paragraphs", len(missing))
		select {
		case <-ctx.Done():
		case <-time.After(translationRetryDelay(retries)):
		}
		if ctx.Err() != nil {
			break
		}
		retry, err := s.translationAttempt(ctx, doc, m, translationBatch{Before: batch.Before, Paragraphs: missing, After: batch.After, attemptID: batch.attemptID}, service, progress)
		if err != nil {
			return err
		}
		attempts = append(attempts, retry)
		prefix = fmt.Sprintf("自动重试 %d 次后仍失败：", retries)
	}
	// A rejected login, model permission or quota fails every batch the same
	// way; keep the paragraphs pending and let the job wait for the user.
	if last := attempts[len(attempts)-1]; agentBlocked(last.err) && ctx.Err() == nil {
		s.processingMu.Lock()
		defer s.processingMu.Unlock()
		for _, paragraph := range unfinished() {
			if err := s.saveTranslation(doc.ID, TranslationBlock{BlockID: paragraph.BlockID, SourceHash: paragraph.SourceHash, Status: "pending", Sentences: []TranslationSentence{}}, m); err != nil {
				return err
			}
		}
		return agentBlockedError{last.err}
	}
	// A provider that ended normally but skipped or broke rows is asked once
	// more for just those paragraphs using the normal translation protocol so
	// cross-column and cross-page continuations can still merge naturally.
	if missing := unfinished(); attempts[len(attempts)-1].err == nil && len(missing) > 0 && ctx.Err() == nil {
		retry, err := s.translationAttempt(ctx, doc, m, translationBatch{Before: batch.Before, Paragraphs: missing, After: batch.After, attemptID: batch.attemptID}, service, progress)
		if err != nil {
			return err
		}
		attempts = append(attempts, retry)
		prefix = "补译后仍未完成："
	}
	missing := unfinished()
	if len(missing) == 0 {
		return ctx.Err()
	}
	// Admission reads the same rows under processingMu. A retry cannot see a
	// failed owner while its remaining members still belong to the old attempt.
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	lastAttemptFor := func(blockID string) *translationAttempt {
		for i := len(attempts) - 1; i >= 0; i-- {
			if _, ok := attempts[i].decoder.expected[blockID]; ok {
				return attempts[i]
			}
		}
		return attempts[len(attempts)-1]
	}
	failed := []TranslationBlock{}
	for _, paragraph := range missing {
		last := lastAttemptFor(paragraph.BlockID)
		t := TranslationBlock{BlockID: paragraph.BlockID, SourceHash: paragraph.SourceHash, Status: "failed", Sentences: []TranslationSentence{}, Error: last.reason(paragraph.BlockID)}
		t.Error = prefix + t.Error
		if ctx.Err() != nil {
			t.Status = "pending"
			t.Error = ""
		}
		if err := s.saveTranslation(doc.ID, t, m); err != nil {
			return err
		}
		if t.Status == "failed" {
			failed = append(failed, t)
			kind := ErrorKind("")
			reason := "missing_output"
			if last.err != nil {
				reason = "provider_error"
				kind = errorKind(last.err)
			} else if check, ok := last.decoder.checks[t.BlockID]; ok {
				reason = check.Code
			} else if message := last.decoder.invalid[t.BlockID]; message != "" {
				reason = "invalid_output"
				if strings.Contains(message, "原文句子未完整对应") {
					reason = "source_mismatch"
				}
			}
			s.diagnosticEvent(slog.LevelError, "translation.item_failed", "requestId", requestID(ctx), "attempt", len(attempts), "errorCode", kind, "documentId", doc.ID, "blockId", t.BlockID, "phase", "text", "reasonCode", reason)
		}
	}
	if len(failed) > 0 {
		s.recordTranslationFailure(doc.ID, batch, attempts, failed)
	}
	return ctx.Err()
}

// Keep local failure reasons and per-attempt counts, never the model output.
func (s *Server) recordTranslationFailure(documentID string, batch translationBatch, attempts []*translationAttempt, failed []TranslationBlock) {
	span := batch.Paragraphs[0].BlockID + "…" + batch.Paragraphs[len(batch.Paragraphs)-1].BlockID
	log.Printf("translation %s %s: %d/%d paragraphs failed after %d attempt(s): %s", documentID, span, len(failed), len(batch.Paragraphs), len(attempts), failed[0].Error)
	var b strings.Builder
	fmt.Fprintf(&b, "time: %s\nbatch: %s (%d paragraphs)\n", time.Now().UTC().Format(time.RFC3339), span, len(batch.Paragraphs))
	for _, t := range failed {
		fmt.Fprintf(&b, "failed %s: %s\n", t.BlockID, t.Error)
	}
	for i, a := range attempts {
		fmt.Fprintf(&b, "\n=== attempt %d: %d paragraphs requested, %d saved, %d output lines, %d unparsable\n", i+1, a.paragraphs, len(a.decoder.completed), a.decoder.lines, a.decoder.malformed)
		if a.err != nil {
			fmt.Fprintf(&b, "provider error: %s\n", errorKind(a.err))
		}
	}
	dir := filepath.Join(s.Store.Root, "cache", documentID, "translation-failures")
	name := time.Now().UTC().Format("20060102T150405.000000000Z") + "-" + translationFileID.ReplaceAllString(batch.Paragraphs[0].BlockID, "_") + ".txt"
	if err := os.MkdirAll(dir, 0o700); err != nil {
		log.Printf("cannot record translation failure: %v", err)
		return
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(b.String()), 0o600); err != nil {
		log.Printf("cannot record translation failure: %v", err)
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	// Names start with a UTC timestamp, so directory order is oldest first.
	for i := 0; i < len(entries)-translationFailureLogs; i++ {
		_ = os.Remove(filepath.Join(dir, entries[i].Name()))
	}
}

var translationFileID = regexp.MustCompile(`[^A-Za-z0-9_-]`)

func (s *Server) settleTranslations(ctx context.Context, p *Processing, m translationInput) error {
	options, err := s.retranslationOptions(p)
	if err != nil {
		return err
	}
	doc, err := s.Store.Document(p.DocumentID)
	if err != nil {
		return err
	}
	s.processingMu.Lock()
	items, err := s.textTranslations(p.DocumentID, m)
	if err == nil {
		for i := range items {
			if items[i].Status == "running" {
				items[i].Status = "pending"
				if err = s.saveTranslation(p.DocumentID, items[i]); err != nil {
					break
				}
			}
		}
	}
	s.processingMu.Unlock()
	if err != nil {
		return err
	}
	for {
		if err = ctx.Err(); err != nil {
			return err
		}
		items, err = s.textTranslations(p.DocumentID, m)
		if err != nil {
			return err
		}
		if err = s.refreshTranslationCounts(p, m); err != nil {
			return err
		}
		if len(items) > 0 {
			p.Phase = "translating"
			p.Detail = fmt.Sprintf("正在翻译正文 · %d / %d 段", p.TranslationsDone, p.TranslationsTotal)
			if err = s.Store.saveProcessing(*p); err != nil {
				return err
			}
		}
		target := translationBatchCharacters
		if _, pdf := m.(layoutManifest); pdf {
			target = pdfBatchCharacters
			rows, err := s.Store.DB.Query(`SELECT block_id, json_extract(body,'$.group') FROM translation_previous WHERE document_id=? AND json_type(body,'$.group')='object'`, p.DocumentID)
			if err != nil {
				return err
			}
			groups := map[string]*pdfParagraphGroup{}
			for rows.Next() {
				var block, body string
				var g pdfParagraphGroup
				if err = rows.Scan(&block, &body); err == nil {
					err = json.Unmarshal([]byte(body), &g)
				}
				if err != nil {
					rows.Close()
					return err
				}
				groups[block] = &g
			}
			rows.Close()
			if err = rows.Err(); err != nil {
				return err
			}
			for i := range items {
				if g := groups[items[i].BlockID]; g != nil {
					items[i].Group = g
				}
			}
		}
		batches := translationBatches(m, items, target)
		if len(batches) == 0 {
			return nil
		}
		config, waiting, err := s.translationAgentConfig(p, options)
		if err != nil || waiting {
			return err
		}
		var progressMu sync.Mutex
		progress := func() {
			progressMu.Lock()
			defer progressMu.Unlock()
			if err := s.refreshTranslationCounts(p, m); err != nil {
				log.Printf("cannot read translation progress: %v", err)
				return
			}
			p.Detail = fmt.Sprintf("正在翻译正文 · %d / %d 段", p.TranslationsDone, p.TranslationsTotal)
			if err := s.Store.saveProcessing(*p); err != nil {
				log.Printf("cannot save translation progress: %v", err)
			}
		}
		jobs := make(chan translationBatch)
		concurrency := s.textConcurrency()
		failures := make(chan error, concurrency)
		work, cancel := context.WithCancel(ctx)
		var workers sync.WaitGroup
		for i := 0; i < min(concurrency, len(batches)); i++ {
			workers.Add(1)
			go func() {
				defer workers.Done()
				service := s.taskGenerationService(config, taskTranslation)
				for batch := range jobs {
					if work.Err() != nil {
						return
					}
					s.processingMu.Lock()
					var startErr error
					if batch.multiBlockPDF() {
						batch.attemptID = id()
					}
					for _, paragraph := range batch.Paragraphs {
						startErr = s.saveTranslation(doc.ID, TranslationBlock{BlockID: paragraph.BlockID, SourceHash: paragraph.SourceHash, Status: "running", Sentences: []TranslationSentence{}, AttemptID: batch.attemptID})
						if startErr != nil {
							break
						}
					}
					s.processingMu.Unlock()
					if startErr == nil {
						startErr = s.translateBatch(work, doc, m, batch, service, progress)
					}
					if startErr != nil {
						failures <- startErr
						cancel()
						return
					}
				}
			}()
		}
	send:
		for _, batch := range batches {
			select {
			case jobs <- batch:
			case <-work.Done():
				break send
			}
		}
		close(jobs)
		workers.Wait()
		cancel()
		close(failures)
		for failure := range failures {
			if failure != nil {
				return failure
			}
		}
	}
}

// Text batches never reset or count the image conversions: rows are matched by
// block and source hash, so a table's conversion cannot stand in for its caption.
func (s *Server) textTranslations(documentID string, m translationInput) ([]TranslationBlock, error) {
	items, err := s.translations(documentID, m)
	out := []TranslationBlock{}
	for _, t := range items {
		if t.Conversion == "" {
			out = append(out, t)
		}
	}
	return out, err
}

func (s *Server) refreshTranslationCounts(p *Processing, m translationInput) error {
	items, err := s.translations(p.DocumentID, m)
	if err != nil {
		return err
	}
	p.TranslationsDone, p.TranslationsTotal = translationCounts(items)
	return nil
}

// Idle paragraphs were never requested and do not count toward progress;
// image conversions have their own counters.
func translationCounts(items []TranslationBlock) (done, total int) {
	for _, item := range items {
		if item.Conversion != "" || item.Status == "idle" {
			continue
		}
		total++
		if item.Status == "complete" {
			done++
		}
	}
	return done, total
}

func translationAgentReady(c AIConfig) bool {
	return validAgent(c.Primary) && (primaryCapable(c, taskTranslation) || capable(c, "text-api", false))
}

// translationAgentConfig returns the config translation work should use. When
// no agent can serve it (signed out, untested connection), the stage is saved
// as waiting.
func (s *Server) translationAgentConfig(p *Processing, options *translationRunOptions) (AIConfig, bool, error) {
	return s.agentConfigOrWait(p, options, translationAgentReady, "text_capability", "请选择主 Agent 并完成文字能力测试，随后继续翻译")
}

// Formula images need a vision-capable primary or image-api, exactly as the
// generation service routes them.
func (s *Server) formulaAgentReady(c AIConfig) bool {
	return s.generationService(c).ValidateInput(AIInput{Image: []byte{0}}, false) == nil
}

// The final check runs under configMu so a concurrent connection change still
// wakes the saved waiting stage.
func (s *Server) agentConfigOrWait(p *Processing, options *translationRunOptions, ready func(AIConfig) bool, reason, detail string) (AIConfig, bool, error) {
	config := options.apply(s.aiConfig())
	if ready(config) {
		return config, false, nil
	}
	s.configMu.Lock()
	defer s.configMu.Unlock()
	config = options.apply(s.readAIConfig())
	if ready(config) {
		return config, false, nil
	}
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p.Status = "waiting"
	p.Detail = detail
	p.WaitReason = ""
	s.diagnosticEvent(slog.LevelWarn, "translation.agent_waiting", "documentId", p.DocumentID, "reasonCode", reason)
	return config, true, s.Store.saveProcessing(*p)
}

// agentBlockedError marks a provider rejection only the user can resolve:
// an expired login, a model the account may not use, or exhausted quota.
type agentBlockedError struct{ err error }

func (e agentBlockedError) Error() string { return e.err.Error() }
func (e agentBlockedError) Unwrap() error { return e.err }

func agentBlocked(err error) bool {
	switch errorKind(err) {
	case ErrorAuthentication, ErrorPermission, ErrorBilling:
		return true
	}
	return false
}

// waitForBlockedAgent saves the job as waiting on a provider rejection so the
// next connection change, test or membership refresh resumes it. If a wake
// already ran since wakes was read, the user acted meanwhile: the job stays
// runnable and its pending items are retried instead.
func (s *Server) waitForBlockedAgent(p *Processing, blocked agentBlockedError, wakes uint64) error {
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	if s.processingWakes.Load() != wakes {
		return nil
	}
	p.Status = "waiting"
	p.Detail = "翻译已暂停：" + translationFailure(blocked)
	p.WaitReason = string(errorKind(blocked))
	s.diagnosticEvent(slog.LevelWarn, "translation.agent_blocked", "documentId", p.DocumentID, "errorCode", p.WaitReason)
	return s.Store.saveProcessing(*p)
}

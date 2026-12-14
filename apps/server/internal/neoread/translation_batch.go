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

const translationBatchTimeout = time.Hour

type translationParagraph struct {
	BlockID string `json:"blockId"`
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
	// members lists the original blocks of a virtually joined paragraph
	// (issue #400); empty for an ordinary one-block paragraph.
	members []translationParagraphMember
}

func (p translationParagraph) MarshalJSON() ([]byte, error) {
	source := p.Source
	if p.Prompt != "" {
		source = p.Prompt
	}
	return json.Marshal(struct {
		BlockID string `json:"blockId"`
		Source  string `json:"source"`
	}{p.BlockID, source})
}

type translationBatch struct {
	Before     []translationParagraph `json:"contextBefore"`
	Paragraphs []translationParagraph `json:"paragraphs"`
	After      []translationParagraph `json:"contextAfter"`
}

// Count Unicode characters and include the entire paragraph crossing the target.
// Batch boundaries are stable across retries; only their pending members change.
func translationBatches(m translationInput, items []TranslationBlock, target int) []translationBatch {
	paragraphs := m.translationParagraphs()
	pending := map[string]bool{}
	for _, t := range items {
		if t.Conversion == "" {
			pending[t.BlockID+":"+t.SourceHash] = t.Status == "pending" || t.Status == "running"
		}
	}
	batches := []translationBatch{}
	for start := 0; start < len(paragraphs); {
		end, characters := start, 0
		for end < len(paragraphs) && (characters < target || end == start) {
			characters += utf8.RuneCountInString(paragraphs[end].Source)
			end++
		}
		batch := translationBatch{Before: paragraphs[max(0, start-2):start], After: paragraphs[end:min(len(paragraphs), end+2)], Paragraphs: []translationParagraph{}}
		for _, paragraph := range paragraphs[start:end] {
			// A joined paragraph is pending while any member row is.
			for _, unit := range paragraph.units() {
				if pending[unit.BlockID+":"+unit.SourceHash] {
					batch.Paragraphs = append(batch.Paragraphs, paragraph)
					break
				}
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
	strictSource bool
	buffer       string
	// lines counts non-empty output lines; malformed ones no paragraph could claim.
	lines          int
	malformed      int
	firstMalformed string
	expected       map[string]translationParagraph
	completed      map[string]bool
	invalid        map[string]string
	emit           func(TranslationBlock) error
}

var translationRowID = regexp.MustCompile(`"blockId"\s*:\s*"([^"\\]+)"`)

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
	for _, p := range batch.Paragraphs {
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
		BlockID string `json:"blockId"`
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
	source, ok := d.expected[row.BlockID]
	if !ok || d.completed[row.BlockID] {
		return nil
	} // Never write context, unknown IDs or duplicate output.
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
	// replacements holds rows held back until the provider confirms
	// completion, each tagged with the paragraph it belongs to: a joined
	// paragraph contributes one row per member block.
	type replacementRow struct {
		paragraphID string
		item        TranslationBlock
	}
	var replacements []replacementRow
	replacementParagraphs := map[string]bool{}
	paragraphsByID := map[string]translationParagraph{}
	for _, paragraph := range batch.Paragraphs {
		paragraphsByID[paragraph.BlockID] = paragraph
	}
	var previews []*TranslationBlock
	defer func() { s.withdrawTranslationPreviews(doc.ID, previews) }()
	awaitCompletion := false
	deferRow := func(id string, item TranslationBlock) {
		replacements = append(replacements, replacementRow{id, item})
		replacementParagraphs[id] = true
		previews = append(previews, &item)
		s.previewTranslation(doc.ID, &item)
		if len(previews) == 1 {
			s.diagnosticEvent(slog.LevelInfo, "translation.preview_started", "requestId", requestID(ctx), "documentId", doc.ID, "phase", "text")
		}
	}
	a.decoder = newTranslationJSONL(batch, func(t TranslationBlock) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		paragraph := paragraphsByID[t.BlockID]
		if !paragraph.joined() {
			if awaitCompletion || previous[t.BlockID+":"+t.SourceHash] {
				deferRow(t.BlockID, t)
				return nil
			}
			if err := s.saveTranslation(doc.ID, t, m); err != nil {
				return err
			}
			progress()
			return nil
		}
		// A joined paragraph is saved as one row per member block, each
		// under the member's own source hash. When any member replaces a
		// previous translation, every member waits for the provider to
		// confirm completion, like a single replaced row does.
		parts := splitJoinedSentences(paragraph, t.Sentences)
		deferred := awaitCompletion
		for _, unit := range paragraph.units() {
			if previous[unit.BlockID+":"+unit.SourceHash] {
				deferred = true
			}
		}
		for _, unit := range paragraph.units() {
			sentences := parts[unit.BlockID]
			if sentences == nil {
				sentences = []TranslationSentence{}
			}
			item := TranslationBlock{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Status: "complete", Sentences: sentences}
			if deferred {
				deferRow(t.BlockID, item)
				continue
			}
			if err := s.saveTranslation(doc.ID, item, m); err != nil {
				return err
			}
			progress()
		}
		return nil
	})
	a.decoder.strictSource = doc.Type == "epub"
	service.usageSink = s.processingUsageSink(doc.ID, "translating", batch.Paragraphs[0].BlockID+"…"+batch.Paragraphs[len(batch.Paragraphs)-1].BlockID)
	_, a.err = service.Generate(ctx, AIInput{Prompt: translationPrompt(doc, m, batch, service.translationInstructions), SystemPrompt: translationSystemPrompt}, false, func(event ProviderEvent) error {
		if event.Text == "" {
			return nil
		}
		awaitCompletion = event.awaitCompletion
		return a.decoder.feed(event.Text)
	})
	if errorKind(a.err) == ErrorSave {
		return nil, a.err
	}
	// A successful EOF may terminate the final JSONL record without a newline.
	// Cancellation/truncation never promotes an unfinished line to a saved record.
	if a.err == nil && strings.TrimSpace(a.decoder.buffer) != "" {
		a.err = a.decoder.line(a.decoder.buffer)
	}
	// A refusal can arrive after apparently valid rows on other protocols too.
	// Mark those rows failed rather than treating a blocked batch as complete.
	if kind := errorKind(a.err); kind == ErrorContent || kind == ErrorRefusal {
		clear(a.decoder.completed)
	}
	// Both Responses rows and replacements wait for provider completion.
	// Failed/cancelled streams must not replace it even with complete JSONL rows.
	for id := range replacementParagraphs {
		delete(a.decoder.completed, id)
	}
	if a.err == nil && ctx.Err() == nil {
		// Save each replaced paragraph's rows together and mark the
		// paragraph complete only once all of them are stored, so a
		// cancelled confirmation never leaves a joined paragraph half
		// marked. A single-block paragraph is a group of one.
		groups := map[string][]TranslationBlock{}
		order := []string{}
		for _, row := range replacements {
			if _, ok := groups[row.paragraphID]; !ok {
				order = append(order, row.paragraphID)
			}
			groups[row.paragraphID] = append(groups[row.paragraphID], row.item)
		}
		for _, paragraphID := range order {
			if err := ctx.Err(); err != nil {
				a.err = err
				break
			}
			for _, item := range groups[paragraphID] {
				if err := s.saveTranslation(doc.ID, item, m); err != nil {
					return nil, err
				}
				progress()
			}
			a.decoder.completed[paragraphID] = true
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
	reason := fmt.Sprintf("模型只返回了 %d/%d 段", len(a.decoder.completed), a.paragraphs)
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
		retry, err := s.translationAttempt(ctx, doc, m, translationBatch{Before: batch.Before, Paragraphs: missing, After: batch.After}, service, progress)
		if err != nil {
			return err
		}
		attempts = append(attempts, retry)
		prefix = fmt.Sprintf("自动重试 %d 次后仍失败：", retries)
	}
	// A rejected login, model permission or quota fails every batch the same
	// way; keep the paragraphs pending and let the job wait for the user.
	if last := attempts[len(attempts)-1]; agentBlocked(last.err) && ctx.Err() == nil {
		for _, paragraph := range unfinished() {
			// A joined paragraph waits as one pending row per member block.
			for _, unit := range paragraph.units() {
				if err := s.saveTranslation(doc.ID, TranslationBlock{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Status: "pending", Sentences: []TranslationSentence{}}, m); err != nil {
					return err
				}
			}
		}
		return agentBlockedError{last.err}
	}
	// A provider that ended normally but skipped or broke rows is asked once
	// more for just those paragraphs. Other provider errors are left to the user.
	if missing := unfinished(); attempts[len(attempts)-1].err == nil && len(missing) > 0 && ctx.Err() == nil {
		retry, err := s.translationAttempt(ctx, doc, m, translationBatch{Before: batch.Before, Paragraphs: missing, After: batch.After}, service, progress)
		if err != nil {
			return err
		}
		attempts = append(attempts, retry)
		prefix = "补译后仍未完成："
	}
	last := attempts[len(attempts)-1]
	failed := []TranslationBlock{}
	for _, paragraph := range unfinished() {
		// A joined paragraph fails as one row per member block.
		for _, unit := range paragraph.units() {
			t := TranslationBlock{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Status: "failed", Sentences: []TranslationSentence{}, Error: last.reason(paragraph.BlockID)}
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
				} else if message := last.decoder.invalid[paragraph.BlockID]; message != "" {
					reason = "invalid_output"
					if strings.Contains(message, "原文句子未完整对应") {
						reason = "source_mismatch"
					}
				}
				s.diagnosticEvent(slog.LevelError, "translation.item_failed", "requestId", requestID(ctx), "attempt", len(attempts), "errorCode", kind, "documentId", doc.ID, "blockId", t.BlockID, "phase", "text", "reasonCode", reason)
			}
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
		batches := translationBatches(m, items, translationBatchCharacters)
		if len(batches) == 0 {
			return nil
		}
		if err = s.snapshotBatchTranslations(p.DocumentID, batches); err != nil {
			return err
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
					for _, paragraph := range batch.Paragraphs {
						for _, unit := range paragraph.units() {
							startErr = s.saveTranslation(doc.ID, TranslationBlock{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Status: "running", Sentences: []TranslationSentence{}})
							if startErr != nil {
								break
							}
						}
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

// snapshotBatchTranslations preserves the last successful translation of
// every row the coming batches are about to reset to running. A virtually
// joined paragraph re-enters a batch while any member is pending, so a
// completed member would otherwise lose its translation at the reset,
// with no snapshot for the replacement protection or for a failed or
// cancelled run to fall back to (#400). Rows that are not complete have
// nothing to preserve, so the insert simply finds nothing for them.
func (s *Server) snapshotBatchTranslations(documentID string, batches []translationBatch) error {
	seen := map[string]bool{}
	for _, batch := range batches {
		for _, paragraph := range batch.Paragraphs {
			for _, unit := range paragraph.units() {
				key := unit.BlockID + ":" + unit.SourceHash
				if seen[key] {
					continue
				}
				seen[key] = true
				if _, err := s.Store.DB.Exec(`INSERT INTO translation_previous(document_id,block_id,source_hash,body)
SELECT document_id,block_id,source_hash,body FROM translations
WHERE document_id=? AND block_id=? AND source_hash=? AND status='complete'
ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET body=excluded.body`, documentID, unit.BlockID, unit.SourceHash); err != nil {
					return err
				}
			}
		}
	}
	return nil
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

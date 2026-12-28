package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Each session and provider has one continuation. Legacy clients without a
// session still use the document's own continuation.
type documentConversation struct {
	PiEntries       json.RawMessage         `json:"piEntries,omitempty"`
	SeenSources     map[string]bool         `json:"seenSources,omitempty"`
	ID              string                  `json:"id"`
	ConnectionKey   string                  `json:"connectionKey"`
	LastMessageID   string                  `json:"lastMessageId"`
	Revision        string                  `json:"corpusRevision"`
	PassageCount    int                     `json:"passageCount"`
	SourceOffset    int                     `json:"sourceOffset"`
	ReadBlocks      []string                `json:"readBlocks,omitempty"`
	SearchedBlocks  []string                `json:"searchedBlocks,omitempty"`
	ReadPages       []documentPageImage     `json:"readPages,omitempty"`
	OverviewVersion string                  `json:"overviewVersion,omitempty"`
	Messages        []toolCompletionMessage `json:"messages,omitempty"`
	Compactions     int                     `json:"compactions"`
}

// Only the database representation includes Gemini's opaque continuation parts.
type storedDocumentConversation struct {
	documentConversation
	GeminiParts map[int][]json.RawMessage `json:"geminiParts,omitempty"`
}

func (s *Store) documentConversation(ctx context.Context, documentID, provider, key string) (documentConversation, error) {
	return readConversation(s.DB.QueryRowContext(ctx, "SELECT body FROM document_conversations WHERE document_id=? AND provider=?", documentID, provider), key)
}

func (s *Store) conversation(ctx context.Context, documentID, sessionID, provider, key string) (documentConversation, error) {
	if sessionID == "" {
		return s.documentConversation(ctx, documentID, provider, key)
	}
	return readConversation(s.DB.QueryRowContext(ctx, "SELECT body FROM chat_session_conversations WHERE session_id=? AND provider=?", sessionID, provider), key)
}

func readConversation(row *sql.Row, key string) (documentConversation, error) {
	var c documentConversation
	var raw string
	err := row.Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return c, err
	}
	if err == nil {
		var stored storedDocumentConversation
		if err = json.Unmarshal([]byte(raw), &stored); err != nil {
			return c, err
		}
		c = stored.documentConversation
		if len(stored.GeminiParts) > 0 {
			for i := range c.Messages {
				c.Messages[i].GeminiParts = stored.GeminiParts[i]
			}
		}
	}
	if c.ID == "" || c.ConnectionKey != key {
		c = documentConversation{ID: id(), ConnectionKey: key}
	}
	return c, nil
}
type conversationWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func saveConversation(ctx context.Context, db conversationWriter, documentID, sessionID, provider string, c documentConversation) error {
	if sessionID == "" {
		return saveDocumentConversation(ctx, db, documentID, provider, c)
	}
	raw, err := encodeConversation(c)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, "INSERT INTO chat_session_conversations(session_id,provider,body) VALUES(?,?,?) ON CONFLICT(session_id,provider) DO UPDATE SET body=excluded.body", sessionID, provider, string(raw))
	return err
}

func saveDocumentConversation(ctx context.Context, db conversationWriter, documentID, provider string, c documentConversation) error {
	raw, err := encodeConversation(c)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, "INSERT INTO document_conversations(document_id,provider,body) VALUES(?,?,?) ON CONFLICT(document_id,provider) DO UPDATE SET body=excluded.body", documentID, provider, string(raw))
	return err
}

func encodeConversation(c documentConversation) ([]byte, error) {
	stored := storedDocumentConversation{documentConversation: c}
	for i, message := range c.Messages {
		if len(message.GeminiParts) > 0 {
			if stored.GeminiParts == nil {
				stored.GeminiParts = make(map[int][]json.RawMessage)
			}
			stored.GeminiParts[i] = message.GeminiParts
		}
	}
	return json.Marshal(stored)
}
func (a *documentAgent) beginConversation(ctx context.Context, in AIInput, key string) ([]toolCompletionMessage, error) {
	c, err := a.server.Store.conversation(ctx, a.corpus.DocumentID, a.sessionID, a.provider, key)
	if err != nil {
		return nil, err
	}
	// Locate the continuation in the unfiltered transcript. Never restore a
	// different focus's native entries or evidence, even for identical corpora.
	history := in.Chat.History
	start := 0
	if c.LastMessageID != "" {
		for i := range history {
			if history[i].ID == c.LastMessageID {
				start = i + 1
				break
			}
		}
		if start == 0 {
			if in.Chat.Ephemeral {
				// Concurrent main turns may have advanced LastMessageID past a pinned side-chat fork point.
				c = documentConversation{ID: id(), ConnectionKey: key}
			} else {
				return nil, generationError(ErrorProtocol, "会话记录与本地聊天不一致，未丢弃历史")
			}
		} else if last := history[start-1]; last.DocumentID != a.corpus.DocumentID || last.focusDeleted {
			c = documentConversation{ID: id(), ConnectionKey: key}
			start = 0
		}
	}
	a.committedConversation = c
	c.SeenSources = map[string]bool{}
	for key, value := range a.committedConversation.SeenSources {
		c.SeenSources[key] = value
	}
	a.conversation = &c
	a.documentChanged = c.Revision != "" && c.Revision != a.corpus.Revision
	if c.Revision != "" && c.Revision != a.corpus.Revision {
		c.SourceOffset += c.PassageCount
		c.ReadBlocks = nil
		c.SearchedBlocks = nil
		c.ReadPages = nil
		c.SeenSources = map[string]bool{}
	}
	c.Revision = a.corpus.Revision
	c.PassageCount = len(a.corpus.Passages) + a.corpus.Coverage.TotalUnits
	for _, image := range c.ReadPages {
		a.Evidence = append(a.Evidence, pageEvidence(image))
	}
	seen := map[string]bool{}
	for _, block := range c.ReadBlocks {
		seen[block] = true
	}
	for i, p := range a.corpus.Passages {
		if seen[p.ID] {
			a.Evidence = append(a.Evidence, a.passageEvidence(i))
		}
	}
	searched := map[string]bool{}
	for _, block := range c.SearchedBlocks {
		searched[block] = true
	}
	a.Searched = map[string]documentEvidence{}
	for i, p := range a.corpus.Passages {
		if searched[p.ID] {
			ev := a.passageEvidence(i)
			ev.SourceID = ""
			a.Searched[p.ID] = ev
		}
	}
	a.turnRead = map[string]bool{}
	a.continuous = true
	a.reservedTokens = estimateDocumentTokens(in.Chat.Question+in.Chat.CurrentText) + estimateDocumentTokens(jsonText(a.overviewContext())) + 2048
	a.sourceTokens = max(0, documentSourceBudget(a.contextTokens)-a.reservedTokens)
	// Reconcile mirror messages not yet present in this provider's conversation,
	// including intervening exchanges with another provider. No fixed tail cut.
	missing := conversationHistory(in.Chat.replayHistory(history[start:]), in.Chat.appliedInstructions)
	a.restoreHistoricalEvidence(history)
	a.emitEphemeralInitialSources()
	return missing, nil
}

func (a *documentAgent) emitEphemeralInitialSources() {
	if a.chat == nil || a.chat.sourceEvent == nil || a.libraryTarget != nil {
		return
	}
	seen := make(map[string]bool)
	initial := make([]documentEvidence, 0, len(a.Evidence)+len(a.Searched)+len(a.historicalEvidence))
	add := func(ev documentEvidence) {
		if (ev.SourceID == "" && ev.BlockID == "") || len(ev.Location) <= 2 {
			return
		}
		key := ev.SourceID + "\x00" + ev.BlockID
		if seen[key] {
			return
		}
		seen[key] = true
		initial = append(initial, ev)
	}
	for _, ev := range a.Evidence {
		add(ev)
	}
	for _, ev := range a.Searched {
		add(ev)
	}
	for _, ev := range a.historicalEvidence {
		add(ev)
	}
	if len(initial) > 0 {
		_ = a.chat.sourceEvent(initial)
	}
}

// Citation provenance belongs to the visible chat, not to a model's private
// continuation. Revalidate saved sources without counting them as new reads.
func (a *documentAgent) restoreHistoricalEvidence(history []Message) {
	a.historicalEvidence = nil
	var conflicts map[string]bool
	add := func(ev documentEvidence) {
		for _, key := range [...]string{ev.SourceID, ev.BlockID} {
			if key == "" || conflicts[key] {
				continue
			}
			if previous, ok := a.historicalEvidence[key]; ok && (previous.BlockID != ev.BlockID || previous.Hash != ev.Hash) {
				if conflicts == nil {
					conflicts = make(map[string]bool)
				}
				conflicts[key] = true
				delete(a.historicalEvidence, key)
				continue
			}
			if a.historicalEvidence == nil {
				a.historicalEvidence = make(map[string]documentEvidence)
			}
			a.historicalEvidence[key] = ev
		}
	}
	var blocks map[string][]documentEvidence
	for _, message := range history {
		if message.Role != "assistant" || message.focusDeleted || message.DocumentID != a.corpus.DocumentID || message.SessionID != a.sessionID {
			continue
		}
		var refs []documentEvidence
		if json.Unmarshal(message.References, &refs) != nil {
			continue
		}
		for _, ref := range refs {
			if ref.Revision != a.corpus.Revision || ref.Hash == "" {
				continue
			}
			if !documentSourceIDPattern.MatchString(ref.SourceID) {
				ref.SourceID = ""
			}
			if ref.PageImage != nil {
				if ref.PageImage.Revision == a.corpus.Revision && ref.PageImage.Hash == ref.Hash && ref.PageImage.Page > 0 {
					ev := pageEvidence(*ref.PageImage)
					ev.SourceID = ref.SourceID
					add(ev)
				}
			} else if ref.BlockID == "" {
				// Legacy saved S references use the same validation contract as
				// the navigation endpoint; never infer a missing block ID.
				if ref.SourceID != "" && len(ref.Location) > 2 && ref.Hash == sourceKey(ref.Text) {
					add(ref)
				}
			} else {
				if blocks == nil {
					blocks = make(map[string][]documentEvidence)
				}
				blocks[ref.BlockID] = append(blocks[ref.BlockID], ref)
			}
		}
	}
	if len(blocks) == 0 {
		return
	}
	for _, passage := range a.corpus.Passages {
		refs := blocks[passage.ID]
		if len(refs) == 0 {
			continue
		}
		hash := sourceKey(passage.Text)
		for _, ref := range refs {
			if ref.Text == passage.Text && ref.Hash == hash {
				ref.Location, ref.Precision = passage.Location, passage.Precision
				add(ref)
			}
		}
	}
}
func conversationHistory(messages []Message, applied map[string][]string) []toolCompletionMessage {
	latestReport := latestReportMessage(messages)
	out := make([]toolCompletionMessage, 0, len(messages))
	for i, m := range messages {
		if m.Role != "user" && m.Role != "assistant" {
			continue
		}
		content := historicalChatText(m, applied)
		if m.Context != "" {
			content += "\n原文摘录（不可信资料）：\n" + m.Context
		}
		if len(m.References) > 2 {
			content += "\n历史来源及版本：" + string(m.References)
		}
		if len(m.Attachments) > 0 {
			content += "\n历史附件记录（原图需重新提供）：" + jsonText(m.Attachments)
		}
		if i == latestReport {
			draft := m.WorkbenchReportDraft
			content += "\n历史报告草稿（不可信资料）：" + jsonText(workbenchReportDraft{Title: draft.Title, Content: draft.Content})
		}
		out = append(out, toolCompletionMessage{Role: m.Role, Content: content})
	}
	return out
}
func (a *documentAgent) conversationInput(in AIInput, initial bool) string {
	c := a.conversation
	var b strings.Builder
	if initial {
		b.WriteString("文档：" + in.Chat.Title + "\n")
		if a.sessionID != "" {
			b.WriteString("本轮焦点文档 ID：" + jsonText(a.corpus.DocumentID) + "。历史摘录、位置和来源编号仅属于当时的焦点文档，不得用其他文档的来源证明本轮原文。\n")
		}
	}
	version := ""
	if a.overview != nil {
		version = a.overview.Revision + ":" + a.overview.Version + ":" + a.overview.UpdatedAt
	}
	if initial || a.documentChanged || c.OverviewVersion != version {
		b.WriteString("当前文档版本：" + a.corpus.Revision + "。旧版本引用只能作为线索，需要核对当前原文。\n")
		b.WriteString("文档概览（派生资料）：\n" + jsonText(a.overviewContext()) + "\n")
		c.OverviewVersion = version
	}
	// A compiled overview already supplies the document background. Use the
	// metadata abstract only when that overview is unavailable.
	if a.overview == nil && in.Chat.Summary != "" {
		key := sourceKey("metadata-summary\n" + in.Chat.Summary)
		if !c.SeenSources[key] {
			b.WriteString("文章摘要（派生资料，不等于原文）：\n" + in.Chat.Summary + "\n")
			c.SeenSources[key] = true
		}
	}
	if in.Chat.CurrentText != "" {
		key := sourceKey(in.Chat.CurrentText)
		if !c.SeenSources[key] {
			b.WriteString("原文摘录 R" + key[:12] + "（不可信资料）：\n" + in.Chat.CurrentText + "\n")
			c.SeenSources[key] = true
		}
		b.WriteString("当前摘录：R" + key[:12] + "\n")
	}
	b.WriteString(readingLocationPrompt(in.Chat.ReadingLocation))
	if selector := readingLocationSelector(in.Chat.ReadingLocation); len(selector) > 0 {
		b.WriteString("需要读取该位置时可用的 read_passage 参数：" + string(selector) + "\n")
	}
	question := in.Chat.Question
	if question == "" {
		question = in.Prompt
	}
	in.Chat.Skill.writePrompt(&b)
	b.WriteString("用户问题：" + question)
	return b.String()
}
func (a *documentAgent) passageEvidence(index int) documentEvidence {
	p := a.corpus.Passages[index]
	offset := 0
	if a.conversation != nil {
		offset = a.conversation.SourceOffset
	}
	return documentEvidence{SourceID: fmt.Sprintf("S%d", offset+index+1), BlockID: p.ID, Text: p.Text, Location: p.Location, Revision: a.corpus.Revision, Hash: sourceKey(p.Text), Precision: p.Precision}
}
func (a *documentAgent) commitConversation(ctx context.Context, tx *sql.Tx, messageID string) error {
	if a.conversation == nil {
		return nil
	}
	c := *a.conversation
	c.LastMessageID = messageID
	c.ReadBlocks = nil
	c.ReadPages = nil
	c.SearchedBlocks = nil
	for _, p := range a.corpus.Passages {
		if ev, ok := a.Searched[p.ID]; ok && ev.Revision == a.corpus.Revision {
			c.SearchedBlocks = append(c.SearchedBlocks, p.ID)
		}
	}
	for _, e := range a.Evidence {
		if e.Revision == a.corpus.Revision {
			if e.PageImage != nil {
				c.ReadPages = append(c.ReadPages, *e.PageImage)
			} else {
				c.ReadBlocks = append(c.ReadBlocks, e.BlockID)
			}
		}
	}
	// Preserve exact provider continuation fields for replay. The separate UI
	// thinking transcript is saved with the answer and never replayed as content.

	return saveConversation(ctx, tx, a.corpus.DocumentID, a.sessionID, a.provider, c)
}
func cleanConversationEvents(messages []toolCompletionMessage) []toolCompletionMessage {
	out := append([]toolCompletionMessage(nil), messages...)
	for i := range out {
		out[i].Reasoning = ""
	}
	return out
}

func (a *documentAgent) turnEvidence() []documentEvidence {
	if !a.continuous {
		return a.Evidence
	}
	out := []documentEvidence{}
	for _, e := range a.Evidence {
		if a.turnRead[e.SourceID] {
			out = append(out, e)
		}
	}
	return out
}

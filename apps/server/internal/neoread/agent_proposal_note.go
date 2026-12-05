package neoread

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

type noteUpdatePayload struct {
	Mode          string `json:"mode"`
	Heading       string `json:"heading,omitempty"`
	Content       string `json:"content"`
	BaseUpdatedAt string `json:"baseUpdatedAt"`
	AfterBody     string `json:"afterBody"`
}

func markdownParagraph(base, content, newline string) string {
	if base == "" || content == "" {
		return base + content
	}
	switch {
	case strings.HasSuffix(base, newline+newline):
		return base + content
	case strings.HasSuffix(base, newline):
		return base + newline + content
	default:
		return base + newline + newline + content
	}
}

// Match top-level Markdown headings, including setext headings. Goldmark keeps
// fenced code and quoted examples out of the section boundaries.
func replaceNoteSection(body, heading, content, newline string) (string, error) {
	heading = strings.TrimSpace(heading)
	level := 0
	if prefix, rest, ok := strings.Cut(heading, " "); ok && len(prefix) <= 6 && strings.Trim(prefix, "#") == "" {
		level, heading = len(prefix), strings.TrimSpace(rest)
	}
	if heading == "" {
		return "", invalidProposalArgs
	}
	source := []byte(body)
	root := archiveMarkdownParser.Parse(text.NewReader(source))
	start, end, depth := -1, len(body), 0
	lineEnd := func(offset int) int {
		if i := strings.IndexByte(body[offset:], '\n'); i >= 0 {
			return offset + i + 1
		}
		return len(body)
	}
	for node := root.FirstChild(); node != nil; node = node.NextSibling() {
		h, ok := node.(*ast.Heading)
		if !ok || h.Lines().Len() == 0 {
			continue
		}
		first := h.Lines().At(0)
		lineStart := strings.LastIndexByte(body[:first.Start], '\n') + 1
		if depth != 0 && end == len(body) && h.Level <= depth {
			end = lineStart
		}
		if (level != 0 && level != h.Level) || strings.TrimSpace(string(h.Text(source))) != heading {
			continue
		}
		if start >= 0 {
			return "", proposalProblem("ambiguous_heading")
		}
		last := h.Lines().At(h.Lines().Len() - 1)
		start = lineEnd(max(first.Start, last.Stop-1))
		// A setext underline follows the heading text on its own line.
		if start < len(body) {
			candidate := strings.TrimSpace(body[start:lineEnd(start)])
			marker := strings.TrimLeft(body[lineStart:first.Start], " \t")
			if !strings.HasPrefix(marker, "#") && candidate != "" && (strings.Trim(candidate, "=") == "" || strings.Trim(candidate, "-") == "") {
				start = lineEnd(start)
			}
		}
		depth = h.Level
	}
	if start < 0 {
		return "", proposalProblem("heading_not_found")
	}
	replacement := markdownParagraph(body[:start], content, newline)
	if end < len(body) {
		replacement = markdownParagraph(replacement, body[end:], newline)
	}
	return replacement, nil
}

func proposeNoteUpdate(ctx context.Context, t agentToolContext, raw json.RawMessage) ([]ActionProposalItem, error) {
	var req struct {
		DocumentID *string `json:"documentId"`
		Mode       string  `json:"mode"`
		Heading    string  `json:"heading"`
		Content    *string `json:"content"`
		Reason     string  `json:"reason"`
	}
	req.Mode = "append"
	if decodeProposalArgs(raw, &req) != nil || req.Content == nil {
		return nil, invalidProposalArgs
	}
	docID, err := t.resolveDocumentID(req.DocumentID)
	if err != nil {
		return nil, err
	}
	db := t.chat.server.Store.DB
	if _, err := liveProposalDocument(ctx, db, docID); err != nil {
		return nil, err
	}
	note, err := readDocumentNote(ctx, db, docID)
	if err != nil {
		return nil, err
	}
	newline := "\n"
	if strings.Contains(note.Body, "\r\n") {
		newline = "\r\n"
	}
	content := *req.Content
	var after, summary string
	switch req.Mode {
	case "append":
		if strings.TrimSpace(content) == "" {
			return nil, noProposalChange
		}
		after, summary = markdownParagraph(note.Body, content, newline), "追加论文笔记"
	case "replace_section":
		after, err = replaceNoteSection(note.Body, req.Heading, content, newline)
		if err != nil {
			return nil, err
		}
		summary = "替换笔记章节「" + documentActivityLabel(req.Heading) + "」"
	case "replace_all":
		after, summary = content, "替换整篇论文笔记"
	default:
		return nil, invalidProposalArgs
	}
	if after == note.Body {
		return nil, noProposalChange
	}
	if utf8.RuneCountInString(after) > maxPaperNoteRunes {
		return nil, proposalProblem("note_too_long")
	}
	payload := noteUpdatePayload{Mode: req.Mode, Heading: req.Heading, Content: content, BaseUpdatedAt: note.UpdatedAt, AfterBody: after}
	return []ActionProposalItem{proposalItem(proposalNoteUpdate, docID, summary, req.Reason, payload, map[string]string{"body": note.Body, "updatedAt": note.UpdatedAt}, map[string]string{"body": after})}, nil
}

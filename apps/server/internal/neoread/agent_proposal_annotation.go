package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type annotationProposalPayload struct {
	Action       string      `json:"action"`
	Annotation   *Annotation `json:"annotation,omitempty"`
	BlockID      string      `json:"blockId,omitempty"`
	SourceID     string      `json:"sourceId,omitempty"`
	Revision     string      `json:"corpusRevision,omitempty"`
	AnnotationID string      `json:"annotationId,omitempty"`
	Note         *string     `json:"note,omitempty"`
	Resolved     *bool       `json:"resolved,omitempty"`
	BindAnswer   bool        `json:"bindAnswer,omitempty"`
}

const unverifiedAnchor proposalProblem = "unverified_anchor"

func (t agentToolContext) verifiedAnchor(ctx context.Context, doc Document, sourceID, blockID string) (documentEvidence, error) {
	if library := t.chat.Library; library != nil {
		return library.verifiedAnnotationAnchor(ctx, doc, sourceID, blockID)
	}
	a := t.document
	if a == nil || a.corpus == nil || a.corpus.DocumentID != doc.ID || a.sessionID != t.chat.SessionID || sourceID == "" && blockID == "" {
		return documentEvidence{}, unverifiedAnchor
	}
	if err := a.check(ctx); err != nil {
		return documentEvidence{}, unverifiedAnchor
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	key := sourceID
	if key == "" {
		key = blockID
	}
	var found documentEvidence
	for _, ev := range a.Evidence {
		if sourceID != "" && ev.SourceID == sourceID || sourceID == "" && ev.BlockID == blockID {
			found = ev
			break
		}
	}
	if found.Hash == "" && sourceID == "" {
		found = a.Searched[blockID]
	}
	if found.Hash == "" {
		found = a.historicalEvidence[key]
	}
	if found.PageImage != nil || found.Revision != a.corpus.Revision || found.Text == "" || sourceID != "" && found.SourceID != sourceID || blockID != "" && found.BlockID != blockID {
		return documentEvidence{}, unverifiedAnchor
	}
	for _, p := range a.corpus.Passages {
		if found.BlockID != "" && found.BlockID != p.ID {
			continue
		}
		if found.BlockID == "" && string(found.Location) != string(p.Location) {
			continue
		}
		if p.Text == found.Text && sourceKey(p.Text) == found.Hash && validLocation(p.Location, doc.Type) {
			found.Text, found.Location, found.BlockID = p.Text, p.Location, p.ID
			return found, nil
		}
	}
	return documentEvidence{}, unverifiedAnchor
}

func (l *libraryCorpus) verifiedAnnotationAnchor(ctx context.Context, doc Document, sourceID, blockID string) (documentEvidence, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	key := sourceID
	if key == "" {
		key = blockID
		if ev, ok := l.evidence[key]; !ok || ev.DocumentID != doc.ID {
			key = doc.ID + "-" + blockID
		}
	}
	ev, ok := l.evidence[key]
	if !ok || ev.DocumentID != doc.ID || (blockID != "" && blockID != key && doc.ID+"-"+blockID != key) {
		return documentEvidence{}, unverifiedAnchor
	}
	corpus, notice, err := l.load(ctx, doc.ID)
	if err != nil {
		return documentEvidence{}, err
	}
	if notice != nil {
		return documentEvidence{}, unverifiedAnchor
	}
	p, ok := ev.verifiedPassage(corpus)
	if !ok || ev.SourceID != key || p.Text == "" || !validLocation(p.Location, doc.Type) {
		return documentEvidence{}, unverifiedAnchor
	}
	ev.BlockID, ev.Location, ev.Text = p.ID, p.Location, p.Text
	return ev.documentEvidence, nil
}

func readQuestion(ctx context.Context, db proposalQuery, docID, annotationID string) (Annotation, error) {
	var body []byte
	err := db.QueryRowContext(ctx, "SELECT body FROM annotations WHERE id=? AND document_id=? AND json_extract(body,'$.kind')='question'", annotationID, docID).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return Annotation{}, proposalProblem("invalid_question")
	}
	var a Annotation
	if err == nil {
		err = json.Unmarshal(body, &a)
	}
	return a, err
}

func proposeAnnotation(ctx context.Context, t agentToolContext, raw json.RawMessage) ([]ActionProposalItem, error) {
	var req struct {
		DocumentID   *string  `json:"documentId"`
		Action       string   `json:"action"`
		Kind         string   `json:"kind"`
		SourceID     string   `json:"sourceId"`
		BlockID      string   `json:"blockId"`
		Color        *string  `json:"color"`
		Tags         []string `json:"tags"`
		AnnotationID string   `json:"annotationId"`
		Note         *string  `json:"note"`
		Resolved     *bool    `json:"resolved"`
		BindAnswer   *bool    `json:"bindAnswer"`
		Reason       string   `json:"reason"`
	}
	req.Action = "create"
	if decodeProposalArgs(raw, &req) != nil {
		return nil, invalidProposalArgs
	}
	if l := t.chat.Library; l != nil && req.Action == "create" && req.DocumentID == nil {
		key := req.SourceID
		if key == "" {
			key = req.BlockID
		}
		l.mu.Lock()
		ev, ok := l.evidence[key]
		l.mu.Unlock()
		if !ok {
			return nil, unverifiedAnchor
		}
		req.DocumentID = &ev.DocumentID
	}
	docID, err := t.resolveDocumentID(req.DocumentID)
	if err != nil {
		return nil, err
	}
	db := t.chat.server.Store.DB
	doc, err := liveProposalDocument(ctx, db, docID)
	if err != nil {
		return nil, err
	}
	payload := annotationProposalPayload{Action: req.Action}
	switch req.Action {
	case "create":
		kindLabel := map[string]string{"note": "笔记", "question": "提问", "highlight": "高亮", "underline": "下划线"}[req.Kind]
		if kindLabel == "" || req.AnnotationID != "" || req.Resolved != nil || req.BindAnswer != nil {
			return nil, invalidProposalArgs
		}
		color := "#e6b94c"
		if req.Color != nil {
			if !colorPattern.MatchString(*req.Color) {
				return nil, invalidProposalArgs
			}
			color = strings.ToLower(*req.Color)
		}
		var tags []string
		if req.Tags != nil {
			tags, err = normalizeTags(json.RawMessage(jsonText(req.Tags)))
			if err != nil || len(tags) > 10 {
				return nil, invalidProposalArgs
			}
		}
		ev, err := t.verifiedAnchor(ctx, doc, req.SourceID, req.BlockID)
		if err != nil {
			return nil, err
		}
		a := Annotation{ID: id(), DocumentID: docID, Kind: req.Kind, Location: ev.Location, Quote: ev.Text, Color: color, Tags: tags}
		if req.Note != nil {
			a.Note = *req.Note
		}
		payload.Annotation, payload.BlockID, payload.SourceID, payload.Revision = &a, ev.BlockID, ev.SourceID, ev.Revision
		return []ActionProposalItem{proposalItem(proposalAnnotation, docID, "添加"+kindLabel+"批注", req.Reason, payload, struct{}{}, a)}, nil
	case "answer_question":
		if req.AnnotationID == "" || req.Kind != "" || req.SourceID != "" || req.BlockID != "" || req.Color != nil || req.Tags != nil {
			return nil, invalidProposalArgs
		}
		a, err := readQuestion(ctx, db, docID, req.AnnotationID)
		if err != nil {
			return nil, err
		}
		payload.AnnotationID, payload.Note, payload.Resolved = req.AnnotationID, req.Note, req.Resolved
		payload.BindAnswer = req.BindAnswer == nil || *req.BindAnswer
		after := a
		if req.Note != nil {
			after.Note = *req.Note
		}
		if req.Resolved != nil {
			after.Resolved = *req.Resolved
		}
		if !payload.BindAnswer && a.Note == after.Note && a.Resolved == after.Resolved {
			return nil, noProposalChange
		}
		if payload.BindAnswer {
			after.AnswerID = ""
		}
		preview := struct {
			Annotation
			BindAnswer bool `json:"bindAnswer"`
		}{after, payload.BindAnswer}
		return []ActionProposalItem{proposalItem(proposalAnnotation, docID, "回答提问批注", req.Reason, payload, a, preview)}, nil
	default:
		return nil, invalidProposalArgs
	}
}

package neoread

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func storedAnnotationBody(t *testing.T, s *Server, id string) string {
	t.Helper()
	var body string
	if err := s.Store.DB.QueryRow("SELECT body FROM annotations WHERE id=?", id).Scan(&body); err != nil {
		t.Fatal(err)
	}
	return body
}
func scopedAnnotationFixture(t *testing.T, s *Server, m layoutManifest) Annotation {
	t.Helper()
	parts := []translationMarkRange{}
	for _, b := range m.Blocks {
		parts = append(parts, translationMarkRange{BlockID: b.ID, SourceHash: translationHash(b.Text), SentenceIndexes: []int{0}, Start: 0, End: 3, Quote: "旧译文", SourceText: b.Text, TargetText: "旧译文", WholeSentence: true})
	}
	a := Annotation{ID: "multi", DocumentID: "doc", Kind: "note", Note: "keep note", Quote: "旧译文旧译文", CreatedAt: "2026-01-01"}
	a.Location = json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": 1, "translation": translationMark{translationMarkRange: parts[0], Ranges: parts}}))
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
		t.Fatal(err)
	}
	return a
}
func TestRetranslationKeepsSecondOccurrenceAfterSentenceSplit(t *testing.T) {
	s, _, m := completedTranslationFixture(t)
	b := m.Blocks[0]
	b.Text = "Same. Next. Same."
	old := newTranslation(b)
	old.Status = "complete"
	old.Sentences = []TranslationSentence{{Source: "Same. Next.", Target: "甲乙"}, {Source: "Same.", Target: "丙"}}
	if err := s.saveTranslation("doc", old); err != nil {
		t.Fatal(err)
	}
	part := translationMarkRange{BlockID: b.ID, SourceHash: old.SourceHash, SentenceIndexes: []int{1}, SourceText: "Same.", TargetText: "甲乙丙", Start: 2, End: 3, WholeSentence: true}
	a := Annotation{ID: "repeat", DocumentID: "doc", Kind: "highlight", Quote: "丙", Note: "keep", Location: json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": b.Page, "translation": part}))}
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
		t.Fatal(err)
	}
	next := old
	next.Sentences = []TranslationSentence{{Source: "Same.", Target: "一"}, {Source: "Next.", Target: "二"}, {Source: "Same.", Target: "三"}}
	if err := s.saveTranslation("doc", next); err != nil {
		t.Fatal(err)
	}
	var saved Annotation
	if err := json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Note != a.Note || !equalIndexes(recoveredMark(t, saved).SentenceIndexes, []int{2}) {
		t.Fatalf("wrong occurrence: %s", saved.Location)
	}
}

func TestRetranslationRecoversOnlyCompletedParagraphRanges(t *testing.T) {
	s, p, m := completedTranslationFixture(t)
	a := scopedAnnotationFixture(t, s, m)
	unrelated := `{"id":"unrelated","location":{"type":"pdf","page":99},"note":{"not-decoded":true}}`
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES('unrelated','doc',?)", unrelated); err != nil {
		t.Fatal(err)
	}
	current := newTranslation(m.Blocks[0])
	current.Status = "complete"
	current.Sentences = []TranslationSentence{{Source: m.Blocks[0].Text, Target: "新的译文"}}
	if err := s.saveTranslation("doc", current, m); err != nil {
		t.Fatal(err)
	}
	var updated Annotation
	if err := json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &updated); err != nil {
		t.Fatal(err)
	}
	before, after := recoveredMark(t, a), recoveredMark(t, updated)
	if after.Ranges[0].TargetText != "新的译文" || !after.Ranges[0].Recovered {
		t.Fatalf("not recovered: %+v", after)
	}
	if jsonText(before.Ranges[1]) != jsonText(after.Ranges[1]) {
		t.Fatal("untranslated range changed")
	}
	if updated.Note != a.Note || updated.CreatedAt != a.CreatedAt {
		t.Fatal("note metadata changed")
	}
	if storedAnnotationBody(t, s, "unrelated") != unrelated {
		t.Fatal("unrelated note changed")
	}
	if _, err := s.Store.DB.Exec("DELETE FROM annotations WHERE id='unrelated'"); err != nil {
		t.Fatal(err)
	}
	if err := s.queueRetranslation(p, m, translationRunOptions{}); err != nil {
		t.Fatal(err)
	}
	saved := storedAnnotationBody(t, s, a.ID)
	current.Status = "failed"
	if err := s.saveTranslation("doc", current, m); err != nil {
		t.Fatal(err)
	}
	if storedAnnotationBody(t, s, a.ID) != saved {
		t.Fatal("failed translation modified notes")
	}
}
func TestRetranslationMatchesReparsedBlockWithoutTouchingOtherRanges(t *testing.T) {
	s, p, m := completedTranslationFixture(t)
	a := scopedAnnotationFixture(t, s, m)
	if err := s.queueRetranslation(p, m, translationRunOptions{}); err != nil {
		t.Fatal(err)
	}
	m.Blocks[0].ID = "p1-b99"
	current := newTranslation(m.Blocks[0])
	current.Status = "complete"
	current.Sentences = []TranslationSentence{{Source: m.Blocks[0].Text, Target: "新译文"}}
	if err := s.saveTranslation("doc", current, m); err != nil {
		t.Fatal(err)
	}
	var updated Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &updated)
	mark := recoveredMark(t, updated)
	if mark.Ranges[0].BlockID != "p1-b99" || mark.Ranges[1].BlockID != m.Blocks[1].ID {
		t.Fatalf("incorrect scope: %+v", mark)
	}
}
func TestLegacyAnnotationMigrationIsExplicitAndIdempotent(t *testing.T) {
	s, _, m := completedTranslationFixture(t)
	b := m.Blocks[0]
	a := Annotation{ID: "legacy", DocumentID: "doc", Kind: "note", Note: "keep", Quote: "旧译文", CreatedAt: "2026-01-01"}
	a.Location = json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": 1, "translation": translationMark{translationMarkRange: translationMarkRange{BlockID: b.ID, SourceHash: translationHash(b.Text), SentenceIndexes: []int{0}, Start: 0, End: 3}}, "sentenceLink": legacySentenceLink{Origin: "translation", Parts: []legacySentencePart{{BlockID: b.ID, SourceHash: translationHash(b.Text), SentenceIndex: 0, Source: b.Text, Target: "旧译文"}}}}))
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
		t.Fatal(err)
	}
	source := Annotation{ID: "source", DocumentID: "doc", Kind: "note", Location: json.RawMessage(`{"type":"pdf","page":1}`), Note: "source note"}
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", source.ID, source.DocumentID, jsonText(source)); err != nil {
		t.Fatal(err)
	}
	_ = request(t, s, "GET", "/api/documents/doc/annotations", nil)
	if storedAnnotationBody(t, s, a.ID) != jsonText(a) {
		t.Fatal("reading notes migrated legacy data")
	}
	response := request(t, s, "POST", "/api/annotations/migrate-legacy", nil)
	var result annotationMigrationResult
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Migrated != 1 || result.Failed != 0 {
		t.Fatal(response.Body.String())
	}
	if strings.Contains(storedAnnotationBody(t, s, a.ID), "sentenceLink") {
		t.Fatal("legacy link remains")
	}
	if storedAnnotationBody(t, s, source.ID) != jsonText(source) {
		t.Fatal("modern source note changed")
	}
	response = request(t, s, "POST", "/api/annotations/migrate-legacy", nil)
	if json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Migrated != 0 || result.Failed != 0 {
		t.Fatal("not idempotent", response.Body.String())
	}
	var count int
	_ = s.Store.DB.QueryRow("SELECT count(*) FROM annotations WHERE document_id='doc'").Scan(&count)
	if count != 3 {
		t.Fatal("duplicate or lost annotations", count)
	}
}

func TestScopedRecoveryAndTranslationCommitAtomically(t *testing.T) {
	s, _, m := completedTranslationFixture(t)
	a := scopedAnnotationFixture(t, s, m)
	before := storedAnnotationBody(t, s, a.ID)
	if _, err := s.Store.DB.Exec("CREATE TRIGGER reject_annotation BEFORE UPDATE ON annotations BEGIN SELECT RAISE(ABORT, 'test rollback'); END"); err != nil {
		t.Fatal(err)
	}
	current := newTranslation(m.Blocks[0])
	current.Status = "complete"
	current.Sentences = []TranslationSentence{{Source: m.Blocks[0].Text, Target: "新译文"}}
	if err := s.saveTranslation("doc", current, m); err == nil {
		t.Fatal("expected rollback")
	}
	if storedAnnotationBody(t, s, a.ID) != before {
		t.Fatal("annotation changed after rollback")
	}
	assertVisibleOldTranslation(t, s)
}
func TestManualMigrationRequiresAllPDFRanges(t *testing.T) {
	s, _, m := completedTranslationFixture(t)
	m.ParsedPages = []int{1}
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	first := translationMarkRange{BlockID: m.Blocks[0].ID, SourceHash: translationHash(m.Blocks[0].Text), Quote: "旧译文"}
	second := translationMarkRange{BlockID: m.Blocks[1].ID, SourceHash: translationHash(m.Blocks[1].Text), Quote: "旧译文"}
	missing := translationMarkRange{BlockID: "p1-b99", SourceHash: "missing", Quote: "失配段"}
	originals := map[string]string{}
	for id, parts := range map[string][]translationMarkRange{
		"missing-first": {missing, second},
		"missing-last":  {first, missing},
		"missing-all":   {missing, {BlockID: "p1-b98", SourceHash: "gone"}},
		"complete":      {first, second},
	} {
		mark := translationMark{translationMarkRange: parts[0], Ranges: parts}
		a := Annotation{ID: id, DocumentID: "doc", Kind: "note", Note: "keep",
			Location: json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": 1, "translation": mark}))}
		originals[id] = jsonText(a)
		if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", id, a.DocumentID, originals[id]); err != nil {
			t.Fatal(err)
		}
	}
	response := request(t, s, "POST", "/api/annotations/migrate-legacy", nil)
	var result annotationMigrationResult
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || result != (annotationMigrationResult{Migrated: 1, Skipped: 3}) {
		t.Errorf("migration: %d %s", response.Code, response.Body.String())
	}
	for _, id := range []string{"missing-first", "missing-last", "missing-all"} {
		if storedAnnotationBody(t, s, id) != originals[id] {
			t.Errorf("%s: migration overwrote the original annotation", id)
		}
	}
	var migrated Annotation
	if err := json.Unmarshal([]byte(storedAnnotationBody(t, s, "complete")), &migrated); err != nil {
		t.Fatal(err)
	}
	ranges := recoveredMark(t, migrated).Ranges
	if len(ranges) != 2 || ranges[0].SourceText != m.Blocks[0].Text || ranges[1].SourceText != m.Blocks[1].Text {
		t.Fatalf("expected both ranges in order, got %+v", ranges)
	}
}

func TestManualMigrationPreservesUnmatchedLegacyAnnotations(t *testing.T) {
	s, _, _ := completedTranslationFixture(t)
	body := `{"id":"missing","documentId":"doc","kind":"note","note":"preserve","location":{"type":"pdf","page":50,"translation":{"blockId":"missing","sourceHash":"missing","sentenceIndexes":[0],"start":0,"end":2}}}`
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES('missing','doc',?)", body); err != nil {
		t.Fatal(err)
	}
	response := request(t, s, "POST", "/api/annotations/migrate-legacy", nil)
	var result annotationMigrationResult
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || result.Migrated != 0 || result.Skipped != 1 {
		t.Fatal(response.Body.String())
	}
	if storedAnnotationBody(t, s, "missing") != body {
		t.Fatal("unmatched note was altered")
	}
}

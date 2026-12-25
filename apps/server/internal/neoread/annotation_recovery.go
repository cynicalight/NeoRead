package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A missing row is unchecked, including libraries created before this feature.
const annotationRecoveryTimeout = 5 * time.Second

type translationMarkRange struct {
	BlockID         string          `json:"blockId"`
	SourceHash      string          `json:"sourceHash"`
	SentenceIndexes []int           `json:"sentenceIndexes"`
	Start           int             `json:"start"`
	End             int             `json:"end"`
	Quote           string          `json:"quote,omitempty"`
	Location        json.RawMessage `json:"location,omitempty"`
	SourceText      string          `json:"sourceText,omitempty"`
	TargetText      string          `json:"targetText,omitempty"`
	RenderedText    string          `json:"renderedText,omitempty"`
	Recovered       bool            `json:"recovered,omitempty"`
	WholeSentence   bool            `json:"wholeSentence,omitempty"`
	MatchedQuote    string          `json:"matchedQuote,omitempty"`
}
type translationMark struct {
	translationMarkRange
	Ranges []translationMarkRange `json:"ranges,omitempty"`
}
type legacySentencePart struct {
	BlockID       string `json:"blockId"`
	SourceHash    string `json:"sourceHash"`
	SentenceIndex int    `json:"sentenceIndex"`
	Source        string `json:"source"`
	Target        string `json:"target"`
	Anchor        string `json:"anchor,omitempty"`
}
type legacySentenceLink struct {
	Origin string               `json:"origin"`
	Parts  []legacySentencePart `json:"parts"`
}

func (s *Server) annotationRecoveryLock(document string) *sync.Mutex {
	value, _ := s.annotationCheckLocks.LoadOrStore(document, &sync.Mutex{})
	return value.(*sync.Mutex)
}

func (s *Server) recoverAnnotations(w http.ResponseWriter, r *http.Request) {
	document := r.PathValue("id")

	ctx, cancel := context.WithTimeout(r.Context(), annotationRecoveryTimeout)
	defer cancel()
	var req struct {
		Force bool `json:"force"`
	}
	if !decode(w, r, &req) {
		return
	}
	checked := false
	readCheck := func() error {
		return s.Store.DB.QueryRowContext(ctx, `SELECT COALESCE(r.checked,0) FROM documents d LEFT JOIN annotation_recovery r ON r.document_id=d.id WHERE d.id=? AND d.deleted_at=''`, document).Scan(&checked)
	}
	err := readCheck()
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "文档不存在")
		return
	}
	if err != nil {
		fail(w, 500, "无法读取批注检查状态")
		return
	}
	// Checked documents never wait for another document's recovery locks.
	if checked && !req.Force {
		respond(w, 200, map[string]bool{"checked": true})
		return
	}
	lock := s.annotationRecoveryLock(document)
	if !lock.TryLock() {
		fail(w, 409, "正在检查批注或开始重译，请稍后重试")
		return
	}
	defer lock.Unlock()
	// Never queue behind another document's recovery. All mutations and
	// publication still share these existing locks, with bounded execution.
	if !s.annotationMu.TryLock() {
		fail(w, 409, "正在修改批注，请稍后重试")
		return
	}
	defer s.annotationMu.Unlock()
	if !s.translationMu.TryLock() {
		fail(w, 409, "正在更新译文，请稍后重试")
		return
	}
	defer s.translationMu.Unlock()
	if err = readCheck(); err != nil {
		fail(w, 500, "无法读取批注检查状态")
		return
	}
	if checked && !req.Force {
		respond(w, 200, map[string]bool{"checked": true})
		return
	}
	p, err := s.Store.processing(document)
	if err != nil || p.Status != "complete" || p.Retranslating {
		respond(w, 200, map[string]bool{"checked": false})
		return
	}
	// Opening an EPUB with only source notes does not need a full translation
	// source scan. Recovery only rewrites translation marks and legacy links.
	var sourceOnlyEPUB bool
	err = s.Store.DB.QueryRowContext(ctx, `SELECT type='epub' AND NOT EXISTS (
	 SELECT 1 FROM annotations WHERE document_id=? AND
	 (json_type(body,'$.location.translation') IS NOT NULL OR json_type(body,'$.location.sentenceLink') IS NOT NULL)
	) FROM documents WHERE id=?`, document, document).Scan(&sourceOnlyEPUB)
	if err != nil {
		fail(w, 500, "无法读取批注检查状态")
		return
	}
	if sourceOnlyEPUB {
		_, err = s.Store.DB.ExecContext(ctx, "INSERT INTO annotation_recovery(document_id,checked) VALUES(?,1) ON CONFLICT(document_id) DO UPDATE SET checked=1", document)
		if err != nil {
			fail(w, 500, "无法保存批注检查状态")
			return
		}
		respond(w, 200, map[string]bool{"checked": true})
		return
	}
	m, err := s.readTranslationSource(document)
	if err != nil || len(m.translationParagraphs()) == 0 {
		respond(w, 200, map[string]bool{"checked": false})
		return
	}
	translations, err := s.translations(document, m)
	if err != nil {
		fail(w, 500, "无法读取译文")
		return
	}
	// Failed or unfinished translations are not evidence that a mark is orphaned.
	for _, t := range translations {
		if t.Status != "complete" && t.Status != "idle" {
			respond(w, 200, map[string]bool{"checked": false})
			return
		}
	}
	if req.Force {
		if _, err = s.Store.DB.ExecContext(ctx, "UPDATE annotation_recovery SET checked=0 WHERE document_id=?", document); err != nil {
			fail(w, 500, "无法重置检查状态")
			return
		}
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err == nil {
		defer tx.Rollback()
		err = s.recoverAnnotationRows(ctx, tx, document, m, translations)
		if err == nil {
			_, err = tx.ExecContext(ctx, "INSERT INTO annotation_recovery(document_id,checked) VALUES(?,1) ON CONFLICT(document_id) DO UPDATE SET checked=1", document)
		}
		if err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		fail(w, 500, "批注检查未完成，请稍后重试")
		return
	}
	respond(w, 200, map[string]bool{"checked": true})
}

func (s *Server) recoverAnnotationRows(ctx context.Context, tx *sql.Tx, document string, m translationInput, translations []TranslationBlock) error {
	before, err := annotationSnapshot(tx, document)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(before))
	for id := range before {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, key := range ids {
		if err = ctx.Err(); err != nil {
			return err
		}
		var a Annotation
		if err = json.Unmarshal([]byte(before[key]), &a); err != nil {
			return err
		}
		for _, item := range splitLegacyAnnotation(a, m) {
			recovered, keep, ready := recoverTranslationAnnotation(ctx, item, m, translations)
			if !ready {
				return errors.New("译文尚未完成，不能删除批注")
			}
			if err = ctx.Err(); err != nil {
				return err
			}
			if !keep {
				_, err = tx.ExecContext(ctx, "DELETE FROM annotations WHERE id=? AND document_id=?", item.ID, document)
			} else {
				_, err = tx.ExecContext(ctx, "INSERT INTO annotations(id,document_id,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", recovered.ID, document, jsonText(recovered))
			}
			if err != nil {
				return err
			}
		}
	}
	return nil
}

// sentenceLink was persisted only by the legacy cross-side creation path.
// Removing it in the same transaction as inserting the second side makes the
// migration idempotent, without relying on dates or application versions.
func splitLegacyAnnotation(a Annotation, m translationInput) []Annotation {
	var loc map[string]json.RawMessage
	if json.Unmarshal(a.Location, &loc) != nil {
		return []Annotation{a}
	}
	var link legacySentenceLink
	if json.Unmarshal(loc["sentenceLink"], &link) != nil || len(link.Parts) == 0 {
		return []Annotation{a}
	}
	delete(loc, "sentenceLink")
	source := a
	deleteTranslation := func() { delete(loc, "translation"); source.Location = json.RawMessage(jsonText(loc)) }
	translated := a
	var mark translationMark
	hasTranslation := json.Unmarshal(loc["translation"], &mark) == nil && mark.BlockID != ""
	if hasTranslation {
		if len(mark.Ranges) == 0 {
			mark.Ranges = []translationMarkRange{mark.translationMarkRange}
			mark.Ranges[0].Quote = a.Quote
		}
		for i := range mark.Ranges {
			part := &mark.Ranges[i]
			for _, old := range link.Parts {
				if old.BlockID == part.BlockID {
					part.SourceText += sentencePartAnchor(old)
					part.TargetText += old.Target
				}
			}
		}
	} else {
		for _, part := range link.Parts {
			mark.Ranges = append(mark.Ranges, translationMarkRange{BlockID: part.BlockID, SourceHash: part.SourceHash, SentenceIndexes: []int{part.SentenceIndex}, Quote: part.Target, SourceText: sentencePartAnchor(part), WholeSentence: true})
		}
		mark.translationMarkRange = mark.Ranges[0]
		translated.Quote = ""
		for _, part := range link.Parts {
			translated.Quote += part.Target
		}
	}
	loc["translation"] = json.RawMessage(jsonText(mark))
	translated.Location = json.RawMessage(jsonText(loc))
	if link.Origin == "translation" {
		source.ID = id()
		var quote string
		_ = json.Unmarshal(loc["quote"], &quote)
		if quote == "" {
			for _, part := range link.Parts {
				quote += sentencePartAnchor(part)
			}
		}
		source.Quote = quote
		// A translation-origin legacy record stored paragraph geometry only.
		// Keep independent source anchors so PDF.js can draw the exact source
		// sentences, rather than turning that paragraph box into a highlight.
		if input, ok := m.(layoutManifest); ok {
			anchors := []map[string]any{}
			for _, part := range link.Parts {
				p, found := recoveryBlock(translationMarkRange{BlockID: part.BlockID, SourceHash: part.SourceHash, SourceText: sentencePartAnchor(part)}, loc, m)
				if !found {
					continue
				}
				for _, b := range input.Blocks {
					if b.ID == p.BlockID {
						anchors = append(anchors, map[string]any{"blockId": b.ID, "source": sentencePartAnchor(part), "page": b.Page, "bounds": b.Bounds})
						break
					}
				}
			}
			if len(anchors) > 0 {
				loc["sourceAnchors"] = json.RawMessage(jsonText(anchors))
				delete(loc, "rects")
			}
		}
	} else {
		translated.ID = id()
	}
	deleteTranslation()
	return []Annotation{source, translated}
}
func sentencePartAnchor(p legacySentencePart) string {
	if p.Anchor != "" {
		return p.Anchor
	}
	return p.Source
}
func recoverySentenceSource(p TranslationSentence) string {
	if p.Anchor != "" {
		return p.Anchor
	}
	return p.Source
}
func recoveryNormalize(s string) string { return strings.Join(strings.Fields(s), "") }

// Source text, not old sentence ordinals, determines the new sentence window.
func recoverySentenceIndexes(t TranslationBlock, source string, part translationMarkRange, snapshots []TranslationBlock) ([]int, bool) {
	source = recoveryNormalize(source)
	if source == "" {
		return nil, false
	}
	full := ""
	ends := []int{}
	for _, sentence := range t.Sentences {
		full += recoveryNormalize(recoverySentenceSource(sentence))
		ends = append(ends, len(full))
	}
	start := strings.Index(full, source)
	if start < 0 {
		return nil, false
	}
	if start != strings.LastIndex(full, source) {
		// Recover the original occurrence, not its ordinal: a replacement
		// can join or split any sentences before the mark.
		found := false
		for _, snapshot := range append(snapshots, t) {
			if snapshot.SourceHash != part.SourceHash || snapshot.BlockID != part.BlockID || len(part.SentenceIndexes) == 0 {
				continue
			}
			var text, target strings.Builder
			offset := -1
			for i, s := range snapshot.Sentences {
				if i == part.SentenceIndexes[0] {
					offset = text.Len()
				}
				text.WriteString(recoveryNormalize(recoverySentenceSource(s)))
				target.WriteString(s.Target)
			}
			if offset >= 0 && text.String() == full && target.String() == part.TargetText && strings.HasPrefix(full[offset:], source) {
				start, found = offset, true
				break
			}
		}
		if !found {
			return nil, true
		}
	}
	out := []int{}
	previous := 0
	for i, end := range ends {
		if previous < start+len(source) && end > start {
			out = append(out, i)
		}
		previous = end
	}
	return out, false
}

// recoverySentenceOccurrences returns the sentence window of every
// occurrence of source in the block's sentences, in order. Identical
// windows from overlapping matches are reported once: they are the same
// attribution, not competing evidence.
func recoverySentenceOccurrences(t TranslationBlock, source string) [][]int {
	source = recoveryNormalize(source)
	if source == "" {
		return nil
	}
	full := ""
	ends := []int{}
	for _, sentence := range t.Sentences {
		full += recoveryNormalize(recoverySentenceSource(sentence))
		ends = append(ends, len(full))
	}
	out := [][]int{}
	for from := 0; from < len(full); {
		i := strings.Index(full[from:], source)
		if i < 0 {
			break
		}
		start := from + i
		window := []int{}
		previous := 0
		for j, end := range ends {
			if previous < start+len(source) && end > start {
				window = append(window, j)
			}
			previous = end
		}
		if len(window) > 0 && (len(out) == 0 || !equalIndexes(out[len(out)-1], window)) {
			out = append(out, window)
		}
		from = start + 1
	}
	return out
}

func recoveryBlock(part translationMarkRange, loc map[string]json.RawMessage, m translationInput) (translationParagraph, bool) {
	paragraphs := m.translationParagraphs()
	for _, p := range paragraphs {
		if p.BlockID == part.BlockID && p.SourceHash == part.SourceHash {
			return p, true
		}
		// A virtually joined paragraph is saved per member block; a mark
		// on one member matches that member's own row identity (#400).
		for _, unit := range p.units() {
			if unit.BlockID == part.BlockID && unit.SourceHash == part.SourceHash {
				return translationParagraph{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Source: unit.Source}, true
			}
		}
	}
	// A layout can renumber blocks. Only exact source evidence on the original
	// page/chapter may establish a replacement; fuzzy targets never pick a block.
	source := recoveryNormalize(part.SourceText)
	if source == "" {
		var q string
		_ = json.Unmarshal(loc["quote"], &q)
		source = recoveryNormalize(q)
	}
	var page int
	var href string
	page = recoverySourcePage(part, loc)
	_ = json.Unmarshal(loc["href"], &href)
	if len(part.Location) > 0 {
		var location struct {
			Href string `json:"href"`
		}
		if json.Unmarshal(part.Location, &location) == nil && location.Href != "" {
			href = location.Href
		}
	}
	candidates := map[string]bool{}
	switch input := m.(type) {
	case layoutManifest:
		for _, b := range input.Blocks {
			if b.Page == page {
				candidates[b.ID] = true
			}
		}
	case epubTranslationDocument:
		for _, b := range input {
			if strings.Split(b.Location.Href, "#")[0] == strings.Split(href, "#")[0] {
				candidates[b.ID] = true
			}
		}
	}
	var found translationParagraph
	count := 0
	for _, p := range paragraphs {
		matched := false
		// Saved rows are per member block: a renumbered member matches by
		// its own identity and source, never by a joined paragraph's first
		// member and combined hash (#400).
		for _, unit := range p.units() {
			if candidates[unit.BlockID] && (unit.SourceHash == part.SourceHash || (source != "" && strings.Contains(recoveryNormalize(unit.Source), source))) {
				found = translationParagraph{BlockID: unit.BlockID, SourceHash: unit.SourceHash, Source: unit.Source}
				count++
				matched = true
			}
		}
		if !matched && p.joined() && candidates[p.BlockID] && source != "" && strings.Contains(recoveryNormalize(p.Source), source) {
			found = p
			count++
		}
	}
	return found, count == 1
}

func recoverTranslationAnnotation(ctx context.Context, a Annotation, m translationInput, translations []TranslationBlock, previous ...TranslationBlock) (Annotation, bool, bool) {
	var loc map[string]json.RawMessage
	if json.Unmarshal(a.Location, &loc) != nil {
		return a, true, true
	}
	var mark translationMark
	if json.Unmarshal(loc["translation"], &mark) != nil || mark.BlockID == "" {
		return a, true, true
	}
	parts := mark.Ranges
	if len(parts) == 0 {
		parts = []translationMarkRange{mark.translationMarkRange}
		parts[0].Quote = a.Quote
	}
	out := []translationMarkRange{}
	// emit records one recovered part against the row that now owns its
	// sentences, rebuilding its source evidence and navigation geometry.
	emit := func(part translationMarkRange, p translationParagraph, current *TranslationBlock, indexes []int) {
		source, target := "", ""
		for _, i := range indexes {
			source += recoverySentenceSource(current.Sentences[i])
			target += current.Sentences[i].Target
		}
		paragraphTarget := ""
		for _, sentence := range current.Sentences {
			paragraphTarget += sentence.Target
		}
		unchanged := part.SourceText != "" && part.TargetText == paragraphTarget && part.BlockID == p.BlockID && part.SourceHash == p.SourceHash && equalIndexes(part.SentenceIndexes, indexes)
		if !unchanged {
			part.Recovered = true
			part.MatchedQuote = ""
			if !part.WholeSentence {
				part.MatchedQuote = matchRecoveryQuote(ctx, part.Quote, target)
			}
			part.WholeSentence = part.WholeSentence || part.MatchedQuote == ""
		}
		part.BlockID, part.SourceHash, part.SentenceIndexes = p.BlockID, p.SourceHash, indexes
		part.SourceText, part.TargetText = source, paragraphTarget
		// Navigation to a reparsed block must use its current source geometry.
		if input, ok := m.(layoutManifest); ok && len(out) == 0 {
			for _, b := range input.Blocks {
				if b.ID == p.BlockID {
					loc["page"] = json.RawMessage(jsonText(b.Page))
					loc["rects"] = json.RawMessage(jsonText([]any{b.Bounds}))
					break
				}
			}
		}
		if input, ok := m.(epubTranslationDocument); ok {
			for _, b := range input {
				if b.ID == p.BlockID {
					part.Location = json.RawMessage(jsonText(b.Location))
					break
				}
			}
		}
		out = append(out, part)
	}
	findRow := func(blockID, sourceHash string) *TranslationBlock {
		for i := range translations {
			if translations[i].BlockID == blockID && translations[i].SourceHash == sourceHash {
				return &translations[i]
			}
		}
		return nil
	}
	paragraphs := m.translationParagraphs()
	for _, part := range parts {
		p, found := recoveryBlock(part, loc, m)
		if !found {
			if input, ok := m.(layoutManifest); ok {
				page := recoverySourcePage(part, loc)
				for _, incomplete := range input.IncompletePages {
					if incomplete == page {
						return a, true, false
					}
				}
			}
			if input, ok := m.(layoutManifest); ok && len(input.ParsedPages) > 0 {
				page := recoverySourcePage(part, loc)
				parsed := false
				for _, p := range input.ParsedPages {
					if p == page {
						parsed = true
					}
				}
				if !parsed {
					return a, true, false
				}
			}
			continue
		}
		// A part on one member of a virtually joined paragraph is matched
		// against the whole group's rows: a joined retranslation may have
		// moved its sentence into another member (#400).
		if group := joinedGroupContaining(paragraphs, p); group != nil {
			segments, state := recoveryGroupSegments(ctx, part, loc, p, *group, translations)
			switch state {
			case recoveryGroupReady:
				for _, seg := range segments {
					emit(seg.part, seg.p, seg.row, seg.indexes)
				}
				continue
			case recoveryGroupAmbiguous:
				// The source evidence occurs in more than one member
				// and none of them is the member the mark belongs
				// to, so it cannot say where the sentence went.
				// Keep the original attribution rather than guessing
				// the first occurrence; only a renumbered member
				// identity resolved above is refreshed.
				if !p.joined() {
					part.BlockID, part.SourceHash = p.BlockID, p.SourceHash
				}
				out = append(out, part)
				continue
			case recoveryGroupIncomplete:
				return a, true, false
			}
			// recoveryGroupUnavailable: the caller supplied only some of
			// the group's rows (save-time reconciliation passes one), so
			// judge the part by its own row below, as before.
		}
		current := findRow(p.BlockID, p.SourceHash)
		if current == nil || current.Status != "complete" || len(current.Sentences) == 0 {
			return a, true, false
		}
		indexes, ambiguous := recoverySentenceIndexes(*current, part.SourceText, part, previous)
		if ambiguous {
			return a, true, false
		}
		// Source-side navigation quotes in historical translated marks can recover
		// the sentence even though their old sentence ordinals cannot be trusted.
		if len(indexes) == 0 {
			var q string
			_ = json.Unmarshal(loc["quote"], &q)
			indexes, ambiguous = recoverySentenceIndexes(*current, q, part, previous)
			if ambiguous {
				return a, true, false
			}
		}
		if len(indexes) == 0 {
			indexes = []int{bestRecoverySentence(ctx, part.Quote, current.Sentences)}
		}
		emit(part, p, current, indexes)
	}
	if len(out) == 0 {
		return a, false, true
	}
	mark.translationMarkRange = out[0]
	mark.Ranges = out
	loc["translation"] = json.RawMessage(jsonText(mark))
	a.Location = json.RawMessage(jsonText(loc))
	return a, true, true
}

// joinedGroupContaining returns the virtually joined paragraph p belongs
// to: p itself when it is the joined paragraph, or the joined paragraph
// one of whose members p stands for. Nil for ordinary paragraphs.
func joinedGroupContaining(paragraphs []translationParagraph, p translationParagraph) *translationParagraph {
	if p.joined() {
		return &p
	}
	for i := range paragraphs {
		if !paragraphs[i].joined() {
			continue
		}
		for _, u := range paragraphs[i].units() {
			if u.BlockID == p.BlockID && u.SourceHash == p.SourceHash {
				return &paragraphs[i]
			}
		}
	}
	return nil
}

const (
	recoveryGroupReady = iota
	recoveryGroupIncomplete
	recoveryGroupUnavailable
	recoveryGroupAmbiguous
)

// recoverySegment is one run of a recovered part's sentences inside a
// single member row of a joined paragraph.
type recoverySegment struct {
	part    translationMarkRange
	p       translationParagraph
	row     *TranslationBlock
	indexes []int
}

// recoveryGroupSegments matches a mark part against the combined sentences
// of a joined paragraph's member rows, so a sentence that moved into
// another member when the group was retranslated still carries its
// annotation (#400). original is the paragraph the part resolved to: the
// member it was made on, or the joined paragraph itself when no single
// member owns it. The state reports whether the group could be judged
// at all: a member row the caller never supplied makes the group
// unavailable, a supplied but unfinished row makes it incomplete, and
// source evidence duplicated across members without a match on the
// original member makes it ambiguous, so the caller keeps the original
// attribution instead of migrating the mark on a guess.
func recoveryGroupSegments(ctx context.Context, part translationMarkRange, loc map[string]json.RawMessage, original, group translationParagraph, translations []TranslationBlock) ([]recoverySegment, int) {
	units := group.units()
	rows := make([]*TranslationBlock, len(units))
	for i, u := range units {
		for j := range translations {
			if translations[j].BlockID == u.BlockID && translations[j].SourceHash == u.SourceHash {
				rows[i] = &translations[j]
				break
			}
		}
		if rows[i] == nil {
			return nil, recoveryGroupUnavailable
		}
	}
	combined := TranslationBlock{}
	owners := []int{}
	offsets := make([]int, len(units))
	for i, row := range rows {
		if row.Status != "complete" {
			return nil, recoveryGroupIncomplete
		}
		offsets[i] = len(combined.Sentences)
		for range row.Sentences {
			owners = append(owners, i)
		}
		combined.Sentences = append(combined.Sentences, row.Sentences...)
	}
	if len(combined.Sentences) == 0 {
		return nil, recoveryGroupIncomplete
	}
	// The member the mark belongs to, when one does: the paragraph it
	// resolved to, or its own saved identity. A joined paragraph's
	// combined hash matches no member, so it owns no member here.
	owner := -1
	for _, identity := range []translationParagraph{original, {BlockID: part.BlockID, SourceHash: part.SourceHash}} {
		for i, u := range units {
			if u.BlockID == identity.BlockID && u.SourceHash == identity.SourceHash {
				owner = i
			}
		}
		if owner >= 0 {
			break
		}
	}
	// The mark's own sentence indexes, in combined numbering, while they
	// still address sentences of its member.
	own := []int{}
	if owner >= 0 && len(part.SentenceIndexes) > 0 {
		valid := true
		for i, index := range part.SentenceIndexes {
			if index < 0 || index >= len(rows[owner].Sentences) || i > 0 && index <= part.SentenceIndexes[i-1] {
				valid = false
			}
		}
		if valid {
			for _, index := range part.SentenceIndexes {
				own = append(own, offsets[owner]+index)
			}
		}
	}
	// choose picks the occurrence the evidence supports. A match on the
	// original member wins over the same source elsewhere in the group:
	// duplicated source text is not evidence that the sentence moved.
	// Without an original-member match, only a single occurrence in the
	// whole group may carry the mark into another member; duplicated
	// cross-member evidence is ambiguous and must not migrate it.
	choose := func(evidence string, occurrences [][]int) ([]int, bool) {
		if len(own) > 0 {
			source := ""
			for _, index := range own {
				source += recoverySentenceSource(combined.Sentences[index])
			}
			if strings.Contains(recoveryNormalize(source), recoveryNormalize(evidence)) {
				return own, false
			}
		}
		if owner >= 0 {
			mine := [][]int{}
			for _, window := range occurrences {
				inside := true
				for _, index := range window {
					if owners[index] != owner {
						inside = false
					}
				}
				if inside {
					mine = append(mine, window)
				}
			}
			if len(mine) == 1 {
				return mine[0], false
			}
			if len(mine) > 1 {
				overlapping := [][]int{}
				for _, window := range mine {
					hit := false
					for _, index := range window {
						for _, ownIndex := range own {
							hit = hit || index == ownIndex
						}
					}
					if hit {
						overlapping = append(overlapping, window)
					}
				}
				if len(overlapping) == 1 {
					return overlapping[0], false
				}
				return nil, true
			}
		}
		if len(occurrences) == 1 {
			return occurrences[0], false
		}
		return nil, true
	}
	var q string
	_ = json.Unmarshal(loc["quote"], &q)
	indexes := []int(nil)
	for _, evidence := range []string{part.SourceText, q} {
		occurrences := recoverySentenceOccurrences(combined, evidence)
		if len(occurrences) == 0 {
			continue
		}
		var ambiguous bool
		indexes, ambiguous = choose(evidence, occurrences)
		if ambiguous {
			return nil, recoveryGroupAmbiguous
		}
		break
	}
	if len(indexes) == 0 {
		// No exact source evidence left. A quote still sitting in the
		// mark's own sentences keeps it there; only then does the fuzzy
		// target match get to move it.
		if len(own) > 0 && part.Quote != "" {
			target := ""
			for _, index := range own {
				target += combined.Sentences[index].Target
			}
			if strings.Contains(target, part.Quote) {
				indexes = own
			}
		}
	}
	if len(indexes) == 0 {
		indexes = []int{bestRecoverySentence(ctx, part.Quote, combined.Sentences)}
	}
	segments := []recoverySegment{}
	for start := 0; start < len(indexes); {
		owner := owners[indexes[start]]
		end := start
		local := []int{}
		for end < len(indexes) && owners[indexes[end]] == owner {
			local = append(local, indexes[end]-offsets[owner])
			end++
		}
		segments = append(segments, recoverySegment{
			part:    part,
			p:       translationParagraph{BlockID: units[owner].BlockID, SourceHash: units[owner].SourceHash, Source: units[owner].Source},
			row:     rows[owner],
			indexes: local,
		})
		start = end
	}
	return segments, recoveryGroupReady
}

func equalIndexes(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// Capture while the old translation still exists. This also covers annotations
// made by older clients which do not send sentence context yet.
func enrichTranslationAnnotation(a Annotation, translations []TranslationBlock) Annotation {
	var loc map[string]json.RawMessage
	if json.Unmarshal(a.Location, &loc) != nil {
		return a
	}
	var mark translationMark
	if json.Unmarshal(loc["translation"], &mark) != nil || mark.BlockID == "" {
		return a
	}
	if len(mark.Ranges) == 0 {
		mark.Ranges = []translationMarkRange{mark.translationMarkRange}
		mark.Ranges[0].Quote = a.Quote
	}
	for i := range mark.Ranges {
		part := &mark.Ranges[i]
		if part.SourceText != "" {
			continue
		}
		for _, t := range translations {
			if t.BlockID != part.BlockID || t.SourceHash != part.SourceHash || t.Status != "complete" {
				continue
			}
			source, target := "", ""
			for _, index := range part.SentenceIndexes {
				if index >= 0 && index < len(t.Sentences) {
					source += recoverySentenceSource(t.Sentences[index])
					target += t.Sentences[index].Target
				}
			}
			// Old indices are evidence only while their saved quote still
			// occurs in that sentence. Already-stale marks use source lookup.
			if part.Quote != "" && strings.Contains(target, part.Quote) {
				part.SourceText = source
				for _, sentence := range t.Sentences {
					part.TargetText += sentence.Target
				}
				part.WholeSentence = recoveryNormalize(part.Quote) == recoveryNormalize(target)
			}
		}
	}
	mark.translationMarkRange = mark.Ranges[0]
	loc["translation"] = json.RawMessage(jsonText(mark))
	a.Location = json.RawMessage(jsonText(loc))
	return a
}
func captureAnnotationAnchors(tx *sql.Tx, document string, translations []TranslationBlock) error {
	rows, err := annotationSnapshot(tx, document)
	if err != nil {
		return err
	}
	for key, body := range rows {
		var a Annotation
		if err = json.Unmarshal([]byte(body), &a); err != nil {
			return err
		}
		a = enrichTranslationAnnotation(a, translations)
		if _, err = tx.Exec("UPDATE annotations SET body=? WHERE id=? AND document_id=?", jsonText(a), key, document); err != nil {
			return err
		}
	}
	return nil
}

func recoverySourcePage(part translationMarkRange, loc map[string]json.RawMessage) int {
	var page int
	_ = json.Unmarshal(loc["page"], &page)
	// PDF block identifiers encode their page, including later pages in a
	// multi-paragraph selection whose top-level location names only the first.
	if blockIDPattern.MatchString(part.BlockID) {
		prefix, _, _ := strings.Cut(part.BlockID, "-")
		if n, err := strconv.Atoi(strings.TrimPrefix(prefix, "p")); err == nil {
			return n
		}
	}
	return page
}

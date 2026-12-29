package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
)

func splitsPDFGroup(m layoutManifest, rows []TranslationBlock) bool {
	selected := map[string]bool{}
	for _, b := range m.Blocks {
		selected[b.ID] = true
	}
	for _, row := range rows {
		if selected[row.BlockID] && row.Group != nil {
			for _, member := range row.Group.Members {
				if !selected[member] {
					return true
				}
			}
		}
	}
	return false
}

type pdfSourceIndex map[string]pdfOrder

func (m layoutManifest) pdfSourceIndex() pdfSourceIndex {
	order := m.fullOrder()
	blocks := make(pdfSourceIndex, len(order))
	for i := range order {
		blocks[order[i].ID] = order[i:]
	}
	return blocks
}

func (blocks pdfSourceIndex) hash(id string) string {
	if order := blocks[id]; len(order) > 0 {
		return translationHash(translationSource(order[0]))
	}
	return ""
}

// A follower with no sentences is meaningful only in the same revision as
// its owner. Validate against the unfiltered manifest, even on a page read.
func invalidatePDFGroups(m layoutManifest, saved map[string]TranslationBlock) {
	var blocks pdfSourceIndex
	checked := map[string]bool{}
	for key, row := range saved {
		if row.Status != "complete" && row.Status != "failed" {
			continue
		}
		g := row.Group
		if g == nil {
			if row.Status == "complete" && row.Conversion == "" && len(row.Sentences) == 0 && row.FormulaMarkdown == "" && row.TableMarkdown == "" {
				delete(saved, key)
			}
			continue
		}
		if len(g.Members) < 2 || g.Generation == "" || !slices.Contains(g.Members, row.BlockID) {
			delete(saved, key)
			continue
		}
		if checked[g.Generation] {
			continue
		}
		checked[g.Generation] = true
		if blocks == nil {
			blocks = m.pdfSourceIndex()
		}
		valid := true
		for i, member := range g.Members {
			r := saved[member+":"+blocks.hash(member)]
			if r.Group == nil || r.Group.Generation != g.Generation || !slices.Equal(r.Group.Members, g.Members) ||
				i > 0 && blocks[g.Members[i-1]].continuationIndex(member) < 0 || i == 0 && len(r.Sentences) == 0 {
				valid = false
				break
			}
			if i == 0 {
				for _, s := range r.Sentences {
					if len(s.Parts) == 0 {
						valid = false
					}
					for _, p := range s.Parts {
						if order := blocks[p.BlockID]; len(order) == 0 || !slices.Contains(g.Members, p.BlockID) || p.Page != order[0].Page || p.SourceHash != blocks.hash(p.BlockID) {
							valid = false
						}
					}
				}
			}
		}
		if !valid {
			for _, member := range g.Members {
				k := member + ":" + blocks.hash(member)
				if other := saved[k].Group; other != nil && other.Generation == g.Generation {
					delete(saved, k)
				}
			}
		}
	}
}

func (s *Server) savePDFParagraphs(ctx context.Context, document string, input translationInput, staged []*TranslationBlock, attempt string) (err error) {
	reason := "storage"
	defer func() {
		if err != nil {
			s.diagnosticEvent(slog.LevelError, "translation.window_save_failed", "documentId", document, "requestId", requestID(ctx), "phase", "text", "reasonCode", reason, "paragraphs", len(staged))
		}
	}()
	s.annotationMu.Lock()
	defer s.annotationMu.Unlock()
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	if attempt != "" {
		fresh, err := s.readLayout(document)
		if err != nil {
			return err
		}
		blocks := fresh.pdfSourceIndex()
		for _, row := range staged {
			if blocks.hash(row.BlockID) != row.SourceHash {
				reason = "source_changed"
				return errors.New("翻译期间原文已变化")
			}
			if g := row.Group; g != nil && g.Members[0] == row.BlockID {
				for i, member := range g.Members[1:] {
					if !blocks[g.Members[i]].followedBy(member) {
						reason = "order_changed"
						return errors.New("翻译期间段落顺序已变化")
					}
				}
			}
		}
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	current := make([]TranslationBlock, len(staged))
	previous := map[string]TranslationBlock{}
	for i, item := range staged {
		if s.translationPreviews[translationPreviewKey{document, item.BlockID, item.SourceHash}] != item {
			reason = "preview_expired"
			return errors.New("译文预览已失效")
		}
		if attempt != "" {
			var active bool
			if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM translations WHERE document_id=? AND block_id=? AND source_hash=? AND status='running' AND json_extract(body,'$.attemptId')=?)`, document, item.BlockID, item.SourceHash, attempt).Scan(&active); err != nil {
				return err
			}
			if !active {
				reason = "attempt_replaced"
				return errors.New("段落翻译任务已被替换")
			}
		}
		current[i] = *item
		var old string
		err = tx.QueryRow(`SELECT body FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?`, document, item.BlockID, item.SourceHash).Scan(&old)
		if err == nil {
			var row TranslationBlock
			if err = json.Unmarshal([]byte(old), &row); err != nil {
				return err
			}
			previous[row.BlockID] = row
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	changed, err := reconcilePDFWindow(ctx, tx, document, input, current, previous)
	if err != nil {
		return err
	}
	for _, row := range current {
		if _, err = tx.Exec(`INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,'complete',?) ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET status=excluded.status,body=CASE WHEN json_type(translations.body,'$.table')='object' THEN json_set(excluded.body,'$.table',json(json_extract(translations.body,'$.table'))) ELSE excluded.body END`, document, row.BlockID, row.SourceHash, jsonText(row)); err != nil {
			return err
		}
		if _, err = tx.Exec(`DELETE FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?`, document, row.BlockID, row.SourceHash); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`INSERT INTO annotation_recovery(document_id,checked) VALUES(?,0) ON CONFLICT(document_id) DO UPDATE SET checked=0`, document); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		reason = "commit_failed"
		return err
	}
	for _, row := range current {
		delete(s.translationPreviews, translationPreviewKey{document, row.BlockID, row.SourceHash})
	}
	s.publishTranslationEvent(document, translationEvent{window: current})
	if changed {
		s.publishAnnotationChange(document)
	}
	return nil
}

// Reconstruct legacy ranges only if the entire block can be consumed exactly.
// A partial match could bind a repeated quote to the wrong sentence.
func oldPDFParts(old TranslationBlock, p translationParagraph, indexes []int) []pdfSentencePart {
	if old.SourceHash != p.SourceHash || len(indexes) == 0 {
		return nil
	}
	var result []pdfSentencePart
	rest := p.Source
	for i, s := range old.Sentences {
		parts := s.Parts
		if len(parts) == 0 {
			rest = strings.TrimSpace(rest)
			text, ok := consumePDFPart(rest, recoverySentenceSource(s))
			if !ok {
				return nil
			}
			start := utf16Length(p.Source[:len(p.Source)-len(rest)])
			parts = []pdfSentencePart{{BlockID: p.BlockID, SourceHash: p.SourceHash, Start: start, End: start + utf16Length(text)}}
			rest = rest[len(text):]
		}
		if slices.Contains(indexes, i) {
			result = append(result, parts...)
		}
	}
	if len(old.Sentences) > 0 && len(old.Sentences[0].Parts) == 0 && strings.TrimSpace(rest) != "" {
		return nil
	}
	return result
}

func reconcilePDFWindow(ctx context.Context, tx *sql.Tx, document string, input translationInput, current []TranslationBlock, previous map[string]TranslationBlock) (bool, error) {
	if len(previous) == 0 {
		return false, nil
	}
	annotations, err := annotationSnapshot(tx, document)
	if err != nil {
		return false, err
	}
	if len(annotations) == 0 {
		return false, nil
	}
	paragraphs := map[string]translationParagraph{}
	for _, p := range input.translationParagraphs() {
		paragraphs[p.BlockID] = p
	}
	changed := false
	for key, body := range annotations {
		var a Annotation
		var loc map[string]json.RawMessage
		var mark translationMark
		if json.Unmarshal([]byte(body), &a) != nil || json.Unmarshal(a.Location, &loc) != nil || loc["sentenceLink"] != nil || json.Unmarshal(loc["translation"], &mark) != nil {
			continue
		}
		ranges := mark.Ranges
		if len(ranges) == 0 {
			ranges = []translationMarkRange{mark.translationMarkRange}
			ranges[0].Quote = a.Quote
		}
		var out []translationMarkRange
		updated := false
		for _, r := range ranges {
			old, ok := previous[r.BlockID]
			if !ok || old.SourceHash != r.SourceHash {
				out = append(out, r)
				continue
			}
			evidence := oldPDFParts(old, paragraphs[r.BlockID], r.SentenceIndexes)
			before := len(out)
			var original, quote string
			for _, i := range r.SentenceIndexes {
				if i < 0 || i >= len(old.Sentences) {
					evidence = nil
					break
				}
				original += recoverySentenceSource(old.Sentences[i])
				quote += old.Sentences[i].Target
			}
			if r.SourceText != "" && recoveryNormalize(original) != recoveryNormalize(r.SourceText) || r.SourceText == "" && (r.Quote == "" || !strings.Contains(quote, r.Quote)) {
				evidence = nil
			}
			if len(evidence) > 0 {
				for _, row := range current {
					part := r
					part.BlockID, part.SourceHash = row.BlockID, row.SourceHash
					part.SentenceIndexes = nil
					part.SourceText, part.TargetText = "", ""
					var target string
					for i, s := range row.Sentences {
						part.TargetText += s.Target
						hit := slices.ContainsFunc(s.Parts, func(p pdfSentencePart) bool {
							return slices.ContainsFunc(evidence, func(o pdfSentencePart) bool {
								return o.BlockID == p.BlockID && o.SourceHash == p.SourceHash && o.Start < p.End && p.Start < o.End
							})
						})
						if hit {
							part.SentenceIndexes = append(part.SentenceIndexes, i)
							part.SourceText += recoverySentenceSource(s)
							target += s.Target
						}
					}
					if len(part.SentenceIndexes) > 0 {
						// Preserve paragraph-relative offsets when a retranslation did
						// not change the rendered text, even for a repeated quote.
						if part.TargetText != r.TargetText || !equalIndexes(part.SentenceIndexes, r.SentenceIndexes) {
							part.Recovered = true
							part.MatchedQuote = ""
							if !part.WholeSentence {
								part.MatchedQuote = matchRecoveryQuote(ctx, part.Quote, target)
							}
							part.WholeSentence = part.WholeSentence || part.MatchedQuote == ""
						}
						out = append(out, part)
						updated = true
					}
				}
			}
			// When one old sentence splits across rows, a unique quoted span
			// takes precedence over whole-sentence fallback on its neighbours.
			if !r.WholeSentence && len(out)-before > 1 {
				match, score := -1, 0
				for i := before; i < len(out); i++ {
					if out[i].WholeSentence {
						continue
					}
					rank := 1
					if !out[i].Recovered || out[i].MatchedQuote == r.Quote {
						rank = 2
					}
					if rank > score {
						match, score = i, rank
					} else if rank == score {
						match = -1
					}
				}
				if score > 0 {
					if match >= 0 {
						out[before] = out[match]
					} else {
						out[before] = r
					}
					out = out[:before+1]
				}
			}
			if before == len(out) {
				out = append(out, r)
			}
		}
		if !updated {
			continue
		}
		mark.translationMarkRange, mark.Ranges = out[0], out
		loc["translation"] = json.RawMessage(jsonText(mark))
		if m, ok := input.(layoutManifest); ok && len(out[0].SentenceIndexes) > 0 {
			firstBlock := ""
			for _, row := range current {
				i := out[0].SentenceIndexes[0]
				if row.BlockID == out[0].BlockID && i >= 0 && i < len(row.Sentences) && len(row.Sentences[i].Parts) > 0 {
					firstBlock = row.Sentences[i].Parts[0].BlockID
					break
				}
			}
			for _, b := range m.Blocks {
				if b.ID == firstBlock {
					loc["page"] = json.RawMessage(jsonText(b.Page))
					loc["rects"] = json.RawMessage(jsonText([]any{b.Bounds}))
					break
				}
			}
		}
		a.Location = json.RawMessage(jsonText(loc))
		if _, err = tx.Exec(`UPDATE annotations SET body=? WHERE document_id=? AND id=?`, jsonText(a), document, key); err != nil {
			return false, err
		}
		changed = true
	}
	return changed, nil
}

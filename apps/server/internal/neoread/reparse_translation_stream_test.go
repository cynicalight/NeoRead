package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func nextReparseStreamData(t *testing.T, scan *bufio.Scanner) string {
	t.Helper()
	for scan.Scan() {
		if strings.HasPrefix(scan.Text(), "data: ") {
			return strings.TrimPrefix(scan.Text(), "data: ")
		}
	}
	t.Fatal("translation stream ended", scan.Err())
	return ""
}

func openReparseTranslationStream(t *testing.T, server *httptest.Server, href string) (*http.Response, *bufio.Scanner) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "GET", server.URL+"/api/documents/doc/translations/stream"+href, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer test-secret")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { response.Body.Close() })
	if response.StatusCode != 200 {
		t.Fatal(response.StatusCode)
	}
	return response, bufio.NewScanner(response.Body)
}

func TestReparseStreamRejectsReusedBlockFromNewSourceGeneration(t *testing.T) {
	for _, library := range []string{"papers", "books"} {
		t.Run(library, func(t *testing.T) {
			s, _, old := translationFixture(t)
			if _, err := s.Store.DB.Exec("UPDATE documents SET library=? WHERE id='doc'", library); err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(s.Handler())
			t.Cleanup(server.Close)
			_, scan := openReparseTranslationStream(t, server, "")
			nextReparseStreamData(t, scan)
			fresh := old
			fresh.Blocks = append([]PDFBlock(nil), old.Blocks...)
			fresh.Blocks[0].Text = "New generation with the same block ID."
			if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(fresh)), 0600); err != nil {
				t.Fatal(err)
			}
			newItem := newTranslation(fresh.Blocks[0])
			newItem.Status = "complete"
			newItem.Sentences = []TranslationSentence{{Source: fresh.Blocks[0].Text, Target: "新版本译文"}}
			if err := s.saveTranslation("doc", newItem); err != nil {
				t.Fatal(err)
			}
			oldItem := newTranslation(old.Blocks[0])
			oldItem.Status = "complete"
			oldItem.Sentences = []TranslationSentence{{Source: old.Blocks[0].Text, Target: "同版本更新"}}
			if err := s.saveTranslation("doc", oldItem); err != nil {
				t.Fatal(err)
			}
			var got TranslationBlock
			if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &got); err != nil || got.SourceHash != oldItem.SourceHash || got.Sentences[0].Target != "同版本更新" {
				t.Fatal("new generation leaked into the old source connection", got, err)
			}
			added := fresh.Blocks[0]
			added.ID = "p2-b1"
			added.Page = 2
			fresh.Pages = max(fresh.Pages, 2)
			fresh.Blocks = append(fresh.Blocks, added)
			if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(fresh)), 0600); err != nil {
				t.Fatal(err)
			}
			addedItem := newTranslation(added)
			addedItem.Status = "running"
			if err := s.saveTranslation("doc", addedItem); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &got); err != nil || got.BlockID != "p2-b1" {
				t.Fatal("incremental book layout block was filtered", got, err)
			}
			_, newScan := openReparseTranslationStream(t, server, "")
			var snapshot []TranslationBlock
			if err := json.Unmarshal([]byte(nextReparseStreamData(t, newScan)), &snapshot); err != nil || snapshot[0].SourceHash != newItem.SourceHash || snapshot[0].Sentences[0].Target != "新版本译文" {
				t.Fatal("reconnection did not adopt the new source generation", snapshot, err)
			}
		})
	}
}

func TestStreamNewCaptionedTable(t *testing.T) {
	for _, query := range []string{"", "?preview=1"} {
		for _, first := range []string{"caption", "conversion"} {
			t.Run(first+query, func(t *testing.T) {
				s, _, m := formulaFixture(t)
				if _, err := s.Store.DB.Exec("UPDATE documents SET library='books' WHERE id='doc'"); err != nil {
					t.Fatal(err)
				}
				table := m.Blocks[1]
				path := filepath.Join(s.analysisDir("doc"), "manifest.json")
				initial := m
				initial.Blocks = nil
				if err := os.WriteFile(path, []byte(jsonText(initial)), 0600); err != nil {
					t.Fatal(err)
				}
				server := httptest.NewServer(s.Handler())
				t.Cleanup(server.Close)
				_, scan := openReparseTranslationStream(t, server, query)
				if got := nextReparseStreamData(t, scan); got != "[]" {
					t.Fatal(got)
				}
				m.Blocks = m.Blocks[1:]
				if err := os.WriteFile(path, []byte(jsonText(m)), 0600); err != nil {
					t.Fatal(err)
				}
				caption := newTranslation(table)
				conv, _ := conversionItem(table)
				check := func(status, tableStatus, markdown string) {
					t.Helper()
					var row TranslationBlock
					if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &row); err != nil || row.SourceHash != caption.SourceHash || row.Status != status || row.Table == nil || row.Table.Status != tableStatus || row.Table.Markdown != markdown {
						t.Fatal("wrong composed table", row, row.Table, err)
					}
				}
				stale := caption
				stale.SourceHash = translationHash("obsolete caption")
				s.translationMu.Lock()
				s.publishTranslation("doc", stale)
				s.translationMu.Unlock()
				if first == "caption" {
					if err := s.publishParsedTranslations("doc", m, table.Page, table.Page); err != nil {
						t.Fatal(err)
					}
					check("idle", "idle", "")
				}
				preview := caption
				preview.Sentences = []TranslationSentence{{Source: table.Caption, Target: "暂译"}}
				if first == "caption" {
					s.previewTranslation("doc", &preview)
				}
				readPreview := func(withdrawn bool) {
					t.Helper()
					if query == "" {
						return
					}
					var row TranslationBlock
					if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &row); err != nil || row.Status != "" || row.SourceHash != caption.SourceHash || (withdrawn && len(row.Sentences) != 0) || (!withdrawn && (len(row.Sentences) != 1 || row.Sentences[0].Target != "暂译")) {
						t.Fatal("wrong preview", row, err)
					}
				}
				if first == "caption" {
					readPreview(false)
				}
				conv.Status = "running"
				if err := s.saveConversionRow("doc", conv); err != nil {
					t.Fatal(err)
				}
				check("idle", "running", "")
				if first == "conversion" {
					s.previewTranslation("doc", &preview)
					readPreview(false)
				}
				stale = conv
				stale.SourceHash = translationHash("obsolete image")
				s.translationMu.Lock()
				s.publishTranslation("doc", stale)
				s.translationMu.Unlock()
				conv.Status, conv.TableMarkdown = "complete", tableResult
				if err := s.saveConversionRow("doc", conv); err != nil {
					t.Fatal(err)
				}
				check("idle", "complete", tableResult)
				_, scan = openReparseTranslationStream(t, server, query)
				var snapshot []TranslationBlock
				if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &snapshot); err != nil || len(snapshot) != 1 || snapshot[0].SourceHash != caption.SourceHash || snapshot[0].Table == nil || snapshot[0].Table.Markdown != tableResult || len(snapshot[0].Sentences) != 0 {
					t.Fatal("bad reconnect snapshot", snapshot, err)
				}
				readPreview(false)
				s.withdrawTranslationPreviews("doc", []*TranslationBlock{&preview})
				readPreview(true)
				caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "正式标题"}}
				if err := s.saveTranslation("doc", caption); err != nil {
					t.Fatal(err)
				}
				check("complete", "complete", tableResult)
			})
		}
	}
}
func TestReparseStreamRetainsEPUBChapterScopeAndSourceHash(t *testing.T) {
	s, blocks := epubRangeFixture(t, nil)
	server := httptest.NewServer(s.Handler())
	t.Cleanup(server.Close)
	_, scan := openReparseTranslationStream(t, server, "?href=a.xhtml")
	nextReparseStreamData(t, scan)
	outside := TranslationBlock{BlockID: blocks[4].ID, SourceHash: translationHash(blocks[4].Text), Status: "running", Sentences: []TranslationSentence{}}
	if err := s.saveTranslation("doc", outside); err != nil {
		t.Fatal(err)
	}
	changed := TranslationBlock{BlockID: blocks[1].ID, SourceHash: translationHash("Different chapter source."), Status: "running", Sentences: []TranslationSentence{}}
	if err := s.saveTranslation("doc", changed); err != nil {
		t.Fatal(err)
	}
	valid := TranslationBlock{BlockID: blocks[1].ID, SourceHash: translationHash(blocks[1].Text), Status: "running", Sentences: []TranslationSentence{}}
	if err := s.saveTranslation("doc", valid); err != nil {
		t.Fatal(err)
	}
	var got TranslationBlock
	if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &got); err != nil || got.BlockID != valid.BlockID || got.SourceHash != valid.SourceHash {
		t.Fatal("EPUB chapter stream accepted a different source or chapter", got, err)
	}
}

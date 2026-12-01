package neoread

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

func fakeTranslationCrop(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	pngPath := filepath.Join(dir, "crop.png")
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 20, 20))); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pngPath, data.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	body := `while [ $# -gt 0 ]; do
  case "$1" in
    --output) out="$2"; shift;;
    --pages) page="$2"; shift;;
    --crop) crop="$2"; shift;;
  esac
  shift
done
[ "$page" = 1 ] && [ -n "$crop" ] || exit 1
cp "$NEOREAD_TEST_PARAGRAPH_CROP" "$out/page-$page.png"
`
	if err := os.WriteFile(filepath.Join(dir, "render-pages.mjs"), []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_TEST_PARAGRAPH_CROP", pngPath)
	t.Setenv("NEOREAD_NODE", "/bin/sh")
	t.Setenv("NEOREAD_PROCESSOR", filepath.Join(dir, "main.mjs"))
}

func TestPDFParagraphVisionRecovery(t *testing.T) {
	for _, tc := range []struct {
		name, source, corrected, target, recognized              string
		misaligned, keepToken, rejectVision, blocked, unverified bool
	}{
		{
			name: "missing glyph and split word", source: "The confi dence interval is 1o.",
			corrected: `The confidence interval is $1\sigma$.`, target: `置信区间为 $1\sigma$。`,
		},
		{
			name: "transcribe and protect formula", source: "The threshold is 𝜏.",
			corrected: `The threshold is $\tau$.`, target: `结果为 $\tau$。`,
			recognized: `\tau`, keepToken: true,
		},
		{
			name: "protected translation drops token", source: `The totals satisfy $|T| =_k |B_k|$.`,
			corrected: `The totals satisfy $|T| = \sum_k |B_k|$.`, target: `总数满足 $|T| = \sum_k |B_k|$。`,
			recognized: `|T| =_k |B_k|`,
		},
		{
			name: "unmatched prose with a detectable formula", source: `The con fidence interval is $1\sigma$.`,
			corrected: `The confidence interval is $1\sigma$.`, target: `置信区间为 $1\sigma$。`,
			misaligned: true,
		},
		{
			name: "invalid output keeps prior translation", source: "The confi dence interval is 1o.",
			corrected: `The confidence interval is $1\sigma$.`, target: `置信区间为 $1\tau$。`,
			rejectVision: true,
		},
		{
			name: "verified connection rejected", source: "The confi dence interval is 1o.",
			blocked: true,
		},
		{
			name: "unverified connection is skipped", source: "The confi dence interval is 1o.",
			unverified: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, p, m := translationFixture(t)
			m.Blocks = m.Blocks[:1]
			m.Blocks[0].Text = tc.source + " The sample is fixed."
			m.Blocks[0].Bounds = pdfPageBounds{X: 0.1, Y: 0.2, Width: 0.7, Height: 0.2}
			if err := atomicFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m))); err != nil {
				t.Fatal(err)
			}
			fakeTranslationCrop(t)
			var imageCalls, textCalls atomic.Int32
			imageAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var input map[string]any
				if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
					t.Error(err)
					return
				}
				if !strings.Contains(jsonText(input), "data:image/png;base64,") {
					t.Error("visual recovery received no screenshot")
				}
				call := imageCalls.Add(1)
				if tc.blocked {
					w.WriteHeader(http.StatusUnauthorized)
					_, _ = w.Write([]byte(`{"error":{"message":"invalid API key","type":"invalid_api_key"}}`))
					return
				}
				if call == 1 && tc.recognized != "" {
					writeAPIReply(w, jsonText(map[string]any{"formulas": []map[string]any{{"index": 0, "latex": tc.recognized}}}))
					return
				}
				// Deliberately shuffled to exercise the explicit source indices.
				writeAPIReply(w, jsonText(map[string]any{"sentences": []map[string]any{
					{"sourceIndex": 1, "source": "The sample is fixed.", "target": "样本是固定的。"},
					{"sourceIndex": 0, "source": tc.corrected, "target": tc.target},
				}}))
			}))
			defer imageAPI.Close()
			textAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				call := textCalls.Add(1)
				para := readTranslationInput(t, r).Batch.Paragraphs[0]
				parts := translationSentenceParts(para.Source)
				first := strings.TrimSpace(parts[0])
				target := `结果为 $\alpha$。`
				if tc.misaligned {
					first = "XXXXXXXXXXX."
				}
				if call > 2 {
					token := regexp.MustCompile(`NEOREAD_MATH_[a-f0-9]+_0_END`).FindString(first)
					if token == "" {
						t.Error("third text request exposed the formula")
					}
					target = "结果中没有公式。"
					if tc.keepToken {
						target = "结果为 " + token + "。"
					}
				}
				writeAPIReply(w, jsonText(map[string]any{"blockId": para.BlockID, "sentences": []TranslationSentence{
					{Source: first, Target: target},
					{Source: parts[1], Target: "样本是固定的。"},
				}})+"\n")
			}))
			defer textAPI.Close()
			configureFormulaTest(t, s, textAPI.URL, imageAPI.URL)
			if tc.unverified {
				config := s.aiConfig()
				delete(config.Capabilities, "image-api")
				if err := s.writeAIConfig(config); err != nil {
					t.Fatal(err)
				}
			}
			var diagnosticOutput string
			if tc.rejectVision {
				previous := newTranslation(m.Blocks[0])
				previous.Status = "complete"
				previous.Sentences = []TranslationSentence{{Source: tc.source, Target: "已保存译文。"}}
				if err := s.saveTranslation("doc", previous, m); err != nil {
					t.Fatal(err)
				}
				if err := s.queueRetranslation(p, m, translationRunOptions{}); err != nil {
					t.Fatal(err)
				}
				diagnosticOutput = t.TempDir()
				logs, err := diagnostics.New(diagnosticOutput, "paragraph-vision")
				if err != nil {
					t.Fatal(err)
				}
				s.SetDiagnostics(logs)
			}
			doc, err := s.Store.Document("doc")
			if err != nil {
				t.Fatal(err)
			}
			service := s.taskGenerationService(s.aiConfig(), taskTranslation)
			batch := translationBatch{Paragraphs: m.translationParagraphs()}
			err = s.translateBatch(t.Context(), doc, m, batch, service, func() {})
			var blocked agentBlockedError
			if tc.blocked {
				if !errors.As(err, &blocked) || errorKind(err) != ErrorAuthentication {
					t.Fatalf("expected pending agent wait, got %v", err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			items, err := s.translations(doc.ID, m)
			if err != nil || len(items) != 1 {
				t.Fatal(items, err)
			}
			item := items[0]
			if tc.rejectVision {
				visible, err := s.visibleTranslations(doc.ID, m)
				if err != nil || item.Status != "failed" || len(visible) != 1 || len(visible[0].Sentences) != 1 || visible[0].Sentences[0].Target != "已保存译文。" {
					t.Fatal("failed recovery replaced the previous translation", items, visible, err)
				}
				files, err := filepath.Glob(filepath.Join(diagnosticOutput, "*.jsonl"))
				if err != nil || len(files) != 1 {
					t.Fatal(files, err)
				}
				log, err := os.ReadFile(files[0])
				if err != nil || !bytes.Contains(log, []byte(`"event":"translation.math_recovery.finished"`)) || !bytes.Contains(log, []byte(`"phase":"vision_translation"`)) ||
					!bytes.Contains(log, []byte(`"errorCode":"protocol"`)) || bytes.Contains(log, []byte(tc.source)) || bytes.Contains(log, []byte(tc.target)) {
					t.Fatal("unsafe or incomplete diagnostic fields", err)
				}
				return
			}
			if tc.blocked {
				if item.Status != "pending" {
					t.Fatal(item)
				}
				return
			}
			if tc.unverified {
				if imageCalls.Load() != 0 || item.Status != "failed" || !strings.Contains(item.Error, "验证图片理解") {
					t.Fatal(imageCalls.Load(), item)
				}
				return
			}
			if item.Status != "complete" || len(item.Sentences) != 2 || item.SourceHash != batch.Paragraphs[0].SourceHash {
				t.Fatal(item)
			}
			if pair := item.Sentences[0]; pair.Source != tc.corrected || pair.Target != tc.target || pair.Anchor != tc.source || !pair.SourceFromImage {
				t.Fatal("lost visual transcription or original anchor", pair)
			}
			wantTexts, wantImages := int32(2), int32(1)
			if tc.recognized != "" {
				wantTexts++
				if !tc.keepToken {
					wantImages++
				}
			}
			if textCalls.Load() != wantTexts || imageCalls.Load() != wantImages {
				t.Fatal("unexpected recovery calls", textCalls.Load(), imageCalls.Load())
			}
		})
	}
}

func TestPDFParagraphVisionRejectsIndexAndFormulaChanges(t *testing.T) {
	originals := []string{`The response is $a_1$.`, "The sample is fixed."}
	valid := `{"sentences":[{"sourceIndex":0,"source":"The response is $a_1$.","target":"响应为 $a_1$。"},{"sourceIndex":1,"source":"The sample is fixed.","target":"样本是固定的。"}]}`
	for _, invalid := range []string{
		strings.Replace(valid, "响应为 $a_1$", "响应为 $a_2$", 1),
		strings.ReplaceAll(valid, " $a_1$", ""),
		strings.Replace(valid, `"sourceIndex":1`, `"sourceIndex":0`, 1),
		strings.Replace(valid, "The sample is fixed.", "Unrelated content was fabricated.", 1),
	} {
		if _, err := parseMathCropTranslation(invalid, originals); err == nil || errorKind(err) != ErrorProtocol {
			t.Fatal("accepts invalid screenshot translation", invalid, err)
		}
	}
	originals[0] = "The response is $a_1$ and $b_2$."
	if _, err := parseMathCropTranslation(valid, originals); err == nil || errorKind(err) != ErrorProtocol {
		t.Fatal("accepts dropping one of two known inline formulas from both sides", err)
	}
}

package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDocumentLanguageConservativeSamples(t *testing.T) {
	chinese := strings.Repeat("本章介绍数据处理方法以及相关实验结果，保留 API 和 HTTP 术语。", 20)
	english := strings.Repeat("This chapter explains the processing method and the experimental results. ", 20)
	japanese := strings.Repeat("本章では情報処理の方法と実験結果について説明します。", 25)
	// Real paragraph shape: more Latin letters than Han characters, but far fewer words.
	citation := strings.Repeat("1999 年，美国工程院院士 Eric A.Brewer 发表了论文《Harvest, Yield, and Scalable Tolerant Systems》，提出了一致性与可用性的权衡。", 4)
	englishQuote := strings.Repeat("The engineer Zhang Wei, known as 张伟 in the original paper, explained why the system kept serving requests during partitions. ", 4)
	for _, test := range []struct {
		name, metadata, target string
		samples                [][]string
		want                   bool
	}{
		{"Chinese technical prose", "", "zh", [][]string{{chinese}}, true},
		{"Chinese family", "zh-CN", "zh", [][]string{{chinese}}, true},
		{"wrong Chinese metadata", "zh", "zh", [][]string{{english}}, false},
		{"Japanese is not Chinese", "", "zh", [][]string{{japanese}}, false},
		{"English with metadata", "en-US", "en", [][]string{{english}}, true},
		{"Chinese metadata on English prose", "zh", "en", [][]string{{english}}, false},
		{"Latin without metadata", "", "en", [][]string{{english}}, false},
		{"single location among several", "zh", "zh", [][]string{{chinese}, {}}, false},
		{"front matter without text", "", "zh", [][]string{{}, {}, {chinese}, {chinese}, {chinese}}, true},
		{"front matter and a foreign chapter", "", "zh", [][]string{{}, {chinese}, {english}}, false},
		{"foreign chapter", "zh", "zh", [][]string{{chinese}, {chinese}, {english}}, false},
		{"one foreign chapter in five", "zh", "zh", [][]string{{chinese}, {chinese}, {english}, {chinese}, {chinese}}, true},
		{"two foreign chapters in five", "zh", "zh", [][]string{{chinese}, {english}, {english}, {chinese}, {chinese}}, false},
		{"Chinese quoting an English title", "zh", "zh", [][]string{{citation}, {citation}}, true},
		{"English quoting a Chinese name", "en", "en", [][]string{{englishQuote}, {englishQuote}}, true},
		{"short evidence", "zh", "zh", [][]string{{"这是很短的一句话。"}}, false},
		{"code", "en", "en", [][]string{{strings.Repeat("function fetch() { return value; }", 30)}}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := estimateLanguage(test.samples, test.metadata, test.target)
			if got.SameLanguage != test.want {
				t.Fatalf("%+v", got)
			}
		})
	}
}

func TestPDFLanguageCacheRefreshesAfterParseAndLanguageChange(t *testing.T) {
	s, _, m := translationFixture(t)
	read := func() languageEstimate {
		t.Helper()
		out := request(t, s, "GET", "/api/documents/doc/language", nil)
		var result languageEstimate
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &result) != nil {
			t.Fatal(out.Code, out.Body.String())
		}
		return result
	}
	if read().SameLanguage {
		t.Fatal("short text must remain uncertain")
	}
	// Every sampled page must carry body text; a one-page layout samples once.
	m.Pages = 1
	m.Blocks = m.Blocks[:1]
	m.Blocks[0].Text = strings.Repeat("这是足够长的中文正文，用来说明文档的主要语言以及抽样判断结果。", 25)
	data, _ := json.Marshal(m)
	if err := atomicFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data); err != nil {
		t.Fatal(err)
	}
	if !read().SameLanguage || !read().SameLanguage {
		t.Fatal("new parse or cached result missing")
	}
	reparseSettings(t, s, `{"primaryLanguage":"en"}`)
	if got := read(); got.SameLanguage {
		t.Fatal(got)
	}
	// A language the reader chose but has not saved yet wins over the setting.
	out := request(t, s, "GET", "/api/documents/doc/language?language=zh", nil)
	var chosen languageEstimate
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &chosen) != nil || !chosen.SameLanguage {
		t.Fatal("requested language ignored", out.Body.String())
	}
}

func TestEPUBLanguageOnlyReadsSampledChapters(t *testing.T) {
	s := testServer(t)
	out := upload(t, s, "the-art-of-reading.epub", sample(t, "the-art-of-reading.epub"))
	var d Document
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &d) != nil {
		t.Fatal(out.Body.String())
	}
	root := filepath.Join(s.Store.Root, "cache", d.ID)
	m, err := s.readerManifest(d.ID)
	if err != nil {
		t.Fatal(err)
	}
	m.ReadingOrder = nil
	for i := range 10 {
		href := string(rune('a'+i)) + ".xhtml"
		m.ReadingOrder = append(m.ReadingOrder, epubReaderLink{Href: href, Type: "application/xhtml+xml"})
		// Only sampled chapters exist. Full-book text extraction would fail.
		if i%2 == 1 {
			body := "<html><body><p>" + strings.Repeat("这是中文正文的一个段落，介绍相关的技术内容以及应用方法。", 25) + "</p></body></html>"
			if err := os.WriteFile(filepath.Join(root, href), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	data, _ := json.Marshal(m)
	if err := atomicFile(filepath.Join(root, "manifest.json"), data); err != nil {
		t.Fatal(err)
	}
	out = request(t, s, "GET", "/api/documents/"+d.ID+"/language", nil)
	var got languageEstimate
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &got) != nil || !got.SameLanguage || got.Samples != 5 {
		t.Fatal(out.Code, out.Body.String())
	}
	// A tokenizer failure after some valid prose must not turn into a positive
	// decision, even if the partial sample alone looks Chinese.
	partial := "<html><body><p>" + strings.Repeat("这是中文正文的一个段落，介绍相关的技术内容以及应用方法。", 12) + "</p><pre>" + strings.Repeat("x", 70<<10) + "</pre></body></html>"
	if err := os.WriteFile(filepath.Join(root, "b.xhtml"), []byte(partial), 0600); err != nil {
		t.Fatal(err)
	}
	out = request(t, s, "GET", "/api/documents/"+d.ID+"/language", nil)
	if json.Unmarshal(out.Body.Bytes(), &got) != nil || got.SameLanguage {
		t.Fatal("partial failed sample hid controls", out.Body.String())
	}
}

func TestPrimaryLanguageSkipsAutomaticTranslation(t *testing.T) {
	chinese := strings.Repeat("本章介绍数据处理方法以及相关实验结果，保留 API 和 HTTP 术语。", 20)
	english := strings.Repeat("This chapter explains the processing method and the experimental results. ", 20)
	for _, tc := range []struct {
		name, text, metadata, settings string
		manual                         bool
	}{
		{"chinese-reader-chinese-paper", chinese, "", `{"autoTranslateMaxPages":150}`, true},
		{"english-reader-chinese-paper", chinese, "", `{"primaryLanguage":"en","autoTranslateMaxPages":150}`, false},
		{"english-reader-english-paper", english, "en-US", `{"primaryLanguage":"en","autoTranslateMaxPages":150}`, true},
		{"chinese-reader-english-paper", english, "en-US", `{"autoTranslateMaxPages":150}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := processingFixture(t)
			reparseSettings(t, s, tc.settings)
			if tc.metadata != "" {
				if _, err := s.Store.DB.Exec("UPDATE documents SET metadata=? WHERE id='doc'", `{"language":"`+tc.metadata+`"}`); err != nil {
					t.Fatal(err)
				}
			}
			p := importedProcessing("doc", "papers", tc.settings)
			if p.AutoTranslateMaxPages == nil || *p.AutoTranslateMaxPages != 150 {
				t.Fatalf("fixture did not authorize automatic translation: %+v", p.AutoTranslateMaxPages)
			}
			block := PDFBlock{ID: "p1-b1", Page: 1, Label: "text", Text: tc.text}
			block.Bounds.Width, block.Bounds.Height = .5, .5
			data, _ := json.Marshal(layoutManifest{Pages: 1, Blocks: []PDFBlock{block}})
			if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
				t.Fatal(err)
			}
			if err := s.Store.saveProcessing(p); err != nil {
				t.Fatal(err)
			}
			if err := s.learnPDF(context.Background(), &p); err != nil {
				t.Fatal(err)
			}
			if p.ManualTranslation != tc.manual {
				t.Fatalf("manual decision wrong: %+v", p)
			}
			if tc.manual {
				if p.Enabled || p.Status != "paused" || p.Translating.Status != "paused" {
					t.Fatalf("automatic translation was not skipped: %+v", p)
				}
				return
			}
			if !p.Enabled || p.Translating.Status != "queued" {
				t.Fatalf("authorized paper was not queued: %+v", p)
			}
		})
	}
}

// A requested reparse is explicit, so the first language never cancels it.
func TestPrimaryLanguageKeepsExplicitReparse(t *testing.T) {
	s, _ := processingFixture(t)
	reparseSettings(t, s, `{"autoTranslateMaxPages":150}`)
	p := importedProcessing("doc", "papers", `{"autoTranslateMaxPages":150}`)
	p.Retranslating = true
	block := PDFBlock{ID: "p1-b1", Page: 1, Label: "text", Text: strings.Repeat("这是足够长的中文正文，用来说明文档的主要语言以及抽样判断结果。", 25)}
	block.Bounds.Width, block.Bounds.Height = .5, .5
	data, _ := json.Marshal(layoutManifest{Pages: 1, Blocks: []PDFBlock{block}})
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	if err := s.learnPDF(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	if p.ManualTranslation || !p.Enabled || p.Translating.Status != "queued" {
		t.Fatalf("explicit reparse was gated: %+v", p)
	}
}

func TestPrimaryLanguageSettingsValidation(t *testing.T) {
	s := testServer(t)
	for _, value := range []string{`"zh-CN"`, `"ja"`, `"EN"`, `1`, `true`, `null`, `""`} {
		w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"primaryLanguage":`+value+`}`))
		if w.Code != 400 {
			t.Fatalf("accepted invalid language %s: %s", value, w.Body.String())
		}
	}
	for _, value := range []string{"zh", "en"} {
		w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"primaryLanguage":"`+value+`"}`))
		if w.Code != http.StatusOK {
			t.Fatalf("rejected language %s: %s", value, w.Body.String())
		}
		if s.primaryLanguage() != value {
			t.Fatalf("language not saved: %s", s.primaryLanguage())
		}
	}
	// Chinese until the reader chooses, including an empty settings row.
	if s := testServer(t); s.primaryLanguage() != "zh" {
		t.Fatalf("default language is not Chinese: %s", s.primaryLanguage())
	}
}

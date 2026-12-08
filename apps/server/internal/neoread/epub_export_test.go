package neoread

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

const exportChapter = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head>
<body><p>First</p><p id="keep">Second</p><p class="x">Third <em>part</em></p><br/></body></html>`

func exportFixture(t *testing.T) (*Server, Document, []byte, map[string]string) {
	t.Helper()
	files := []struct{ name, body string }{
		{"mimetype", "application/epub+zip"},
		{"META-INF/container.xml", `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`},
		{"OEBPS/content.opf", `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/></spine></package>`},
		{"OEBPS/nav.xhtml", `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="landmarks"><ol><li><a href="Text/ch1.xhtml">Start</a></li></ol></nav><nav epub:type="toc"><h1>Contents &amp; more</h1><ol><li><a href="Text/ch1.xhtml">Chapter</a></li></ol></nav></body></html>`},
		{"OEBPS/toc.ncx", `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>Book</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>Chapter</text></navLabel><content src="Text/ch1.xhtml"/></navPoint></navMap></ncx>`},
		{"OEBPS/Text/ch1.xhtml", exportChapter},
	}
	var archive bytes.Buffer
	zw := zip.NewWriter(&archive)
	for i, f := range files {
		method := zip.Deflate
		if i == 0 {
			method = zip.Store
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: f.name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(w, f.body)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	s := testServer(t)
	d := Document{ID: "0123456789abcdef0123456789abcdef", Type: "epub"}
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'epub','Book','',?,'2026','','books')", d.ID, archive.Len()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.Store.File(d), archive.Bytes(), 0o444); err != nil {
		t.Fatal(err)
	}
	// The cache holds the sanitized chapter that block IDs are derived from.
	cached, _, err := sanitizeContent([]byte(exportChapter))
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(s.Store.Root, "cache", d.ID, "OEBPS", "Text", "ch1.xhtml")
	if err = os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(target, cached, 0o600); err != nil {
		t.Fatal(err)
	}
	blocks := map[string]string{}
	_, _, err = parseEPUBChapter("OEBPS/Text/ch1.xhtml", string(cached), func(b EPUBReadingBlock, _ []*html.Node) {
		blocks[strings.Fields(b.Text)[0]] = b.ID
	})
	if err != nil {
		t.Fatal(err)
	}
	return s, d, archive.Bytes(), blocks
}

func exportedEntries(t *testing.T, data []byte) ([]string, map[string]string) {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	names, bodies := []string{}, map[string]string{}
	for _, f := range z.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		names = append(names, f.Name)
		bodies[f.Name] = string(b)
		if f.Name == "mimetype" && f.Method != zip.Store {
			t.Fatal("mimetype must stay uncompressed")
		}
	}
	return names, bodies
}

func TestEPUBExportWritesEditedNavigationAndBookmarkAnchors(t *testing.T) {
	s, d, original, blocks := exportFixture(t)
	navigation := []epubExportEntry{{Label: "Renamed <1>", Href: "OEBPS/Text/ch1.xhtml", Children: []epubExportEntry{
		{Label: "Second mark", Href: "OEBPS/Text/ch1.xhtml", BlockID: blocks["Second"]},
		{Label: "Third mark", Href: "OEBPS/Text/ch1.xhtml", BlockID: blocks["Third"]},
	}}}
	body, _ := json.Marshal(map[string]any{"navigation": navigation})
	reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", bytes.NewReader(body))
	if reply.Code != 200 {
		t.Fatalf("export failed: %d %s", reply.Code, reply.Body.String())
	}
	names, files := exportedEntries(t, reply.Body.Bytes())
	if names[0] != "mimetype" || len(names) != 6 {
		t.Fatalf("entries %v", names)
	}
	anchor := "neoread-" + blocks["Third"]
	wantChapter := strings.Replace(exportChapter, `<p class="x">`, `<p class="x" id="`+anchor+`">`, 1)
	if files["OEBPS/Text/ch1.xhtml"] != wantChapter {
		t.Fatalf("chapter changed beyond the anchor:\n%s", files["OEBPS/Text/ch1.xhtml"])
	}
	nav := files["OEBPS/nav.xhtml"]
	for _, want := range []string{
		`<nav epub:type="landmarks"><ol><li><a href="Text/ch1.xhtml">Start</a></li></ol></nav>`,
		`<h1>Contents &amp; more</h1><ol><li><a href="Text/ch1.xhtml">Renamed &lt;1&gt;</a><ol><li><a href="Text/ch1.xhtml#keep">Second mark</a></li><li><a href="Text/ch1.xhtml#` + anchor + `">Third mark</a></li></ol></li></ol></nav>`,
	} {
		if !strings.Contains(nav, want) {
			t.Fatalf("nav missing %s:\n%s", want, nav)
		}
	}
	ncx := files["OEBPS/toc.ncx"]
	if !strings.Contains(ncx, `<docTitle><text>Book</text></docTitle><navMap><navPoint id="neoread-nav-1" playOrder="1"><navLabel><text>Renamed &lt;1&gt;</text></navLabel><content src="Text/ch1.xhtml"/><navPoint id="neoread-nav-2" playOrder="2">`) ||
		!strings.Contains(ncx, `<content src="Text/ch1.xhtml#`+anchor+`"/></navPoint></navPoint></navMap></ncx>`) {
		t.Fatalf("ncx:\n%s", ncx)
	}
	stored, _ := os.ReadFile(s.Store.File(d))
	if !bytes.Equal(stored, original) {
		t.Fatal("the stored original changed")
	}
}

func TestEPUBExportWithoutNavigationKeepsOriginalEntries(t *testing.T) {
	s, d, original, _ := exportFixture(t)
	reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", strings.NewReader(`{"navigation":null}`))
	if reply.Code != 200 {
		t.Fatalf("export failed: %d %s", reply.Code, reply.Body.String())
	}
	_, got := exportedEntries(t, reply.Body.Bytes())
	_, want := exportedEntries(t, original)
	if len(got) != len(want) {
		t.Fatalf("entries %v", got)
	}
	for name, body := range want {
		if got[name] != body {
			t.Fatalf("%s changed", name)
		}
	}
}

func TestEPUBExportRejectsInvalidRequests(t *testing.T) {
	s, d, _, _ := exportFixture(t)
	for _, body := range []string{
		`{"navigation":[{"label":"x","href":"../escape.xhtml","children":[]}]}`,
		`{"navigation":[{"label":"x","href":"OEBPS/Text/ch1.xhtml","blockId":"bad","children":[]}]}`,
	} {
		if reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", strings.NewReader(body)); reply.Code != 400 {
			t.Fatalf("%s: got %d", body, reply.Code)
		}
	}
	body := `{"navigation":[{"label":"x","href":"OEBPS/Text/missing.xhtml","children":[]}]}`
	if reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", strings.NewReader(body)); reply.Code != 400 {
		t.Fatalf("missing target: got %d", reply.Code)
	}
}

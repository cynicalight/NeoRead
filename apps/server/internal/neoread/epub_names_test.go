package neoread

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"math/rand/v2"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode"
)

// withEntry returns a generated book with one extra archive entry.
func withEntry(t *testing.T, seed uint64, name string) []byte {
	t.Helper()
	g := &genEPUB{r: rand.New(rand.NewPCG(seed, 0))}
	book := g.book()
	z, err := zip.NewReader(bytes.NewReader(book), int64(len(book)))
	if err != nil {
		t.Fatal(err)
	}
	files := []epubFile{}
	for _, f := range z.File[1:] {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		files = append(files, epubFile{f.Name, string(b)})
	}
	return buildEPUB(t, append(files, epubFile{name, "x"}))
}

// A name whose % escape is invalid or decodes to a control character is
// refused with an error naming the character, never a crash.
func refusesPercent(name string) bool {
	u, err := url.Parse(name)
	return strings.Contains(name, "%") && (err != nil || strings.ContainsFunc(u.Path, unicode.IsControl))
}

func TestEPUBImportRefusesIllegalPercentNames(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 0))
	for i := range 40 {
		// Random % sequences: valid escapes, control-character escapes and broken ones.
		var b strings.Builder
		b.WriteString("OEBPS/a")
		for range 1 + r.IntN(3) {
			b.WriteString("%")
			for range r.IntN(3) {
				b.WriteByte("0123456789abcdefzG "[r.IntN(19)])
			}
		}
		name := b.String() + ".xhtml"
		reply := upload(t, testServer(t), "book.epub", withEntry(t, uint64(i), name))
		if refusesPercent(name) {
			if reply.Code != 400 || !strings.Contains(reply.Body.String(), "文件名含非法字符 %") {
				t.Fatalf("%q: got %d %s", name, reply.Code, reply.Body.String())
			}
		} else if reply.Code >= 300 {
			t.Fatalf("%q: valid name refused: %d %s", name, reply.Code, reply.Body.String())
		}
	}
}

// No archive entry name crashes preparation.
func FuzzPrepareEPUBEntryName(f *testing.F) {
	for _, s := range []string{"a%10.xhtml", "50%.xhtml", "a%zz", "a\x01b", "ok.xhtml", "../x"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, name string) {
		if name == "" || name == "mimetype" || strings.HasSuffix(name, "/") {
			return
		}
		dir := t.TempDir()
		file := filepath.Join(dir, "book.epub")
		if err := os.WriteFile(file, withEntry(t, 1, name), 0o600); err != nil {
			t.Fatal(err)
		}
		_, _, err := prepareEPUB(context.Background(), file, filepath.Join(dir, "cache"))
		if refusesPercent(name) && (err == nil || !strings.Contains(err.Error(), "%")) {
			t.Fatalf("%q: %v", name, err)
		}
	})
}

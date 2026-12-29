package neoread

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"math/rand/v2"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

// The export is checked against properties that hold for every book and
// every edit, on randomly generated publications: package layouts, file names
// that need escaping, nested markup, and random renames, deletions, moves,
// grouping headings and bookmarks on any block.

type genEPUB struct {
	r      *rand.Rand
	words  int
	ids    int
	escape bool // percent-encode characters a URL may also carry raw
}

func (g *genEPUB) word() string { g.words++; return fmt.Sprintf("t%d", g.words) }

func (g *genEPUB) pick(options ...string) string { return options[g.r.IntN(len(options))] }

// segment returns a file-name segment that needs escaping in a URL. A literal
// % is left out: import refuses such names (epub_names_test.go).
func (g *genEPUB) segment(base string) string {
	return base + g.pick("", " ", "中文", "&", "(1)", " a b") + fmt.Sprint(g.r.IntN(100))
}

// escapePath writes a publication path in URL form. Space, % and # are always
// escaped; other characters follow the book's own habit.
func (g *genEPUB) escapePath(p string) string {
	var b strings.Builder
	for _, c := range p {
		switch {
		case c == ' ' || c == '%' || c == '#' || c == '?':
			fmt.Fprintf(&b, "%%%02X", c)
		case g.escape && (c > 127 || c == '&' || c == '(' || c == ')'):
			b.WriteString(url.PathEscape(string(c)))
		default:
			b.WriteRune(c)
		}
	}
	return b.String()
}

func relativePath(fromDir, to string) string {
	base := []string{}
	if fromDir != "" && fromDir != "." {
		base = strings.Split(fromDir, "/")
	}
	parts := strings.Split(to, "/")
	common := 0
	for common < len(base) && common < len(parts)-1 && base[common] == parts[common] {
		common++
	}
	return strings.Repeat("../", len(base)-common) + strings.Join(parts[common:], "/")
}

func attr(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func (g *genEPUB) idAttr(ids *[]string) string {
	if g.r.IntN(4) != 0 {
		return ""
	}
	g.ids++
	id := fmt.Sprintf("x%d%s", g.ids, g.pick("", "-a.b", "_中"))
	*ids = append(*ids, id)
	return ` id="` + id + `"`
}

func (g *genEPUB) inline(depth int, ids *[]string) string {
	var b strings.Builder
	b.WriteString(g.word())
	for i := g.r.IntN(4); i > 0; i-- {
		switch g.r.IntN(7) {
		case 0:
			b.WriteString(" " + g.word())
		case 1:
			if depth < 2 {
				tag := g.pick("em", "strong", "span", "a")
				b.WriteString(" <" + tag + g.idAttr(ids) + ">" + g.inline(depth+1, ids) + "</" + tag + ">")
			}
		case 2:
			b.WriteString("<br/>" + g.word())
		case 3:
			b.WriteString(" &amp; " + g.word())
		case 4:
			b.WriteString("&#160;" + g.word())
		case 5:
			b.WriteString(` <img src="pic.png" alt="` + g.word() + `"/> ` + g.word())
		case 6:
			b.WriteString(" &lt;" + g.word() + "&gt;")
		}
	}
	return b.String()
}

func (g *genEPUB) blocks(depth int, ids *[]string) string {
	var b strings.Builder
	for i := 1 + g.r.IntN(3); i > 0; i-- {
		b.WriteString(g.block(depth, ids))
	}
	return b.String()
}

// block writes valid XHTML content, which the HTML parser keeps as written
// apart from the tbody it implies around table rows.
func (g *genEPUB) block(depth int, ids *[]string) string {
	kind := g.r.IntN(10)
	if depth >= 3 {
		kind = 0
	}
	switch kind {
	case 0, 1:
		return "<p" + g.idAttr(ids) + ">" + g.inline(0, ids) + "</p>"
	case 2:
		h := fmt.Sprint(1 + g.r.IntN(3))
		return "<h" + h + g.idAttr(ids) + ">" + g.inline(1, ids) + "</h" + h + ">"
	case 3, 4:
		tag := g.pick("div", "section", "blockquote", "aside")
		inner := g.blocks(depth+1, ids)
		if tag == "div" && g.r.IntN(2) == 0 {
			// Direct text around nested blocks.
			inner = g.inline(1, ids) + inner + g.inline(1, ids)
		}
		return "<" + tag + g.idAttr(ids) + ">" + inner + "</" + tag + ">"
	case 5, 6:
		list := g.pick("ul", "ol")
		var b strings.Builder
		b.WriteString("<" + list + ">")
		for i := 1 + g.r.IntN(3); i > 0; i-- {
			if g.r.IntN(2) == 0 {
				b.WriteString("<li" + g.idAttr(ids) + ">" + g.inline(0, ids) + "</li>")
			} else {
				b.WriteString("<li>" + g.blocks(depth+1, ids) + "</li>")
			}
		}
		return b.String() + "</" + list + ">"
	case 7, 8:
		var b strings.Builder
		b.WriteString("<table" + g.idAttr(ids) + ">")
		if g.r.IntN(3) == 0 {
			b.WriteString("<caption>" + g.inline(1, ids) + "</caption>")
		}
		explicit := g.r.IntN(2) == 0
		if explicit {
			b.WriteString("<tbody>")
		}
		for i := 1 + g.r.IntN(3); i > 0; i-- {
			b.WriteString("<tr>")
			for j := 1 + g.r.IntN(2); j > 0; j-- {
				b.WriteString("<td" + g.idAttr(ids) + ">" + g.inline(1, ids) + "</td>")
			}
			b.WriteString("</tr>")
		}
		if explicit {
			b.WriteString("</tbody>")
		}
		return b.String() + "</table>"
	default:
		return `<figure><img src="pic.png" alt="` + g.word() + `"/><figcaption>` + g.inline(1, ids) + "</figcaption></figure>"
	}
}

type genChapter struct {
	path, href string // zip name; manifest href relative to the archive root
	ids        []string
}

// book generates a publication and returns its archive.
func (g *genEPUB) book() []byte {
	opfDir := g.pick("", "OPS", "a b/OEBPS")
	textDir := path.Join(opfDir, g.pick("", "text", "Text 2"))
	withNav, withNCX := true, true
	switch g.r.IntN(3) {
	case 0:
		withNCX = false
	case 1:
		withNav = false
	}
	navDir := path.Join(opfDir, g.pick("", "nav"))
	opfPath := path.Join(opfDir, "package.opf")
	files := []epubFile{{"META-INF/container.xml", fmt.Sprintf(exportContainer, attr(opfPath))}}
	var manifest, spine strings.Builder
	chapters := []genChapter{}
	for i := 1 + g.r.IntN(4); i > 0; i-- {
		name := path.Join(textDir, g.segment(fmt.Sprintf("ch%d", len(chapters)))+".xhtml")
		c := genChapter{path: name, href: g.escapePath(name)}
		body := g.blocks(0, &c.ids)
		files = append(files, epubFile{name, exportChapterXHTML(c.path, body)})
		id := fmt.Sprintf("c%d", len(chapters))
		manifest.WriteString(`<item id="` + id + `" href="` + attr(g.escapePath(relativePath(opfDir, name))) + `" media-type="application/xhtml+xml"/>`)
		spine.WriteString(`<itemref idref="` + id + `"/>`)
		chapters = append(chapters, c)
	}
	files = append(files, epubFile{path.Join(textDir, "pic.png"), "\x89PNG\r\n\x1a\n"})
	manifest.WriteString(`<item id="pic" href="` + attr(g.escapePath(relativePath(opfDir, path.Join(textDir, "pic.png")))) + `" media-type="image/png"/>`)
	// The original table of contents: every chapter, with some of its anchors nested.
	link := func(dir string, c genChapter, fragment string) string {
		href := g.escapePath(relativePath(dir, c.path))
		if fragment != "" {
			href += "#" + url.PathEscape(fragment)
		}
		return attr(href)
	}
	var nav, ncx strings.Builder
	order := 0
	for i, c := range chapters {
		nav.WriteString(`<li><a href="` + link(navDir, c, "") + `">Chapter ` + fmt.Sprint(i) + `</a>`)
		order++
		fmt.Fprintf(&ncx, `<navPoint id="p%d" playOrder="%d"><navLabel><text>Chapter %d</text></navLabel><content src="%s"/>`, order, order, i, link(opfDir, c, ""))
		anchors := c.ids[:min(len(c.ids), g.r.IntN(3))]
		if len(anchors) > 0 {
			nav.WriteString("<ol>")
			for j, id := range anchors {
				nav.WriteString(`<li><a href="` + link(navDir, c, id) + `">Part ` + fmt.Sprint(i, ".", j) + `</a></li>`)
				order++
				fmt.Fprintf(&ncx, `<navPoint id="p%d" playOrder="%d"><navLabel><text>Part %d.%d</text></navLabel><content src="%s"/></navPoint>`, order, order, i, j, link(opfDir, c, id))
			}
			nav.WriteString("</ol>")
		}
		nav.WriteString("</li>")
		ncx.WriteString("</navPoint>")
	}
	version, spineOpen := "3.0", "<spine>"
	if withNav {
		navPath := path.Join(navDir, "toc.xhtml")
		manifest.WriteString(`<item id="nav" href="` + attr(g.escapePath(relativePath(opfDir, navPath))) + `" media-type="application/xhtml+xml" properties="nav"/>`)
		files = append(files, epubFile{navPath, exportChapterXHTML("Nav", `<nav epub:type="landmarks"><ol><li><a href="`+link(navDir, chapters[0], "")+`">Start</a></li></ol></nav><nav epub:type="toc" id="toc"><h2>目录 &amp; more</h2><ol>`+nav.String()+`</ol></nav>`)})
	} else {
		version = "2.0"
	}
	if withNCX {
		manifest.WriteString(`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`)
		spineOpen = `<spine toc="ncx">`
		files = append(files, epubFile{path.Join(opfDir, "toc.ncx"), `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>Book</text></docTitle><navMap>` + ncx.String() + `</navMap></ncx>`})
	}
	files = append(files, epubFile{opfPath, `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="` + version + `" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Book</dc:title><dc:language>en</dc:language></metadata><manifest>` + manifest.String() + `</manifest>` + spineOpen + spine.String() + `</spine></package>`})
	g.r.Shuffle(len(files)-1, func(i, j int) { files[i+1], files[j+1] = files[j+1], files[i+1] })
	return buildEPUB(nil, files)
}

// node is a mutable outline entry during random editing.
type node struct {
	label, href, block string
	children           []*node
}

func (g *genEPUB) label() string {
	return g.pick("Renamed", "改名", "A < B & \"C\"", "it's", "第 2 章") + " " + fmt.Sprint(g.r.IntN(1000))
}

func toNodes(links []epubReaderLink) []*node {
	out := []*node{}
	for _, l := range links {
		out = append(out, &node{label: l.Title, href: l.Href, children: toNodes(l.Children)})
	}
	return out
}

// edit applies random reader edits: rename, delete (children move up), move
// a subtree under another entry, group siblings under a heading without a
// link, and bookmark a random block.
func (g *genEPUB) edit(roots []*node, blocks epubTranslationDocument) []*node {
	root := &node{children: roots}
	type place struct {
		n, parent *node
	}
	all := func() []place {
		out := []place{}
		var walk func(*node)
		walk = func(p *node) {
			for _, c := range p.children {
				out = append(out, place{c, p})
				walk(c)
			}
		}
		walk(root)
		return out
	}
	within := func(n, target *node) bool {
		var found func(*node) bool
		found = func(x *node) bool {
			return x == target || slices.ContainsFunc(x.children, found)
		}
		return found(n)
	}
	for i := g.r.IntN(8); i > 0; i-- {
		nodes := all()
		switch op := g.r.IntN(5); {
		case op == 0 && len(nodes) > 0:
			nodes[g.r.IntN(len(nodes))].n.label = g.label()
		case op == 1 && len(nodes) > 0:
			p := nodes[g.r.IntN(len(nodes))]
			at := slices.Index(p.parent.children, p.n)
			p.parent.children = slices.Concat(p.parent.children[:at], p.n.children, p.parent.children[at+1:])
		case op == 2 && len(nodes) > 1:
			p, target := nodes[g.r.IntN(len(nodes))], nodes[g.r.IntN(len(nodes))].n
			if within(p.n, target) {
				target = root
			}
			p.parent.children = slices.DeleteFunc(p.parent.children, func(x *node) bool { return x == p.n })
			target.children = append(target.children, p.n)
		case op == 3:
			parent := root
			if len(nodes) > 0 && g.r.IntN(2) == 0 {
				parent = nodes[g.r.IntN(len(nodes))].n
			}
			if len(parent.children) == 0 {
				continue
			}
			from := g.r.IntN(len(parent.children))
			to := from + 1 + g.r.IntN(len(parent.children)-from)
			group := &node{label: g.label(), children: slices.Clone(parent.children[from:to])}
			parent.children = slices.Concat(parent.children[:from], []*node{group}, parent.children[to:])
		default:
			b := blocks[g.r.IntN(len(blocks))]
			parent := root
			if len(nodes) > 0 && g.r.IntN(2) == 0 {
				parent = nodes[g.r.IntN(len(nodes))].n
			}
			at := g.r.IntN(len(parent.children) + 1)
			parent.children = slices.Insert(parent.children, at, &node{label: g.label(), href: b.Location.Href, block: b.ID})
		}
	}
	return root.children
}

func toEntries(nodes []*node) []epubExportEntry {
	out := []epubExportEntry{}
	for _, n := range nodes {
		out = append(out, epubExportEntry{Label: n.label, Href: n.href, BlockID: n.block, Children: toEntries(n.children)})
	}
	return out
}

type tocLine struct {
	depth       int
	title, href string
	block       string // a bookmark's block; its href gains an anchor
}

// expectedTOC is the outline a reader sees. NCX entries need a target, so a
// heading without a link takes its first linked descendant's (forNCX).
func expectedTOC(nodes []*node, forNCX bool) []tocLine {
	var first func(*node) (string, string)
	first = func(n *node) (string, string) {
		if n.href != "" {
			return n.href, n.block
		}
		for _, c := range n.children {
			if h, b := first(c); h != "" {
				return h, b
			}
		}
		return "", ""
	}
	out := []tocLine{}
	var walk func([]*node, int)
	walk = func(ns []*node, depth int) {
		for _, n := range ns {
			href, block := n.href, n.block
			if forNCX {
				href, block = first(n)
			}
			if href == "" && (forNCX || len(n.children) == 0) {
				continue
			}
			out = append(out, tocLine{depth: depth, title: n.label, href: href, block: block})
			walk(n.children, depth+1)
		}
	}
	walk(nodes, 0)
	return out
}

func flatTOC(links []epubReaderLink, depth int, out []tocLine) []tocLine {
	for _, l := range links {
		out = append(out, tocLine{depth: depth, title: l.Title, href: l.Href})
		out = flatTOC(l.Children, depth+1, out)
	}
	return out
}

// withoutNav drops the nav property so Readium reads the NCX instead.
func withoutNav(t *testing.T, archive []byte) []byte {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	files := []epubFile{}
	for _, f := range z.File[1:] {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		body := string(b)
		if strings.HasSuffix(f.Name, ".opf") {
			body = strings.Replace(body, ` properties="nav"`, "", 1)
			body = strings.Replace(body, `version="3.0"`, `version="2.0"`, 1)
		}
		files = append(files, epubFile{f.Name, body})
	}
	return buildEPUB(t, files)
}

func elementByID(t *testing.T, source, id string) *html.Node {
	t.Helper()
	doc, err := html.Parse(strings.NewReader(source))
	if err != nil {
		t.Fatal(err)
	}
	var find func(*html.Node) *html.Node
	find = func(n *html.Node) *html.Node {
		if n.Type == html.ElementNode {
			for _, a := range n.Attr {
				if a.Key == "id" && a.Val == id {
					return n
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if found := find(c); found != nil {
				return found
			}
		}
		return nil
	}
	return find(doc)
}

func nodeText(n *html.Node) string {
	if n.Type == html.TextNode {
		return n.Data
	}
	var b strings.Builder
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		b.WriteString(nodeText(c))
	}
	return b.String()
}

var insertedAnchor = regexp.MustCompile(` id="neoread-e-[0-9a-f]{32}"`)

// checkTOC compares the outline Readium reads from an export with the one
// requested, and that every bookmark lands on its own block.
func checkTOC(t *testing.T, got []epubReaderLink, want []tocLine, blocks map[string]EPUBReadingBlock, chapters map[string]string) {
	t.Helper()
	lines := flatTOC(got, 0, nil)
	if len(lines) != len(want) {
		t.Fatalf("toc has %d entries, want %d:\n%v\nwant %v", len(lines), len(want), lines, want)
	}
	for i, w := range want {
		g := lines[i]
		if g.depth != w.depth || g.title != w.title {
			t.Fatalf("entry %d is %+v, want %+v", i, g, w)
		}
		if w.block == "" {
			if g.href != w.href {
				t.Fatalf("entry %d links %q, want %q", i, g.href, w.href)
			}
			continue
		}
		// A bookmark links an element of its own chapter holding its block.
		chapter, fragment, ok := strings.Cut(g.href, "#")
		if !ok || chapter != strings.Split(w.href, "#")[0] {
			t.Fatalf("bookmark %d links %q, want an anchor in %q", i, g.href, w.href)
		}
		id, err := url.PathUnescape(fragment)
		if err != nil {
			t.Fatal(err)
		}
		name, _ := safeResource(chapter)
		element := elementByID(t, chapters[name], id)
		if element == nil {
			t.Fatalf("bookmark %d anchor %q is not in %s", i, id, name)
		}
		b := blocks[w.block]
		if b.Image != "" {
			if element.Data != "img" {
				t.Fatalf("image bookmark %d anchors <%s>", i, element.Data)
			}
		} else if words := strings.Fields(b.Text); !strings.Contains(nodeText(element), words[0]) {
			t.Fatalf("bookmark %d anchors %q, which does not hold block %q", i, nodeText(element), b.Text)
		}
	}
}

func TestEPUBExportProperties(t *testing.T) {
	s := testServer(t)
	runs := 120
	if testing.Short() {
		runs = 20
	}
	for seed := range runs {
		t.Run(fmt.Sprint("seed", seed), func(t *testing.T) {
			g := &genEPUB{r: rand.New(rand.NewPCG(uint64(seed), 0)), escape: seed%2 == 0}
			checkEPUBExport(t, s, g)
		})
	}
}

func checkEPUBExport(t *testing.T, s *Server, g *genEPUB) {
	original := g.book()
	d := importEPUBForExport(t, s, original)
	blocks, err := s.readEPUBBlocks(d.ID)
	if err != nil || len(blocks) == 0 {
		t.Fatalf("blocks: %v", err)
	}
	byID := map[string]EPUBReadingBlock{}
	for _, b := range blocks {
		byID[b.ID] = b
	}

	// Without edits the archive is the original, entry for entry.
	if changed := changedEntries(t, original, exportEPUBRequest(t, s, d, nil)); len(changed) != 0 {
		t.Fatalf("unedited export changed %v", changed)
	}

	tree := g.edit(toNodes(readiumTOC(t, original)), blocks)
	exported := exportEPUBRequest(t, s, d, toEntries(tree))
	_, files := archiveEntries(t, exported)
	_, before := archiveEntries(t, original)

	navPath, ncxPath, err := epubTOCFiles(func(name string) ([]byte, error) { return []byte(before[name]), nil })
	if err != nil {
		t.Fatal(err)
	}
	if navPath != "" {
		checkTOC(t, readiumTOC(t, exported), expectedTOC(tree, false), byID, files)
	}
	if ncxPath != "" {
		checkTOC(t, readiumTOC(t, withoutNav(t, exported)), expectedTOC(tree, true), byID, files)
	}

	// Only the table of contents and bookmarked chapters change, and a
	// chapter only gains id attributes.
	bookmarked := map[string]bool{}
	for _, line := range expectedTOC(tree, false) {
		if line.block != "" {
			name, _ := safeResource(strings.Split(line.href, "#")[0])
			bookmarked[name] = true
		}
	}
	for _, name := range changedEntries(t, original, exported) {
		if name == navPath || name == ncxPath {
			continue
		}
		if !bookmarked[name] {
			t.Fatalf("%s changed without a bookmark", name)
		}
		if stripped := insertedAnchor.ReplaceAllString(files[name], ""); stripped != before[name] {
			t.Fatalf("%s changed beyond anchors:\n%s\nwas\n%s", name, files[name], before[name])
		}
	}

	// Reading the export gives the same blocks, so marks and positions hold.
	d2 := importEPUBForExport(t, s, exported)
	again, err := s.readEPUBBlocks(d2.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != len(blocks) {
		t.Fatalf("export has %d blocks, original %d", len(again), len(blocks))
	}
	for i := range blocks {
		if again[i].ID != blocks[i].ID || again[i].Text != blocks[i].Text {
			t.Fatalf("block %d is %s %q, was %s %q", i, again[i].ID, again[i].Text, blocks[i].ID, blocks[i].Text)
		}
	}
	if stored, _ := os.ReadFile(s.Store.File(d)); !bytes.Equal(stored, original) {
		t.Fatal("the stored original changed")
	}
}

// Anchoring never breaks a chapter: whatever the source and the paths, the
// result is the source plus id attributes on elements.
func FuzzAnchorEPUBElements(f *testing.F) {
	f.Add(`<html><body><p>a</p><table><tr><td>b</td></tr></table></body></html>`, "html:nth-of-type(1) > body:nth-of-type(1) > table:nth-of-type(1) > tbody:nth-of-type(1) > tr:nth-of-type(1) > td:nth-of-type(1)")
	f.Add(`<p id="x">a<img src="i"/></p>`, "p:nth-of-type(1) > img:nth-of-type(1)")
	f.Add(`<a><b/><c></a></b>`, "a:nth-of-type(1) > b:nth-of-type(1)")
	f.Fuzz(func(t *testing.T, source, cssPath string) {
		patched, ids := anchorEPUBElements([]byte(source), map[string]string{"e-00000000000000000000000000000000": cssPath})
		if stripped := insertedAnchor.ReplaceAllString(string(patched), ""); stripped != source && string(patched) != source {
			t.Fatalf("patched %q from %q", patched, source)
		}
		if len(ids) > 1 {
			t.Fatalf("ids %v", ids)
		}
	})
}

func TestEPUBExportRejectsInvalidRequests(t *testing.T) {
	g := &genEPUB{r: rand.New(rand.NewPCG(1, 0))}
	s := testServer(t)
	d := importEPUBForExport(t, s, g.book())
	for _, body := range []string{
		`{"navigation":[{"label":"x","href":"../escape.xhtml","children":[]}]}`,
		`{"navigation":[{"label":"x","href":"a.xhtml","blockId":"bad","children":[]}]}`,
		`{"navigation":[{"label":"x","href":"missing.xhtml","children":[]}]}`,
		`{"navigation":null,"extra":1}`,
	} {
		if reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", strings.NewReader(body)); reply.Code != 400 {
			t.Fatalf("%s: got %d", body, reply.Code)
		}
	}
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES('pdfdoc','pdf','P','',1,'2026','','papers')"); err != nil {
		t.Fatal(err)
	}
	if reply := request(t, s, "POST", "/api/documents/pdfdoc/export/epub", strings.NewReader(`{"navigation":null}`)); reply.Code != 404 {
		t.Fatalf("PDF document: got %d", reply.Code)
	}
}

// Helpers shared by the tests above.

type epubFile struct{ name, body string }

const exportContainer = `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="%s" media-type="application/oebps-package+xml"/></rootfiles></container>`

func exportChapterXHTML(title, body string) string {
	return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>` + attr(title) + `</title></head>
<body>` + body + `</body></html>`
}

func buildEPUB(t *testing.T, files []epubFile) []byte {
	var archive bytes.Buffer
	zw := zip.NewWriter(&archive)
	for i, f := range append([]epubFile{{"mimetype", "application/epub+zip"}}, files...) {
		method := zip.Deflate
		if i == 0 {
			method = zip.Store
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: f.name, Method: method})
		if err == nil {
			_, err = io.WriteString(w, f.body)
		}
		if err != nil {
			panic(err)
		}
	}
	if err := zw.Close(); err != nil {
		panic(err)
	}
	return archive.Bytes()
}

// importEPUBForExport stores the archive as a library document through the
// preparation an import runs, so the cache and block IDs are real.
func importEPUBForExport(t *testing.T, s *Server, archive []byte) Document {
	t.Helper()
	// The original and the round trip must never share a file or chapter cache.
	d := Document{ID: id(), Type: "epub"}
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'epub','Book','',?,'2026','','books')", d.ID, len(archive)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.Store.File(d), archive, 0o444); err != nil {
		t.Fatal(err)
	}
	if _, _, err := prepareEPUB(context.Background(), s.Store.File(d), filepath.Join(s.Store.Root, "cache", d.ID)); err != nil {
		t.Fatal(err)
	}
	return d
}

// readiumTOC parses an archive with Readium, as importing it would.
func readiumTOC(t *testing.T, archive []byte) []epubReaderLink {
	t.Helper()
	dir := t.TempDir()
	name := filepath.Join(dir, "book.epub")
	if err := os.WriteFile(name, archive, 0o600); err != nil {
		t.Fatal(err)
	}
	m, _, err := prepareEPUB(context.Background(), name, filepath.Join(dir, "cache"))
	if err != nil {
		t.Fatalf("EPUB does not parse: %v", err)
	}
	raw, _ := json.Marshal(m["toc"])
	var toc []epubReaderLink
	if err = json.Unmarshal(raw, &toc); err != nil {
		t.Fatal(err)
	}
	return toc
}

func exportEPUBRequest(t *testing.T, s *Server, d Document, navigation any) []byte {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"navigation": navigation})
	reply := request(t, s, "POST", "/api/documents/"+d.ID+"/export/epub", bytes.NewReader(body))
	if reply.Code != 200 {
		t.Fatalf("export failed: %d %s", reply.Code, reply.Body.String())
	}
	return reply.Body.Bytes()
}

func archiveEntries(t *testing.T, data []byte) ([]string, map[string]string) {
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
	}
	if len(z.File) == 0 || z.File[0].Name != "mimetype" || z.File[0].Method != zip.Store {
		t.Fatal("mimetype must stay the first, uncompressed entry")
	}
	return names, bodies
}

// changedEntries returns the entries whose bytes differ and fails when the
// entry list changed or a changed document is not well-formed XML.
func changedEntries(t *testing.T, original, exported []byte) []string {
	t.Helper()
	before, old := archiveEntries(t, original)
	after, got := archiveEntries(t, exported)
	if !slices.Equal(before, after) {
		t.Fatalf("entries changed: %v -> %v", before, after)
	}
	changed := []string{}
	for _, name := range before {
		if old[name] == got[name] {
			continue
		}
		changed = append(changed, name)
		d := xml.NewDecoder(strings.NewReader(got[name]))
		d.Entity = xml.HTMLEntity
		for {
			if _, err := d.Token(); err == io.EOF {
				break
			} else if err != nil {
				t.Fatalf("%s is not well-formed after export: %v\n%s", name, err, got[name])
			}
		}
	}
	return changed
}

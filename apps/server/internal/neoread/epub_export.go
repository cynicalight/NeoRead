package neoread

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"
)

// epubExportEntry is one node of the reader's edited table of contents. Href
// is a publication path as in the manifest. A bookmark also names its block,
// which the export turns into an anchor in the chapter.
type epubExportEntry struct {
	Label    string            `json:"label"`
	Href     string            `json:"href"`
	BlockID  string            `json:"blockId,omitempty"`
	Children []epubExportEntry `json:"children,omitempty"`
}

// errEPUBNoTOC marks a publication with neither an EPUB 3 nav document nor an
// NCX, so edited navigation has nowhere to go.
var errEPUBNoTOC = errors.New("EPUB has no table of contents document")
var errEPUBTarget = errors.New("navigation target is not in the publication")

const epubOPSNamespace = "http://www.idpf.org/2007/ops"

// exportEPUB downloads the original EPUB. With navigation it rewrites the
// table of contents (nav document and NCX) and adds anchors for bookmarks;
// every other entry is copied byte for byte. The stored original never changes.
func (s *Server) exportEPUB(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Navigation []epubExportEntry `json:"navigation"`
	}
	if !decode(w, r, &body) {
		return
	}
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || d.Type != "epub" {
		fail(w, 404, "文档不存在")
		return
	}
	count := 0
	if !validEPUBExport(body.Navigation, 0, &count) {
		fail(w, 400, "目录内容无效")
		return
	}
	file, err := os.CreateTemp("", "neoread-epub-*.epub")
	if err != nil {
		fail(w, 500, "无法创建导出文件")
		return
	}
	defer os.Remove(file.Name())
	defer file.Close()
	fallbacks, err := s.writeEPUBExport(file, d, body.Navigation)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "epub.export_failed", "documentId", d.ID, "errorCode", errorKind(err))
		if errors.Is(err, errEPUBTarget) {
			fail(w, 400, "目录项指向的章节不存在")
			return
		}
		if errors.Is(err, errEPUBNoTOC) {
			fail(w, 409, "此 EPUB 没有目录文件，无法写入目录修改")
			return
		}
		fail(w, 500, "无法导出 EPUB，请重试")
		return
	}
	if fallbacks > 0 {
		// Bookmarks whose block could not be found in the original link to their chapter.
		s.diagnosticEvent(slog.LevelWarn, "epub.export_anchor_fallback", "documentId", d.ID, "count", fallbacks)
	}
	w.Header().Set("Content-Type", "application/epub+zip")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": d.Title + ".epub"}))
	http.ServeContent(w, r, "original.epub", time.Time{}, file)
}

func validEPUBExport(entries []epubExportEntry, depth int, count *int) bool {
	if depth > 64 {
		return false
	}
	for _, e := range entries {
		*count++
		if *count > 10000 || len(e.Label) > 4096 || (e.BlockID != "" && !epubBlockIDPattern.MatchString(e.BlockID)) {
			return false
		}
		if e.Href != "" {
			if _, err := safeResource(e.Href); err != nil {
				return false
			}
		}
		if !validEPUBExport(e.Children, depth+1, count) {
			return false
		}
	}
	return true
}

// writeEPUBExport writes the export archive and returns how many bookmark
// anchors fell back to their chapter.
func (s *Server) writeEPUBExport(out io.Writer, d Document, navigation []epubExportEntry) (int, error) {
	z, err := zip.OpenReader(s.Store.File(d))
	if err != nil {
		return 0, err
	}
	defer z.Close()
	replaced := map[string][]byte{}
	fallbacks := 0
	if navigation != nil {
		files := map[string]*zip.File{}
		for _, f := range z.File {
			files[f.Name] = f
		}
		read := func(name string) ([]byte, error) {
			if data, ok := replaced[name]; ok {
				return data, nil
			}
			f := files[name]
			if f == nil {
				return nil, os.ErrNotExist
			}
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(io.LimitReader(rc, 32<<20))
		}
		navPath, ncxPath, err := epubTOCFiles(read)
		if err != nil {
			return 0, err
		}
		entries, missing, err := s.epubBookmarkAnchors(d.ID, navigation, read, replaced)
		if err != nil {
			return 0, err
		}
		fallbacks = missing
		for _, entry := range flattenEPUBExport(entries) {
			name, _ := safeResource(entry.Href)
			if entry.Href != "" && files[name] == nil {
				return 0, errEPUBTarget
			}
		}
		if navPath != "" {
			data, err := read(navPath)
			if err != nil {
				return 0, err
			}
			if replaced[navPath], err = replaceEPUBNav(data, entries, path.Dir(navPath)); err != nil {
				return 0, err
			}
		}
		if ncxPath != "" {
			data, err := read(ncxPath)
			if err != nil {
				return 0, err
			}
			if replaced[ncxPath], err = replaceEPUBNCX(data, entries, path.Dir(ncxPath)); err != nil {
				return 0, err
			}
		}
	}
	w := zip.NewWriter(out)
	for _, f := range z.File {
		data, ok := replaced[f.Name]
		if !ok {
			// Raw copy keeps the stored mimetype entry first and uncompressed.
			if err = w.Copy(f); err != nil {
				return 0, err
			}
			continue
		}
		fw, err := w.CreateHeader(&zip.FileHeader{Name: f.Name, Method: zip.Deflate, Modified: f.Modified})
		if err != nil {
			return 0, err
		}
		if _, err = fw.Write(data); err != nil {
			return 0, err
		}
	}
	return fallbacks, w.Close()
}

func flattenEPUBExport(entries []epubExportEntry) []epubExportEntry {
	out := []epubExportEntry{}
	for _, e := range entries {
		out = append(out, e)
		out = append(out, flattenEPUBExport(e.Children)...)
	}
	return out
}

// epubTOCFiles finds the EPUB 3 nav document and the NCX through the package
// document named in META-INF/container.xml.
func epubTOCFiles(read func(string) ([]byte, error)) (nav, ncx string, err error) {
	data, err := read("META-INF/container.xml")
	if err != nil {
		return "", "", err
	}
	var container struct {
		Rootfiles []struct {
			FullPath string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if err = xml.Unmarshal(data, &container); err != nil || len(container.Rootfiles) == 0 {
		return "", "", errors.New("EPUB container has no package document")
	}
	opfPath, err := safeResource(container.Rootfiles[0].FullPath)
	if err != nil {
		return "", "", err
	}
	if data, err = read(opfPath); err != nil {
		return "", "", err
	}
	var pkg struct {
		Items []struct {
			ID         string `xml:"id,attr"`
			Href       string `xml:"href,attr"`
			MediaType  string `xml:"media-type,attr"`
			Properties string `xml:"properties,attr"`
		} `xml:"manifest>item"`
		Spine struct {
			TOC string `xml:"toc,attr"`
		} `xml:"spine"`
	}
	if err = xml.Unmarshal(data, &pkg); err != nil {
		return "", "", err
	}
	resolve := func(href string) string {
		u, e := url.Parse(href)
		if e != nil {
			return ""
		}
		name, e := safeResource(path.Join(path.Dir(opfPath), u.Path))
		if e != nil {
			return ""
		}
		return name
	}
	for _, item := range pkg.Items {
		if nav == "" && slices.Contains(strings.Fields(item.Properties), "nav") {
			nav = resolve(item.Href)
		}
		if item.MediaType == "application/x-dtbncx+xml" && (ncx == "" || item.ID == pkg.Spine.TOC) {
			ncx = resolve(item.Href)
		}
	}
	if nav == "" && ncx == "" {
		return "", "", errEPUBNoTOC
	}
	return nav, ncx, nil
}

// epubBookmarkAnchors resolves bookmark blocks to element IDs in the original
// chapters, adding an id attribute where the element has none. Entries are
// returned with chapter#id hrefs; an unresolved block keeps its chapter href.
// Hrefs stay in their manifest form throughout, as block IDs are derived from
// it; they are decoded only to open a file.
func (s *Server) epubBookmarkAnchors(id string, entries []epubExportEntry, read func(string) ([]byte, error), replaced map[string][]byte) ([]epubExportEntry, int, error) {
	wanted := map[string][]string{}
	for _, e := range flattenEPUBExport(entries) {
		if e.BlockID != "" {
			chapter, _, _ := strings.Cut(e.Href, "#")
			wanted[chapter] = append(wanted[chapter], e.BlockID)
		}
	}
	anchors := map[string]string{}
	for chapter, blocks := range wanted {
		name, err := safeResource(chapter)
		if err != nil {
			continue
		}
		cached, err := os.ReadFile(filepath.Join(s.Store.Root, "cache", id, filepath.FromSlash(name)))
		if err != nil {
			continue
		}
		paths := map[string]string{}
		_, _, err = parseEPUBChapter(chapter, string(cached), func(b EPUBReadingBlock, nodes []*html.Node) {
			if !slices.Contains(blocks, b.ID) {
				return
			}
			n := nodes[0]
			if n.Type == html.TextNode {
				n = n.Parent
			}
			paths[b.ID] = epubCSSPath(n)
		})
		if err != nil || len(paths) == 0 {
			continue
		}
		original, err := read(name)
		if err != nil {
			return nil, 0, err
		}
		patched, ids := anchorEPUBElements(original, paths)
		if len(ids) == 0 {
			continue
		}
		if !bytes.Equal(patched, original) {
			replaced[name] = patched
		}
		for block, elementID := range ids {
			anchors[block] = chapter + "#" + (&url.URL{Fragment: elementID}).EscapedFragment()
		}
	}
	missing := 0
	var apply func([]epubExportEntry) []epubExportEntry
	apply = func(in []epubExportEntry) []epubExportEntry {
		out := make([]epubExportEntry, len(in))
		for i, e := range in {
			e.Children = apply(e.Children)
			if e.BlockID != "" {
				if href, ok := anchors[e.BlockID]; ok {
					e.Href = href
				} else {
					e.Href, _, _ = strings.Cut(e.Href, "#")
					missing++
				}
				e.BlockID = ""
			}
			out[i] = e
		}
		return out
	}
	return apply(entries), missing, nil
}

// anchorEPUBElements finds elements by the CSS paths NeoRead derived from the
// parsed chapter and returns each block's element ID. Elements without an id
// get one; nothing else in the source changes. The walk mirrors the HTML
// parser's implied tbody around table rows; other markup the parser
// restructures (invalid nesting) is not found and falls back to the chapter.
func anchorEPUBElements(source []byte, paths map[string]string) ([]byte, map[string]string) {
	byPath := map[string][]string{}
	for block, p := range paths {
		byPath[p] = append(byPath[p], block)
	}
	type frame struct {
		tag, path string
		counts    map[string]int
		implied   bool
	}
	type insertion struct {
		at int
		id string
	}
	decoder := xml.NewDecoder(bytes.NewReader(source))
	decoder.Strict = false
	decoder.AutoClose = xml.HTMLAutoClose
	decoder.Entity = xml.HTMLEntity
	stack := []frame{{counts: map[string]int{}}}
	ids := map[string]string{}
	var inserts []insertion
	for len(ids) < len(paths) {
		token, err := decoder.Token()
		if err != nil {
			break
		}
		switch t := token.(type) {
		case xml.StartElement:
			end := int(decoder.InputOffset())
			name := strings.ToLower(t.Name.Local)
			if top := stack[len(stack)-1]; top.implied && name != "tr" {
				stack = stack[:len(stack)-1]
			}
			open := func(tag string, implied bool) string {
				parent := &stack[len(stack)-1]
				parent.counts[tag]++
				current := tag + ":nth-of-type(" + strconv.Itoa(parent.counts[tag]) + ")"
				if parent.path != "" {
					current = parent.path + " > " + current
				}
				stack = append(stack, frame{tag: tag, path: current, counts: map[string]int{}, implied: implied})
				return current
			}
			if name == "tr" && stack[len(stack)-1].tag == "table" {
				open("tbody", true)
			}
			blocks := byPath[open(name, false)]
			if len(blocks) == 0 {
				continue
			}
			elementID := ""
			for _, a := range t.Attr {
				if a.Name.Space == "" && a.Name.Local == "id" && a.Value != "" {
					elementID = a.Value
				}
			}
			if elementID == "" && end > 0 && end <= len(source) && source[end-1] == '>' {
				elementID = "neoread-" + blocks[0]
				at := end - 1
				if at > 0 && source[at-1] == '/' {
					at--
				}
				inserts = append(inserts, insertion{at, elementID})
			}
			for _, block := range blocks {
				if elementID != "" {
					ids[block] = elementID
				}
			}
		case xml.EndElement:
			if top := stack[len(stack)-1]; top.implied {
				stack = stack[:len(stack)-1]
			}
			if len(stack) > 1 {
				stack = stack[:len(stack)-1]
			}
		}
	}
	if len(inserts) == 0 {
		return source, ids
	}
	sort.Slice(inserts, func(i, j int) bool { return inserts[i].at < inserts[j].at })
	var out bytes.Buffer
	last := 0
	for _, in := range inserts {
		out.Write(source[last:in.at])
		out.WriteString(` id="` + in.id + `"`)
		last = in.at
	}
	out.Write(source[last:])
	return out.Bytes(), ids
}

// epubRelativeHref turns a publication href in manifest form, with an
// optional fragment, into a link relative to dir, the directory of the
// document that holds it. The target keeps its original escaping.
func epubRelativeHref(dir, href string) string {
	target, fragment, hasFragment := strings.Cut(href, "#")
	base := []string{}
	if dir != "." && dir != "" {
		base = strings.Split(dir, "/")
	}
	parts := strings.Split(target, "/")
	common := 0
	for common < len(base) && common < len(parts)-1 {
		if segment, err := url.PathUnescape(parts[common]); err != nil || segment != base[common] {
			break
		}
		common++
	}
	rel := strings.Repeat("../", len(base)-common) + strings.Join(parts[common:], "/")
	if hasFragment {
		rel += "#" + fragment
	}
	return rel
}

func writeEPUBNavList(out *bytes.Buffer, entries []epubExportEntry, dir string) {
	out.WriteString("<ol>")
	for _, e := range entries {
		if e.Href == "" && len(e.Children) == 0 {
			continue
		}
		out.WriteString("<li>")
		if e.Href != "" {
			out.WriteString(`<a href="`)
			_ = xml.EscapeText(out, []byte(epubRelativeHref(dir, e.Href)))
			out.WriteString(`">`)
			_ = xml.EscapeText(out, []byte(e.Label))
			out.WriteString("</a>")
		} else {
			out.WriteString("<span>")
			_ = xml.EscapeText(out, []byte(e.Label))
			out.WriteString("</span>")
		}
		if len(e.Children) > 0 {
			writeEPUBNavList(out, e.Children, dir)
		}
		out.WriteString("</li>")
	}
	out.WriteString("</ol>")
}

// replaceEPUBNav swaps the list of the nav element typed "toc" and keeps the
// rest of the document, including its heading, as it was.
func replaceEPUBNav(source []byte, entries []epubExportEntry, dir string) ([]byte, error) {
	decoder := xml.NewDecoder(bytes.NewReader(source))
	decoder.Strict = false
	decoder.AutoClose = xml.HTMLAutoClose
	decoder.Entity = xml.HTMLEntity
	depth, navDepth := 0, -1
	start, end := -1, -1
	for end < 0 {
		before := int(decoder.InputOffset())
		token, err := decoder.Token()
		if err != nil {
			return nil, errEPUBNoTOC
		}
		switch t := token.(type) {
		case xml.StartElement:
			depth++
			if navDepth < 0 && t.Name.Local == "nav" {
				for _, a := range t.Attr {
					if a.Name.Local == "type" && (a.Name.Space == epubOPSNamespace || a.Name.Space == "epub") && slices.Contains(strings.Fields(a.Value), "toc") {
						navDepth = depth
					}
				}
			} else if navDepth > 0 && depth == navDepth+1 && start < 0 && t.Name.Local == "ol" {
				start = before
			}
		case xml.EndElement:
			if navDepth > 0 && depth == navDepth+1 && start >= 0 && t.Name.Local == "ol" {
				end = int(decoder.InputOffset())
			} else if navDepth > 0 && depth == navDepth {
				// A toc nav without a list: add one before </nav>.
				start, end = before, before
			}
			depth--
		}
	}
	var list bytes.Buffer
	writeEPUBNavList(&list, entries, dir)
	return slices.Concat(source[:start], list.Bytes(), source[end:]), nil
}

// replaceEPUBNCX rewrites the contents of navMap. Entries without a link use
// their first linked descendant, as NCX navPoints require a target; play
// order follows the target so repeated targets share one number.
func replaceEPUBNCX(source []byte, entries []epubExportEntry, dir string) ([]byte, error) {
	decoder := xml.NewDecoder(bytes.NewReader(source))
	decoder.Strict = false
	start, end := -1, -1
	for end < 0 {
		before := int(decoder.InputOffset())
		token, err := decoder.Token()
		if err != nil {
			return nil, errEPUBNoTOC
		}
		switch t := token.(type) {
		case xml.StartElement:
			if t.Name.Local == "navMap" && start < 0 {
				start = int(decoder.InputOffset())
			}
		case xml.EndElement:
			if t.Name.Local == "navMap" && start >= 0 {
				end = before
			}
		}
	}
	var firstHref func(epubExportEntry) string
	firstHref = func(e epubExportEntry) string {
		if e.Href != "" {
			return e.Href
		}
		for _, c := range e.Children {
			if href := firstHref(c); href != "" {
				return href
			}
		}
		return ""
	}
	orders := map[string]int{}
	point := 0
	var write func(*bytes.Buffer, []epubExportEntry)
	write = func(out *bytes.Buffer, items []epubExportEntry) {
		for _, e := range items {
			href := firstHref(e)
			if href == "" {
				continue
			}
			src := epubRelativeHref(dir, href)
			order, ok := orders[src]
			if !ok {
				order = len(orders) + 1
				orders[src] = order
			}
			point++
			out.WriteString(`<navPoint id="neoread-nav-` + strconv.Itoa(point) + `" playOrder="` + strconv.Itoa(order) + `"><navLabel><text>`)
			_ = xml.EscapeText(out, []byte(e.Label))
			out.WriteString(`</text></navLabel><content src="`)
			_ = xml.EscapeText(out, []byte(src))
			out.WriteString(`"/>`)
			write(out, e.Children)
			out.WriteString("</navPoint>")
		}
	}
	var points bytes.Buffer
	write(&points, entries)
	return slices.Concat(source[:start], points.Bytes(), source[end:]), nil
}

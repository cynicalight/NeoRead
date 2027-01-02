package neoread

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"image"
	"io"
	"io/fs"
	"strings"
)

// Check actual expanded bytes (including CRC) before handing an untrusted deck
// to the browser. No entries are extracted to disk or resolved as URLs.
func safeSlideDeck(data []byte) bool {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(z.File) > 2048 {
		return false
	}
	seen := make(map[string]bool, len(z.File))
	remaining := int64(64 << 20)
	pixels := int64(32_000_000)
	pages := 0
	for _, part := range z.File {
		name := strings.ToLower(part.Name)
		if seen[name] || !fs.ValidPath(strings.TrimSuffix(name, "/")) || strings.Contains(name, `\`) || part.UncompressedSize64 > uint64(remaining) || part.UncompressedSize64 > 16<<20 {
			return false
		}
		seen[name] = true
		if strings.HasSuffix(name, "vbaproject.bin") || strings.HasPrefix(name, "ppt/embeddings/") {
			return false
		}
		r, err := part.Open()
		if err != nil {
			return false
		}
		limit := int64(part.UncompressedSize64)
		var buf bytes.Buffer
		var dst io.Writer = io.Discard
		media := strings.HasPrefix(name, "ppt/media/") && !strings.HasSuffix(name, "/")
		if name == "ppt/presentation.xml" || media {
			dst = &buf
		}
		n, err := io.Copy(dst, io.LimitReader(r, limit+1))
		r.Close()
		if err != nil || n != limit {
			return false
		}
		remaining -= n
		if media {
			cfg, _, err := image.DecodeConfig(&buf)
			if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width) > pixels/int64(cfg.Height) {
				return false
			}
			pixels -= int64(cfg.Width) * int64(cfg.Height)
		}
		if name == "ppt/presentation.xml" {
			d := xml.NewDecoder(&buf)
			for {
				token, err := d.Token()
				if errors.Is(err, io.EOF) {
					break
				}
				if err != nil {
					return false
				}
				if tag, ok := token.(xml.StartElement); ok && tag.Name.Local == "sldId" {
					pages++
					if pages > 200 {
						return false
					}
				}
			}
		}
	}
	return pages > 0 && seen["[content_types].xml"] && seen["ppt/_rels/presentation.xml.rels"]
}

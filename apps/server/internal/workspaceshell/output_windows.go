package workspaceshell

import (
	"bytes"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/sys/windows"
)

// PowerShell and cmd use the UTF-8 console set in the preamble. An external
// program can still write legacy ANSI bytes directly to the redirected pipe.
// Decode only malformed lines in the system code page, after chunk assembly;
// a legacy diagnostic must not corrupt a neighbouring UTF-8 line.
func (c *capture) decodeWindows(codePage uint32) {
	data := c.data
	if c.truncated {
		if prefix := completePrefix(data); utf8.Valid(prefix) {
			c.data = prefix
			return
		}
	}
	if utf8.Valid(data) {
		return
	}
	out := make([]byte, 0, len(data))
	var wide []uint16
	for line := range bytes.Lines(data) {
		last := c.truncated && line[len(line)-1] != '\n'
		if last && utf8.Valid(completePrefix(line)) {
			line = completePrefix(line)
		}
		if utf8.Valid(line) {
			out = append(out, line...)
		} else {
			if len(wide) < len(line) {
				wide = make([]uint16, len(line))
			}
			const strict = 8 // MB_ERR_INVALID_CHARS
			n, err := windows.MultiByteToWideChar(codePage, strict, &line[0], int32(len(line)), &wide[0], int32(len(wide)))
			if err != nil && last && len(line) > 1 {
				// The byte limit may have split the final DBCS pair.
				n, err = windows.MultiByteToWideChar(codePage, strict, &line[0], int32(len(line)-1), &wide[0], int32(len(wide)))
			}
			if err == nil {
				out = append(out, string(utf16.Decode(wide[:n]))...)
			} else {
				out = append(out, bytes.ToValidUTF8(line, []byte("�"))...)
			}
		}
		if len(out) > outputLimit {
			out = completePrefix(out[:outputLimit])
			c.truncated = true
			break
		}
	}
	c.data = out
}

package neoread

import (
	"context"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// annotationPDFRects uses the same PDF.js text spans as the document corpus.
// OCR blocks already carry line geometry in the layout manifest.
func (a *documentAgent) annotationPDFRects(ctx context.Context, doc Document, anchors []pdfSourceAnchor, blocks []PDFBlock) ([]pdfPageBounds, bool) {
	var pageSpans []pdfTextSpan
	var extracted bool
	var rects []pdfPageBounds
	for _, anchor := range anchors {
		var spans []pdfTextSpan
		for _, block := range blocks {
			if block.ID == anchor.BlockID {
				for _, line := range block.OCRLines {
					spans = append(spans, pdfTextSpan{Text: line.Text, Bounds: line.Bounds})
				}
				break
			}
		}
		if len(spans) == 0 {
			if !extracted {
				if corpusProcessor() == "" || os.Getenv("NEOREAD_NODE") == "" {
					return nil, false
				}
				readCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				pdf, err := a.server.extractPDFText(readCtx, doc, []string{strconv.Itoa(anchor.Page)})
				cancel()
				if err != nil || len(pdf.Pages) != 1 || pdf.Pages[0].Page != anchor.Page {
					return nil, false
				}
				pageSpans, extracted = pdf.Pages[0].Spans, true
			}
			for _, span := range pageSpans {
				b, r := anchor.Bounds, span.Bounds
				cx, cy := r.X+r.Width/2, r.Y+r.Height/2
				if cx >= b.X && cx <= b.X+b.Width && cy >= b.Y && cy <= b.Y+b.Height {
					spans = append(spans, span)
				}
			}
		}
		matched := pdfSpanQuoteRects(spans, anchor.Source)
		if len(matched) == 0 {
			return nil, false
		}
		rects = append(rects, matched...)
	}
	return rects, len(rects) > 0
}

func pdfSpanQuoteRects(spans []pdfTextSpan, quote string) []pdfPageBounds {
	var text strings.Builder
	offsets := make([]int, len(spans))
	var offset int
	for i, span := range spans {
		if i > 0 {
			previous := spans[i-1].Bounds
			if math.Abs(span.Bounds.Y-previous.Y) > min(span.Bounds.Height, previous.Height)*0.6 {
				text.WriteByte('\n')
			} else {
				text.WriteByte(' ')
			}
			offset++
		}
		offsets[i] = offset
		text.WriteString(span.Text)
		offset += utf16Length(span.Text)
	}
	match, ok := matchAnnotationQuote(quote, text.String())
	if !ok {
		return nil
	}
	// A repeated quote in the same geometry is ambiguous even if the block
	// matched exactly. Ask for longer context instead of guessing an occurrence.
	_, firstRuneBytes := utf8.DecodeRuneInString(match.Matched)
	if tail, ok := textMarkSlice(text.String(), match.UTF16Start+utf16Length(match.Matched[:firstRuneBytes]), offset); ok {
		if _, repeated := matchAnnotationQuote(quote, tail); repeated {
			return nil
		}
	}
	var rects []pdfPageBounds
	for i, span := range spans {
		length := utf16Length(span.Text)
		start, end := max(0, match.UTF16Start-offsets[i]), min(length, match.UTF16End-offsets[i])
		if start >= end {
			continue
		}
		// PDF.js provides an advance for the entire text item. Interpolate only
		// the clipped edge items between their measured endpoints.
		r := span.Bounds
		r.X += r.Width * float64(start) / float64(length)
		r.Width *= float64(end-start) / float64(length)
		right, bottom := min(1, r.X+r.Width), min(1, r.Y+r.Height)
		x, y := max(0, r.X), max(0, r.Y)
		if !(right > x && bottom > y) {
			return nil
		}
		rects = append(rects, pdfPageBounds{X: x, Y: y, Width: right - x, Height: bottom - y})
	}
	return rects
}

func missingPDFAnnotationGeometry(page int, blockID, contextText string) map[string]any {
	return map[string]any{
		"error": "geometry_unavailable", "page": page, "blockId": blockID,
		"message": "The quote was found, but it could not be aligned uniquely to the PDF text geometry. Re-read the page and try a longer verbatim quote or a passage with a selectable text layer.",
		"excerpt": documentExcerpt(contextText, 240),
	}
}

package neoread

import (
	"slices"
	"strings"
)

// Keep the concrete input so PDF formula conversion and EPUB anchors retain
// their existing processing paths.
func selectTranslationBlocks(input translationInput, ids []string) translationInput {
	switch m := input.(type) {
	case layoutManifest:
		blocks := make([]PDFBlock, 0, len(ids))
		for _, block := range m.Blocks {
			if slices.Contains(ids, block.ID) {
				blocks = append(blocks, block)
			}
		}
		if m.readingOrder == nil {
			m.readingOrder = m.Blocks
		}
		m.Blocks = blocks
		return m
	case epubTranslationDocument:
		blocks := make(epubTranslationDocument, 0, len(ids))
		for _, block := range m {
			if slices.Contains(ids, block.ID) {
				blocks = append(blocks, block)
			}
		}
		return blocks
	default:
		panic("unsupported translation input")
	}
}

// Translation operates on ordered text, independently of PDF geometry or EPUB DOM.
type translationInput interface {
	translationParagraphs() []translationParagraph
	translationFrontMatter() []string
	// Pending records for every translatable unit, including non-text work.
	translationItems() []TranslationBlock
}

func (m layoutManifest) fullOrder() []PDFBlock {
	if m.readingOrder != nil {
		return m.readingOrder
	}
	return m.Blocks
}

func (m layoutManifest) translationParagraphs() []translationParagraph {
	out := []translationParagraph{}
	var notes []translationParagraph
	order := m.fullOrder()
	// Selections are ordered subsets. Keep the original position across retries.
	selected := m.Blocks
	for i := range order {
		if len(selected) == 0 {
			break
		}
		if order[i].ID != selected[0].ID {
			continue
		}
		b := selected[0]
		selected = selected[1:]
		if source := translationSource(b); source != "" {
			p := translationParagraph{BlockID: b.ID, SourceHash: translationHash(source), Source: source, Page: b.Page, order: order[i:]}
			// Captions are translated from Caption; mathText belongs to Text.
			if source == strings.TrimSpace(b.Text) {
				p.Prompt = strings.TrimSpace(b.MathText)
				p.protectCitations()
			}
			if b.Label == "footnote" {
				notes = append(notes, p)
				continue
			}
			out = append(out, p)
		}
	}
	return append(out, notes...)
}

// translationItems lists every work unit, text rows and image conversions:
// one block can own both, keyed apart by source hash.
func (m layoutManifest) translationItems() []TranslationBlock {
	out := []TranslationBlock{}
	for _, b := range m.Blocks {
		if needsTranslation(b) {
			out = append(out, newTranslation(b))
		}
		if item, ok := conversionItem(b); ok {
			out = append(out, item)
		}
	}
	return out
}

// textItems lists only the rows the text queue translates.
func (m layoutManifest) textItems() []TranslationBlock {
	out := []TranslationBlock{}
	for _, b := range m.Blocks {
		if needsTranslation(b) {
			out = append(out, newTranslation(b))
		}
	}
	return out
}

// Keep verbatim title-page evidence when PDF author metadata is missing.
func (m layoutManifest) translationFrontMatter() []string {
	out := []string{}
	for _, b := range m.Blocks {
		if b.Page != 1 {
			break
		}
		text := strings.TrimSpace(b.Text)
		if b.Label == "paragraph_title" || strings.EqualFold(text, "abstract") || text == "摘要" {
			break
		}
		if text != "" && !isImageAsset(b) && !isPDFPageDecoration(b) {
			out = append(out, text)
		}
	}
	return out
}
func (s *Server) readTranslationSource(id string) (translationInput, error) {
	d, err := s.Store.Document(id)
	if err != nil {
		return nil, err
	}
	if d.Type == "epub" {
		return s.readEPUBBlocks(id)
	}
	return s.readLayout(id)
}

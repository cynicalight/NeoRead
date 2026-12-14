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
		// Keep the full list for join evidence: blocks outside the scope
		// can still sit between two scoped paragraphs (#400).
		if m.untrimmedBlocks == nil {
			m.untrimmedBlocks = m.Blocks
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

func (m layoutManifest) translationParagraphs() []translationParagraph {
	out := []translationParagraph{}
	for _, b := range m.Blocks {
		if source := translationSource(b); source != "" {
			p := translationParagraph{BlockID: b.ID, SourceHash: translationHash(source), Source: source}
			// Captions are translated from Caption; mathText belongs to Text.
			if source == strings.TrimSpace(b.Text) {
				p.Prompt = strings.TrimSpace(b.MathText)
				p.protectCitations()
			}
			out = append(out, p)
		}
	}
	// Virtually join paragraphs the layout split at a column break (#400).
	// The join decision uses the full manifest when the blocks were
	// trimmed to a scope, so a figure, title or completed block between
	// two scoped paragraphs still blocks a false join.
	blocks := m.Blocks
	if len(m.untrimmedBlocks) > 0 {
		blocks = m.untrimmedBlocks
	}
	return joinTranslationParagraphs(blocks, out)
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

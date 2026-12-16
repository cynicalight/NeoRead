package neoread

import (
	"bytes"
	"encoding/json"
	"math"
)

// annotationCard is where an always-shown note card sits. Every field is
// optional; an annotation without a card opens it at its default place.
//
// w and h are a resized box in card units shared by every view. page is the
// card's top-left from the annotation end on the original PDF page, in card
// units. text places the card in reflowed, translated and EPUB text relative
// to one paragraph box: u,v are fractions of its width and height from its
// top-left, unclamped, so a card may hang outside the paragraph.
type annotationCard struct {
	W    *float64            `json:"w,omitempty"`
	H    *float64            `json:"h,omitempty"`
	Page *annotationCardPage `json:"page,omitempty"`
	Text *annotationCardText `json:"text,omitempty"`
}

type annotationCardPage struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
}

type annotationCardText struct {
	BlockID string   `json:"blockId"`
	Side    string   `json:"side"`
	U       *float64 `json:"u"`
	V       *float64 `json:"v"`
	// Order finds a nearby paragraph when the block ID no longer exists: the
	// EPUB chapter and block order, or the PDF page and index on the page.
	Order *annotationCardOrder `json:"order,omitempty"`
}

type annotationCardOrder struct {
	Chapter *int `json:"chapter,omitempty"`
	Page    *int `json:"page,omitempty"`
	Block   *int `json:"block"`
}

// Bounds reject corrupt values only; any position a drag can produce passes.
const (
	annotationCardMaxBox    = 10000
	annotationCardMaxOffset = 100000
	annotationCardMaxUV     = 1000
	annotationCardMaxID     = 256
)

func finiteWithin(value *float64, limit float64) bool {
	return value != nil && !math.IsNaN(*value) && !math.IsInf(*value, 0) && math.Abs(*value) <= limit
}

func roundCard(value *float64) *float64 {
	rounded := math.Round(*value*10000) / 10000
	return &rounded
}

// parseAnnotationCard validates a card object and returns it normalized:
// unknown keys dropped, coordinates rounded to four decimals.
func parseAnnotationCard(raw json.RawMessage) (json.RawMessage, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, false
	}
	var card annotationCard
	if json.Unmarshal(trimmed, &card) != nil {
		return nil, false
	}
	if (card.W == nil) != (card.H == nil) {
		return nil, false
	}
	if card.W != nil {
		if !finiteWithin(card.W, annotationCardMaxBox) || !finiteWithin(card.H, annotationCardMaxBox) || *card.W <= 0 || *card.H <= 0 {
			return nil, false
		}
		card.W, card.H = roundCard(card.W), roundCard(card.H)
	}
	if page := card.Page; page != nil {
		if !finiteWithin(page.X, annotationCardMaxOffset) || !finiteWithin(page.Y, annotationCardMaxOffset) {
			return nil, false
		}
		page.X, page.Y = roundCard(page.X), roundCard(page.Y)
	}
	if text := card.Text; text != nil {
		if text.BlockID == "" || len(text.BlockID) > annotationCardMaxID ||
			(text.Side != "source" && text.Side != "translation") ||
			!finiteWithin(text.U, annotationCardMaxUV) || !finiteWithin(text.V, annotationCardMaxUV) {
			return nil, false
		}
		text.U, text.V = roundCard(text.U), roundCard(text.V)
		if order := text.Order; order != nil {
			if order.Block == nil || *order.Block < 0 || (order.Chapter == nil) == (order.Page == nil) ||
				(order.Chapter != nil && *order.Chapter < 0) || (order.Page != nil && *order.Page < 0) {
				return nil, false
			}
		}
	}
	normalized, err := json.Marshal(card)
	if err != nil {
		return nil, false
	}
	return normalized, true
}

// withoutCard drops the card from an annotation body. Card moves are layout,
// not edits: undo history ignores them and keeps the current card.
func withoutCard(fields map[string]any) {
	delete(fields, "card")
}

// keepCurrentCard returns body with the card of current, or without one when
// current has none. An undo restores text and marks but leaves cards where
// the reader last put them.
func keepCurrentCard(body, current string) string {
	if body == "" || current == "" {
		return body
	}
	var restored, live map[string]json.RawMessage
	if json.Unmarshal([]byte(body), &restored) != nil || json.Unmarshal([]byte(current), &live) != nil {
		return body
	}
	if bytes.Equal(restored["card"], live["card"]) {
		return body
	}
	if card, ok := live["card"]; ok {
		restored["card"] = card
	} else {
		delete(restored, "card")
	}
	out, err := json.Marshal(restored)
	if err != nil {
		return body
	}
	return string(out)
}

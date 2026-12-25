package neoread

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
)

func validAnnotationKind(a Annotation, format string) bool {
	switch a.Kind {
	case "highlight", "underline", "note", "question", "bookmark":
		return true
	case "ink":
	default:
		return false
	}
	if format != "pdf" || len(a.Color) != 7 || a.Color[0] != '#' || a.Quote != "" || a.Note != "" {
		return false
	}
	if _, err := hex.DecodeString(a.Color[1:]); err != nil {
		return false
	}
	// Strokes have no text anchors. Reject mixed locations so that text
	// recovery and translation can never reinterpret a drawing.
	var loc struct {
		Type string `json:"type"`
		Page int    `json:"page"`
		Ink  struct {
			Width  float64 `json:"width"`
			Points []any   `json:"points"`
		} `json:"ink"`
	}
	decoder := json.NewDecoder(bytes.NewReader(a.Location))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&loc) != nil || loc.Ink.Width < 0.5 || loc.Ink.Width > 12 {
		return false
	}
	points := loc.Ink.Points
	if len(points) < 4 || len(points) > 8192 || len(points)%2 != 0 {
		return false
	}
	for _, p := range points {
		x, ok := p.(float64)
		if !ok || x < 0 || x > 1 {
			return false
		}
	}
	return true
}

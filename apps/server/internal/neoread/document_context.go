package neoread

import (
	"context"
	"time"
	"unicode/utf8"
)

const defaultDocumentContextTokens = 65536

// A conservative estimate of consumed text, not billable usage. Window capacity
// is obtained separately from provider metadata.
func estimateDocumentTokens(text string) int {
	ascii, other := 0, 0
	for _, r := range text {
		if r < 128 {
			ascii++
		} else {
			other++
		}
	}
	return (ascii+2)/3 + other
}
// Reserve one quarter for instructions, previous conversation, tool envelopes,
// and output. Callers subtract their actual prompt/overview estimate as well.
func documentSourceBudget(contextTokens int) int { return contextTokens * 3 / 4 }
func validOverviewText(text string, maxRunes int) bool {
	return utf8.ValidString(text) && utf8.RuneCountInString(text) <= maxRunes
}

func validContextWindow(n int) int {
	if n >= 1024 && n <= 32<<20 {
		return n
	}
	return 0
}
func resolveDocumentContext(reported int, source string) (int, string) {
	if reported = validContextWindow(reported); reported > 0 {
		return reported, source
	}
	return defaultDocumentContextTokens, "fallback_estimate"
}
func (s *Server) overviewContextWindow(ctx context.Context) (int, string) {
	return s.documentContextWindow(ctx, s.aiConfig())
}
func (s *Server) documentContextWindow(ctx context.Context, config AIConfig) (int, string) {
	window, source := 0, ""
	child, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	switch config.Primary {
	case "api":
		req, err := s.apiAgentAdapter(config, taskChat).resolve(child, false)
		if err == nil {
			window, source = req.ContextWindow, "api_models"
		}
	default:
		if _, ok := config.piConnections[config.Primary]; ok {
			adapter := piProviderAdapter{s, config.Primary, config, taskChat}
			if _, req, err := adapter.resolve(child, false); err == nil {
				window, source = req.ContextWindow, "pi_models"
			}
		}
	}
	return resolveDocumentContext(window, source)
}

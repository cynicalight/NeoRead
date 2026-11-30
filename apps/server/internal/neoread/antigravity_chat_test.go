package neoread

import (
	"strings"
	"testing"
)

func TestAntigravityChatUsesLocalEvidenceAndRetainsCitations(t *testing.T) {
	s, a := originalDocumentFixture(t)
	in := AIInput{
		Prompt: "COBALT-19",
		Chat: &chatInput{
			Agent: a, Title: "Reader fixture", Question: "COBALT-19", CurrentText: "CURRENT-EXCERPT",
			History: []Message{{Role: "user", Content: "EARLIER-QUESTION"}},
		},
		Images: [][]byte{{1, 2, 3}},
	}
	resolved, err := antigravityChatInput(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	if a.Mode != "retrieval" || a.canViewPages || len(a.turnEvidence()) == 0 || len(resolved.images()) != 1 {
		t.Fatal("missing original evidence or attachment")
	}
	source := a.turnEvidence()[0].SourceID
	for _, text := range []string{"CURRENT-EXCERPT", "EARLIER-QUESTION", "COBALT-19", source} {
		if !strings.Contains(resolved.Prompt, text) {
			t.Fatalf("missing content %q in prompt", text)
		}
	}
	if err = s.saveDocumentAgentAnswer(t.Context(), a, "依据原文 ["+source+"]", "antigravity"); err != nil {
		t.Fatal(err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(string(history[0].References), `"href"`) {
		t.Fatalf("lost original citation location: %v %v", history, err)
	}
}

package neoread

import "testing"

func TestResearchRevisionsAreServerOwned(t *testing.T) {
	s := testServer(t)
	p := researchProject{Name: "History", Questions: []researchQuestion{}, DocumentIDs: []string{}, Memories: []researchMemory{{ID: "m", Kind: "hypothesis", Text: "initial"}}}
	researchRequest(t, s, "POST", "", p, 201, &p)
	p.Memories[0].Text = "changed"
	p.Memories[0].History = []researchRevision{{Text: "invented"}}
	researchRequest(t, s, "PUT", "/"+p.ID, p, 200, &p)
	if h := p.Memories[0].History; len(h) != 1 || h[0].Text != "initial" || h[0].ReplacedAt == "" {
		t.Fatal(h)
	}
	p.Name = "Changed title"
	researchRequest(t, s, "PUT", "/"+p.ID, p, 200, &p)
	if len(p.Memories[0].History) != 1 {
		t.Fatal("unrelated edit recorded")
	}
	p.Memories = []researchMemory{}
	researchRequest(t, s, "PUT", "/"+p.ID, p, 200, &p)
	var all struct{ Projects []researchProject }
	researchRequest(t, s, "GET", "", nil, 200, &all)
	if len(all.Projects[0].Memories) != 0 {
		t.Fatal("history resurrected")
	}
}

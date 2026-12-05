package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLibraryAttachmentsListAndReadText(t *testing.T) {
	s := testServer(t)
	d := attachmentPaper(t, s, 1)
	// Over one response window, with multi-byte text across the boundary.
	text := strings.Repeat("补充实验数据 supplement ", 900)
	notes := addedAttachment(t, s, d.ID, "notes.md", []byte(text))
	binary := addedAttachment(t, s, d.ID, "data.bin", []byte{0x89, 'P', 'N', 'G', 0, 1, 2})
	if w := attachmentJSON(t, s, "/api/documents/"+d.ID+"/attachments", `{"title":"Project page","url":"https://example.org/supplement"}`); w.Code != 201 {
		t.Fatal(w.Code, w.Body.String())
	}
	chat := &chatInput{server: s, DocumentID: d.ID}
	call := func(arguments string) string {
		t.Helper()
		result, err := chat.callLibraryTool(t.Context(), "library_attachments", json.RawMessage(arguments), id(), nil)
		if err != nil {
			t.Fatal(err)
		}
		return string(result)
	}

	var list struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal([]byte(call(`{}`)), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 3 || list.Items[2]["url"] != "https://example.org/supplement" || list.Items[0]["filename"] != "notes.md" {
		t.Fatalf("list = %v", list.Items)
	}
	for _, item := range list.Items {
		if _, leaked := item["Hash"]; leaked {
			t.Fatal("storage hash exposed to the model")
		}
	}

	var read strings.Builder
	arguments := `{"attachment":"` + notes.ID + `"}`
	for pages := 0; ; pages++ {
		var page struct {
			Text       string `json:"text"`
			NextOffset *int64 `json:"nextOffset"`
		}
		if err := json.Unmarshal([]byte(call(arguments)), &page); err != nil || page.Text == "" {
			t.Fatalf("page %d: %v %+v", pages, err, page)
		}
		read.WriteString(page.Text)
		if page.NextOffset == nil {
			if pages == 0 {
				t.Fatal("a long attachment was returned in one window")
			}
			break
		}
		arguments = jsonText(map[string]any{"attachment": notes.ID, "offset": *page.NextOffset})
	}
	if read.String() != text {
		t.Fatal("paged text does not reassemble the attachment")
	}

	for arguments, reason := range map[string]string{
		`{"attachment":"` + binary.ID + `"}`:                    "attachment_not_text",
		`{"attachment":"` + list.Items[2]["id"].(string) + `"}`: "attachment_is_link",
		`{"attachment":"missing"}`:                              "attachment_not_found",
		`{"attachment":"` + notes.ID + `","offset":1}`:          "invalid_attachment_offset",
		`{"offset":5}`: "invalid_attachment_arguments",
	} {
		if result := call(arguments); !strings.Contains(result, reason) {
			t.Fatalf("%s: %s", arguments, result)
		}
	}
}

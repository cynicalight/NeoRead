package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

var errStaleCorpusResource = errors.New("原文位置已失效")

// A tool without an explicit target uses the turn's focus. Do not teach the
// model to infer a current document from the previous turn or the window.
func addressedDocumentTools(focused bool) []documentToolDefinition {
	tools := make([]documentToolDefinition, len(documentToolDefinitions))
	for i, tool := range documentToolDefinitions {
		var schema struct {
			Type                 string                     `json:"type"`
			Properties           map[string]json.RawMessage `json:"properties"`
			Required             []string                   `json:"required,omitempty"`
			AdditionalProperties bool                       `json:"additionalProperties"`
		}
		if err := json.Unmarshal(tool.Schema, &schema); err != nil {
			panic(err)
		}
		schema.Properties["documentId"] = json.RawMessage(`{"type":"string","minLength":1,"maxLength":128,"description":"Full library document ID. Omit only for this turn's focused document."}`)
		if !focused {
			schema.Required = append(schema.Required, "documentId")
		}
		tool.Schema = json.RawMessage(jsonText(schema))
		tool.Description += " For another document cite only returned [R…] resources, not its block IDs."
		tools[i] = tool
	}
	return tools
}

var focusedDocumentTools = addressedDocumentTools(true)
var explicitDocumentTools = addressedDocumentTools(false)

// Resolve before accessing the corpus. An out-of-scope ID is indistinguishable
// from a missing document, and a failed lookup must not fall back to the focus.
func (c *chatInput) documentToolTarget(ctx context.Context, args json.RawMessage, vision bool) (*documentAgent, json.RawMessage, func(), string) {
	var fields map[string]json.RawMessage
	if err := strictToolArguments(args, &fields); err != nil || fields == nil {
		return nil, nil, nil, "invalid_arguments"
	}
	target := c.DocumentID
	if raw, ok := fields["documentId"]; ok {
		// JSON null must not silently retain the default focus.
		target = ""
		if json.Unmarshal(raw, &target) != nil || target == "" || len(target) > 128 {
			return nil, nil, nil, "invalid_arguments"
		}
		delete(fields, "documentId")
		args = json.RawMessage(jsonText(fields))
	}
	if c.Agent != nil && target == c.DocumentID {
		return c.Agent, args, nil, ""
	}
	if c.SessionID == "" || target == "" || c.AutomationID != "" {
		return nil, nil, nil, "missing_document_reference"
	}
	doc, err := c.server.Store.Document(target)
	if err != nil || doc.DeletedAt != "" || !c.libraryDocumentInScope(doc) {
		return nil, nil, nil, "document_not_found"
	}
	child, finish, err := c.server.beginDocumentTask(ctx, target)
	if err != nil {
		return nil, nil, nil, "document_unavailable"
	}
	corpus, err := c.server.documentCorpus(child, target, child.Err)
	if err != nil {
		finish()
		return nil, nil, nil, "document_index_unavailable"
	}
	a := &documentAgent{chat: c, ctx: child, server: c.server, corpus: corpus, canViewPages: vision, libraryTarget: &doc}
	if err := a.prepareReading(child, AIInput{Prompt: c.Question}); err != nil {
		finish()
		return nil, nil, nil, "document_index_unavailable"
	}
	return a, args, finish, ""
}

// S and block citations are local to one focused corpus. A secondary read
// instead issues session-wide R references, including for rendered pages.
const corpusResourcePrefix = "corpus:"

func (a *documentAgent) addressResources(result map[string]any, items []any) {
	doc := a.libraryTarget
	result["documentId"] = doc.ID
	result["title"] = doc.Title
	images, _ := result["pageImages"].([]documentPageImage)
	refs := make([]LibraryResource, 0, len(items)+len(images))
	for _, item := range items {
		row := item.(map[string]any)
		block, _ := row["blockId"].(string)
		if block == "" { // An outline is not verbatim evidence.
			continue
		}
		location := row["location"].(map[string]any)
		page, _ := location["page"].(float64)
		href, _ := location["href"].(string)
		text, ok := row["text"].(string)
		if !ok {
			text, _ = row["excerpt"].(string)
		}
		ref := libraryPassageResource(doc.ID, doc.Title, doc.Type, corpusResourcePrefix+block, href, int(page), libraryContentHash(text))
		if doc.Type == "epub" {
			ref.Label = href
		}
		refs = append(refs, ref)
	}
	for _, image := range images {
		refs = append(refs, libraryPassageResource(doc.ID, doc.Title, doc.Type, corpusResourcePrefix+"page:"+image.Revision, "", image.Page, image.Hash))
	}
	if len(refs) == 0 {
		refs = append(refs, LibraryResource{Kind: "document", DocumentID: doc.ID, Title: doc.Title})
	}
	a.resources = a.chat.registerLibraryResources(refs)
	result["resources"] = a.resources
	for i, image := range images {
		image.SourceID = a.resources[i].ID
		images[i] = image
	}
	for i, item := range items {
		row := item.(map[string]any)
		if _, ok := row["blockId"]; ok {
			row["sourceId"] = a.resources[i].ID
		}
	}
}

// Corpus blocks are not layout block IDs. Revalidate both their revision and
// content before returning the native PDF rectangles or EPUB text range.
func (s *Server) resolveCorpusResource(ctx context.Context, doc Document, block, href string, page int, hash string) (json.RawMessage, error) {
	fingerprint, err := s.corpusFingerprint(doc)
	if err != nil {
		return nil, err
	}
	if rev, ok := strings.CutPrefix(block, "page:"); ok && doc.Type == "pdf" && page > 0 {
		var current string
		if err := s.Store.DB.QueryRowContext(ctx, "SELECT revision FROM document_corpora WHERE document_id=? AND fingerprint=?", doc.ID, fingerprint).Scan(&current); err != nil || current != rev {
			return nil, errStaleCorpusResource
		}
		_, image, err := s.cachedPageImage(doc.ID, rev, page)
		if err == nil && image.Hash == hash {
			return json.RawMessage(fmt.Sprintf(`{"type":"pdf","page":%d}`, page)), nil
		}
	} else if _, ordinal, ok := strings.Cut(block, "-"); ok {
		i, err := strconv.Atoi(ordinal)
		if err == nil && i > 0 {
			var raw string
			var p documentPassage
			var loc struct {
				Page int    `json:"page"`
				Href string `json:"href"`
			}
			err = s.Store.DB.QueryRowContext(ctx, "SELECT json_extract(body,?) FROM document_corpora WHERE document_id=? AND fingerprint=?", fmt.Sprintf("$.passages[%d]", i-1), doc.ID, fingerprint).Scan(&raw)
			if err == nil && json.Unmarshal([]byte(raw), &p) == nil && p.ID == block && libraryContentHash(p.Text) == hash && json.Unmarshal(p.Location, &loc) == nil && loc.Page == page && loc.Href == href {
				return p.Location, nil
			}
		}
	}
	return nil, errStaleCorpusResource
}

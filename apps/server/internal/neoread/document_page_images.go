package neoread

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"neoread.local/server/internal/runtimeenv"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const pageImageVersion = "pdfjs-pages-v1"
const pageImageTokens = 8192 // Conservative context estimate, not billable usage.

type documentPageImage struct {
	DocumentID string `json:"documentId,omitempty"`
	Bytes      int    `json:"bytes"`
	Page       int    `json:"page"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	Revision   string `json:"corpusRevision"`
	Hash       string `json:"contentHash"`
	SourceID   string `json:"sourceId"`
}

func pageImageName(revision string, page int) (string, error) {
	decoded, err := hex.DecodeString(revision)
	if err != nil || len(decoded) != 32 || page < 1 {
		return "", generationError(ErrorProtocol, "页面图片来源无效")
	}
	return filepath.Join(pageImageVersion, revision, fmt.Sprintf("page-%d.png", page)), nil
}
func (s *Server) cachedPageImage(documentID, revision string, page int) ([]byte, documentPageImage, error) {
	var image documentPageImage
	name, err := pageImageName(revision, page)
	if err != nil {
		return nil, image, err
	}
	root, err := os.OpenRoot(filepath.Join(s.Store.Root, "cache", documentID, "page-images"))
	if err != nil {
		return nil, image, err
	}
	defer root.Close()
	file, err := root.Open(name)
	if err != nil {
		return nil, image, err
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, image, generationError(ErrorProtocol, "页面图片不可读")
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 {
		return nil, image, generationError(ErrorProtocol, "页面图片格式无效")
	}
	image = documentPageImage{Page: page, Width: config.Width, Height: config.Height, Bytes: len(data), Revision: revision, Hash: sourceKey(string(data))}
	return data, image, nil
}

func (s *Server) renderDocumentPages(ctx context.Context, c *documentCorpus, pages []int) ([]documentPageImage, error) {
	d, err := s.Store.Document(c.DocumentID)
	if err != nil || d.Type != "pdf" || d.DeletedAt != "" {
		return nil, generationError(ErrorCapability, "此工具只支持当前 PDF")
	}
	missing := []string{}
	for _, page := range pages {
		if _, _, err := s.cachedPageImage(d.ID, c.Revision, page); err != nil {
			missing = append(missing, strconv.Itoa(page))
		}
	}
	if len(missing) > 0 {
		node, processor := os.Getenv("NEOREAD_NODE"), os.Getenv("NEOREAD_PROCESSOR")
		if node == "" || processor == "" {
			return nil, generationError(ErrorConfiguration, "PDF 页面渲染程序不可用，请重新构建 NeoRead")
		}
		work, err := os.MkdirTemp(filepath.Join(s.Store.Root, "ai-work"), "page-images-")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(work)
		child, cancel := context.WithTimeout(ctx, 3*time.Minute)
		defer cancel()
		cmd := runtimeenv.CommandContext(child, node, filepath.Join(filepath.Dir(processor), "render-pages.mjs"), "--input", s.Store.File(d), "--output", work, "--pages", strings.Join(missing, ","))
		cmd.Dir, cmd.Env, cmd.Stderr = work, append(os.Environ(), "ELECTRON_RUN_AS_NODE=1"), io.Discard
		cmd.WaitDelay = 3 * time.Second
		if err = cmd.Run(); err != nil {
			if child.Err() != nil {
				return nil, child.Err()
			}
			return nil, generationError(ErrorProtocol, "PDF 页面渲染失败")
		}
		if fingerprint, err := s.corpusFingerprint(d); err != nil || fingerprint != c.Fingerprint {
			return nil, generationError(ErrorProtocol, "原文已更新，请重新读取页面")
		}
		for _, number := range missing {
			page, _ := strconv.Atoi(number)
			name, err := pageImageName(c.Revision, page)
			if err != nil {
				return nil, err
			}
			target := filepath.Join(s.Store.Root, "cache", d.ID, "page-images", name)
			if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
				return nil, err
			}
			if err = os.Rename(filepath.Join(work, "page-"+number+".png"), target); err != nil {
				return nil, err
			}
		}
	}
	images := []documentPageImage{}
	for _, page := range pages {
		_, image, err := s.cachedPageImage(d.ID, c.Revision, page)
		if err != nil {
			return nil, err
		}
		images = append(images, image)
	}
	return images, nil
}

func pageEvidence(image documentPageImage) documentEvidence {
	return documentEvidence{SourceID: image.SourceID, BlockID: fmt.Sprintf("page-image-%d", image.Page), Text: fmt.Sprintf("PDF 第 %d 页图像", image.Page), Location: json.RawMessage(fmt.Sprintf(`{"type":"pdf","page":%d}`, image.Page)), Revision: image.Revision, Hash: image.Hash, Precision: "page", PageImage: &image}
}

func (a *documentAgent) pageEvidence(image documentPageImage) documentEvidence {
	ev := pageEvidence(image)
	if library := a.corpus.Library; library != nil {
		ev.DocumentID, ev.DocumentRevision, ev.Revision = image.DocumentID, image.Revision, a.corpus.Revision
		ev.BlockID = libraryBlockID(image.DocumentID, ev.BlockID)
		for _, p := range library.Papers {
			if p.ID == image.DocumentID {
				ev.DocumentTitle = p.Title
				break
			}
		}
	}
	return ev
}

func (a *documentAgent) pageImageData(image documentPageImage) ([]byte, error) {
	documentID := a.corpus.DocumentID
	if library := a.corpus.Library; library != nil {
		source := library.Sources[image.DocumentID]
		if source == nil || source.Revision != image.Revision {
			return nil, generationError(ErrorProtocol, "已读页面图片不属于当前论文范围")
		}
		documentID = image.DocumentID
	}
	data, actual, err := a.server.cachedPageImage(documentID, image.Revision, image.Page)
	if err != nil || actual.Hash != image.Hash {
		return nil, generationError(ErrorProtocol, "已读页面图片不可用，请重新读取")
	}
	return data, nil
}

func resultPageImages(raw json.RawMessage) []documentPageImage {
	var result struct {
		Images []documentPageImage `json:"pageImages"`
	}
	_ = json.Unmarshal(raw, &result)
	return result.Images
}

// Uses the same attempt lock, cancellation, trace and coverage as text tools.
func (a *documentAgent) readPDFPages(ctx context.Context, args json.RawMessage) (map[string]any, error) {
	var q struct {
		DocumentID string `json:"documentId"`
		Pages      []int  `json:"pages"`
	}
	if strictToolArguments(args, &q) != nil || len(q.Pages) == 0 {
		return map[string]any{"error": "invalid_arguments"}, nil
	}
	if !a.canViewPages {
		return map[string]any{"error": "vision_unavailable", "message": "The current model has no verified image input capability. Do not infer unseen figures."}, nil
	}
	corpus := a.corpus
	offset := len(corpus.Passages)
	if library := a.corpus.Library; library != nil {
		corpus = library.Sources[q.DocumentID]
		if corpus == nil {
			return map[string]any{"error": "invalid_document", "message": "Choose documentId from the selected papers."}, nil
		}
		offset += library.PageOffsets[q.DocumentID]
	} else if q.DocumentID != "" {
		return map[string]any{"error": "invalid_document"}, nil
	}
	d, err := a.server.Store.Document(corpus.DocumentID)
	if err != nil {
		return nil, err
	}
	if d.Type != "pdf" {
		return map[string]any{"error": "pdf_only"}, nil
	}
	pages, seen := []int{}, map[int]bool{}
	for _, p := range q.Pages {
		if p < 1 || p > corpus.Coverage.TotalUnits {
			return map[string]any{"error": "invalid_page"}, nil
		}
		if !seen[p] {
			pages = append(pages, p)
			seen[p] = true
		}
	}
	count := len(pages)
	if a.activity != nil {
		labels := []string{}
		for _, p := range pages[:count] {
			labels = append(labels, strconv.Itoa(p))
		}
		if err := a.activity("reading", "read_pdf_pages", "正在查看第 "+strings.Join(labels, "、")+" 页图像 · 核对图表、公式与版面"); err != nil {
			return nil, err
		}
	}
	images, err := a.server.renderDocumentPages(ctx, corpus, pages[:count])
	if err != nil {
		return nil, err
	}
	if err = a.check(ctx); err != nil {
		return nil, err
	}
	if a.conversation != nil {
		offset += a.conversation.SourceOffset
	}
	for i := range images {
		if a.corpus.Library != nil {
			images[i].DocumentID = corpus.DocumentID
		}
		images[i].SourceID = fmt.Sprintf("S%d", offset+images[i].Page)
		found := false
		for _, ev := range a.Evidence {
			if ev.SourceID == images[i].SourceID {
				found = true
				break
			}
		}
		if !found {
			a.Evidence = append(a.Evidence, a.pageEvidence(images[i]))
		}
		if a.turnRead != nil {
			a.turnRead[images[i].SourceID] = true
		}
	}
	return map[string]any{"pageImages": images, "remainingPages": pages[count:], "truncated": count < len(pages), "message": "Images follow in page order. Cite sourceId. These are rendered pages, not extracted passages."}, nil
}

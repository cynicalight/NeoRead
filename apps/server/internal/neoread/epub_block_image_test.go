package neoread

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEPUBImageBlockIsServedAndAttachedAsPNG(t *testing.T) {
	s := testServer(t)
	s.Token = "test-secret"
	response := upload(t, s, "the-art-of-reading.epub", sample(t, "the-art-of-reading.epub"))
	var doc Document
	if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &doc) != nil {
		t.Fatal(response.Body.String())
	}
	cache := filepath.Join(s.Store.Root, "cache", doc.ID)
	if err := os.MkdirAll(filepath.Join(cache, "check"), 0700); err != nil {
		t.Fatal(err)
	}
	picture := image.NewRGBA(image.Rect(0, 0, 4, 3))
	picture.Set(1, 1, color.RGBA{200, 10, 10, 255})
	var data bytes.Buffer
	if err := jpeg.Encode(&data, picture, nil); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"check/pic.jpg": data.String(),
		"check/c.xhtml": `<html><body><p>Before.</p><img src="pic.jpg" alt="A chart"/></body></html>`,
		"manifest.json": `{"readingOrder":[{"href":"check/c.xhtml","type":"application/xhtml+xml"}]}`,
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(cache, filepath.FromSlash(name)), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	blocks, err := s.readEPUBBlocks(doc.ID)
	if err != nil || len(blocks) != 2 || blocks[1].Image != "check/pic.jpg" {
		t.Fatalf("blocks %+v %v", blocks, err)
	}
	w := request(t, s, "GET", "/pub/test-secret/"+doc.ID+"/assets/"+blocks[1].ID+".png", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("image route: %d %s", w.Code, w.Body.String())
	}
	if config, err := png.DecodeConfig(w.Body); err != nil || config.Width != 4 || config.Height != 3 {
		t.Fatalf("not a PNG of the picture: %+v %v", config, err)
	}
	block, _, err := s.readBlockImage(doc.ID, blocks[1].ID)
	if err != nil || block.Page != 0 || block.Caption != "A chart" {
		t.Fatalf("attachment %+v %v", block, err)
	}
	for _, id := range []string{blocks[0].ID, "p1-b1", "../c"} {
		if _, _, err := s.readBlockImage(doc.ID, id); err == nil {
			t.Fatalf("%s resolved to an image", id)
		}
	}
	// The publication's own files are still served as they are.
	if w = request(t, s, "GET", "/pub/test-secret/"+doc.ID+"/check/pic.jpg", nil); w.Code != 200 {
		t.Fatalf("publication resource: %d", w.Code)
	}
}

func TestEPUBWebPAndSVGImagesAttachAsPNG(t *testing.T) {
	s := testServer(t)
	s.Token = "test-secret"
	response := upload(t, s, "the-art-of-reading.epub", sample(t, "the-art-of-reading.epub"))
	var doc Document
	if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &doc) != nil {
		t.Fatal(response.Body.String())
	}
	cache := filepath.Join(s.Store.Root, "cache", doc.ID)
	if err := os.MkdirAll(filepath.Join(cache, "check"), 0700); err != nil {
		t.Fatal(err)
	}
	// golang.org/x/image testdata gopher-doc.1bpp.lossless.webp, 75×100.
	webp, err := base64.StdEncoding.DecodeString("UklGRrIBAABXRUJQVlA4TKUBAAAvSsAYAA8w//M///MfeJAkbXvaSG7m8Q3GfYSBJekwQztm/IcZlgwnmWImn2BK7aFmBtnVir6q//8VOkFE/xm4baTIu8c48ArEo6+B3zFKYln3pqClSCKX0begFTAXFOLXHSyF8cCNcZEG4OywuA4KVVfJCiArU7GAgJI8+lJP/OKMT/fBAjevg1cYB7YVkFuWga2lyPi5I0HFy5YTpWIHg0RZpkniRVW9odHAKOwosWuOGdxIyn2OvaCDvhg/we6TwadPBPbqBV58MsLmMJ8yZnOWk8SRz4N+QoyPL+MnamzMvcE1rHNEr91F9GKZPVUcS9w7PhhH36suB9qPeYb/oLk6cuTiJ0wOK3m5h1cKjW6EVZCYMK7dxcKCBdgP9HkKr9gkAO2P8GKZGWVdIAatQa+1IDpt6qyorVwdy01xdW8Jkfk6xjEXmVQQ+HQdFr6OKhIN34dXWq0+0qr6EJSCeeVLH9+gvGTLyqM65PQ44ihzlTXxQKjKbAvshXgir7Lil9w4L2bvMycmjQcqXaMCO6BlY28i+FOLzbfI1vEqxAhotocAAA==")
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"check/pic.webp": string(webp),
		"check/fig.svg":  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 5"><rect width="10" height="5"/></svg>`,
		"check/c.xhtml":  `<html><body><img src="pic.webp" alt="Gopher"/><img src="fig.svg" alt="Flow"/></body></html>`,
		"manifest.json":  `{"readingOrder":[{"href":"check/c.xhtml","type":"application/xhtml+xml"}]}`,
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(cache, filepath.FromSlash(name)), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	blocks, err := s.readEPUBBlocks(doc.ID)
	if err != nil || len(blocks) != 2 || blocks[0].Image != "check/pic.webp" || blocks[1].Image != "check/fig.svg" {
		t.Fatalf("blocks %+v %v", blocks, err)
	}
	_, data, err := s.readBlockImage(doc.ID, blocks[0].ID)
	if err != nil {
		t.Fatal("WebP:", err)
	}
	if config, err := png.DecodeConfig(bytes.NewReader(data)); err != nil || config.Width != 75 || config.Height != 100 {
		t.Fatalf("WebP not converted to PNG: %+v %v", config, err)
	}

	svg := blocks[1].ID
	if _, _, err := s.readBlockImage(doc.ID, svg); err == nil || !strings.Contains(err.Error(), "矢量图尚未转换") {
		t.Fatalf("SVG without raster: %v", err)
	}
	// Previews such as note thumbnails show the original until the raster exists.
	if w := request(t, s, "GET", "/pub/test-secret/"+doc.ID+"/assets/"+svg+".png", nil); w.Code != 200 || w.Header().Get("Content-Type") != "image/svg+xml" || w.Body.String() != files["check/fig.svg"] {
		t.Fatalf("SVG before raster: %d %s %s", w.Code, w.Header().Get("Content-Type"), w.Body.String())
	}
	put := func(id string, body []byte) int {
		return request(t, s, "PUT", "/api/documents/"+doc.ID+"/blocks/"+id+"/image", bytes.NewReader(body)).Code
	}
	if code := put(svg, []byte("<svg/>")); code != 415 {
		t.Fatalf("non-PNG raster: %d", code)
	}
	var raster bytes.Buffer
	if err := png.Encode(&raster, image.NewNRGBA(image.Rect(0, 0, 20, 10))); err != nil {
		t.Fatal(err)
	}
	if code := put(blocks[0].ID, raster.Bytes()); code != 409 {
		t.Fatalf("raster for a WebP block: %d", code)
	}
	if code := put("e-00000000000000000000000000000000", raster.Bytes()); code != 404 {
		t.Fatalf("raster for an unknown block: %d", code)
	}
	if code := put(svg, raster.Bytes()); code != 204 {
		t.Fatalf("SVG raster upload: %d", code)
	}
	w := request(t, s, "GET", "/pub/test-secret/"+doc.ID+"/assets/"+svg+".png", nil)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), raster.Bytes()) {
		t.Fatalf("SVG image route: %d", w.Code)
	}
}

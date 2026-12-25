package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

func saveSpeech(t *testing.T, server *Server, config speechConfig, key *string) speechConfig {
	t.Helper()
	data, _ := json.Marshal(struct {
		speechConfig
		Key *string `json:"key,omitempty"`
	}{config, key})
	result := request(t, server, "PUT", "/api/speech/config", bytes.NewReader(data))
	var saved speechConfig
	if result.Code != 200 || json.Unmarshal(result.Body.Bytes(), &saved) != nil || saved.Revision == "" || strings.Contains(result.Body.String(), "private-key") {
		t.Fatalf("speech config: %d %s", result.Code, result.Body)
	}
	return saved
}

func speechText(config speechConfig) *strings.Reader {
	return strings.NewReader(`{"revision":"` + config.Revision + `","text":"你好 PDF"}`)
}

func TestSpeechSaveRecoveryReadsCommittedRevision(t *testing.T) {
	server := testServer(t)
	first := saveSpeech(t, server, speechConfig{Provider: "fish", BaseURL: "https://api.fish.audio", Model: "s3-pro"}, nil)
	next := first
	next.Voice = "second"
	data, err := json.Marshal(next)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	canceled := httptest.NewRequestWithContext(ctx, "PUT", "/api/speech/config", bytes.NewReader(data))
	server.putSpeechConfig(httptest.NewRecorder(), canceled)
	check := func(want speechConfig) {
		t.Helper()
		response := request(t, server, "GET", "/api/speech/config", nil)
		var got speechConfig
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &got) != nil || got != want {
			t.Fatalf("wanted committed revision %q, got %q", want.Revision, got.Revision)
		}
	}
	check(first)
	saved := saveSpeech(t, server, next, nil)
	if response := request(t, server, "PUT", "/api/speech/config", bytes.NewReader(data)); response.Code != http.StatusConflict {
		t.Fatalf("expected stale save conflict, got %d", response.Code)
	}
	check(saved)
}

func TestSpeechProvidersAndKeyIsolation(t *testing.T) {
	server := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("invalid speech request")
		}
		switch r.URL.Path {
		case "/v1/tts":
			if r.Header.Get("Authorization") != "Bearer private-key" || r.Header.Get("model") != "s3-pro" || body["text"] != "你好 PDF" || body["reference_id"] != "voice-id" || body["format"] != "mp3" {
				t.Error("invalid Fish request")
			}
		case "/v1/audio/speech":
			if r.Header.Get("Authorization") != "" || body["input"] != "你好 PDF" || body["model"] != "kokoro" || body["voice"] != "af_heart" || body["response_format"] != "mp3" {
				t.Error("invalid local OpenAI request")
			}
		default:
			t.Errorf("unexpected endpoint %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Write([]byte("ID3-sample"))
	}))
	defer upstream.Close()
	key := "private-key"
	fish := saveSpeech(t, server, speechConfig{Provider: "fish", BaseURL: upstream.URL + "/v1/", Model: "s3-pro"}, &key)
	fish.Voice = "voice-id"
	fish = saveSpeech(t, server, fish, nil)
	info, err := os.Stat(server.speechPath())
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		t.Fatal("speech credentials must be private")
	}
	config := request(t, server, "GET", "/api/speech/config", nil).Body.String()
	if strings.Contains(config, key) || !strings.Contains(config, `"hasKey":true`) {
		t.Fatal("expected only key status")
	}
	play := func(config speechConfig) {
		result := request(t, server, "POST", "/api/speech", speechText(config))
		if result.Code != 200 || result.Body.String() != "ID3-sample" || result.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("speech: %d %s", result.Code, result.Body)
		}
	}
	play(fish)
	if saved := saveSpeech(t, server, fish, nil); saved.Revision != fish.Revision {
		t.Fatal("saving identical settings invalidated playback")
	}
	play(fish)
	local := saveSpeech(t, server, speechConfig{Provider: "openai", BaseURL: fish.BaseURL, Voice: "af_heart", Model: "kokoro", Revision: fish.Revision}, nil)
	play(local)
	if request(t, server, "POST", "/api/speech", speechText(fish)).Code != 409 {
		t.Fatal("old queue must not reach a new connection")
	}
	local = saveSpeech(t, server, local, &key)
	local.BaseURL += "/different"
	saveSpeech(t, server, local, nil)
	if !strings.Contains(request(t, server, "GET", "/api/speech/config", nil).Body.String(), `"hasKey":false`) {
		t.Fatal("a changed endpoint must not inherit credentials")
	}
}

func TestSpeechRejectsBadSettingsAndResponses(t *testing.T) {
	server := testServer(t)
	for _, address := range []string{"http://example.org", "https://key@example.org", "https://example.org?key=abc"} {
		body := `{"provider":"fish","model":"s3-pro","baseUrl":"` + address + `"}`
		if request(t, server, "PUT", "/api/speech/config", strings.NewReader(body)).Code != 400 {
			t.Fatalf("accepted %s", address)
		}
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect/v1/tts":
			http.Redirect(w, r, "/unexpected", 307)
		case "/error/v1/tts":
			http.Error(w, "private-key 你好 PDF", 401)
		case "/json/v1/tts":
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"error":"private-key"}`))
		case "/empty/v1/tts":
			w.Header().Set("Content-Type", "audio/mpeg")
		default:
			t.Error("unexpected redirect or invalid text sent")
		}
	}))
	defer upstream.Close()
	key := "private-key"
	config := speechConfig{Provider: "fish", Model: "s3-pro"}
	for _, path := range []string{"redirect", "error", "json", "empty"} {
		config.BaseURL = upstream.URL + "/" + path
		config = saveSpeech(t, server, config, &key)
		result := request(t, server, "POST", "/api/speech", speechText(config))
		if result.Code != 502 || strings.Contains(result.Body.String(), key) || strings.Contains(result.Body.String(), "你好 PDF") {
			t.Fatalf("unsafe response for %s: %d %s", path, result.Code, result.Body)
		}
	}
	for _, text := range []string{" ", strings.Repeat("文", 1001)} {
		if request(t, server, "POST", "/api/speech", strings.NewReader(`{"revision":"`+config.Revision+`","text":"`+text+`"}`)).Code != 400 {
			t.Fatal("invalid speech length accepted")
		}
	}
}

func TestSpeechProfilesAndLocalAudio(t *testing.T) {
	server := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil || r.Header.Get("Authorization") != "" {
			t.Error("invalid speech POST or leaked bearer token")
		}
		if r.URL.Path == "/v1/text-to-speech/voice_1" {
			if r.Header.Get("xi-api-key") != "private-key" || body["text"] != "你好 PDF" || body["model_id"] != "eleven_multilingual_v2" {
				t.Error("unexpected ElevenLabs credentials or body")
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Write([]byte("ID3-sample"))
			return
		}
		if r.Header.Get("xi-api-key") != "" {
			t.Error("sent ElevenLabs key to a local server")
		}
		switch r.URL.Path {
		case "/synthesize":
			if len(body) != 2 || body["text"] != "你好 PDF" || body["voice"] != "zh_CN-huayan-medium" {
				t.Error("unexpected Piper body")
			}
		case "/v1/audio/speech":
			if body["model"] != "kokoro" || body["voice"] != "af_heart" || body["input"] != "你好 PDF" || body["response_format"] != "wav" {
				t.Error("unexpected Kokoro body")
			}
		default:
			t.Error("unexpected speech endpoint")
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write([]byte("RIFF0000WAVE-sample"))
	}))
	defer upstream.Close()
	key := "private-key"
	cloud := saveSpeech(t, server, speechConfig{Provider: "elevenlabs", BaseURL: upstream.URL + "/v1", Model: "eleven_multilingual_v2", Voice: "voice_1"}, &key)
	testAudio := func(cfg speechConfig, media string) {
		t.Helper()
		result := request(t, server, "POST", "/api/speech", speechText(cfg))
		if result.Code != 200 || result.Header().Get("Content-Type") != media {
			t.Errorf("unexpected %s response: %d %s", cfg.Provider, result.Code, result.Body)
		}
	}
	testAudio(cloud, "audio/mpeg")
	piper := saveSpeech(t, server, speechConfig{Provider: "piper", BaseURL: upstream.URL + "/synthesize", Voice: "zh_CN-huayan-medium", Revision: cloud.Revision}, nil)
	testAudio(piper, "audio/wav")
	kokoro := saveSpeech(t, server, speechConfig{Provider: "kokoro", BaseURL: upstream.URL + "/v1", Voice: "af_heart", Model: "kokoro", Revision: piper.Revision}, nil)
	testAudio(kokoro, "audio/wav")
	settings := request(t, server, "GET", "/api/speech/config", nil).Body.String()
	if strings.Contains(settings, key) || !strings.Contains(settings, `"hasKey":true`) || !strings.Contains(settings, `"voice":"voice_1"`) {
		t.Fatal("expected redacted previous speech profile")
	}
	cloud.Revision = kokoro.Revision
	cloud = saveSpeech(t, server, cloud, nil)
	testAudio(cloud, "audio/mpeg")
	clear := ""
	cloud = saveSpeech(t, server, cloud, &clear)
	if request(t, server, "POST", "/api/speech", speechText(cloud)).Code != 400 {
		t.Fatal("cleared key must not be reused")
	}
}

func TestSpeechLocalBoundary(t *testing.T) {
	if (speechConfig{Provider: "windows"}).valid() != (runtime.GOOS == "windows") {
		t.Fatal("Windows system voice must only be available on Windows")
	}
	for _, cfg := range []speechConfig{
		{Provider: "piper", BaseURL: "https://example.com/synthesize"},
		{Provider: "kokoro", BaseURL: "https://localhost.example.org/v1", Voice: "af_heart", Model: "kokoro"},
		{Provider: "macos", BaseURL: "https://example.com"},
		{Provider: "macos", Voice: "-v"},
		{Provider: "windows", BaseURL: "http://127.0.0.1:5000"},
		{Provider: "windows", Model: "cloud-tts"},
		{Provider: "windows", Voice: "voice\nname"},
		{Provider: "elevenlabs", BaseURL: "https://api.elevenlabs.io", Voice: "../voices", Model: "test"},
	} {
		if cfg.valid() {
			t.Errorf("unsafe %s configuration accepted", cfg.Provider)
		}
	}
}

func TestSpeechWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows system voice")
	}
	server := testServer(t)
	initial, ok := server.readSpeechConfig(httptest.NewRecorder())
	if !ok || initial.Provider != "windows" || initial.Revision != "" || initial.Key != "" {
		t.Fatal("expected first use to offer unconfigured Windows speech")
	}
	for _, input := range []string{`{"provider":"windows","key":"not-allowed"}`, `{"provider":"windows","baseUrl":"https://example.org"}`} {
		if request(t, server, "PUT", "/api/speech/config", strings.NewReader(input)).Code != 400 {
			t.Fatal("Windows speech accepted external settings")
		}
	}
	cloudKey := "private-key"
	cloud := saveSpeech(t, server, speechConfig{Provider: "fish", BaseURL: "https://api.fish.audio", Model: "s3-pro"}, &cloudKey)
	config := saveSpeech(t, server, speechConfig{Provider: "windows", Revision: cloud.Revision}, nil)
	current, ok := server.readSpeechConfig(httptest.NewRecorder())
	if !ok || current.Key != "" || current.Profiles["fish"].Key != cloudKey || config.Voice != "" || config.Model != "" || config.BaseURL != "" || config.Revision == cloud.Revision {
		t.Fatal("invalid Windows speech profile")
	}
	if result := request(t, server, "POST", "/api/speech", speechText(cloud)); result.Code != 409 {
		t.Fatal("old queue survived a provider change")
	}
	for _, text := range []string{"你好，欢迎使用朗读功能。", `Read <plain> text, "$voice" and [brackets].`} {
		body, err := json.Marshal(map[string]string{"revision": config.Revision, "text": text})
		if err != nil {
			t.Fatal(err)
		}
		result := request(t, server, "POST", "/api/speech", bytes.NewReader(body))
		audio := result.Body.Bytes()
		if result.Code != 200 || result.Header().Get("Content-Type") != "audio/wav" || result.Header().Get("Cache-Control") != "no-store" || len(audio) < 1024 || string(audio[:4]) != "RIFF" || string(audio[8:12]) != "WAVE" {
			t.Fatalf("expected Windows WAV: status=%d bytes=%d", result.Code, len(audio))
		}
	}
	config.Voice = "No such 'Windows' voice"
	config = saveSpeech(t, server, config, nil)
	result := request(t, server, "POST", "/api/speech", speechText(config))
	if result.Code != 502 || !strings.Contains(result.Body.String(), "Windows") || strings.Contains(result.Body.String(), config.Voice) || strings.Contains(result.Body.String(), "你好 PDF") {
		t.Fatalf("expected a redacted Windows voice error: %d", result.Code)
	}
}

func TestSpeechSystemLanguage(t *testing.T) {
	if speechLanguage("PDF 公式 [1]") != "zh" || speechLanguage("Read the PDF.") != "en" {
		t.Fatal("expected automatic Chinese and English voice selection")
	}
}

func TestSpeechMacOS(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS system voice")
	}
	server := testServer(t)
	t.Setenv("TMPDIR", t.TempDir())
	cfg := saveSpeech(t, server, speechConfig{Provider: "macos", Voice: "Samantha"}, nil)
	result := request(t, server, "POST", "/api/speech", speechText(cfg))
	if result.Code != 200 || result.Header().Get("Content-Type") != "audio/wav" || result.Body.Len() < 1024 || !bytes.HasPrefix(result.Body.Bytes(), []byte("RIFF")) {
		t.Fatalf("system speech did not produce WAV: status=%d bytes=%d", result.Code, result.Body.Len())
	}
	if files, err := os.ReadDir(os.TempDir()); err != nil || len(files) != 0 {
		t.Error("temporary speech file not removed")
	}
}

func TestSpeechCancellation(t *testing.T) {
	server := testServer(t)
	started, stopped := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		w.(http.Flusher).Flush()
		close(started)
		select {
		case <-r.Context().Done():
			close(stopped)
		case <-time.After(5 * time.Second):
		}
	}))
	defer upstream.Close()
	config := saveSpeech(t, server, speechConfig{Provider: "openai", BaseURL: upstream.URL, Model: "local", Voice: "test"}, nil)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:17840/api/speech", speechText(config))
	req.Header.Set("Authorization", "Bearer test-secret")
	go server.Handler().ServeHTTP(httptest.NewRecorder(), req)
	select {
	case <-started:
		cancel()
	case <-time.After(3 * time.Second):
		t.Fatal("speech never started")
	}
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("speech outlived the player")
	}
}

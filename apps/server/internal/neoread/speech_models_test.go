package neoread

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestSpeechCatalog(t *testing.T) {
	server := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.ContentLength > 0 || r.URL.RawQuery != "" {
			t.Error("expected a model lookup without text or query parameters")
		}
		var bearer, eleven string
		switch r.URL.Path {
		case "/v1/models":
			bearer = "Bearer saved-key"
			w.Write([]byte(`{"data":[{"id":"custom-tts"},{"id":"custom-tts"},{"id":"chat-model"}]}`))
		case "/eleven/v1/models":
			eleven = "draft-key"
			w.Write([]byte(`[{"model_id":"read","name":"Reader","can_do_text_to_speech":true},{"model_id":"other","can_do_text_to_speech":false}]`))
		case "/local/models":
			w.Write([]byte(`["local-tts"]`))
		case "/empty/models":
			w.Write([]byte(`{"data":[{"id":"chat"}],"voices":["private"]}`))
		case "/redirect/models":
			bearer = "Bearer draft-key"
			http.Redirect(w, r, "/leak", 307)
		default:
			t.Errorf("unexpected lookup: %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != bearer || r.Header.Get("xi-api-key") != eleven {
			t.Errorf("incorrect credential for %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	key := "saved-key"
	saved := saveSpeech(t, server, speechConfig{Provider: "openai", BaseURL: upstream.URL + "/v1", Model: "custom-tts", Voice: "manual"}, &key)
	lookup := func(provider, path, key string, status int, expected ...speechOption) {
		t.Helper()
		input := map[string]string{"provider": provider, "baseUrl": upstream.URL + path, "revision": saved.Revision}
		if key != "" {
			input["key"] = key
		}
		data, _ := json.Marshal(input)
		result := request(t, server, "POST", "/api/speech/models", bytes.NewReader(data))
		var catalog speechCatalog
		body := result.Body.String()
		if result.Code != status || strings.Contains(body, "-key") || strings.Contains(body, "voices") || (status == 200 && (json.Unmarshal(result.Body.Bytes(), &catalog) != nil || !slices.Equal(catalog.Models, expected))) {
			t.Fatalf("catalog %s: %d %s", provider, result.Code, body)
		}
	}
	lookup("openai", "/v1", "", 200, speechOption{ID: "custom-tts"})
	lookup("elevenlabs", "/eleven", "draft-key", 200, speechOption{ID: "read", Name: "Reader"})
	lookup("elevenlabs", "/eleven", "", 400)
	lookup("kokoro", "/local", "", 200, speechOption{ID: "local-tts"})
	lookup("kokoro", "/v1", "draft-key", 400)
	lookup("openai", "/empty", "", 502)
	lookup("openai", "/redirect", "draft-key", 502)
	lookup("fish", "/v1", "draft-key", 400)
	lookup("piper", "/synthesize", "", 400)
	lookup("macos", "", "", 400)
	lookup("windows", "", "", 400)
	if current, ok := server.readSpeechConfig(httptest.NewRecorder()); !ok || current.Key != key || current.Revision != saved.Revision || len(current.Profiles) != 0 {
		t.Fatal("lookup changed speech settings")
	}
	saved.Revision = "stale"
	lookup("openai", "/v1", "", 409)
}

func TestSpeechClearVoiceName(t *testing.T) {
	server := testServer(t)
	initial := saveSpeech(t, server, speechConfig{Provider: "fish", BaseURL: "https://api.fish.audio", Voice: "first", Model: "s3-pro"}, nil)
	for _, name := range []string{"播音员", ""} {
		payload := `{"provider":"fish","baseUrl":"https://api.fish.audio","model":"s3-pro","voice":"first","voiceName":"` + name + `","revision":"` + initial.Revision + `"}`
		if result := request(t, server, "PUT", "/api/speech/config", strings.NewReader(payload)); result.Code != 200 {
			t.Fatal(result.Code)
		}
		saveSpeech(t, server, initial, nil)
		var profile publicSpeechProfile
		response := request(t, server, "GET", "/api/speech/config", nil)
		if json.Unmarshal(response.Body.Bytes(), &profile) != nil || profile.Revision != initial.Revision || !slices.Equal(profile.Recent, []speechOption{{ID: "first", Name: name}}) {
			t.Fatalf("wanted persisted label %q, got %+v", name, profile.Recent)
		}
	}
}

func TestSpeechRemembersNamedVoicesPerEndpoint(t *testing.T) {
	server := testServer(t)
	const endpoint = "https://api.fish.audio"
	initial := saveSpeech(t, server, speechConfig{Provider: "fish", BaseURL: endpoint, Voice: "first", Model: "s3-pro"}, nil)
	result := request(t, server, "PUT", "/api/speech/config", strings.NewReader(`{"provider":"fish","baseUrl":"https://api.fish.audio","model":"s3-pro","voice":"first","voiceName":"播音员","revision":"`+initial.Revision+`"}`))
	var named publicSpeechProfile
	if result.Code != 200 || json.Unmarshal(result.Body.Bytes(), &named) != nil || named.Revision != initial.Revision {
		t.Fatal("renaming should not interrupt audio")
	}
	initial.Voice = "second"
	second := saveSpeech(t, server, initial, nil)
	local := saveSpeech(t, server, speechConfig{Provider: "piper", BaseURL: "http://127.0.0.1:5000", Revision: second.Revision}, nil)
	var config struct {
		Profiles map[string]publicSpeechProfile `json:"profiles"`
	}
	response := request(t, server, "GET", "/api/speech/config", nil)
	if json.Unmarshal(response.Body.Bytes(), &config) != nil || !slices.Equal(config.Profiles["fish"].Recent, []speechOption{{ID: "second"}, {ID: "first", Name: "播音员"}}) {
		t.Fatal("lost named voice after reload")
	}
	initial.Revision = local.Revision
	initial.BaseURL = "https://example.org"
	saveSpeech(t, server, initial, nil)
	current, _ := server.readSpeechConfig(httptest.NewRecorder())
	if len(current.Recent) != 1 || current.Recent[0].ID != "second" {
		t.Fatal("voice history crossed endpoints")
	}
}

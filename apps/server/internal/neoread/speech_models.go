package neoread

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"
)

type speechOption struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

type speechCatalog struct {
	Models []speechOption `json:"models"`
}

func (profile speechProfile) catalogRequest(ctx context.Context, endpoint string) ([]byte, int) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0
	}
	req.Header.Set("Accept", "application/json")
	profile.authorize(req)
	response, err := speechClient.Do(req)
	if err != nil {
		return nil, 0
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, response.StatusCode
	}
	const limit = 4 << 20
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(data) > limit {
		return nil, response.StatusCode
	}
	return data, response.StatusCode
}

var speechModelName = regexp.MustCompile(`(?i)tts|kokoro|text[-_ ]?to[-_ ]?speech|piper|chatterbox|cosyvoice|voxcpm|fish[-_ ]?speech|sovits|orpheus|speech[-_]?[0-9]`)

func catalogOptions(data []byte, provider string) []speechOption {
	var rows []json.RawMessage
	if json.Unmarshal(data, &rows) != nil {
		var envelope struct {
			Data []json.RawMessage `json:"data"`
		}
		if json.Unmarshal(data, &envelope) != nil {
			return nil
		}
		rows = envelope.Data
	}
	var options []speechOption
	seen := make(map[string]bool)
	for _, row := range rows {
		var item struct {
			speechOption
			Model string `json:"model_id"`
			TTS   bool   `json:"can_do_text_to_speech"`
		}
		if len(row) != 0 && row[0] == '"' {
			if json.Unmarshal(row, &item.ID) != nil {
				continue
			}
		} else if json.Unmarshal(row, &item) != nil {
			continue
		}
		switch provider {
		case "elevenlabs":
			if !item.TTS {
				continue
			}
			item.ID = item.Model
		case "openai":
			if !speechModelName.MatchString(item.ID) && !item.TTS {
				continue
			}
		}
		item.ID, item.Name = strings.TrimSpace(item.ID), strings.TrimSpace(item.Name)
		if item.ID == "" || seen[item.ID] || len(item.ID) > 256 || strings.ContainsAny(item.ID, "\r\n\x00") {
			continue
		}
		if len(item.Name) > 512 || strings.ContainsAny(item.Name, "\r\n\x00") {
			item.Name = ""
		}
		options = append(options, item.speechOption)
		seen[item.ID] = true
		if len(options) >= 300 {
			break
		}
	}
	return options
}

func (s *Server) speechModels(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Provider string  `json:"provider"`
		BaseURL  string  `json:"baseUrl"`
		Revision string  `json:"revision"`
		Key      *string `json:"key"`
	}
	if !decode(w, r, &input) {
		return
	}
	profile := speechProfile{speechConfig: speechConfig{Provider: input.Provider, BaseURL: strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")}}
	if !profile.validEndpoint() {
		fail(w, 400, "朗读地址无效")
		return
	}
	conn, ok := s.readSpeechConfig(w)
	if !ok {
		return
	}
	if conn.Revision != input.Revision {
		fail(w, 409, "朗读设置已更改，请重新打开")
		return
	}
	var endpoint string
	switch profile.Provider {
	case "elevenlabs":
		endpoint = strings.TrimSuffix(profile.BaseURL, "/v1") + "/v1/models"
	case "openai", "kokoro":
		endpoint = profile.BaseURL + "/models"
	default:
		fail(w, 400, "此服务不支持查询朗读模型")
		return
	}
	saved := conn.profile(profile.Provider, profile.BaseURL)
	if !profile.setKey(w, input.Key, saved.Key) || !profile.ready(w) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	started := time.Now()
	data, status := profile.catalogRequest(ctx, endpoint)
	if r.Context().Err() != nil {
		return
	}
	models := catalogOptions(data, profile.Provider)
	if len(models) == 0 {
		s.diagnosticEvent(slog.LevelInfo, "speech.catalog.unavailable", "requestId", requestID(r.Context()), "provider", profile.Provider, "phase", "models", "upstreamStatus", status, "durationMs", time.Since(started).Milliseconds())
		fail(w, 502, "没有获取到朗读模型")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	respond(w, 200, speechCatalog{Models: models})
}

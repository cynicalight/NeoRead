package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type speechConfig struct {
	Provider string `json:"provider"`
	BaseURL  string `json:"baseUrl"`
	Model    string `json:"model"`
	Voice    string `json:"voice"`
	Revision string `json:"revision"`
}

type speechProfile struct {
	speechConfig
	Key    string         `json:"key"`
	Recent []speechOption `json:"recent,omitempty"`
}

type speechConnection struct {
	speechProfile
	Profiles map[string]speechProfile `json:"profiles,omitempty"`
}

type publicSpeechProfile struct {
	speechConfig
	HasKey bool           `json:"hasKey"`
	Recent []speechOption `json:"recent,omitempty"`
}

func (profile speechProfile) public() publicSpeechProfile {
	return publicSpeechProfile{profile.speechConfig, profile.Key != "", profile.Recent}
}

func (conn speechConnection) profile(provider, base string) speechProfile {
	profile := conn.Profiles[provider]
	if conn.Provider == provider {
		profile = conn.speechProfile
	}
	if profile.Provider != provider || profile.BaseURL != base {
		return speechProfile{}
	}
	return profile
}

func (profile *speechProfile) remember(previous speechProfile, name *string) {
	labels := make(map[string]string)
	voices := []string{profile.Voice, previous.Voice}
	for _, option := range previous.Recent {
		voices = append(voices, option.ID)
		labels[option.ID] = option.Name
	}
	if name != nil {
		labels[profile.Voice] = *name
	}
	seen := map[string]bool{"": true}
	for _, voice := range voices {
		if !seen[voice] && len(profile.Recent) < 12 {
			profile.Recent = append(profile.Recent, speechOption{ID: voice, Name: labels[voice]})
			seen[voice] = true
		}
	}
}

func (s *Server) speechPath() string {
	return filepath.Join(s.Store.Root, "speech-connection.json")
}

func (s *Server) readSpeechConfig(w http.ResponseWriter) (speechConnection, bool) {
	var conn speechConnection
	data, err := os.ReadFile(s.speechPath())
	if errors.Is(err, os.ErrNotExist) {
		if runtime.GOOS == "windows" {
			conn.Provider = "windows"
		} else {
			conn.Provider, conn.BaseURL, conn.Model = "fish", "https://api.fish.audio", "s3-pro"
		}
		return conn, true
	}
	if err != nil || json.Unmarshal(data, &conn) != nil || conn.Revision == "" {
		fail(w, 500, "无法读取朗读设置")
		return speechConnection{}, false
	}
	return conn, true
}

func (conn speechConnection) respond(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	profiles := make(map[string]publicSpeechProfile)
	for name, profile := range conn.Profiles {
		profiles[name] = profile.public()
	}
	respond(w, 200, struct {
		publicSpeechProfile
		Profiles map[string]publicSpeechProfile `json:"profiles,omitempty"`
	}{conn.public(), profiles})
}

func (s *Server) getSpeechConfig(w http.ResponseWriter, r *http.Request) {
	s.configMu.Lock()
	conn, ok := s.readSpeechConfig(w)
	s.configMu.Unlock()
	if ok {
		conn.respond(w)
	}
}

var speechVoiceID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func (cfg speechConfig) system() bool {
	return cfg.Provider == "macos" || cfg.Provider == "windows"
}

func (cfg speechConfig) local() bool {
	return cfg.system() || cfg.Provider == "piper" || cfg.Provider == "kokoro"
}

func (cfg speechConfig) validEndpoint() bool {
	switch cfg.Provider {
	case "macos":
		return runtime.GOOS == "darwin" && cfg.BaseURL == ""
	case "windows":
		return runtime.GOOS == "windows" && cfg.BaseURL == ""
	}
	if len(cfg.BaseURL) > 2048 || validateAPIURL(cfg.BaseURL) != nil || strings.Contains(cfg.BaseURL, "?") {
		return false
	}
	if cfg.local() {
		base, _ := url.Parse(cfg.BaseURL)
		switch base.Hostname() {
		case "localhost", "127.0.0.1", "::1":
		default:
			return false
		}
	}
	return cfg.local() || cfg.Provider == "fish" || cfg.Provider == "openai" || cfg.Provider == "elevenlabs"
}

func (cfg speechConfig) valid() bool {
	if !cfg.validEndpoint() || len(cfg.Voice) > 512 || strings.ContainsAny(cfg.Voice, "\r\n\x00") {
		return false
	}
	if cfg.Provider == "macos" {
		return cfg.Model == "" && !strings.HasPrefix(cfg.Voice, "-") && cfg.Voice != "?"
	}
	if cfg.Provider == "piper" || cfg.Provider == "windows" {
		return cfg.Model == ""
	}
	if cfg.Model == "" || len(cfg.Model) > 256 || strings.ContainsAny(cfg.Model, "\r\n\x00") {
		return false
	}
	switch cfg.Provider {
	case "fish":
		return true
	case "elevenlabs":
		return speechVoiceID.MatchString(cfg.Voice)
	case "openai", "kokoro":
		return cfg.Voice != ""
	}
	return false
}

func (profile *speechProfile) setKey(w http.ResponseWriter, key *string, saved string) bool {
	profile.Key = saved
	if key != nil {
		profile.Key = strings.TrimSpace(*key)
	}
	if (profile.local() && profile.Key != "") || len(profile.Key) > 4096 || strings.ContainsAny(profile.Key, "\r\n\x00") {
		fail(w, 400, "朗读密钥无效")
		return false
	}
	return true
}

func (profile speechProfile) ready(w http.ResponseWriter) bool {
	base, _ := url.Parse(profile.BaseURL)
	if profile.Key == "" && (profile.Provider == "fish" || profile.Provider == "elevenlabs" || base.Hostname() == "api.openai.com") {
		fail(w, 400, "请先填写朗读 API Key")
		return false
	}
	return true
}

func (s *Server) putSpeechConfig(w http.ResponseWriter, r *http.Request) {
	var input struct {
		speechConfig
		Key       *string `json:"key"`
		VoiceName *string `json:"voiceName"`
	}
	if !decode(w, r, &input) {
		return
	}
	input.BaseURL = strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	input.Model = strings.TrimSpace(input.Model)
	input.Voice = strings.TrimSpace(input.Voice)
	if input.VoiceName != nil {
		*input.VoiceName = strings.TrimSpace(*input.VoiceName)
		if len(*input.VoiceName) > 512 || strings.ContainsAny(*input.VoiceName, "\r\n\x00") {
			fail(w, 400, "音色备注无效")
			return
		}
	}
	if !input.valid() {
		fail(w, 400, "请检查朗读地址、模型和音色。仅本机地址可以使用 HTTP。")
		return
	}
	s.configMu.Lock()
	defer s.configMu.Unlock()
	if r.Context().Err() != nil {
		return
	}
	old, ok := s.readSpeechConfig(w)
	if !ok {
		return
	}
	if old.Revision != input.Revision {
		fail(w, 409, "朗读设置已更改，请重新打开")
		return
	}
	if old.Profiles == nil {
		old.Profiles = make(map[string]speechProfile)
	}
	if old.Revision != "" {
		old.Profiles[old.Provider] = old.speechProfile
	}
	previous := old.profile(input.Provider, input.BaseURL)
	delete(old.Profiles, input.Provider)
	conn := speechConnection{speechProfile: speechProfile{speechConfig: input.speechConfig}, Profiles: old.Profiles}
	if !conn.setKey(w, input.Key, previous.Key) {
		return
	}
	conn.remember(previous, input.VoiceName)
	if old.Revision == "" || old.speechConfig != conn.speechConfig || old.Key != conn.Key {
		conn.Revision = id()
	}
	data, err := json.Marshal(conn)
	if err != nil || atomicFile(s.speechPath(), data) != nil {
		fail(w, 500, "无法保存朗读设置")
		return
	}
	conn.respond(w)
}

var speechClient = http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (profile speechProfile) authorize(req *http.Request) {
	if profile.Provider == "elevenlabs" {
		req.Header.Set("xi-api-key", profile.Key)
	} else if !profile.local() && profile.Key != "" {
		req.Header.Set("Authorization", "Bearer "+profile.Key)
	}
}

func (conn speechConnection) request(ctx context.Context, text string) (*http.Request, error) {
	endpoint := conn.BaseURL + "/audio/speech"
	body := map[string]string{"model": conn.Model, "voice": conn.Voice, "input": text, "response_format": "mp3"}
	switch conn.Provider {
	case "fish":
		endpoint = strings.TrimSuffix(conn.BaseURL, "/v1") + "/v1/tts"
		body = map[string]string{"text": text, "format": "mp3", "latency": "balanced"}
		if conn.Voice != "" {
			body["reference_id"] = conn.Voice
		}
	case "elevenlabs":
		endpoint = strings.TrimSuffix(conn.BaseURL, "/v1") + "/v1/text-to-speech/" + conn.Voice
		body = map[string]string{"text": text, "model_id": conn.Model}
	case "piper":
		endpoint = conn.BaseURL
		body = map[string]string{"text": text}
		if conn.Voice != "" {
			body["voice"] = conn.Voice
		}
	case "kokoro":
		body["response_format"] = "wav"
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	conn.authorize(req)
	if conn.Provider == "fish" {
		req.Header.Set("model", conn.Model)
	}
	return req, nil
}

const maxSpeechAudio = 12 << 20

func speechLanguage(text string) string {
	if strings.ContainsFunc(text, func(char rune) bool { return unicode.Is(unicode.Han, char) }) {
		return "zh"
	}
	return "en"
}

func (s *Server) synthesizeSpeech(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Revision string `json:"revision"`
		Text     string `json:"text"`
	}
	if !decode(w, r, &input) {
		return
	}
	input.Text = strings.TrimSpace(input.Text)
	if input.Text == "" || utf8.RuneCountInString(input.Text) > 1000 {
		fail(w, 400, "朗读文本为空或过长")
		return
	}
	conn, ok := s.readSpeechConfig(w)
	if !ok {
		return
	}
	if !conn.valid() || conn.Revision == "" || conn.Revision != input.Revision {
		fail(w, 409, "请重新打开并确认朗读设置")
		return
	}
	if !conn.ready(w) {
		return
	}
	started := time.Now()
	rid := requestID(r.Context())
	s.diagnosticEvent(slog.LevelInfo, "speech.start", "requestId", rid, "provider", conn.Provider)
	status, reason := 0, "network"
	defer func() {
		level := slog.LevelError
		if reason == "success" || reason == "canceled" {
			level = slog.LevelInfo
		}
		s.diagnosticEvent(level, "speech.finish", "requestId", rid, "provider", conn.Provider, "upstreamStatus", status, "reasonCode", reason, "durationMs", time.Since(started).Milliseconds())
	}()
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	var audio []byte
	var response *http.Response
	var err error
	if conn.system() {
		audio, err = systemSpeech(ctx, conn.Voice, input.Text)
	} else {
		req, requestErr := conn.request(ctx, input.Text)
		if requestErr != nil {
			reason = "invalid_endpoint"
			fail(w, 400, "朗读地址无效")
			return
		}
		response, err = speechClient.Do(req)
	}
	mediaType := "audio/mpeg"
	if response != nil && err == nil {
		defer response.Body.Close()
		status = response.StatusCode
		if status != http.StatusOK {
			reason = "upstream_status"
			switch status {
			case 401, 403:
				fail(w, 502, "朗读服务拒绝访问，请检查 API Key 和模型权限")
			case 429:
				fail(w, 429, "朗读服务限流或额度不足")
			default:
				fail(w, 502, "朗读请求失败，请检查地址、模型和音色")
			}
			return
		}
		kind, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
		if !strings.HasPrefix(kind, "audio/") && kind != "application/octet-stream" {
			reason = "content_type"
			fail(w, 502, "朗读服务未返回音频")
			return
		}
		if kind == "audio/wav" || kind == "audio/x-wav" || kind == "audio/wave" {
			mediaType = "audio/wav"
		}
		audio, err = io.ReadAll(io.LimitReader(response.Body, maxSpeechAudio+1))
	}
	if err != nil {
		switch {
		case r.Context().Err() != nil:
			reason = "canceled"
		case errors.Is(err, context.DeadlineExceeded):
			reason = "timeout"
			fail(w, 504, "朗读服务超时")
		case conn.Provider == "windows":
			reason = "system_voice"
			fail(w, 502, "Windows 系统语音合成失败，请检查是否已安装所选音色，或将音色名称留空")
		case conn.Provider == "macos":
			reason = "system_voice"
			fail(w, 502, "系统语音合成失败，请检查 macOS 是否已安装所选音色")
		default:
			fail(w, 502, "无法连接朗读服务，请检查网络和地址")
		}
		return
	}
	if len(audio) == 0 || len(audio) > maxSpeechAudio {
		reason = "audio_size"
		fail(w, 502, "朗读音频为空或过大")
		return
	}
	if len(audio) >= 12 && string(audio[:4]) == "RIFF" && string(audio[8:12]) == "WAVE" {
		mediaType = "audio/wav"
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", mediaType)
	reason = "success"
	if _, err := w.Write(audio); err != nil {
		reason = "delivery"
	}
}

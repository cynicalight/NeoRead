package neoread

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Only an isolated CLI turn carries this key. It never changes persisted
// capability checks or an existing desktop connection.
type agentRunKey struct{}
type agentTurn struct {
	config  AIConfig
	skill   *chatSkill
	catalog bool
	tools   bool
}

func cliTurn(ctx context.Context) *agentTurn {
	t, _ := ctx.Value(agentRunKey{}).(*agentTurn)
	return t
}

// Keep the user key in Go. Pi gets a disposable loopback capability for
// one exact model, method and protocol route, not a general proxy.
func attachAgentRelay(ctx context.Context, c APIConnection, model string, request *piRequest) (*http.Server, error) {
	c.Model = model
	protocol := resolveAPIEndpoint(c).Protocol
	_, path := piWireAPI(protocol, c.Model)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	relay := APIConnection{URL: "http://" + ln.Addr().String(), Key: id(), Protocol: protocol, Model: c.Model}
	server := &http.Server{ReadHeaderTimeout: 5 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch protocol {
		case "anthropic":
			key = r.Header.Get("x-api-key")
		case "gemini":
			key = r.Header.Get("x-goog-api-key")
		}
		if r.Method != http.MethodPost || r.URL.RequestURI() != path || subtle.ConstantTimeCompare([]byte(key), []byte(relay.Key)) != 1 {
			w.WriteHeader(403)
			return
		}
		b, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
		var input struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		if e != nil || json.Unmarshal(b, &input) != nil || protocol != "gemini" && (!input.Stream || input.Model != c.Model) {
			w.WriteHeader(400)
			return
		}
		resp, e := apiRequest(r.Context(), c, http.MethodPost, path, b)
		if e != nil {
			status := 502
			var failure *apiFailure
			if errors.As(e, &failure) && failure.Status >= 400 && failure.Status < 600 {
				status = failure.Status
			}
			w.WriteHeader(status)
			return
		}
		defer resp.Body.Close()
		w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
		buf := make([]byte, 32<<10)
		for {
			n, readErr := resp.Body.Read(buf)
			if n > 0 {
				if _, e = w.Write(buf[:n]); e != nil {
					return
				}
				if http.NewResponseController(w).Flush() != nil {
					return
				}
			}
			if readErr != nil {
				if !errors.Is(readErr, io.EOF) {
					panic(http.ErrAbortHandler)
				}
				return
			}
		}
	})
	go func() { _ = server.Serve(ln) }()
	request.Key, request.Endpoint = relay.Key, relay.URL+path
	request.Model["baseUrl"] = relay.URL
	return server, nil
}

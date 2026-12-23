package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
)

// Each successful login creates a new directory. Only the normalized model
// metadata survives restarts; logout removes it along with the credential.
func (s *Server) kimiCatalogSnapshot(ctx context.Context, connection *piConnection, result piEvent, err error) ([]piCatalogModel, error) {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	active, ok := s.piAPIConnection("kimi")
	if !ok || active.pi.AuthPath != connection.AuthPath {
		return nil, generationError(ErrorAuthentication, "Kimi Code 连接已改变")
	}
	path := filepath.Join(filepath.Dir(connection.AuthPath), "models.json")
	if err != nil && errorKind(err) != ErrorAuthentication && errorKind(err) != ErrorPermission {
		return nil, err
	}
	if err == nil && result.CatalogFallback {
		// The worker only offers built-ins after successfully resolving OAuth.
		// [] is definitive, null records a rejection until discovery succeeds.
		data, readErr := os.ReadFile(path)
		var cached []piCatalogModel
		switch {
		case errors.Is(readErr, os.ErrNotExist):
			s.diagnosticEvent(slog.LevelWarn, "models.kimi.fallback", "requestId", requestID(ctx), "source", "builtin")
			return result.Models, nil
		case readErr != nil || json.Unmarshal(data, &cached) != nil:
			return nil, generationError(ErrorProtocol, "无法读取 Kimi Code 模型缓存")
		case cached == nil:
			return nil, generationError(ErrorAuthentication, "请重新连接 Kimi Code")
		}
		s.diagnosticEvent(slog.LevelWarn, "models.kimi.fallback", "requestId", requestID(ctx), "source", "cache")
		return cached, nil
	}
	if err == nil && result.Models == nil {
		return nil, generationError(ErrorProtocol, "Kimi Code 模型目录格式无效")
	}
	if saveErr := atomicFile(path, []byte(jsonText(result.Models))); saveErr != nil {
		s.diagnosticEvent(slog.LevelWarn, "models.kimi.cache_failed", "requestId", requestID(ctx), "errorCode", ErrorSave)
		// Never fall back to an older list after a failed replacement.
		_ = os.Remove(path)
	}
	return result.Models, err
}

func (s *Server) clearPiCatalog(connection *piConnection) {
	s.modelMu.Lock()
	defer s.modelMu.Unlock()
	key := "pi:" + connection.AuthPath
	delete(s.modelCache, key)
	delete(s.modelLoads, key)
}

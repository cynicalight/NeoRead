package neoread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
)

// Device-local only. Neither cloud transcripts nor model history contain these blobs.
const chatImageSchema = `CREATE TABLE IF NOT EXISTS chat_images(
 session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 3),
 png BLOB NOT NULL CHECK(length(png) BETWEEN 1 AND 16777216),
 PRIMARY KEY(session_id,message_id,position)
) WITHOUT ROWID;`

func insertChatImages(ctx context.Context, tx *sql.Tx, m Message) error {
	for i, data := range m.localImages {
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_images(session_id,message_id,position,png) VALUES(?,?,?,?)`, m.SessionID, m.ID, i, data); err != nil {
			slog.ErrorContext(ctx, "chat.images.save_failed", "sessionId", m.SessionID, "errorCode", "storage")
			return err
		}
	}
	return nil
}

func (s *Store) attachImageCounts(ctx context.Context, session string, messages []Message) error {
	rows, err := s.DB.QueryContext(ctx, `SELECT message_id,count(*) FROM chat_images WHERE session_id=? GROUP BY message_id`, session)
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := make(map[string]int)
	for rows.Next() {
		var id string
		var count int
		if err := rows.Scan(&id, &count); err != nil {
			return err
		}
		counts[id] = count
	}
	for i := range messages {
		messages[i].ImageCount = counts[messages[i].ID]
	}
	return rows.Err()
}

func (c *chatInput) addPagePreview(data []byte) {
	if len(c.toolImages) >= 4 || len(data) > 16<<20 {
		return
	}
	size := len(data)
	for _, previous := range c.toolImages {
		size += len(previous)
	}
	if size > 32<<20 {
		return
	}
	if png, err := chatImagePNG(data, true); err == nil {
		c.toolImages = append(c.toolImages, png)
	}
}

// Pi's final session already contains native and bridged tool results, including
// resumed checkpoints. Project the current turn once, never incremental events.
func turnToolImages(entries json.RawMessage) [][]byte {
	if !bytes.Contains(entries, []byte(`"toolResult"`)) || !bytes.Contains(entries, []byte(`"image"`)) {
		return nil
	}
	var records []struct {
		Type    string
		Message struct {
			Role    string
			IsError bool
			Content json.RawMessage
		}
	}
	if json.Unmarshal(entries, &records) != nil {
		return nil
	}
	start := len(records)
	for start > 0 && records[start-1].Message.Role != "user" {
		start--
	}
	if start == 0 {
		return nil
	}
	var images [][]byte
	remaining := 32 << 20
	for _, entry := range records[start:] {
		m := entry.Message
		if entry.Type != "message" || m.Role != "toolResult" || m.IsError {
			continue
		}
		var parts []struct{ Type, MimeType, Data string }
		if json.Unmarshal(m.Content, &parts) != nil {
			continue
		}
		for _, p := range parts {
			if p.Type != "image" || len(p.Data) > base64.StdEncoding.EncodedLen(16<<20) {
				continue
			}
			switch p.MimeType {
			case "image/png", "image/jpeg", "image/gif", "image/webp":
			default:
				continue
			}
			data, err := base64.StdEncoding.DecodeString(p.Data)
			if err != nil || len(data) > 16<<20 || http.DetectContentType(data) != p.MimeType {
				continue
			}
			png, err := chatImagePNG(data, true)
			if err != nil || len(png) > remaining {
				continue
			}
			remaining -= len(png)
			images = append(images, png)
			if len(images) == 4 {
				return images
			}
		}
	}
	return images
}

func (s *Server) chatMedia(w http.ResponseWriter, r *http.Request) {
	session, message, key := r.PathValue("session"), r.PathValue("message"), r.PathValue("media")
	ctx := r.Context()
	var owner string
	if err := s.Store.DB.QueryRowContext(ctx, `SELECT c.id FROM messages m JOIN chat_sessions c ON c.id=json_extract(m.body,'$.sessionId') WHERE m.id=? AND c.id=?`, message, session).Scan(&owner); err != nil {
		fail(w, 404, "消息不存在")
		return
	}
	var data []byte
	var digest [sha256.Size]byte
	mediaType := "image/png"
	if artifact, ok := strings.CutPrefix(key, "artifact-"); ok {
		a, err := scanWorkbenchArtifact(s.Store.DB.QueryRowContext(ctx, workbenchArtifactSelect+` WHERE a.id=? AND a.session_id=? AND a.message_id=?`, artifact, session, message))
		if err != nil || a.Kind != "file" || a.Size == nil || a.SessionID != session || a.MessageID != message {
			fail(w, 404, "产出不存在")
			return
		}
		if *a.Size > workbenchArtifactCopyLimit || *a.Size <= 0 {
			fail(w, 413, "文件过大或为空")
			return
		}
		if a.SavedCopy {
			err = s.Store.DB.QueryRowContext(ctx, `SELECT content FROM workbench_artifact_copies WHERE artifact_id=?`, artifact).Scan(&data)
		} else {
			f, openErr := s.Store.openWorkbenchArtifactFile(ctx, a, false)
			if openErr != nil {
				failWorkbenchArtifact(w, openErr)
				return
			}
			defer f.Close()
			data, err = io.ReadAll(io.LimitReader(f, *a.Size+1))
		}
		// Validate the exact bytes passed to the browser, not a prior file read.
		digest = sha256.Sum256(data)
		if err != nil || int64(len(data)) != *a.Size || hex.EncodeToString(digest[:]) != a.sha256 {
			failWorkbenchArtifact(w, errWorkbenchArtifactChanged)
			return
		}
		if strings.HasSuffix(strings.ToLower(a.Filename), ".pptx") {
			if !safeSlideDeck(data) {
				fail(w, 415, "演示文稿无效或超过预览限制")
				return
			}
			mediaType = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
		} else {
			png, err := chatImagePNG(data, true)
			if err != nil {
				fail(w, 415, "无法预览图片")
				return
			}
			// PNG passes through unchanged; other formats are re-encoded.
			if &png[0] != &data[0] {
				digest = sha256.Sum256(png)
			}
			data = png
		}
	} else {
		index, err := strconv.Atoi(key)
		if err != nil || index < 0 || index >= 4 || s.Store.DB.QueryRowContext(ctx, `SELECT png FROM chat_images WHERE session_id=? AND message_id=? AND position=?`, session, message, index).Scan(&data) != nil {
			fail(w, 404, "图片不存在")
			return
		}
		digest = sha256.Sum256(data)
	}
	if mediaType == "image/png" {
		w.Header().Set("Content-Digest", "sha-256=:"+base64.StdEncoding.EncodeToString(digest[:])+":")
	}
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

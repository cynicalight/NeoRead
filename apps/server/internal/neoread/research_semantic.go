package neoread

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"sync/atomic"
	"time"

	"neoread.local/server/internal/runtimeenv"
)

const researchModel = "e5-small-761b726d-q8-v1"
const e5Files = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/"

var researchAssets = []ocrArtifact{
	{"model_quantized.onnx", e5Files + "onnx/model_quantized.onnx", 118308185, "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"},
	{"tokenizer.json", e5Files + "tokenizer.json", 17082730, "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"},
	{"tokenizer_config.json", e5Files + "tokenizer_config.json", 443, "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b"},
}

func (s *Server) researchModelDir() string {
	return filepath.Join(s.Store.Root, "models", "research", researchModel)
}
func (s *Server) researchModelReady() bool {
	for _, file := range researchAssets {
		info, err := os.Lstat(filepath.Join(s.researchModelDir(), file.name))
		if err != nil || !info.Mode().IsRegular() || info.Size() != file.bytes {
			return false
		}
	}
	return true
}
func (s *Server) installResearchModel(w http.ResponseWriter, r *http.Request) {
	if !s.embeddingMu.TryLock() {
		fail(w, 409, "本地模型正在使用，请稍后重试")
		return
	}
	defer s.embeddingMu.Unlock()
	if !s.researchModelReady() {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Minute)
		defer cancel()
		var n atomic.Int64
		file, status, reason := installOCRModel(ctx, http.DefaultClient, s.researchModelDir(), researchAssets, &n)
		level, outcome := slog.LevelInfo, "complete"
		if reason != "" {
			switch ctx.Err() {
			case context.Canceled:
				outcome, reason = "cancelled", string(ErrorCanceled)
			case context.DeadlineExceeded:
				level, outcome, reason = slog.LevelError, "failed", string(ErrorTimeout)
			default:
				level, outcome = slog.LevelError, "failed"
			}
		}
		s.diagnosticEvent(level, "research.model.download", "requestId", requestID(ctx), "artifact", file,
			"outcome", outcome, "upstreamStatus", status, "errorCode", reason, "bytes", n.Load())
		switch reason {
		case "":
		case string(ErrorCanceled):
			w.WriteHeader(499) // Client closed the download.
			return
		case string(ErrorTimeout):
			fail(w, http.StatusGatewayTimeout, "模型下载超时，仍可使用关键词检索")
			return
		default:
			fail(w, http.StatusBadGateway, "下载或校验模型失败，仍可使用关键词检索")
			return
		}
	}
	w.WriteHeader(204)
}

const vectorSize = 384 * 4

func (s *Server) embedResearch(ctx context.Context, texts []string) ([]byte, error) {
	worker, node := corpusProcessor(), os.Getenv("NEOREAD_NODE")
	if worker == "" || node == "" {
		return nil, errors.New("missing processor")
	}
	raw, err := json.Marshal(texts)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := runtimeenv.CommandContext(ctx, node, filepath.Join(filepath.Dir(worker), "research-embed.mjs"), s.researchModelDir())
	cmd.Env = append(os.Environ(), "ELECTRON_RUN_AS_NODE=1")
	cmd.Stdin = bytes.NewReader(raw)
	cmd.WaitDelay = 3 * time.Second
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, generationError("embedding_process", "embedding worker failed")
	}
	if len(out) != len(texts)*vectorSize {
		return nil, generationError("embedding_output", "unexpected embedding size")
	}
	return out, nil
}

// Each manual search fills a bounded batch. A cold index cannot monopolize
// the processor, and subsequent searches resume at the first missing block.
func (s *Server) semanticKeys(ctx context.Context, scope map[string]string, q string) ([]researchKey, bool, error) {
	if !s.researchModelReady() || !s.embeddingMu.TryLock() {
		return nil, false, errors.New("embedding unavailable")
	}
	defer s.embeddingMu.Unlock()
	raw, _ := json.Marshal(scope)
	const batch = 256
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT c.document_id,c.revision,json_extract(f.value,'$.blockId'),json_extract(f.value,'$.text')
 FROM json_each(?) j CROSS JOIN document_corpora c ON c.document_id=j.key AND c.revision=j.value
 CROSS JOIN json_each(c.body,'$.passages') f
 LEFT JOIN research_vectors v ON v.document_id=c.document_id AND v.revision=c.revision AND v.block_id=json_extract(f.value,'$.blockId') AND v.model=?
 WHERE v.block_id IS NULL LIMIT ?`, string(raw), researchModel, batch+1)
	if err != nil {
		return nil, false, err
	}
	var missing []researchKey
	inputs := []string{"query: " + q}
	for rows.Next() {
		var k researchKey
		var text string
		if err = rows.Scan(&k.doc, &k.rev, &k.block, &text); err != nil {
			rows.Close()
			return nil, false, err
		}
		missing = append(missing, k)
		inputs = append(inputs, "passage: "+text)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, false, err
	}
	pending := len(missing) > batch
	if pending {
		missing = missing[:batch]
		inputs = inputs[:batch+1]
	}
	vectors, err := s.embedResearch(ctx, inputs)
	if err != nil {
		return nil, false, err
	}
	if len(missing) > 0 {
		tx, err := s.Store.DB.BeginTx(ctx, nil)
		if err != nil {
			return nil, false, err
		}
		defer tx.Rollback()
		for i, k := range missing {
			_, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO research_vectors
 SELECT c.document_id,c.revision,?,?,? FROM document_corpora c JOIN documents d ON d.id=c.document_id
 WHERE c.document_id=? AND c.revision=? AND d.deleted_at=''`, k.block, researchModel, vectors[(i+1)*vectorSize:(i+2)*vectorSize], k.doc, k.rev)
			if err != nil {
				return nil, false, err
			}
		}
		if err = tx.Commit(); err != nil {
			return nil, false, err
		}
	}
	rows, err = s.Store.DB.QueryContext(ctx, `SELECT v.document_id,v.revision,v.block_id,v.vector
 FROM json_each(?) j CROSS JOIN research_vectors v ON j.key=v.document_id AND j.value=v.revision WHERE v.model=?`, string(raw), researchModel)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	type match struct {
		key        researchKey
		similarity float64
	}
	var ranked []match
	for rows.Next() {
		var item match
		var v []byte
		if err = rows.Scan(&item.key.doc, &item.key.rev, &item.key.block, &v); err != nil {
			return nil, false, err
		}
		if len(v) != vectorSize {
			continue
		}
		for i := 0; i < vectorSize; i += 4 {
			item.similarity += float64(math.Float32frombits(binary.LittleEndian.Uint32(v[i:])) * math.Float32frombits(binary.LittleEndian.Uint32(vectors[i:])))
		}
		ranked = append(ranked, item)
	}
	if err = rows.Err(); err != nil {
		return nil, false, err
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].similarity > ranked[j].similarity })
	var keys []researchKey
	for _, m := range ranked[:min(48, len(ranked))] {
		keys = append(keys, m.key)
	}
	return keys, pending, nil
}

// Reciprocal rank fusion. For ties prefer the lexical rank, then vector rank.
func researchFusion(lists ...[]researchKey) []researchKey {
	scores := map[researchKey]float64{}
	var keys []researchKey
	for _, list := range lists {
		for i, k := range list {
			if scores[k] == 0 {
				keys = append(keys, k)
			}
			scores[k] += 1 / float64(61+i)
		}
	}
	sort.SliceStable(keys, func(i, j int) bool { return scores[keys[i]] > scores[keys[j]] })
	return keys
}

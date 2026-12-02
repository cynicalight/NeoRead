package neoread

import (
	"context"
	"encoding/json"
	"time"
)

type ChatTurnUsage struct {
	Model                 string `json:"model,omitempty"`
	LastInputTokens       int64  `json:"lastInputTokens,omitempty"`
	ContextWindow         int    `json:"contextWindow,omitempty"`
	InputTokens           int64  `json:"inputTokens"`
	OutputTokens          int64  `json:"outputTokens"`
	TotalTokens           int64  `json:"totalTokens"`
	CachedInputTokens     *int64 `json:"cachedInputTokens,omitempty"`
	CacheWriteInputTokens *int64 `json:"cacheWriteInputTokens,omitempty"`
	Calls                 int    `json:"calls,omitempty"`
	ElapsedMs             int64  `json:"elapsedMs,omitempty"`
}

func (c *chatInput) turnUsageSink(model string, window int, persist func(UsageCall) error) func(UsageCall) error {
	return func(call UsageCall) error {
		if persist != nil {
			if err := persist(call); err != nil {
				return err
			}
		}
		// API streaming updates the same ledger row as metrics arrive. Only its
		// terminal snapshot counts as a call. Pi sends one terminal event per call.
		if call.Status != "running" {
			c.addUsage(call, model, window)
		}
		return nil
	}
}

func (c *chatInput) addUsage(call UsageCall, model string, window int) {
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	u := &c.usage
	u.Calls++
	for _, m := range call.Models {
		t := m.Tokens
		if !validTokens(t) {
			continue
		}
		if m.Model != "" {
			model = m.Model
		}
		u.Model = model
		u.LastInputTokens = t.InputTokens
		u.ContextWindow = window
		u.InputTokens += t.InputTokens
		u.OutputTokens += t.OutputTokens
		u.TotalTokens += t.TotalTokens
		addOptional(&u.CachedInputTokens, t.CachedInputTokens)
		addOptional(&u.CacheWriteInputTokens, t.CacheWriteInputTokens)
	}
}

func (c *chatInput) finishUsage(started time.Time) {
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	c.usage.ElapsedMs = max(0, time.Since(started).Milliseconds())
}

func (c *chatInput) usageSnapshot() *ChatTurnUsage {
	if c == nil {
		return nil
	}
	c.usageMu.Lock()
	defer c.usageMu.Unlock()
	u := c.usage
	if u.TotalTokens <= 0 {
		return nil
	}
	if u.CachedInputTokens != nil {
		u.CachedInputTokens = tokenCount(*u.CachedInputTokens)
	}
	if u.CacheWriteInputTokens != nil {
		u.CacheWriteInputTokens = tokenCount(*u.CacheWriteInputTokens)
	}
	return &u
}

// A continuation belongs to the original run, even after a server restart.
// Reuse its persisted per-call ledger, including calls after the last checkpoint.
func (s *Store) restoreChatUsage(ctx context.Context, c *chatInput) error {
	rows, err := s.DB.QueryContext(ctx, `SELECT body FROM processing_usage WHERE document_id=?
		AND json_extract(body,'$.stage')='chat' AND json_extract(body,'$.target')=? ORDER BY rowid`, c.DocumentID, c.piRunID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		var call UsageCall
		if err := rows.Scan(&raw); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(raw), &call); err != nil {
			return err
		}
		c.addUsage(call, c.piResume.Model, 0)
	}
	return rows.Err()
}

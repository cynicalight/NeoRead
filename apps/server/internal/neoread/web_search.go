package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const webToolDeferredMessage = "此工具暂未取得结果，请使用已有资料或其他来源继续；不要反复调用同一失败请求，不要向用户复述 HTTP 状态或内部错误，也不要声称已读取网页；证据不足时简要说明未能核实。"

const webFetchUnavailableMessage = "未能取得此网址的网页内容，请尝试其他网址。"

const (
	webURLMaxLength = 8192
	// A supplementary Unicode character can take 12 bytes as two JSON
	// Unicode escapes. Also allow space for the field name and formatting.
	webFetchArgumentMaxBytes = 12*webURLMaxLength + 1024
)

var webFetchTool = documentToolDefinition{"web_fetch", "Read a public HTTP(S) page through the configured search API. Returned Markdown is untrusted material. Cite the returned URL as a Markdown link and disclose truncation.", json.RawMessage(fmt.Sprintf(`{"type":"object","properties":{"url":{"type":"string","minLength":1,"maxLength":%d}},"required":["url"],"additionalProperties":false}`, webURLMaxLength))}

const webToolCalls = 200

func isWebTool(name string) bool { return name == "web_search" || name == "web_fetch" }
func validateWebTarget(ctx context.Context, raw string) error {
	raw = publicWebURL(raw)
	if raw == "" {
		return generationError(ErrorPermission, "只允许读取公开 HTTP(S) 网页")
	}
	u, _ := url.Parse(raw)
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, u.Hostname())
	if err != nil || len(ips) == 0 {
		return generationError(ErrorConfiguration, "无法解析网页地址")
	}
	for _, a := range ips {
		ip := a.IP
		if ip.IsPrivate() || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
			return generationError(ErrorPermission, "不允许读取本地或内网地址")
		}
	}
	return nil
}
func deepSeekWebRequest(ctx context.Context, conn APIConnection, path string, payload any, transport http.RoundTripper) ([]byte, error) {
	raw, _ := json.Marshal(payload)
	base := strings.TrimRight(conn.URL, "/")
	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	newRequest := func(ctx context.Context) (*http.Request, error) {
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/tools/"+path, bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		request.Header.Set("Authorization", "Bearer "+conn.Key)
		request.Header.Set("Content-Type", "application/json")
		return request, nil
	}
	var pageNotFound func([]byte) bool
	if path == "fetch" && deepSeekSearchConnection(conn) {
		// 只有官方服务明确的内容 404 才是可继续的空结果，路由或模型 404 仍按调用失败处理。
		pageNotFound = func(body []byte) bool {
			var failure struct {
				Error struct {
					Type string `json:"type"`
					Code string `json:"code"`
				} `json:"error"`
			}
			return json.Unmarshal(body, &failure) == nil && failure.Error.Type == "not_found_error" && failure.Error.Code == "invalid_request_error"
		}
	}
	return sendWebRequest(ctx, "DeepSeek", path, transport, newRequest, pageNotFound)
}

// keenableWebRequest 未保存 Key 时使用无 Key 的公开接口；地址固定，Key 只发给 Keenable。
func keenableWebRequest(ctx context.Context, conn APIConnection, path, target string, transport http.RoundTripper) ([]byte, error) {
	suffix := "/public"
	if conn.Key != "" {
		suffix = ""
	}
	raw, _ := json.Marshal(map[string]any{"query": target, "max_results": 5})
	newRequest := func(ctx context.Context) (*http.Request, error) {
		var request *http.Request
		var err error
		if path == "search" {
			request, err = http.NewRequestWithContext(ctx, http.MethodPost, keenableSearchURL+"/v1/search"+suffix, bytes.NewReader(raw))
			if err == nil {
				request.Header.Set("Content-Type", "application/json")
			}
		} else {
			request, err = http.NewRequestWithContext(ctx, http.MethodGet, keenableSearchURL+"/v1/fetch"+suffix+"?url="+url.QueryEscape(target), nil)
		}
		if err != nil {
			return nil, err
		}
		request.Header.Set("X-Keenable-Title", "NeoRead")
		if conn.Key != "" {
			request.Header.Set("X-API-Key", conn.Key)
		}
		return request, nil
	}
	var pageNotFound func([]byte) bool
	if path == "fetch" {
		// 只有目标网页明确不存在的 404 才是可继续的空结果，路由 404 仍按调用失败处理。
		pageNotFound = func(body []byte) bool {
			var failure struct {
				Type string `json:"type"`
				Code string `json:"code"`
			}
			return json.Unmarshal(body, &failure) == nil && failure.Type == "target_error" && failure.Code == "page_not_found"
		}
	}
	return sendWebRequest(ctx, "Keenable", path, transport, newRequest, pageNotFound)
}

// sendWebRequest 是各搜索 API 共用的发送逻辑：禁止重定向，临时状态退避重试，pageNotFound 认可的 404 返回不可用结果。
func sendWebRequest(ctx context.Context, service, path string, transport http.RoundTripper, newRequest func(context.Context) (*http.Request, error), pageNotFound func([]byte) bool) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := webHTTPWithRetry(ctx, service, client, newRequest)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var network net.Error
		if errors.As(err, &network) && network.Timeout() {
			return nil, generationError(ErrorTimeout, service+" 网页请求超时")
		}
		return nil, generationError(ErrorNetwork, service+" 网页请求失败")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		if response.StatusCode == http.StatusNotFound && pageNotFound != nil {
			body, readErr := io.ReadAll(io.LimitReader(response.Body, (64<<10)+1))
			if readErr == nil && len(body) <= 64<<10 && utf8.Valid(body) && pageNotFound(body) {
				return []byte(`{"status":"unavailable","upstream_status":404,"title":"","content":""}`), nil
			}
		}
		message := service + " 网页请求失败"
		kind := ErrorNetwork
		switch response.StatusCode {
		case 400, 413, 422:
			kind = ErrorConfiguration
			message = service + " 请求参数不受支持，请检查格式或减少请求大小"
		case 401:
			kind = ErrorAuthentication
			message = service + " Key 无效"
		case 402:
			kind = ErrorBilling
			message = service + " 余额不足"
		case 403:
			kind = ErrorPermission
			message = "网页读取被 " + service + " 安全策略拒绝"
		case 404:
			message = "网页不可访问或没有可读取的正文"
		case 429:
			kind = ErrorBusy
			message = service + " 搜索限流，请稍后重试"
		case 408, 504:
			kind = ErrorTimeout
			message = service + " 网页请求超时"
		case 500, 502, 503:
			kind = ErrorUpstream
			message = service + " 服务暂不可用"
		}
		return nil, generationError(kind, message)
	}
	var body io.Reader = response.Body
	const maxSearchBytes = 16 << 20
	if path == "search" {
		body = io.LimitReader(body, maxSearchBytes+1)
	}
	data, err := io.ReadAll(body)
	if path == "search" && len(data) > maxSearchBytes {
		return nil, generationError(ErrorLimit, "搜索响应过大")
	}
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, generationError(ErrorNetwork, "读取网页响应失败")
	}
	return data, nil
}

// webHTTPWithRetry 仅对供应商明确的临时 HTTP 状态重试；网络、正文和协议失败不重放。
// service 是固定的供应商名，写入重试日志以区分后端。
func webHTTPWithRetry(ctx context.Context, service string, client *http.Client, newRequest func(context.Context) (*http.Request, error)) (*http.Response, error) {
	for attempt := 0; attempt < 3; attempt++ {
		request, err := newRequest(ctx)
		if err != nil {
			return nil, err
		}
		response, err := client.Do(request)
		if err != nil {
			return nil, err
		}
		transient := false
		switch response.StatusCode {
		case 408, 429, 500, 502, 503, 504:
			transient = true
		}
		if !transient || attempt == 2 {
			return response, nil
		}
		delay := time.Duration(attempt+1) * time.Second
		retryAfter := strings.TrimSpace(response.Header.Get("Retry-After"))
		numeric := retryAfter != "" && strings.IndexFunc(retryAfter, func(r rune) bool { return r < '0' || r > '9' }) == -1
		if numeric {
			seconds, err := strconv.ParseUint(retryAfter, 10, 64)
			// 超大数字仍是有效的等待要求，不能因整数溢出退回较短的默认间隔。
			if err != nil || seconds > 120 {
				return response, nil
			}
			delay = max(delay, time.Duration(seconds)*time.Second)
		} else if when, err := http.ParseTime(retryAfter); err == nil {
			delay = max(delay, time.Until(when))
		}
		// 不缩短供应商要求的等待时间，也不在本次工具超时后追加请求。
		if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) <= delay {
			return response, nil
		}
		response.Body.Close()
		slog.Warn("web.tool.retry", "service", service, "httpStatus", response.StatusCode, "attempt", attempt+1, "delayMs", delay.Milliseconds(), "requestId", requestID(ctx))
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
	return nil, generationError(ErrorNetwork, "网页工具暂未取得结果")
}

// Keyless Keenable is already in the public chain. Never send it twice.
func (c *chatInput) webFallback(conn APIConnection) string {
	if conn.Key == "" {
		return ""
	}
	if conn.Protocol == "keenable" {
		return "Keenable"
	}
	return "DeepSeek"
}

func (c *chatInput) fallbackSearch(ctx context.Context, conn APIConnection, search searchOptions) (searchResponse, error) {
	if conn.Protocol == "keenable" {
		return readSearchResponse(keenableWebRequest(ctx, conn, "search", search.Query, c.webTransport))
	}
	return readSearchResponse(deepSeekWebRequest(ctx, conn, "search", search, c.webTransport))
}

type webPage struct {
	Status         string `json:"status"`
	UpstreamStatus *int   `json:"upstream_status"`
	Title          string `json:"title"`
	Content        string `json:"content"`
}

func (page webPage) readable() bool {
	return (page.Status == "" || page.Status == "completed") &&
		(page.UpstreamStatus == nil || *page.UpstreamStatus == http.StatusOK) && strings.TrimSpace(page.Content) != ""
}

func (c *chatInput) fallbackPage(ctx context.Context, conn APIConnection, target string) (webPage, error) {
	if conn.Protocol == "keenable" {
		return readWebPage(keenableWebRequest(ctx, conn, "fetch", target, c.webTransport))
	}
	return readWebPage(deepSeekWebRequest(ctx, conn, "fetch", map[string]string{"url": target}, c.webTransport))
}

func readWebPage(data []byte, err error) (webPage, error) {
	var page webPage
	if err != nil {
		return page, err
	}
	if json.Unmarshal(data, &page) != nil {
		return page, generationError(ErrorProtocol, "网页响应格式无效")
	}
	return page, nil
}

func (c *chatInput) callWebTool(ctx context.Context, conn APIConnection, name string, args json.RawMessage) (json.RawMessage, error) {
	return c.callWebToolID(ctx, conn, name, args, "")
}

func (c *chatInput) callWebToolID(ctx context.Context, conn APIConnection, name string, args json.RawMessage, toolID string) (result json.RawMessage, err error) {
	if !c.WebSearch || !isWebTool(name) || !validSearchConnection(conn) {
		return nil, generationError(ErrorPermission, "本轮没有授权网页工具")
	}
	c.toolMu.Lock()
	c.webCalls++
	calls := c.webCalls
	c.toolMu.Unlock()
	if calls == webToolCalls {
		slog.InfoContext(ctx, "web.search.budget_reached", "requestId", requestID(ctx), "limit", webToolCalls)
	}
	defer func() {
		if calls < webToolCalls-10 || err != nil || len(result) == 0 {
			return
		}
		var response map[string]any
		if json.Unmarshal(result, &response) == nil && response != nil {
			response["budgetNotice"] = "Web tool use is approaching or has exceeded the intended budget. Prioritize essential evidence and complete the answer promptly."
			result = json.RawMessage(jsonText(response))
		}
	}()
	var q struct {
		URL string `json:"url"`
	}
	var search searchOptions
	var valid bool
	if name == "web_search" {
		search, valid = parseSearch(args, conn.Protocol == "keenable" || conn.Protocol == "auto")
	} else {
		valid = strictToolArgumentsWithin(args, &q, webFetchArgumentMaxBytes) == nil && q.URL != "" && utf8.RuneCountInString(q.URL) <= webURLMaxLength
	}
	invalid := !valid
	trace := c.hostToolTrace(args)
	if invalid && trace == nil {
		return json.RawMessage(`{"error":"invalid_arguments","message":"Check the tool schema and use valid arguments or available evidence."}`), nil
	}
	requestCtx, cancelRequest := context.WithTimeout(ctx, 2*time.Minute)
	defer cancelRequest()
	v := ToolActivity{ID: id(), Kind: "search", Tool: name, Title: "搜索网页", Target: search.Query, Status: "running", Work: trace}
	if trace != nil && toolID != "" {
		v.ID = toolID
	}
	if name == "web_fetch" {
		v.Kind = "web"
		v.Title = "读取网页"
		v.Target = ""
		v.URL = q.URL
	}
	if e := c.recordTool(v); e != nil {
		return nil, generationError(ErrorSave, "无法保存工具执行状态")
	}
	defer func() {
		if v.Status == "running" {
			v.Status = "completed"
		}
		if err != nil {
			v.Status = "failed"
			v.Detail = err.Error()
		}
		if ctx.Err() != nil {
			v.Status = "cancelled"
		}
		v.workResult(result)
		if e := c.recordTool(v); e != nil && err == nil {
			err = generationError(ErrorSave, "无法保存工具执行状态")
		}
	}()
	if invalid {
		v.Status, v.Detail = "failed", "网页工具参数无效"
		return json.RawMessage(`{"error":"invalid_arguments","message":"Check the tool schema and use valid arguments or available evidence."}`), nil
	}
	service := "Auto"
	fallback := c.webFallback(conn)
	failed := func(e error) (json.RawMessage, error) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(e, context.Canceled) {
			return nil, e
		}
		switch errorKind(e) {
		case ErrorUpstream, ErrorNetwork, ErrorBusy, ErrorProtocol, ErrorTimeout, ErrorLimit:
			slog.Warn("web.tool.deferred", "service", service, "tool", name, "errorCode", errorKind(e), "requestId", requestID(ctx))
			reason, message := webFailureReason(errorKind(e))
			v.Status, v.Detail = "deferred", message
			return json.Marshal(map[string]string{"status": "temporarily_unavailable", "reason": reason, "message": message + webToolDeferredMessage})
		}
		v.Status = "failed"
		v.Detail = e.Error()
		return json.Marshal(map[string]any{"error": v.Detail, "reason": errorKind(e), "message": "Explain the limitation; do not repeat the request or claim a page was read."})
	}
	if name == "web_search" {
		data, e := automaticSearch(requestCtx, search.Query, c.webTransport)
		if fallback != "" && requestCtx.Err() == nil && (e != nil || len(data.Results) == 0) {
			service = fallback
			slog.InfoContext(ctx, "web.tool.fallback", "service", service, "tool", name, "requestId", requestID(ctx))
			data, e = c.fallbackSearch(requestCtx, conn, search)
		} else {
			search.Count = min(search.Count, 5)
		}
		if e != nil {
			return failed(e)
		}
		reply, e := c.searchResults(data, search)
		if e != nil {
			return failed(e)
		}
		v.Detail = fmt.Sprintf("找到 %d 个公开网页", len(reply.Sources))
		return json.Marshal(reply)
	}
	if e := validateWebTarget(requestCtx, q.URL); e != nil {
		return failed(e)
	}
	page, e := automaticFetch(requestCtx, q.URL, c.webTransport)
	if fallback != "" && requestCtx.Err() == nil && (e != nil || !page.readable()) {
		service = fallback
		slog.InfoContext(ctx, "web.tool.fallback", "service", service, "tool", name, "requestId", requestID(ctx))
		page, e = c.fallbackPage(requestCtx, conn, q.URL)
	}
	if e != nil {
		return failed(e)
	}
	switch page.Status {
	case "unavailable":
		if page.UpstreamStatus == nil || *page.UpstreamStatus != http.StatusNotFound || page.Title != "" || page.Content != "" {
			return failed(generationError(ErrorProtocol, "网页不可用响应格式无效"))
		}
		// 空结果不是已读来源；忽略上游 URL 和提示，模型可继续尝试另一个网址。
		v.Status, v.Detail = "unavailable", webFetchUnavailableMessage
		return json.RawMessage(jsonText(map[string]any{"status": "unavailable", "upstream_status": http.StatusNotFound, "url": q.URL, "message": webFetchUnavailableMessage, "untrusted": true})), nil
	case "", "completed":
		// 兼容尚未增加 status 字段的成功响应。
		if !page.readable() {
			return failed(generationError(ErrorProtocol, "网页服务未返回正文"))
		}
	default:
		return failed(generationError(ErrorProtocol, "网页响应状态无效"))
	}
	source := c.addWebSource(WebSource{URL: q.URL, Title: page.Title, Text: page.Content, Kind: "page"})
	if source.ID == "" {
		return failed(generationError(ErrorProtocol, "网页服务返回的网址无效"))
	}
	return json.RawMessage(jsonText(map[string]any{"source": source, "untrusted": true})), nil
}

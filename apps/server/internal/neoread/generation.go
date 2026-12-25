package neoread

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
)

type ErrorKind string

const (
	ErrorPermission     ErrorKind = "permission"
	ErrorModel          ErrorKind = "model"
	ErrorBilling        ErrorKind = "billing"
	ErrorContext        ErrorKind = "context_limit"
	ErrorContent        ErrorKind = "content_policy"
	ErrorRefusal        ErrorKind = "refusal"
	ErrorIncomplete     ErrorKind = "incomplete_response"
	ErrorOutput         ErrorKind = "output_limit"
	ErrorConfiguration  ErrorKind = "configuration"
	ErrorAuthentication ErrorKind = "authentication"
	ErrorCapability     ErrorKind = "capability"
	ErrorBusy           ErrorKind = "busy"
	ErrorProtocol       ErrorKind = "protocol"
	ErrorUpstream       ErrorKind = "upstream"
	ErrorLimit          ErrorKind = "limit"
	ErrorNetwork        ErrorKind = "network"
	ErrorTimeout        ErrorKind = "timeout"
	ErrorCanceled       ErrorKind = "canceled"
	ErrorSave           ErrorKind = "save"
	// The local PDF parser failed; no provider was involved.
	ErrorLocalParse ErrorKind = "local_parse"
)

type GenerationError struct {
	Kind    ErrorKind
	Message string
}

func (e *GenerationError) Error() string                   { return e.Message }
func generationError(kind ErrorKind, message string) error { return &GenerationError{kind, message} }
func errorKind(err error) ErrorKind {
	if errors.Is(err, context.Canceled) {
		return ErrorCanceled
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return ErrorTimeout
	}
	var e *GenerationError
	if errors.As(err, &e) {
		return e.Kind
	}
	return ErrorUpstream
}

type ProviderEvent struct {
	// Responses rows are provisional until a matching response.completed.
	awaitCompletion bool
	Reasoning       string
	Draft           string
	ResetDraft      bool
	KeepDraft       bool
	Text            string
	Fallback        string
	Metrics         []ModelTokens

	// OutputObserved signals nonempty withheld content without carrying its text.
	OutputObserved bool
}
type GenerateRequest struct{ Input AIInput }
type GenerateResult struct {
	Reasoning    string
	Text         string
	FinishReason string
}
type Adapter interface {
	Stream(context.Context, GenerateRequest, func(ProviderEvent) error) (GenerateResult, error)
}

// Connections and secrets are request-local snapshots, never wire objects.
type generationConnection struct {
	Adapter                      Adapter
	VerifiedText, VerifiedVision bool
	Incremental                  bool
}
type GenerationService struct {
	task                    modelTask
	translationInstructions string
	timeout                 time.Duration // Zero uses the standard generation timeout.
	primary                 string
	connections             map[string]generationConnection
	usageSink               func(UsageCall) error
	recheck                 func(provider string, err error)
}

func (s *Server) generationService(config AIConfig) *GenerationService {
	return s.taskGenerationService(config, taskChat)
}

func (s *Server) taskGenerationService(config AIConfig, task modelTask) *GenerationService {
	g := &GenerationService{task: task, primary: config.Primary, connections: map[string]generationConnection{}}
	if task == taskTranslation && config.TranslationPrompt != nil {
		g.translationInstructions = *config.TranslationPrompt
	}
	for p := range piProviders {
		g.connections[p] = generationConnection{piProviderAdapter{s, p, config, task}, piReady(config, p, false), piReady(config, p, true), true}
	}
	g.recheck = s.recheckAfterFailure
	g.connections["api"] = generationConnection{s.apiAgentAdapter(config, task), apiCapable(config, task, false), apiCapable(config, task, true), true}
	g.connections["text-api"] = generationConnection{piFallbackAdapter{s, config.TextAPI, task}, capable(config, "text-api", false), false, true}
	g.connections["image-api"] = generationConnection{piFallbackAdapter{s, config.ImageAPI, task}, capable(config, "image-api", false), capable(config, "image-api", true), true}
	return g
}

func legacyEmitter(delta, fallback func(string)) func(ProviderEvent) error {
	if delta == nil && fallback == nil {
		return nil
	}
	return func(e ProviderEvent) error {
		if e.Text != "" && delta != nil {
			delta(e.Text)
		}
		if e.Fallback != "" && fallback != nil {
			fallback(e.Fallback)
		}
		return nil
	}
}

// Each attempt owns its accumulator. An emit error closes the gate immediately;
// late callbacks cannot escape even if a faulty adapter ignores cancellation.
func runAttempt(ctx context.Context, adapter Adapter, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	var mu sync.Mutex
	var text strings.Builder
	var reasoning strings.Builder
	var emitErr error
	closed := false
	result, err := adapter.Stream(child, GenerateRequest{in}, func(e ProviderEvent) error {
		mu.Lock()
		defer mu.Unlock()
		if closed {
			return generationError(ErrorProtocol, "生成已结束")
		}
		if emitErr != nil {
			return emitErr
		}
		if child.Err() != nil {
			return child.Err()
		}
		if e.Fallback != "" {
			emitErr = generationError(ErrorProtocol, "适配器事件无效")
		} else if text.Len()+len(e.Text) > 1<<20 {
			emitErr = generationError(ErrorLimit, "回答超过 1 MiB 限制")
		} else if reasoning.Len()+len(e.Reasoning) > 1<<20 {
			emitErr = generationError(ErrorLimit, "思考内容超过 1 MiB 限制")
		} else if e.Text != "" || e.Draft != "" || e.Reasoning != "" || e.ResetDraft || len(e.Metrics) > 0 {
			text.WriteString(e.Text)
			reasoning.WriteString(e.Reasoning)
			if emit != nil {
				emitErr = emit(e)
			}
		}
		if emitErr != nil {
			cancel()
		}
		return emitErr
	})
	mu.Lock()
	defer mu.Unlock()
	closed = true
	if emitErr != nil {
		return GenerateResult{}, emitErr
	}
	if ctx.Err() != nil {
		return GenerateResult{}, ctx.Err()
	}
	if err != nil {
		return GenerateResult{}, err
	}
	if result.FinishReason != "stop" || text.Len() == 0 || result.Text != text.String() {
		return GenerateResult{}, generationError(ErrorProtocol, "完整回答与流式片段或成功终态不一致")
	}
	result.Reasoning = reasoning.String()
	return result, nil
}
func (g *GenerationService) Generate(ctx context.Context, in AIInput, interactive bool, emit func(ProviderEvent) error) (AIResult, error) {
	return g.generate(ctx, in, interactive, emit != nil, emit)
}
func (g *GenerationService) attempt(ctx context.Context, provider string, in AIInput, emit func(ProviderEvent) error) (result GenerateResult, err error) {
	started := time.Now()
	attemptID := id()
	ctx = context.WithValue(ctx, apiAttemptKey{}, attemptID)
	operation := "generate"
	if in.Chat != nil {
		operation = "chat"
	} else if g.task == taskTranslation {
		operation = "translation"
	}
	slog.Info("generation.start", "attemptId", attemptID, "requestId", requestID(ctx), "provider", provider, "operation", operation, "vision", len(in.images()) > 0)
	defer func() {
		level := slog.LevelInfo
		kind := ErrorKind("")
		if err != nil {
			level = slog.LevelError
			kind = errorKind(err)
		}
		slog.Log(ctx, level, "generation.finish", "attemptId", attemptID, "requestId", requestID(ctx), "provider", provider, "durationMs", time.Since(started).Milliseconds(), "errorCode", kind)
	}()
	sink := g.usageSink
	structuredUsage := in.Chat != nil
	if structuredUsage {
		in.UsageSink = g.usageSink
		in.UsageProvider = provider
		sink = nil
	}
	result, err = trackModelUsage(UsageCall{ID: attemptID, Provider: provider}, sink, emit, func(send func(ProviderEvent) error) (GenerateResult, error) {
		return runAttempt(ctx, g.connections[provider].Adapter, in, send)
	})

	if err != nil && g.recheck != nil {
		g.recheck(provider, err)
	}
	if err != nil && in.Chat != nil {
		status := "failed"
		if ctx.Err() != nil {
			status = "cancelled"
		}
		in.Chat.settleTools(status)
	}
	return result, err
}
func (g *GenerationService) generate(ctx context.Context, in AIInput, interactive, exposeText bool, emit func(ProviderEvent) error) (AIResult, error) {
	timeout := g.timeout
	if timeout <= 0 {
		timeout = 15 * time.Minute
	}
	if in.Chat != nil {
		timeout = time.Hour
	}
	if in.Chat != nil && (in.Chat.globalLibraryTurn() || in.Chat.AutomationID != "") {
		timeout = 0 // The interactive run or the automation scheduler owns its lifetime.
	}
	var cancel context.CancelFunc
	if timeout == 0 {
		ctx, cancel = context.WithCancel(ctx)
	} else {
		ctx, cancel = context.WithTimeout(ctx, timeout)
	}
	defer cancel()
	if !validAgent(g.primary) {
		return AIResult{}, generationError(ErrorConfiguration, "请在设置中指定主 Agent 并测试")
	}
	vision := len(in.images()) > 0
	primary := g.connections[g.primary]
	visible := false
	send := func(e ProviderEvent) error {
		if e.Text == "" && e.Fallback == "" && e.Draft == "" && e.Reasoning == "" && !e.ResetDraft {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if emit != nil {
			if (e.Text != "" || e.Draft != "" || e.Reasoning != "") && exposeText {
				visible = true
			}
			if err := emit(e); err != nil {
				cancel()
				return err
			}
		}
		return nil
	}
	var result GenerateResult
	err := generationError(ErrorCapability, "主 Agent 尚未通过所需能力测试")
	if primary.VerifiedText && (!vision || primary.VerifiedVision) {
		result, err = g.attempt(ctx, g.primary, in, send)
	}
	if err == nil {
		return AIResult{Text: result.Text, Provider: g.primary, Reasoning: result.Reasoning}, nil
	}
	if ctx.Err() != nil {
		return AIResult{}, ctx.Err()
	}
	if errorKind(err) == ErrorSave || errorKind(err) == ErrorBusy {
		return AIResult{}, err
	}
	if kind := errorKind(err); kind == ErrorContent || kind == ErrorRefusal || kind == ErrorIncomplete || kind == ErrorOutput || kind == ErrorCanceled {
		return AIResult{}, err
	}
	if adapter, ok := primary.Adapter.(piProviderAdapter); ok && adapter.config.piConnections[g.primary].pi != nil {
		return AIResult{}, err
	}
	// Backup APIs have no document tools. Work tools can have side effects
	// before the first visible answer.
	if visible || in.Chat != nil && (in.Chat.Agent != nil || in.Chat.AutomationID != "" || inChatHasWebTools(in.Chat) || in.Chat.WorkDirectory != "" || in.Chat.globalLibraryTurn()) {
		return AIResult{}, err
	}
	if steering, _ := ctx.Value(chatSteerKey{}).(*chatSteerBridge); steering != nil && steering.hasInstructions() {
		// The user's supplement was submitted to the original run.
		return AIResult{}, err
	}
	target := "text-api"
	if vision {
		target = "image-api"
	}
	backup := g.connections[target]
	if !backup.VerifiedText || vision && !backup.VerifiedVision {
		return AIResult{}, err
	}
	if err = send(ProviderEvent{Fallback: fmt.Sprintf("%s 调用失败，已切换到 %s", g.primary, target)}); err != nil {
		return AIResult{}, err
	}
	result, err = g.attempt(ctx, target, in, send)
	return AIResult{Text: result.Text, Provider: target, Fallback: true, Reasoning: result.Reasoning}, err
}

func (g *GenerationService) ValidateInput(in AIInput, interactive bool) error {
	if !validAgent(g.primary) {
		return generationError(ErrorConfiguration, "请选择主 Agent")
	}
	vision := len(in.images()) > 0
	p := g.connections[g.primary]
	if p.VerifiedText && (!vision || p.VerifiedVision) {
		return nil
	}
	target := "text-api"
	if vision {
		target = "image-api"
	}
	b := g.connections[target]
	if b.VerifiedText && (!vision || b.VerifiedVision) {
		return nil
	}
	return generationError(ErrorCapability, "当前助手尚未通过所需能力测试，请在设置中测试连接或配置备用 API")
}

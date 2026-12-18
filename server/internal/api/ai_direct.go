package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const openRouterChatURL = "https://openrouter.ai/api/v1/chat/completions"
const openRouterDefaultChatModel = "meta/muse-ember-1.1:free"

type AIDirectConfig struct {
	OpenRouterKey, OpenRouterModel       string
	KuaipaoURL, KuaipaoKey, KuaipaoModel string
	KuaipaoImages                        bool
}

func (cfg *AIDirectConfig) validate() error {
	cfg.OpenRouterKey = strings.TrimSpace(cfg.OpenRouterKey)
	cfg.OpenRouterModel = strings.TrimSpace(cfg.OpenRouterModel)
	if cfg.OpenRouterModel == "" {
		cfg.OpenRouterModel = openRouterDefaultChatModel
	}
	cfg.KuaipaoURL = strings.TrimSpace(cfg.KuaipaoURL)
	cfg.KuaipaoKey = strings.TrimSpace(cfg.KuaipaoKey)
	cfg.KuaipaoModel = strings.TrimSpace(cfg.KuaipaoModel)
	if cfg.KuaipaoURL != "" {
		u, err := url.Parse(cfg.KuaipaoURL)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
			u.Path == "" || u.Path == "/" || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
			return bad("KUAIPAO_RESPONSES_URL 必须是完整的 HTTPS 接口地址")
		}
	}
	return nil
}

type aiDirectProvider struct {
	engine, endpoint, key, model string
	chat                         bool
}

func (s *Server) aiDirectProvider(route aiModelRoute) aiDirectProvider {
	cfg := s.config.AIDirect
	if route.Platform == aiPlatformOpenRouter {
		return aiDirectProvider{"openrouter-direct", openRouterChatURL, cfg.OpenRouterKey, route.Model, true}
	}
	return aiDirectProvider{"kuaipao-direct", cfg.KuaipaoURL, cfg.KuaipaoKey, route.Model, false}
}

type aiDirectFailure struct {
	code string
}

func (s *Server) streamDirectAI(ctx context.Context, task *aiTaskState, provider aiDirectProvider) (aiDirectFailure, *aiTokenUsage) {
	requestCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	// Reasoning and keep-alives can arrive without a visible answer.
	firstTextTimer := time.AfterFunc(30*time.Second, cancel)
	defer firstTextTimer.Stop()

	worker := &s.aiHub.directWorker
	s.aiHub.handleWorkerStatus(worker, aiWorkerInbound{TaskID: task.dispatchID, Status: "thinking"})
	payload, err := s.buildDirectAIPayload(requestCtx, task, provider)
	if err != nil {
		if requestCtx.Err() != nil {
			return directContextFailure(ctx), nil
		}
		return aiDirectFailure{"DIRECT_IMAGE_UNAVAILABLE"}, nil
	}
	req, err := http.NewRequestWithContext(requestCtx, http.MethodPost, provider.endpoint, bytes.NewReader(payload))
	if err != nil {
		return aiDirectFailure{"DIRECT_CONFIG_ERROR"}, nil
	}
	req.Header.Set("Authorization", "Bearer "+provider.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	res, err := s.aiDirectClient.Do(req)
	if err != nil {
		if requestCtx.Err() != nil {
			return directContextFailure(ctx), nil
		}
		return aiDirectFailure{"DIRECT_CONNECTION_ERROR"}, nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return directUpstreamFailure(res.StatusCode), nil
	}

	seq := 0
	var lastUsage *aiTokenUsage
	var leadingWhitespace strings.Builder
	scanner := bufio.NewScanner(res.Body)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		data, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok || strings.TrimSpace(data) == "" {
			continue
		}
		delta, done, usage, failure := readDirectAIEvent(strings.TrimSpace(data), provider.chat, task.background)
		if requestCtx.Err() != nil {
			return directContextFailure(ctx), lastUsage
		}
		if failure.code != "" {
			return failure, lastUsage
		}
		if usage != nil && usage.hasAny() {
			u := usage.normalized()
			lastUsage = &u
		}
		if delta != "" {
			if seq == 0 {
				if strings.TrimSpace(delta) == "" {
					if leadingWhitespace.Len()+len(delta) <= 4096 {
						leadingWhitespace.WriteString(delta)
					}
					continue
				}
				if !firstTextTimer.Stop() {
					return directContextFailure(ctx), lastUsage
				}
				delta = leadingWhitespace.String() + delta
				s.aiHub.handleWorkerStatus(worker, aiWorkerInbound{TaskID: task.dispatchID, Status: "streaming"})
			}
			seq++
			s.aiHub.handleWorkerDelta(worker, aiWorkerInbound{TaskID: task.dispatchID, Seq: seq, Delta: delta})
		}
		if done {
			if seq == 0 {
				return aiDirectFailure{"DIRECT_EMPTY"}, lastUsage
			}
			return aiDirectFailure{}, lastUsage
		}
	}
	if requestCtx.Err() != nil {
		return directContextFailure(ctx), lastUsage
	}
	return aiDirectFailure{"DIRECT_STREAM_INTERRUPTED"}, lastUsage
}

func directContextFailure(ctx context.Context) aiDirectFailure {
	if ctx.Err() == context.Canceled {
		return aiDirectFailure{"DIRECT_CANCELLED"}
	}
	return aiDirectFailure{"ENGINE_TIMEOUT"}
}

func directUpstreamFailure(status int) aiDirectFailure {
	return aiDirectFailure{"DIRECT_UPSTREAM_" + strconv.Itoa(status)}
}

type rawUpstreamUsage struct {
	InputTokens      int64 `json:"input_tokens"`
	OutputTokens     int64 `json:"output_tokens"`
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
}

func (u *rawUpstreamUsage) toTokenUsage() *aiTokenUsage {
	if u == nil {
		return nil
	}
	in := u.InputTokens
	if in == 0 {
		in = u.PromptTokens
	}
	out := u.OutputTokens
	if out == 0 {
		out = u.CompletionTokens
	}
	parsed := (aiTokenUsage{
		InputTokens:  in,
		OutputTokens: out,
		TotalTokens:  u.TotalTokens,
	}).normalized()
	if !parsed.hasAny() {
		return nil
	}
	return &parsed
}

func readDirectAIEvent(data string, chat, requireComplete bool) (delta string, done bool, usage *aiTokenUsage, failure aiDirectFailure) {
	if data == "[DONE]" {
		return "", chat, nil, aiDirectFailure{}
	}
	var event struct {
		Type     string            `json:"type"`
		Delta    string            `json:"delta"`
		Code     json.RawMessage   `json:"code"`
		Error    json.RawMessage   `json:"error"`
		Usage    *rawUpstreamUsage `json:"usage"`
		Response struct {
			Error json.RawMessage   `json:"error"`
			Usage *rawUpstreamUsage `json:"usage"`
		} `json:"response"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Delta        struct {
				Content string `json:"content"`
			} `json:"delta"`
		} `json:"choices"`
	}
	if err := json.Unmarshal([]byte(data), &event); err != nil {
		return "", false, nil, aiDirectFailure{"DIRECT_INVALID_EVENT"}
	}
	for _, raw := range []json.RawMessage{event.Error, event.Response.Error} {
		if len(raw) > 0 && string(raw) != "null" {
			var upstream struct {
				Code json.RawMessage `json:"code"`
			}
			_ = json.Unmarshal(raw, &upstream)
			return "", false, nil, directStreamFailure(upstream.Code)
		}
	}
	usage = event.Usage.toTokenUsage()
	if usage == nil {
		usage = event.Response.Usage.toTokenUsage()
	}
	if chat {
		if len(event.Choices) == 0 {
			return "", false, usage, aiDirectFailure{}
		}
		choice := event.Choices[0]
		if choice.FinishReason == "error" {
			return "", false, usage, directStreamFailure(nil)
		}
		if requireComplete && choice.FinishReason != "" && choice.FinishReason != "stop" {
			return "", false, usage, aiDirectFailure{"DIRECT_STREAM_INTERRUPTED"}
		}
		return choice.Delta.Content, false, usage, aiDirectFailure{}
	}
	switch event.Type {
	case "response.output_text.delta":
		return event.Delta, false, usage, aiDirectFailure{}
	case "response.completed":
		return "", true, usage, aiDirectFailure{}
	case "error", "response.failed", "response.incomplete":
		return "", false, usage, directStreamFailure(event.Code)
	}
	return "", false, usage, aiDirectFailure{}
}

func directStreamFailure(rawCode json.RawMessage) aiDirectFailure {
	switch strings.Trim(string(rawCode), `"`) {
	case "rate_limit_exceeded":
		return directUpstreamFailure(429)
	case "invalid_request_error", "invalid_request":
		return directUpstreamFailure(400)
	}
	status, err := strconv.Atoi(strings.Trim(string(rawCode), `"`))
	if err == nil && status >= 400 && status <= 599 {
		return directUpstreamFailure(status)
	}
	return aiDirectFailure{"DIRECT_STREAM_ERROR"}
}

type aiDirectMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type aiResponseInput struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	ImageURL string `json:"image_url,omitempty"`
}

func (s *Server) buildDirectAIPayload(ctx context.Context, task *aiTaskState, provider aiDirectProvider) ([]byte, error) {
	messages := make([]aiDirectMessage, 0, len(task.history)+2)
	if provider.chat {
		messages = append(messages, aiDirectMessage{"system", task.systemPrompt})
	}
	for _, item := range task.history {
		if strings.TrimSpace(item.Text) == "" {
			continue
		}
		role, partType := "user", "input_text"
		if item.Role == "assistant" {
			role, partType = "assistant", "output_text"
		}
		if provider.chat {
			messages = append(messages, aiDirectMessage{role, item.Text})
		} else {
			messages = append(messages, aiDirectMessage{role, []aiResponseInput{{Type: partType, Text: item.Text}}})
		}
	}
	if provider.chat {
		var current any = task.current.Text
		if len(task.current.Images) > 0 {
			parts := []map[string]any{{"type": "text", "text": task.current.Text}}
			remaining := 20 * 1024 * 1024
			for _, img := range task.current.Images {
				image, size, err := s.directAITutorImage(ctx, task.userID, img, min(remaining, 10*1024*1024))
				if err != nil {
					return nil, err
				}
				remaining -= size
				parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
			}
			current = parts
		}
		messages = append(messages, aiDirectMessage{"user", current})
		maxTokens := 4096
		if task.internalResult != nil {
			maxTokens = 512
		}
		payload := map[string]any{
			"model": provider.model, "messages": messages, "stream": true, "max_completion_tokens": maxTokens,
			"stream_options": map[string]any{"include_usage": true},
		}
		if task.summaryRetry {
			payload["temperature"] = 0.2
		}
		return json.Marshal(payload)
	}
	text := task.current.Text
	if text == "" {
		text = "请帮我解答"
	}
	parts := []aiResponseInput{{Type: "input_text", Text: text}}
	remaining := 20 * 1024 * 1024
	for _, img := range task.current.Images {
		image, size, err := s.directAITutorImage(ctx, task.userID, img, min(remaining, 10*1024*1024))
		if err != nil {
			return nil, err
		}
		remaining -= size
		parts = append(parts, aiResponseInput{Type: "input_image", ImageURL: image})
	}
	messages = append(messages, aiDirectMessage{"user", parts})
	maxTokens := 8192
	if task.internalResult != nil {
		maxTokens = 512
	}
	return json.Marshal(map[string]any{
		"model": provider.model, "instructions": task.systemPrompt, "input": messages, "stream": true, "max_output_tokens": maxTokens,
	})
}

var aiTutorImageKey = regexp.MustCompile(`^tutor/[^/]+/[0-9]{8}/[A-Z2-7]{16}\.(jpg|png|webp)$`)

func (s *Server) directAITutorImage(ctx context.Context, userID, rawURL string, limit int) (string, int, error) {
	invalid := bad("无法读取已上传的题目图片")
	oss := s.config.OSS
	if oss == nil || limit <= 0 {
		return "", 0, invalid
	}
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme != "https" || u.User != nil {
		return "", 0, invalid
	}
	key, match := strings.CutPrefix(u.Path, "/")
	if cdn, err := url.Parse(oss.PublicBaseURL); oss.PublicBaseURL != "" && err == nil && strings.EqualFold(u.Host, cdn.Host) {
		key, match = strings.CutPrefix(u.Path, cdn.Path+"/")
	} else if !strings.EqualFold(u.Host, oss.Bucket+"."+oss.Endpoint) {
		return "", 0, invalid
	}
	if !match || !strings.HasPrefix(key, "tutor/"+userID+"/") || !aiTutorImageKey.MatchString(key) {
		return "", 0, invalid
	}
	signedURL := oss.signOSSURL(http.MethodGet, key, "", time.Now().Add(time.Minute))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, signedURL, nil)
	if err != nil {
		return "", 0, invalid
	}
	res, err := s.aiDirectClient.Do(req)
	if err != nil {
		return "", 0, invalid
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", 0, invalid
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, int64(limit)+1))
	if err != nil || len(data) == 0 || len(data) > limit {
		return "", 0, invalid
	}
	_, mime, ok := allowedImageExt(http.DetectContentType(data))
	if !ok {
		return "", 0, invalid
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), len(data), nil
}

package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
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

func (s *Server) aiDirectProvider(mode string) aiDirectProvider {
	cfg := s.config.AIDirect
	if mode == aiModeChat {
		return aiDirectProvider{"openrouter-direct", openRouterChatURL, cfg.OpenRouterKey, cfg.OpenRouterModel, true}
	}
	return aiDirectProvider{"kuaipao-direct", cfg.KuaipaoURL, cfg.KuaipaoKey, cfg.KuaipaoModel, false}
}

type aiDirectFailure struct {
	code     string
	fallback bool
}

func (s *Server) tryDirectAITask(task *aiTaskState) bool {
	if !s.aiHub.directEnabled(task) {
		return false
	}
	provider := s.aiDirectProvider(task.mode)
	select {
	case s.aiDirectSlots <- struct{}{}:
	default:
		task.preferResponses = task.mode == aiModeChat
		if err := s.aiHub.submitTask(task); err != nil {
			s.persistTaskFailure(context.Background(), task, "DIRECT_BUSY")
		} else {
			slog.Info("ai task fell back to bridge", "task_id", task.taskID, "engine", provider.engine, "code", "DIRECT_BUSY")
		}
		return true
	}

	// Keep generating across App WebSocket reconnects, like a Mac mini task.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	s.aiHub.startDirectTask(task, provider.engine, cancel)
	go func() {
		defer cancel()
		failure := s.streamDirectAI(ctx, task, provider)
		<-s.aiDirectSlots
		if failure.code != "" && failure.code != "DIRECT_CANCELLED" {
			slog.Warn("ai direct attempt failed", "task_id", task.taskID, "mode", task.mode, "engine", provider.engine, "code", failure.code)
		}
		finished, ttft, duration, fellBack := s.aiHub.finishDirectTask(task.taskID, failure.fallback)
		if fellBack {
			slog.Info("ai task fell back to bridge", "task_id", task.taskID, "engine", provider.engine, "code", failure.code, "duration_ms", duration)
		}
		if finished == nil {
			return
		}
		if failure.code != "" {
			s.persistTaskFailureWithDuration(context.Background(), finished, failure.code, duration)
		} else {
			s.persistTaskSuccess(context.Background(), finished, ttft, duration)
		}
	}()
	return true
}

func (h *aiHub) startDirectTask(task *aiTaskState, engine string, cancel context.CancelFunc) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task.worker = &h.directWorker
	task.workerID = h.directWorker.id
	task.engineUsed = engine
	task.cancelDirect = cancel
	task.startedAt = time.Now()
	h.tasks[task.taskID] = task
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type: "task.status", ClientMsgID: task.clientMsgID, TaskID: task.taskID,
		SessionID: task.sessionID, Status: "dispatched",
	})
}

func (h *aiHub) finishDirectTask(taskID string, fallback bool) (*aiTaskState, int64, int64, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task := h.tasks[taskID]
	if task == nil || task.worker != &h.directWorker {
		return nil, 0, 0, false
	}
	ttft, duration := h.finishTaskLocked(task)
	if fallback && task.firstDelta.IsZero() && len(h.workers) > 0 {
		task.worker = nil
		task.workerID = ""
		task.engineUsed = ""
		task.startedAt = time.Time{}
		task.preferResponses = task.mode == aiModeChat
		h.tasks[taskID] = task
		h.queue = append(h.queue, task)
		h.scheduleLocked()
		return nil, 0, duration, true
	}
	return task, ttft, duration, false
}

func (s *Server) streamDirectAI(ctx context.Context, task *aiTaskState, provider aiDirectProvider) aiDirectFailure {
	requestCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	// Reasoning and keep-alives can arrive without a visible answer.
	firstTextTimer := time.AfterFunc(30*time.Second, cancel)
	defer firstTextTimer.Stop()

	worker := &s.aiHub.directWorker
	s.aiHub.handleWorkerStatus(worker, aiWorkerInbound{TaskID: task.taskID, Status: "thinking"})
	payload, err := s.buildDirectAIPayload(requestCtx, task, provider)
	if err != nil {
		if requestCtx.Err() != nil {
			return directContextFailure(ctx)
		}
		return aiDirectFailure{"DIRECT_IMAGE_UNAVAILABLE", true}
	}
	req, err := http.NewRequestWithContext(requestCtx, http.MethodPost, provider.endpoint, bytes.NewReader(payload))
	if err != nil {
		return aiDirectFailure{"DIRECT_CONFIG_ERROR", false}
	}
	req.Header.Set("Authorization", "Bearer "+provider.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	res, err := s.aiDirectClient.Do(req)
	if err != nil {
		if requestCtx.Err() != nil {
			return directContextFailure(ctx)
		}
		return aiDirectFailure{"DIRECT_CONNECTION_ERROR", true}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return directUpstreamFailure(res.StatusCode)
	}

	seq := 0
	var leadingWhitespace strings.Builder
	scanner := bufio.NewScanner(res.Body)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		data, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok || strings.TrimSpace(data) == "" {
			continue
		}
		delta, done, failure := readDirectAIEvent(strings.TrimSpace(data), provider.chat)
		if requestCtx.Err() != nil {
			return directContextFailure(ctx)
		}
		if failure.code != "" {
			return failure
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
					return directContextFailure(ctx)
				}
				delta = leadingWhitespace.String() + delta
				s.aiHub.handleWorkerStatus(worker, aiWorkerInbound{TaskID: task.taskID, Status: "streaming"})
			}
			seq++
			s.aiHub.handleWorkerDelta(worker, aiWorkerInbound{TaskID: task.taskID, Seq: seq, Delta: delta})
		}
		if done {
			if seq == 0 {
				return aiDirectFailure{"DIRECT_EMPTY", true}
			}
			return aiDirectFailure{}
		}
	}
	if requestCtx.Err() != nil {
		return directContextFailure(ctx)
	}
	return aiDirectFailure{"DIRECT_STREAM_INTERRUPTED", true}
}

func directContextFailure(ctx context.Context) aiDirectFailure {
	if ctx.Err() == context.Canceled {
		return aiDirectFailure{"DIRECT_CANCELLED", false}
	}
	return aiDirectFailure{"ENGINE_TIMEOUT", true}
}

func directUpstreamFailure(status int) aiDirectFailure {
	return aiDirectFailure{
		code:     "DIRECT_UPSTREAM_" + strconv.Itoa(status),
		fallback: status == 402 || status == 408 || status == 429 || status >= 500,
	}
}

func readDirectAIEvent(data string, chat bool) (delta string, done bool, failure aiDirectFailure) {
	if data == "[DONE]" {
		return "", chat, aiDirectFailure{}
	}
	var event struct {
		Type     string          `json:"type"`
		Delta    string          `json:"delta"`
		Code     json.RawMessage `json:"code"`
		Error    json.RawMessage `json:"error"`
		Response struct {
			Error json.RawMessage `json:"error"`
		} `json:"response"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Delta        struct {
				Content string `json:"content"`
			} `json:"delta"`
		} `json:"choices"`
	}
	if err := json.Unmarshal([]byte(data), &event); err != nil {
		return "", false, aiDirectFailure{"DIRECT_INVALID_EVENT", true}
	}
	for _, raw := range []json.RawMessage{event.Error, event.Response.Error} {
		if len(raw) > 0 && string(raw) != "null" {
			var upstream struct {
				Code json.RawMessage `json:"code"`
			}
			_ = json.Unmarshal(raw, &upstream)
			return "", false, directStreamFailure(upstream.Code)
		}
	}
	if chat {
		if len(event.Choices) == 0 {
			return "", false, aiDirectFailure{}
		}
		choice := event.Choices[0]
		if choice.FinishReason == "error" {
			return "", false, directStreamFailure(nil)
		}
		return choice.Delta.Content, false, aiDirectFailure{}
	}
	switch event.Type {
	case "response.output_text.delta":
		return event.Delta, false, aiDirectFailure{}
	case "response.completed":
		return "", true, aiDirectFailure{}
	case "error", "response.failed", "response.incomplete":
		return "", false, directStreamFailure(event.Code)
	}
	return "", false, aiDirectFailure{}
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
	return aiDirectFailure{"DIRECT_STREAM_ERROR", true}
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
		messages = append(messages, aiDirectMessage{"user", task.current.Text})
		return json.Marshal(map[string]any{
			"model": provider.model, "messages": messages, "stream": true, "max_completion_tokens": 4096,
		})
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
	return json.Marshal(map[string]any{
		"model": provider.model, "instructions": task.systemPrompt, "input": messages, "stream": true, "max_output_tokens": 8192,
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

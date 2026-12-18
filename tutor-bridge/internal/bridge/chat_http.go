package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const magpieChatModel = "openrouter/meta/muse-ember-1.1:free"

type magpieChatRunner struct {
	endpoint string
	client   *http.Client
	timeout  time.Duration
}

func newMagpieChatRunner(timeout time.Duration) *magpieChatRunner {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &magpieChatRunner{
		endpoint: "http://127.0.0.1:3425/v1/chat/completions",
		timeout:  timeout,
		client: &http.Client{
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (*magpieChatRunner) Name() string { return "openrouter" }

type openRouterChatError struct {
	code   string
	detail string
}

func (e *openRouterChatError) Error() string { return e.detail }

func openRouterStreamError(payload json.RawMessage) error {
	// Keep only an HTTP-style code. Provider messages and metadata may contain user data.
	var event struct {
		Code json.RawMessage `json:"code"`
	}
	_ = json.Unmarshal(payload, &event)
	status, err := strconv.Atoi(strings.Trim(string(event.Code), `"`))
	if err == nil && status >= 400 && status <= 599 {
		return &openRouterChatError{
			code:   fmt.Sprintf("OPENROUTER_STREAM_%d", status),
			detail: fmt.Sprintf("Magpie OpenRouter chat stream failed (upstream code %d)", status),
		}
	}
	return &openRouterChatError{code: "OPENROUTER_STREAM_ERROR", detail: "Magpie OpenRouter chat stream failed"}
}

type chatMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

func (r *magpieChatRunner) Run(ctx context.Context, task ServerFrame, _ string, onStatus func(string, string), onDelta func(string)) error {
	return runWithEngineIdleTimeout(ctx, r.timeout, func(runCtx context.Context, markProgress func()) error {
		return r.streamChat(runCtx, task, onStatus, onDelta, markProgress)
	})
}

func (r *magpieChatRunner) streamChat(ctx context.Context, task ServerFrame, onStatus func(string, string), onDelta func(string), markProgress func()) error {
	messages := make([]chatMessage, 0, len(task.History)+2)
	if strings.TrimSpace(task.SystemPrompt) != "" {
		messages = append(messages, chatMessage{Role: "system", Content: task.SystemPrompt})
	}
	for _, item := range task.History {
		if strings.TrimSpace(item.Text) == "" {
			continue
		}
		role := "user"
		if item.Role == "assistant" {
			role = "assistant"
		}
		messages = append(messages, chatMessage{Role: role, Content: item.Text})
	}
	current, err := chatUserMessage(ctx, task.Current, onStatus)
	if err != nil {
		return err
	}
	messages = append(messages, current)
	type streamOptions struct {
		IncludeUsage bool `json:"include_usage"`
	}
	doRequest := func(includeUsage bool) (*http.Response, error) {
		request := struct {
			Model         string         `json:"model"`
			Messages      []chatMessage  `json:"messages"`
			MaxTokens     int            `json:"max_tokens"`
			Stream        bool           `json:"stream"`
			StreamOptions *streamOptions `json:"stream_options,omitempty"`
			Temperature   *float64       `json:"temperature,omitempty"`
		}{Model: magpieChatModel, Messages: messages, MaxTokens: 4096, Stream: true}
		if includeUsage {
			request.StreamOptions = &streamOptions{IncludeUsage: true}
		}
		if task.SummaryRetry {
			temperature := 0.2
			request.Temperature = &temperature
		}
		payload, err := json.Marshal(request)
		if err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "text/event-stream")
		return r.client.Do(req)
	}
	onStatus("thinking", "正在思考...")
	resp, err := doRequest(true)
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusBadRequest {
		resp.Body.Close()
		resp, err = doRequest(false)
		if err != nil {
			return err
		}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return &openRouterChatError{
			code:   fmt.Sprintf("OPENROUTER_HTTP_%d", resp.StatusCode),
			detail: fmt.Sprintf("Magpie OpenRouter chat HTTP %d", resp.StatusCode),
		}
	}

	flusher := NewDeltaFlusher(35*time.Millisecond, onDelta)
	defer flusher.Close()
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
	emitted := false
	for scanner.Scan() {
		data, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok || strings.TrimSpace(data) == "" {
			continue
		}
		if strings.TrimSpace(data) == "[DONE]" {
			if !emitted {
				return &openRouterChatError{code: "OPENROUTER_EMPTY", detail: "Magpie OpenRouter chat returned no answer"}
			}
			return nil
		}
		var event struct {
			Error   json.RawMessage   `json:"error"`
			Usage   *rawUpstreamUsage `json:"usage"`
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content          string `json:"content"`
					Reasoning        string `json:"reasoning"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(data), &event); err != nil {
			return &openRouterChatError{code: "OPENROUTER_INVALID_EVENT", detail: "cannot decode Magpie OpenRouter chat event"}
		}
		if u := event.Usage.toTokenUsage(); u != nil {
			recordTokenUsage(ctx, u)
		}
		if len(event.Error) != 0 && string(event.Error) != "null" {
			return openRouterStreamError(event.Error)
		}
		for _, choice := range event.Choices {
			if choice.FinishReason == "error" {
				return openRouterStreamError(nil)
			}
			if choice.Delta.Content != "" || choice.Delta.Reasoning != "" || choice.Delta.ReasoningContent != "" {
				markProgress()
			}
			if choice.Delta.Content == "" {
				continue
			}
			if !emitted {
				onStatus("streaming", "正在回答...")
				emitted = true
			}
			flusher.Write(choice.Delta.Content)
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return &openRouterChatError{code: "OPENROUTER_STREAM_INTERRUPTED", detail: "Magpie OpenRouter chat stream ended before [DONE]"}
}

func chatUserMessage(ctx context.Context, current *HistoryItem, onStatus func(string, string)) (chatMessage, error) {
	message := chatMessage{Role: "user", Content: "请帮我解答"}
	if current == nil {
		return message, nil
	}
	text := strings.TrimSpace(current.Text)
	if len(current.Images) == 0 {
		if text != "" {
			message.Content = text
		}
		return message, nil
	}
	onStatus("thinking", "正在看图分析题目...")
	parts := make([]map[string]any, 0, len(current.Images)+1)
	if text != "" {
		parts = append(parts, map[string]any{"type": "text", "text": text})
	}
	for i, url := range current.Images {
		data, err := fetchImageAsDataURI(ctx, http.DefaultClient, url)
		if err != nil {
			// Image download errors can include signed URLs. Preserve cancellation and timeout classification.
			for _, cause := range []error{context.Canceled, context.DeadlineExceeded} {
				if errors.Is(err, cause) {
					return chatMessage{}, fmt.Errorf("fetch chat image %d: %w", i+1, cause)
				}
			}
			return chatMessage{}, fmt.Errorf("fetch chat image %d failed", i+1)
		}
		parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": data}})
	}
	message.Content = parts
	return message, nil
}

package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ResponsesHTTPConfig configures a direct OpenAI Responses API SSE runner
// (e.g. Magpie local gateway at http://127.0.0.1:3425/v1/responses).
// Zero CLI spawn, zero skills, zero shell access, true token-by-token streaming.
type ResponsesHTTPConfig struct {
	EngineName      string
	EndpointURL     string        // e.g. http://127.0.0.1:3425/v1/responses
	Model           string        // e.g. codex/gpt-6.2-sol
	ReasoningEffort string        // low | medium | high
	BearerToken     string        // e.g. magpie
	ActorHeader     string        // optional x-openai-actor-authorization
	Timeout         time.Duration // idle timeout, with a five-minute minimum
	HTTPClient      *http.Client
}

type ResponsesHTTPRunner struct {
	cfg ResponsesHTTPConfig
}

func NewResponsesHTTPRunner(cfg ResponsesHTTPConfig) *ResponsesHTTPRunner {
	if cfg.EngineName == "" {
		cfg.EngineName = "magpie"
	}
	if cfg.EndpointURL == "" {
		cfg.EndpointURL = "http://127.0.0.1:3425/v1/responses"
	}
	if cfg.Model == "" {
		cfg.Model = "codex/gpt-6.2-sol"
	}
	if cfg.ReasoningEffort == "" {
		cfg.ReasoningEffort = "low"
	}
	if cfg.BearerToken == "" {
		cfg.BearerToken = "magpie"
	}
	return &ResponsesHTTPRunner{cfg: cfg}
}

func (r *ResponsesHTTPRunner) Name() string { return r.cfg.EngineName }

func (r *ResponsesHTTPRunner) Run(
	ctx context.Context,
	task ServerFrame,
	_ string,
	onStatus func(status, detail string),
	onDelta func(delta string),
) error {
	return runWithEngineIdleTimeout(ctx, r.cfg.Timeout, func(runCtx context.Context, markProgress func()) error {
		return r.streamResponse(runCtx, task, onStatus, onDelta, markProgress)
	})
}

func (r *ResponsesHTTPRunner) streamResponse(runCtx context.Context, task ServerFrame, onStatus func(string, string), onDelta func(string), markProgress func()) error {
	client := r.cfg.HTTPClient
	if client == nil {
		client = &http.Client{}
	}

	inputItems := make([]map[string]any, 0, len(task.History)+1)
	for _, h := range task.History {
		role := "user"
		partType := "input_text"
		if h.Role == "assistant" {
			role = "assistant"
			partType = "output_text"
		}
		if strings.TrimSpace(h.Text) == "" {
			continue
		}
		inputItems = append(inputItems, map[string]any{
			"role": role,
			"content": []map[string]any{
				{"type": partType, "text": h.Text},
			},
		})
	}

	currentParts := make([]map[string]any, 0, 4)
	if task.Current != nil {
		if txt := strings.TrimSpace(task.Current.Text); txt != "" {
			currentParts = append(currentParts, map[string]any{
				"type": "input_text",
				"text": txt,
			})
		}
		if len(task.Current.Images) > 0 {
			onStatus("thinking", "正在看图分析题目...")
			for i, imgURL := range task.Current.Images {
				dataURI, err := fetchImageAsDataURI(runCtx, client, imgURL)
				if err != nil {
					return fmt.Errorf("fetch image %d: %w", i+1, err)
				}
				currentParts = append(currentParts, map[string]any{
					"type":      "input_image",
					"image_url": dataURI,
				})
			}
		}
	}
	if len(currentParts) == 0 {
		currentParts = append(currentParts, map[string]any{"type": "input_text", "text": "请帮我解答"})
	}
	inputItems = append(inputItems, map[string]any{
		"role":    "user",
		"content": currentParts,
	})

	model := task.Model
	if model == "" {
		model = r.cfg.Model
	}
	payload := map[string]any{
		"model":  model,
		"stream": true,
		"input":  inputItems,
	}
	if r.cfg.ReasoningEffort != "" {
		payload["reasoning"] = map[string]string{"effort": r.cfg.ReasoningEffort}
	}
	if strings.TrimSpace(task.SystemPrompt) != "" {
		payload["instructions"] = task.SystemPrompt
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return err
	}

	onStatus("thinking", "正在思考...")
	req, err := http.NewRequestWithContext(runCtx, http.MethodPost, r.cfg.EndpointURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+r.cfg.BearerToken)
	if r.cfg.ActorHeader != "" {
		req.Header.Set("x-openai-actor-authorization", r.cfg.ActorHeader)
	}

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("responses api HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(errBody)))
	}

	flusher := NewDeltaFlusher(35*time.Millisecond, onDelta)
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)

	emitted := false
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		dataStr := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if dataStr == "" || dataStr == "[DONE]" {
			continue
		}
		var evt struct {
			Type     string            `json:"type"`
			Delta    string            `json:"delta"`
			Usage    *rawUpstreamUsage `json:"usage"`
			Response *struct {
				Usage *rawUpstreamUsage `json:"usage"`
			} `json:"response"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal([]byte(dataStr), &evt); err != nil {
			continue
		}
		if u := evt.Usage.toTokenUsage(); u != nil {
			recordTokenUsage(runCtx, u)
		} else if evt.Response != nil {
			if u := evt.Response.Usage.toTokenUsage(); u != nil {
				recordTokenUsage(runCtx, u)
			}
		}
		if strings.HasPrefix(evt.Type, "response.") {
			event := strings.TrimPrefix(evt.Type, "response.")
			if strings.Contains(event, ".") { // Output, reasoning and tool events. Ignore top-level stream status.
				markProgress()
			}
		}
		switch evt.Type {
		case "response.output_text.delta":
			if evt.Delta != "" {
				if !emitted {
					onStatus("streaming", "正在回答...")
					emitted = true
				}
				flusher.Write(evt.Delta)
			}
		case "error", "response.failed":
			flusher.Close()
			if evt.Error != nil && evt.Error.Message != "" {
				return fmt.Errorf("upstream error: %s", evt.Error.Message)
			}
			return fmt.Errorf("upstream stream failed")
		}
	}
	flusher.Close()
	return scanner.Err()
}

func fetchImageAsDataURI(ctx context.Context, client *http.Client, imgURL string) (string, error) {
	if strings.HasPrefix(imgURL, "data:") {
		return imgURL, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, imgURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 10*1024*1024))
	if err != nil {
		return "", err
	}
	ct := resp.Header.Get("Content-Type")
	if idx := strings.Index(ct, ";"); idx > 0 {
		ct = strings.TrimSpace(ct[:idx])
	}
	if !strings.HasPrefix(ct, "image/") {
		ct = http.DetectContentType(data)
		if !strings.HasPrefix(ct, "image/") {
			ct = "image/jpeg"
		}
	}
	return "data:" + ct + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

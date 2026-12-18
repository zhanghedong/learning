package api

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type livePromptCase struct {
	ID, Mode, Input, Previous string
	History                   []aiHistoryItem
	Checks                    []string
	SummaryChecks             []string
}

type livePromptResult struct {
	Case       string          `json:"case"`
	Stage      string          `json:"stage"`
	Mode       string          `json:"mode"`
	Provider   string          `json:"provider"`
	Model      string          `json:"model"`
	Engine     string          `json:"engine,omitempty"`
	StartedAt  time.Time       `json:"started_at"`
	DurationMS int64           `json:"duration_ms"`
	Request    json.RawMessage `json:"request"`
	Response   string          `json:"response"`
	RawReply   string          `json:"raw_reply_before_guard,omitempty"`
	Error      string          `json:"request_error,omitempty"`
	Rejected   string          `json:"storage_format_error,omitempty"`
	Checks     []string        `json:"checks"`
}

func TestLiveAIPromptRegression(t *testing.T) {
	suitePath := os.Getenv("REVIEW_LIVE_AI_CASES")
	if suitePath == "" {
		t.Skip("set REVIEW_LIVE_AI_CASES to opt into real model requests")
	}
	var cases []livePromptCase
	files := map[string]any{suitePath: &cases}
	prompts := make(map[string]string)
	files[os.Getenv("REVIEW_LIVE_AI_PROMPTS")] = &prompts
	for path, target := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, target); err != nil {
			t.Fatal(err)
		}
		t.Logf("fixture SHA-256 %x", sha256.Sum256(raw))
	}
	provider := aiDirectProvider{
		endpoint: os.Getenv("KUAIPAO_RESPONSES_URL"),
		key:      os.Getenv("KUAIPAO_API_KEY"),
		model:    os.Getenv("REVIEW_LIVE_AI_MODEL"),
	}
	var bridge *websocket.Conn
	if binary := os.Getenv("REVIEW_LIVE_AI_BRIDGE"); binary != "" {
		bridge = startLivePromptBridge(t, binary)
	} else if provider.endpoint == "" || provider.key == "" || provider.model == "" {
		t.Fatal("set the Responses provider URL, key and explicit model")
	}
	out, err := os.OpenFile(os.Getenv("REVIEW_LIVE_AI_OUTPUT"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = out.Close() })
	log := json.NewEncoder(out)
	var logMu sync.Mutex
	for _, c := range cases {
		t.Run(c.ID, func(t *testing.T) {
			if bridge == nil {
				t.Parallel()
			}
			replyTask := &aiTaskState{
				systemPrompt: aiReplyPromptForTurn(aiSystemPrompt(c.Mode, prompts[c.Mode], prompts[aiPromptTutorContinuity]), c.Mode, c.Input),
				mode:         c.Mode,
				history:      c.History,
				current:      aiHistoryItem{Role: "user", Text: c.Input},
			}
			if c.Previous != "" {
				label := "此前按题目归纳的解题摘要（依据较早的对话，请结合近期原文确认当前题目）：\n"
				if c.Mode == aiModeChat {
					label = "此前对话的自动摘要（仅供回顾，可能有遗漏）：\n"
				}
				replyTask.history = append([]aiHistoryItem{{Role: "assistant", Text: label + c.Previous}}, c.History...)
			}
			reply := livePromptRequest(t, log, &logMu, c, "reply", c.Checks, replyTask, provider, bridge, nil)
			if len(c.SummaryChecks) == 0 || reply.Error != "" {
				return
			}
			messages := append([]aiHistoryItem{}, c.History...)
			messages = append(messages, replyTask.current, aiHistoryItem{Role: "assistant", Text: reply.Response})
			input := aiSummaryInput(c.Previous, messages)
			key := aiPromptTutorSummary
			if c.Mode == aiModeChat {
				key = aiPromptChatSummary
			}
			summaryTask := aiSummaryTask(c.Mode, prompts[key], input, aiEngineAuto, false)
			summary := livePromptRequest(t, log, &logMu, c, "summary", c.SummaryChecks, summaryTask, provider, bridge, messages)
			if summary.Rejected != "" {
				retry := aiSummaryTask(c.Mode, prompts[key], input, aiEngineAuto, true)
				livePromptRequest(t, log, &logMu, c, "summary_retry", c.SummaryChecks, retry, provider, bridge, messages)
			}
		})
	}
}

func livePromptRequest(t *testing.T, log *json.Encoder, logMu *sync.Mutex, c livePromptCase, stage string, checks []string, task *aiTaskState, provider aiDirectProvider, bridge *websocket.Conn, messages []aiHistoryItem) livePromptResult {
	t.Helper()
	timeout := 90 * time.Second
	if task.background {
		timeout = aiSummaryAttemptTimeout
	}
	ctx, cancel := context.WithTimeout(t.Context(), timeout)
	defer cancel()
	start := time.Now()
	result := livePromptResult{Case: c.ID, Stage: stage, Mode: c.Mode, StartedAt: start.UTC(), Checks: checks}
	if bridge == nil {
		payload, err := (&Server{}).buildDirectAIPayload(ctx, task, provider)
		if err != nil {
			t.Fatal(err)
		}
		result.Provider, result.Model, result.Request = "kuaipao-direct", provider.model, payload
		result.Response, result.Error = readLivePromptResponse(ctx, provider, payload, task.background)
	} else {
		readLivePromptBridgeResult(t, ctx, bridge, task, &result)
	}
	result.DurationMS = time.Since(start).Milliseconds()
	if result.Error == "" && task.replyBufferLimit() > 0 {
		guarded := task.guardedReply(result.Response)
		if guarded != result.Response {
			result.RawReply, result.Response = result.Response, guarded
		}
	}
	if task.background && result.Error == "" {
		if _, err := validateAISummary(c.Mode, result.Response, messages); err != nil {
			result.Rejected = err.Error()
		}
	}
	logMu.Lock()
	err := log.Encode(result)
	logMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%s completed in %dms, response %d runes, request error=%q, storage error=%q", stage, result.DurationMS, len([]rune(result.Response)), result.Error, result.Rejected)
	return result
}

func readLivePromptResponse(ctx context.Context, provider aiDirectProvider, payload []byte, background bool) (string, string) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, provider.endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", "invalid_provider_request"
	}
	request.Header.Set("Authorization", "Bearer "+provider.key)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "text/event-stream")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return "", "connection_error_or_timeout"
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Sprintf("HTTP_%d", response.StatusCode)
	}
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 64*1024), 2*1024*1024)
	var answer strings.Builder
	for scanner.Scan() {
		data, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok || strings.TrimSpace(data) == "" {
			continue
		}
		delta, done, _, failure := readDirectAIEvent(strings.TrimSpace(data), false, background)
		answer.WriteString(delta)
		if failure.code != "" {
			return answer.String(), failure.code
		}
		if done && strings.TrimSpace(answer.String()) != "" {
			return strings.TrimSpace(answer.String()), ""
		}
		if done {
			return "", "empty_response"
		}
	}
	return answer.String(), "stream_interrupted"
}

func startLivePromptBridge(t *testing.T, binary string) *websocket.Conn {
	t.Helper()
	connected := make(chan *websocket.Conn, 1)
	secret := randomToken()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-AI-Worker-Secret") != secret {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		select {
		case connected <- conn:
		default:
			_ = conn.CloseNow()
		}
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, binary)
	cmd.Env = []string{
		"TUTOR_SERVER_WS_URL=ws" + strings.TrimPrefix(server.URL, "http"),
		"AI_WORKER_SECRET=" + secret,
		"WORKER_ID=isolated-prompt-regression",
		"ENGINES=magpie",
		"MAGPIE_MODEL=codex/gpt-6.2-sol",
		"MAX_CONCURRENCY=1",
		"WORK_ROOT=" + t.TempDir(),
		"TEMPLATE_DIR=",
	}
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		_ = cmd.Wait()
	})
	startup, stop := context.WithTimeout(ctx, 10*time.Second)
	defer stop()
	select {
	case conn := <-connected:
		t.Cleanup(func() { _ = conn.CloseNow() })
		if frame := readJSONFrame[aiWorkerInbound](t, startup, conn); frame.Type != "worker.hello" {
			t.Fatalf("expected worker.hello, got %s", frame.Type)
		}
		return conn
	case <-startup.Done():
		t.Fatal("isolated bridge did not connect")
		return nil
	}
}

func readLivePromptBridgeResult(t *testing.T, ctx context.Context, bridge *websocket.Conn, task *aiTaskState, result *livePromptResult) {
	t.Helper()
	result.Provider, result.Model = "isolated-magpie-bridge", "codex/gpt-6.2-sol"
	if result.Mode == aiModeChat {
		result.Model = "openrouter/meta/muse-ember-1.1:free"
	}
	frame := aiWorkerOutbound{
		Type: "task.dispatch", TaskID: "regression_" + randomToken()[:16], Mode: result.Mode,
		Engine: aiEngineAuto, SystemPrompt: task.systemPrompt, History: task.history, Current: &task.current,
		Model: result.Model, SummaryRetry: task.summaryRetry,
	}
	var err error
	result.Request, err = json.Marshal(frame)
	if err != nil {
		t.Fatal(err)
	}
	if err := wsjson.Write(ctx, bridge, frame); err != nil {
		result.Error = "bridge_dispatch_failed"
		return
	}
	var answer strings.Builder
	defer func() { result.Response = strings.TrimSpace(answer.String()) }()
	for {
		var event aiWorkerInbound
		if err := wsjson.Read(ctx, bridge, &event); err != nil {
			result.Error = "bridge_read_failed_or_timeout"
			return
		}
		if event.TaskID != frame.TaskID {
			continue
		}
		if event.EngineUsed != "" {
			result.Engine = event.EngineUsed
		}
		switch event.Type {
		case "task.delta":
			answer.WriteString(event.Delta)
		case "task.error":
			result.Error = event.Code
			return
		case "task.done":
			if strings.TrimSpace(answer.String()) == "" {
				result.Error = "empty_response"
			}
			return
		}
	}
}

package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWorkerRoutesOnlyFreeChatToOpenRouter(t *testing.T) {
	magpie := NewResponsesHTTPRunner(ResponsesHTTPConfig{})
	codex := &MockRunner{EngineName: "codex"}
	for _, group := range []struct {
		engines               []EngineRunner
		mode, requested, want string
	}{
		{[]EngineRunner{magpie}, "chat", "auto", "openrouter"},
		{[]EngineRunner{magpie}, "chat", "codex", "openrouter"},
		{[]EngineRunner{magpie}, "explain", "magpie", "magpie"},
		{[]EngineRunner{magpie}, "socratic", "magpie", "magpie"},
		{[]EngineRunner{magpie, codex}, "chat", "codex", "codex"},
		{[]EngineRunner{&MockRunner{EngineName: "magpie"}}, "chat", "magpie", "magpie"},
	} {
		w, err := NewWorker(WorkerConfig{
			ServerWSURL: "ws://test.invalid", Secret: "test", WorkRoot: t.TempDir(), Runners: group.engines,
		})
		if err != nil {
			t.Fatal(err)
		}
		if got := w.runnerForTask(ServerFrame{Mode: group.mode, Engine: group.requested}).Name(); got != group.want {
			t.Errorf("mode %s, requested %s: got %q, want %q", group.mode, group.requested, got, group.want)
		}
	}

	worker, err := NewWorker(WorkerConfig{
		ServerWSURL: "ws://test.invalid", Secret: "test", WorkRoot: t.TempDir(), Runners: []EngineRunner{magpie},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, frame := range []ServerFrame{
		{Mode: "chat", Current: &HistoryItem{Images: []string{"https://oss.example.com/question.png"}}},
		{Mode: "chat", PreferResponses: true},
	} {
		if got := worker.runnerForTask(frame).Name(); got != "magpie" {
			t.Errorf("chat with images or a direct failure should use Responses, got %q", got)
		}
	}
}

func TestMagpieChatStream(t *testing.T) {
	for _, tc := range []struct{ name, stream, want, wantError, wantCode string }{
		{"answer", ": OPENROUTER PROCESSING\n\ndata: {\"choices\":[{\"delta\":{\"reasoning\":\"hidden\",\"content\":null}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n", "OK", "", ""},
		{"empty", "data: [DONE]\n\n", "", "no answer", "OPENROUTER_EMPTY"},
		{"error", "data: {\"error\":{\"message\":\"upstream error\"}}\n\n", "", "stream failed", "OPENROUTER_STREAM_ERROR"},
		{"upstream status", "data: {\"error\":{\"code\":502,\"message\":\"private upstream details\"}}\n\n", "", "upstream code 502", "OPENROUTER_STREAM_502"},
		{"finish error", "data: {\"choices\":[{\"finish_reason\":\"error\"}]}\n\n", "", "stream failed", "OPENROUTER_STREAM_ERROR"},
		{"malformed", "data: {invalid}\n\n", "", "decode", "OPENROUTER_INVALID_EVENT"},
		{"interrupted", "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n", "partial", "before [DONE]", "OPENROUTER_STREAM_INTERRUPTED"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			retry := tc.name == "answer"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct {
					Model       string        `json:"model"`
					Messages    []chatMessage `json:"messages"`
					MaxTokens   int           `json:"max_tokens"`
					Stream      bool          `json:"stream"`
					Temperature *float64      `json:"temperature"`
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Errorf("decode request: %v", err)
					http.Error(w, "invalid request", http.StatusBadRequest)
					return
				}
				if payload.Model != magpieChatModel || !payload.Stream || payload.MaxTokens <= 128 {
					t.Errorf("unexpected request settings: %+v", payload)
				}
				if (!retry && payload.Temperature != nil) || (retry && (payload.Temperature == nil || *payload.Temperature != 0.2)) {
					t.Errorf("unexpected retry temperature: %v", payload.Temperature)
				}
				if len(payload.Messages) != 3 || payload.Messages[0].Role != "system" || payload.Messages[0].Content != "system instruction" || payload.Messages[1].Role != "assistant" || payload.Messages[1].Content != "previous answer" || payload.Messages[2].Role != "user" || payload.Messages[2].Content != "test" {
					t.Errorf("unexpected messages: %+v", payload.Messages)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, tc.stream)
			}))
			defer server.Close()
			runner := newMagpieChatRunner(5 * time.Second)
			runner.endpoint = server.URL
			var content strings.Builder
			var statuses []string
			err := runner.Run(context.Background(), ServerFrame{
				SummaryRetry: retry, SystemPrompt: "system instruction", History: []HistoryItem{{Role: "assistant", Text: "previous answer"}}, Current: &HistoryItem{Text: "test"},
			}, "", func(status, _ string) { statuses = append(statuses, status) }, func(delta string) { content.WriteString(delta) })
			if tc.wantError == "" && err != nil || tc.wantError != "" && (err == nil || !strings.Contains(err.Error(), tc.wantError)) {
				t.Errorf("got error %v, want %q", err, tc.wantError)
			}
			if tc.wantCode != "" {
				var chatErr *openRouterChatError
				if !errors.As(err, &chatErr) || chatErr.code != tc.wantCode || strings.Contains(err.Error(), "private upstream details") {
					t.Errorf("got error %v, want sanitized code %q", err, tc.wantCode)
				}
			}
			if tc.name == "answer" && strings.Join(statuses, ",") != "thinking,streaming" {
				t.Errorf("unexpected answer statuses: %v", statuses)
			}
			if content.String() != tc.want {
				t.Errorf("got answer %q, want %q", content.String(), tc.want)
			}
		})
	}
}

func TestMagpieChatHTTPRejectsRedirectAndRateLimit(t *testing.T) {
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("gateway redirect was followed")
		w.WriteHeader(http.StatusOK)
	}))
	defer destination.Close()
	for _, code := range []int{http.StatusTooManyRequests, http.StatusTemporaryRedirect} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if code == http.StatusTemporaryRedirect {
				http.Redirect(w, r, destination.URL, code)
				return
			}
			w.WriteHeader(code)
		}))
		runner := newMagpieChatRunner(5 * time.Second)
		runner.endpoint = server.URL
		err := runner.Run(context.Background(), ServerFrame{}, "", func(string, string) {}, func(string) { t.Error("unexpected answer") })
		server.Close()
		var chatErr *openRouterChatError
		if !errors.As(err, &chatErr) || chatErr.code != fmt.Sprintf("OPENROUTER_HTTP_%d", code) {
			t.Errorf("HTTP %d: got %v", code, err)
		}
	}
}

func TestChatUserMessageImagesAndFallback(t *testing.T) {
	const dataURI = "data:image/png;base64,cG5n"
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		fmt.Fprint(w, "png")
	}))
	defer images.Close()
	for _, tc := range []struct {
		name    string
		current *HistoryItem
		want    string
		image   bool
	}{
		{"nil", nil, `"请帮我解答"`, false},
		{"blank", &HistoryItem{Text: "  "}, `"请帮我解答"`, false},
		{"image only", &HistoryItem{Images: []string{dataURI}}, `[{"image_url":{"url":"` + dataURI + `"},"type":"image_url"}]`, true},
		{"text and fetched image", &HistoryItem{Text: "look", Images: []string{images.URL}}, `[{"text":"look","type":"text"},{"image_url":{"url":"` + dataURI + `"},"type":"image_url"}]`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var status string
			message, err := chatUserMessage(context.Background(), tc.current, func(s, _ string) { status = s })
			if err != nil {
				t.Fatal(err)
			}
			body, err := json.Marshal(message.Content)
			if err != nil {
				t.Fatal(err)
			}
			if message.Role != "user" || string(body) != tc.want || (status == "thinking") != tc.image {
				t.Errorf("unexpected message %s, role %s, status %s", body, message.Role, status)
			}
		})
	}
	noStatus := func(string, string) {}
	_, err := chatUserMessage(context.Background(), &HistoryItem{Images: []string{images.URL + "/missing?signature=private"}}, noStatus)
	if err == nil || strings.Contains(err.Error(), "private") {
		t.Errorf("expected sanitized image fetch error, got %v", err)
	}
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	_, err = chatUserMessage(ctx, &HistoryItem{Images: []string{images.URL}}, noStatus)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("expected image fetch deadline error, got %v", err)
	}
}

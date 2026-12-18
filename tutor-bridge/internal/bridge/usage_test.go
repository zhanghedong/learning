package bridge

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMagpieChatUsageAndStreamOptionsFallback(t *testing.T) {
	t.Run("captures usage from final chat chunk", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n"))
			_, _ = w.Write([]byte("data: {\"choices\":[],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":45,\"total_tokens\":165}}\n\n"))
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
		}))
		defer srv.Close()

		runner := newMagpieChatRunner(10 * time.Second)
		runner.endpoint = srv.URL
		ctx, rec := withUsageRecorder(context.Background())
		var out strings.Builder
		err := runner.Run(ctx, ServerFrame{
			Current: &HistoryItem{Role: "user", Text: "你好"},
		}, "", func(string, string) {}, func(d string) { out.WriteString(d) })
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if out.String() != "你好" {
			t.Fatalf("unexpected output: %q", out.String())
		}
		u := rec.snapshot()
		if u == nil || u.InputTokens != 120 || u.OutputTokens != 45 || u.TotalTokens != 165 {
			t.Fatalf("unexpected usage: %+v", u)
		}
	})

	t.Run("retries without stream_options on HTTP 400", func(t *testing.T) {
		attempts := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			attempts++
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, has := body["stream_options"]; has {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error":"unknown field stream_options"}`))
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"降级成功\"}}]}\n\n"))
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
		}))
		defer srv.Close()

		runner := newMagpieChatRunner(10 * time.Second)
		runner.endpoint = srv.URL
		ctx, rec := withUsageRecorder(context.Background())
		var out strings.Builder
		err := runner.Run(ctx, ServerFrame{
			Current: &HistoryItem{Role: "user", Text: "测试"},
		}, "", func(string, string) {}, func(d string) { out.WriteString(d) })
		if err != nil {
			t.Fatalf("expected fallback retry to succeed, got %v", err)
		}
		if attempts != 2 || out.String() != "降级成功" {
			t.Fatalf("unexpected attempts=%d out=%q", attempts, out.String())
		}
		if rec.snapshot() != nil {
			t.Fatalf("expected nil usage when upstream omits usage, got %+v", rec.snapshot())
		}
	})
}

func TestResponsesHTTPRunnerCapturesUsage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"type\":\"response.output_text.delta\",\"delta\":\"解题思路\"}\n\n"))
		_, _ = w.Write([]byte("data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":210,\"output_tokens\":90,\"total_tokens\":300}}}\n\n"))
	}))
	defer srv.Close()

	runner := NewResponsesHTTPRunner(ResponsesHTTPConfig{
		EndpointURL: srv.URL,
		Timeout:     10 * time.Second,
	})
	ctx, rec := withUsageRecorder(context.Background())
	var out strings.Builder
	err := runner.Run(ctx, ServerFrame{
		Current: &HistoryItem{Role: "user", Text: "请讲一下这道题"},
	}, "", func(string, string) {}, func(d string) { out.WriteString(d) })
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if out.String() != "解题思路" {
		t.Fatalf("unexpected output: %q", out.String())
	}
	u := rec.snapshot()
	if u == nil || u.InputTokens != 210 || u.OutputTokens != 90 || u.TotalTokens != 300 {
		t.Fatalf("unexpected usage: %+v", u)
	}
}

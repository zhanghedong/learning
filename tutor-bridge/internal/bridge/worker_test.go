package bridge

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestMagpieChatModelAcceptsImageTasks(t *testing.T) {
	for _, defaultModel := range []string{"other/model", magpieChatModel} {
		t.Run(defaultModel, func(t *testing.T) {
			models, err := magpieModelOptions(defaultModel, nil)
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Contains(models, ModelOption{ID: magpieChatModel, Images: true}) {
				t.Fatalf("expected Muse Ember to advertise images, got %+v", models)
			}
			chat := newMagpieChatRunner(time.Second)
			worker := Worker{models: models, chat: chat}
			task := ServerFrame{
				Model:   magpieChatModel,
				Current: &HistoryItem{Images: []string{"https://example.com/test.png"}},
			}
			if got := worker.runnerForTask(task); got != chat {
				t.Fatalf("expected Muse Ember image task to use chat runner, got %v", got)
			}
		})
	}
	explicit := ModelOption{ID: magpieChatModel, Images: true}
	if _, err := magpieModelOptions("other/model", []ModelOption{explicit}); err != nil {
		t.Fatalf("explicit image configuration should be accepted: %v", err)
	}
}

func TestExtractStreamChunk(t *testing.T) {
	tests := []struct {
		line       string
		wantDelta  string
		wantStatus string
		wantJSON   bool
	}{
		{
			line:      `{"type":"response.output_text.delta","delta":"你好"}`,
			wantDelta: "你好",
			wantJSON:  true,
		},
		{
			line:      `{"type":"content_block_delta","delta":{"text":"$x^2$"}}`,
			wantDelta: "$x^2$",
			wantJSON:  true,
		},
		{
			line:      `{"type":"item.completed","item":{"type":"agent_message","text":"完整回答"}}`,
			wantDelta: "完整回答",
			wantJSON:  true,
		},
		{
			line:       `{"type":"item.started","item":{"type":"command_execution"}}`,
			wantStatus: "正在验算或调用工具...",
			wantJSON:   true,
		},
		{
			line:     "普通流式文本行",
			wantJSON: false,
		},
	}
	for _, tc := range tests {
		gotDelta, gotStatus, gotJSON := extractStreamChunk(tc.line)
		if gotDelta != tc.wantDelta || gotStatus != tc.wantStatus || gotJSON != tc.wantJSON {
			t.Errorf("line=%q: got (%q,%q,%v), want (%q,%q,%v)",
				tc.line, gotDelta, gotStatus, gotJSON, tc.wantDelta, tc.wantStatus, tc.wantJSON)
		}
	}
}

func TestWorkerAlternatesEnginesAndStreams(t *testing.T) {
	var mu sync.Mutex
	enginesUsed := map[string]int{}
	doneCh := make(chan string, 2)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-AI-Worker-Secret") != "sec-1" {
			w.WriteHeader(401)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		ctx := r.Context()
		_, raw, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var hello WorkerFrame
		_ = json.Unmarshal(raw, &hello)
		if hello.Type != "worker.hello" || len(hello.Engines) != 2 {
			t.Errorf("unexpected hello: %+v", hello)
			return
		}

		// Dispatch 2 auto tasks concurrently.
		for _, id := range []string{"task-a", "task-b"} {
			data, _ := json.Marshal(ServerFrame{
				Type:    "task.dispatch",
				TaskID:  id,
				Mode:    "socratic",
				Engine:  "auto",
				Current: &HistoryItem{Role: "user", Text: "求根"},
			})
			_ = conn.Write(ctx, websocket.MessageText, data)
		}

		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var f WorkerFrame
			_ = json.Unmarshal(data, &f)
			if f.Type == "task.done" {
				mu.Lock()
				enginesUsed[f.EngineUsed]++
				mu.Unlock()
				doneCh <- f.TaskID
			}
		}
	}))
	defer ts.Close()

	worker, err := NewWorker(WorkerConfig{
		ServerWSURL:    "ws" + strings.TrimPrefix(ts.URL, "http"),
		Secret:         "sec-1",
		WorkerID:       "test-mac",
		MaxConcurrency: 2,
		WorkRoot:       t.TempDir(),
		Runners: []EngineRunner{
			&MockRunner{EngineName: "codex", StepDelay: 5 * time.Millisecond},
			&MockRunner{EngineName: "agy", StepDelay: 5 * time.Millisecond},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	go func() {
		_ = worker.RunOnce(ctx)
	}()

	for i := 0; i < 2; i++ {
		select {
		case <-doneCh:
		case <-ctx.Done():
			t.Fatal("timed out waiting for mock tasks to finish")
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if enginesUsed["codex"] != 1 || enginesUsed["agy"] != 1 {
		t.Fatalf("expected codex=1 and agy=1 alternating, got %+v", enginesUsed)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOSSUploaderGeneratedImages(t *testing.T) {
	outDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(outDir, "plot.png"), []byte("fake-png-bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outDir, "notes.txt"), []byte("ignore-me"), 0600); err != nil {
		t.Fatal(err)
	}

	var putURLs []string
	uploader := NewOSSUploader("oss-cn-hangzhou.aliyuncs.com", "zhujian-tutor-assets", "LTAI5tKey", "Secret123", "")
	uploader.HTTPClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodPut {
				t.Fatalf("expected PUT, got %s", r.Method)
			}
			putURLs = append(putURLs, r.URL.String())
			return &http.Response{StatusCode: 200, Body: http.NoBody, Header: http.Header{}}, nil
		}),
	}

	urls, err := uploader.UploadGeneratedImages(context.Background(), "task_123", outDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(putURLs) != 1 || !strings.Contains(putURLs[0], "zhujian-tutor-assets.oss-cn-hangzhou.aliyuncs.com/tutor/out/") {
		t.Fatalf("unexpected putURLs: %+v", putURLs)
	}
	if len(urls) != 1 || !strings.Contains(urls[0], "Signature=") || !strings.Contains(urls[0], "plot.png") {
		t.Fatalf("unexpected view urls: %+v", urls)
	}
}

func TestResponsesHTTPRunnerStreaming(t *testing.T) {
	var gotInstructions, gotModel any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		gotInstructions = body["instructions"]
		gotModel = body["model"]
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"type\":\"response.output_text.delta\",\"delta\":\"勾股\"}\n\n"))
		_, _ = w.Write([]byte("data: {\"type\":\"response.output_text.delta\",\"delta\":\"定理\"}\n\n"))
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer ts.Close()

	runner := NewResponsesHTTPRunner(ResponsesHTTPConfig{
		EngineName:  "magpie",
		EndpointURL: ts.URL,
	})

	var out strings.Builder
	err := runner.Run(
		context.Background(),
		ServerFrame{
			TaskID:       "t1",
			Model:        "magpie/selected-model",
			SystemPrompt: "", // free chat mode: no instructions sent
			Current:      &HistoryItem{Role: "user", Text: "什么是勾股定理"},
		},
		"",
		func(string, string) {},
		func(d string) { out.WriteString(d) },
	)
	if err != nil {
		t.Fatal(err)
	}
	if gotInstructions != nil {
		t.Fatalf("expected no instructions in free chat mode, got %v", gotInstructions)
	}
	if gotModel != "magpie/selected-model" {
		t.Fatalf("unexpected model: %v", gotModel)
	}
	if out.String() != "勾股定理" {
		t.Fatalf("unexpected streamed output: %q", out.String())
	}
}

package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func setupAITestServer(t *testing.T) (*httptest.Server, *fixture, string, string) {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "ai.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	if err := CreateUserWithRole(context.Background(), db, "student@example.com", "student-pass-123", false, "student"); err != nil {
		t.Fatal(err)
	}
	if err := CreateUserWithRole(context.Background(), db, "parent@example.com", "parent-pass-123", false, "parent"); err != nil {
		t.Fatal(err)
	}

	s, err := New(db, Config{
		CodeSecret:     "test-only-secret-at-least-thirty-two-bytes",
		AIWorkerSecret: "worker-secret-test-123",
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	f := &fixture{t: t, db: db, s: s, handler: handler}
	studentToken := f.login("student@example.com", "student-pass-123")["token"].(string)
	parentToken := f.login("parent@example.com", "parent-pass-123")["token"].(string)

	ts := httptest.NewServer(handler)
	t.Cleanup(ts.Close)
	return ts, f, studentToken, parentToken
}

func wsURL(ts *httptest.Server, path string) string {
	return "ws" + strings.TrimPrefix(ts.URL, "http") + path
}

func readJSONFrame[T any](t *testing.T, ctx context.Context, conn *websocket.Conn) T {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("ws read failed: %v", err)
	}
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("json unmarshal failed: %v (raw=%s)", err, string(data))
	}
	return out
}

func writeJSONFrame(t *testing.T, ctx context.Context, conn *websocket.Conn, v any) {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatalf("ws write failed: %v", err)
	}
}

func TestAITutorEndToEndStreamingAndMetrics(t *testing.T) {
	ts, f, studentToken, parentToken := setupAITestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 1. Worker rejects invalid secret.
	_, resp, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": []string{"wrong"}},
	})
	if err == nil || (resp != nil && resp.StatusCode != 401) {
		t.Fatalf("expected 401 for wrong worker secret, got err=%v resp=%v", err, resp)
	}

	// 2. Worker connects and registers hello.
	workerConn, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": []string{"worker-secret-test-123"}},
	})
	if err != nil {
		t.Fatalf("worker dial failed: %v", err)
	}
	defer workerConn.CloseNow()

	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type:           "worker.hello",
		WorkerID:       "mac-mini-test",
		Engines:        []string{"codex", "agy"},
		MaxConcurrency: 2,
	})

	// 3. Student connects via native WS header auth and receives availability.
	clientConn, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": []string{"Bearer " + studentToken}},
	})
	if err != nil {
		t.Fatalf("client dial failed: %v", err)
	}
	defer clientConn.CloseNow()

	// Wait for online=true availability frame.
	var avail aiClientOutbound
	for i := 0; i < 3; i++ {
		avail = readJSONFrame[aiClientOutbound](t, ctx, clientConn)
		if avail.Type == "worker.availability" && avail.Online != nil && *avail.Online {
			break
		}
	}
	if avail.Online == nil || !*avail.Online {
		t.Fatalf("expected worker online availability, got %+v", avail)
	}

	// 4. Student sends a question.
	writeJSONFrame(t, ctx, clientConn, aiClientInbound{
		Type:        "chat.send",
		ClientMsgID: "cmsg-1",
		Mode:        "socratic",
		Engine:      "codex",
		Text:        "二次函数顶点坐标怎么求？",
		Images:      []string{"https://oss.example.com/q1.jpg"},
	})

	// 5. Worker receives task.dispatch with socratic system prompt.
	dispatch := readJSONFrame[aiWorkerOutbound](t, ctx, workerConn)
	if dispatch.Type != "task.dispatch" || dispatch.TaskID == "" || dispatch.SessionID == "" {
		t.Fatalf("unexpected dispatch: %+v", dispatch)
	}
	if !strings.Contains(dispatch.SystemPrompt, "启发引导") {
		t.Fatalf("expected socratic system prompt, got: %s", dispatch.SystemPrompt)
	}
	if dispatch.Current == nil || len(dispatch.Current.Images) != 1 {
		t.Fatalf("expected current message with 1 image, got: %+v", dispatch.Current)
	}

	// 6. Worker streams status, deltas, attachment, done.
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.status", TaskID: dispatch.TaskID, Status: "thinking", Detail: "正在看图...",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.delta", TaskID: dispatch.TaskID, Seq: 1, Delta: "先看配方法：", EngineUsed: "codex",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.delta", TaskID: dispatch.TaskID, Seq: 2, Delta: "$y=a(x-h)^2+k$", EngineUsed: "codex",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.attachment", TaskID: dispatch.TaskID, Kind: "image", URL: "https://oss.example.com/fig1.png",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.done", TaskID: dispatch.TaskID, EngineUsed: "codex", DurationMs: 1200,
	})

	// 7. Student receives streamed frames and task.done.
	var gotText strings.Builder
	var doneFrame aiClientOutbound
	for {
		frame := readJSONFrame[aiClientOutbound](t, ctx, clientConn)
		if frame.Type == "task.delta" {
			gotText.WriteString(frame.Delta)
		} else if frame.Type == "task.done" {
			doneFrame = frame
			break
		}
	}
	if gotText.String() != "先看配方法：$y=a(x-h)^2+k$" {
		t.Fatalf("unexpected streamed text: %q", gotText.String())
	}
	if doneFrame.MessageID == "" || doneFrame.EngineUsed != "codex" {
		t.Fatalf("unexpected done frame: %+v", doneFrame)
	}

	// 8. Verify persistence via REST.
	sessionsOut := f.request("GET", "/api/v1/ai/sessions", studentToken, nil, 200)
	sessions := sessionsOut["sessions"].([]any)
	if len(sessions) != 1 {
		t.Fatalf("expected 1 session, got %d", len(sessions))
	}
	msgsOut := f.request("GET", "/api/v1/ai/sessions/"+dispatch.SessionID+"/messages", studentToken, nil, 200)
	msgs := msgsOut["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("expected 2 persisted messages, got %d", len(msgs))
	}

	// 9. Student gives thumbs-up feedback; parent views engine metrics.
	f.request("POST", "/api/v1/ai/messages/"+doneFrame.MessageID+"/feedback", studentToken, map[string]int{"feedback": 1}, 200)
	f.request("GET", "/api/v1/ai/metrics", studentToken, nil, 403)
	metricsOut := f.request("GET", "/api/v1/ai/metrics", parentToken, nil, 200)
	metrics := metricsOut["metrics"].([]any)
	if len(metrics) != 1 {
		t.Fatalf("expected 1 metric row, got %+v", metrics)
	}
	m0 := metrics[0].(map[string]any)
	if m0["engine"] != "codex" || m0["completedRuns"] != float64(1) || m0["thumbsUp"] != float64(1) {
		t.Fatalf("unexpected metric row: %+v", m0)
	}
}

func TestAITutorQueueAndCancel(t *testing.T) {
	ts, _, studentToken, _ := setupAITestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Student sends when offline -> WORKER_OFFLINE.
	clientConn, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/ws?token="+studentToken), nil)
	if err != nil {
		t.Fatalf("client dial failed: %v", err)
	}
	defer clientConn.CloseNow()
	_ = readJSONFrame[aiClientOutbound](t, ctx, clientConn) // initial availability

	writeJSONFrame(t, ctx, clientConn, aiClientInbound{
		Type: "chat.send", ClientMsgID: "offline-1", Text: "你好",
	})
	errFrame := readJSONFrame[aiClientOutbound](t, ctx, clientConn)
	if errFrame.Type != "task.error" || errFrame.Code != "WORKER_OFFLINE" {
		t.Fatalf("expected WORKER_OFFLINE, got %+v", errFrame)
	}

	// Connect worker with max_concurrency = 1.
	workerConn, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": []string{"worker-secret-test-123"}},
	})
	if err != nil {
		t.Fatalf("worker dial failed: %v", err)
	}
	defer workerConn.CloseNow()
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "worker.hello", WorkerID: "w1", Engines: []string{"codex"}, MaxConcurrency: 1,
	})
	_ = readJSONFrame[aiClientOutbound](t, ctx, clientConn) // availability online=true

	// Send 2 tasks: 1st dispatched, 2nd queued.
	writeJSONFrame(t, ctx, clientConn, aiClientInbound{Type: "chat.send", ClientMsgID: "t1", Text: "第一题"})
	d1 := readJSONFrame[aiWorkerOutbound](t, ctx, workerConn)
	s1 := readJSONFrame[aiClientOutbound](t, ctx, clientConn)
	if s1.Status != "dispatched" {
		t.Fatalf("expected dispatched for t1, got %+v", s1)
	}

	writeJSONFrame(t, ctx, clientConn, aiClientInbound{Type: "chat.send", ClientMsgID: "t2", Text: "第二题"})
	s2 := readJSONFrame[aiClientOutbound](t, ctx, clientConn)
	if s2.Status != "queued" || s2.QueuePos != 1 {
		t.Fatalf("expected queued pos 1 for t2, got %+v", s2)
	}

	// Cancel t1 -> worker gets task.cancel, and t2 is automatically dispatched!
	writeJSONFrame(t, ctx, clientConn, aiClientInbound{Type: "chat.cancel", TaskID: d1.TaskID})

	gotCancel := false
	gotD2 := false
	for !(gotCancel && gotD2) {
		f := readJSONFrame[aiWorkerOutbound](t, ctx, workerConn)
		if f.Type == "task.cancel" && f.TaskID == d1.TaskID {
			gotCancel = true
		}
		if f.Type == "task.dispatch" && f.TaskID == s2.TaskID {
			gotD2 = true
		}
	}
}

func TestAIPresignOSSUpload(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "oss.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := CreateUserWithRole(context.Background(), db, "u@example.com", "user-pass-123", false, "student"); err != nil {
		t.Fatal(err)
	}

	// 1. Without OSS configured -> 503.
	sDisabled, err := New(db, Config{CodeSecret: "test-only-secret-at-least-thirty-two-bytes"})
	if err != nil {
		t.Fatal(err)
	}
	fDisabled := &fixture{t: t, db: db, s: sDisabled, handler: sDisabled.Handler()}
	tok := fDisabled.login("u@example.com", "user-pass-123")["token"].(string)
	fDisabled.request("POST", "/api/v1/ai/uploads/presign", tok, map[string]any{"contentType": "image/jpeg", "sizeBytes": 1024}, 503)

	// 2. With OSS configured -> valid presigned PUT + GET URLs.
	sEnabled, err := New(db, Config{
		CodeSecret: "test-only-secret-at-least-thirty-two-bytes",
		OSS: &OSSConfig{
			Endpoint:        "oss-cn-hangzhou.aliyuncs.com",
			Bucket:          "zhujian-tutor",
			AccessKeyID:     "LTAI5tTestKey",
			AccessKeySecret: "TestSecretKey123456",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	fEnabled := &fixture{t: t, db: db, s: sEnabled, handler: sEnabled.Handler()}
	fEnabled.request("POST", "/api/v1/ai/uploads/presign", tok, map[string]any{"contentType": "application/pdf", "sizeBytes": 1024}, 400)
	fEnabled.request("POST", "/api/v1/ai/uploads/presign", tok, map[string]any{"contentType": "image/jpeg", "sizeBytes": 20 * 1024 * 1024}, 400)

	out := fEnabled.request("POST", "/api/v1/ai/uploads/presign", tok, map[string]any{"contentType": "image/jpeg", "sizeBytes": 204800}, 200)
	uploadURL, _ := out["uploadUrl"].(string)
	viewURL, _ := out["viewUrl"].(string)
	objectKey, _ := out["objectKey"].(string)
	if !strings.HasPrefix(uploadURL, "https://zhujian-tutor.oss-cn-hangzhou.aliyuncs.com/tutor/") || !strings.Contains(uploadURL, "Signature=") {
		t.Fatalf("unexpected uploadUrl: %s", uploadURL)
	}
	if !strings.Contains(viewURL, "OSSAccessKeyId=LTAI5tTestKey") {
		t.Fatalf("unexpected viewUrl: %s", viewURL)
	}
	if !strings.HasSuffix(objectKey, ".jpg") {
		t.Fatalf("unexpected objectKey: %s", objectKey)
	}
}

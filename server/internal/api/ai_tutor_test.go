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
	return setupAITestServerWithDirect(t, AIDirectConfig{}, nil)
}

func setupAITestServerWithDirect(t *testing.T, direct AIDirectConfig, client *http.Client) (*httptest.Server, *fixture, string, string) {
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
		AIDirect:       direct,
	})
	if err != nil {
		t.Fatal(err)
	}
	if client != nil {
		s.aiDirectClient = client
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

func readPublicAIFrame(t *testing.T, ctx context.Context, conn *websocket.Conn) aiClientOutbound {
	t.Helper()
	raw := readJSONFrame[json.RawMessage](t, ctx, conn)
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	for _, prohibited := range []string{"engines", "engine_used", "engineUsed", "engine"} {
		if _, exists := fields[prohibited]; exists {
			t.Fatalf("public frame includes %s: %s", prohibited, raw)
		}
	}
	var frame aiClientOutbound
	if err := json.Unmarshal(raw, &frame); err != nil {
		t.Fatal(err)
	}
	return frame
}

func TestAITutorStreamsWithoutExposingEngine(t *testing.T) {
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
		avail = readPublicAIFrame(t, ctx, clientConn)
		if avail.Type == "worker.availability" && avail.Online != nil && *avail.Online {
			break
		}
	}
	if avail.Online == nil || !*avail.Online {
		t.Fatalf("expected worker online availability, got %+v", avail)
	}

	// 4. Student sends a question.
	writeJSONFrame(t, ctx, clientConn, map[string]any{
		"type": "chat.send", "client_msg_id": "cmsg-1", "mode": "socratic", "engine": "codex",
		"text": "二次函数顶点坐标怎么求？", "images": []string{"https://oss.example.com/q1.jpg"},
	})

	// 5. Worker receives task.dispatch with socratic system prompt.
	dispatch := readJSONFrame[aiWorkerOutbound](t, ctx, workerConn)
	if dispatch.Type != "task.dispatch" || dispatch.TaskID == "" || dispatch.SessionID == "" || dispatch.Engine != aiEngineAuto {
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
		Type: "task.status", TaskID: dispatch.TaskID, Status: "thinking", Detail: "private codex diagnostics", EngineUsed: "codex",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.delta", TaskID: dispatch.TaskID, Seq: 1, Delta: "先看配方法：", EngineUsed: "codex",
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.delta", TaskID: dispatch.TaskID, Seq: 2, Delta: `$y=a(x-h)^2+k$，$a\n`,
	})
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.delta", TaskID: dispatch.TaskID, Seq: 3, Delta: "eq0$", EngineUsed: "codex",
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
		frame := readPublicAIFrame(t, ctx, clientConn)
		if strings.Contains(frame.Detail, "codex") {
			t.Fatalf("worker detail leaked: %+v", frame)
		}
		if frame.Type == "task.delta" {
			gotText.WriteString(frame.Delta)
		} else if frame.Type == "task.done" {
			doneFrame = frame
			break
		}
	}
	if gotText.String() != "先看配方法：$y=a(x-h)^2+k$，$a$ 不能等于 $0$" {
		t.Fatalf("unexpected streamed text: %q", gotText.String())
	}
	if doneFrame.MessageID == "" {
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

	for _, msg := range msgs {
		if m := msg.(map[string]any); m["role"] == "assistant" && m["content"] != gotText.String() {
			t.Fatalf("stored answer differs from stream: %v", m["content"])
		}
		if _, exists := msg.(map[string]any)["engineUsed"]; exists {
			t.Fatalf("public history includes engine: %+v", msg)
		}
	}
	status := f.request("GET", "/api/v1/ai/status", studentToken, nil, 200)
	if _, exists := status["engines"]; exists {
		t.Fatalf("public status includes engines: %+v", status)
	}

	f.request("POST", "/api/v1/ai/messages/"+doneFrame.MessageID+"/feedback", studentToken, map[string]int{"feedback": 1}, 200)
	f.request("GET", "/api/v1/ai/metrics", studentToken, nil, 403)
	metricsOut := f.request("GET", "/api/v1/ai/metrics", parentToken, nil, 200)
	if metrics := metricsOut["metrics"].([]any); len(metrics) != 0 {
		t.Fatalf("parent app received internal engine metrics: %+v", metrics)
	}

	var engine, requested, statusText string
	var feedback int
	if err := f.db.QueryRowContext(ctx, `
		SELECT r.engine_used, r.requested_engine, r.status, m.feedback
		FROM ai_task_runs r JOIN ai_messages m ON m.id=r.assistant_message_id WHERE r.id=?`,
		dispatch.TaskID).Scan(&engine, &requested, &statusText, &feedback); err != nil {
		t.Fatal(err)
	}
	if engine != "codex" || requested != aiEngineAuto || statusText != "completed" || feedback != 1 {
		t.Fatalf("internal run lost data: %q %q %q %d", engine, requested, statusText, feedback)
	}

	writeJSONFrame(t, ctx, clientConn, aiClientInbound{
		Type: "chat.send", ClientMsgID: "cmsg-2", SessionID: dispatch.SessionID, Text: "再举一个例子",
	})
	second := readJSONFrame[aiWorkerOutbound](t, ctx, workerConn)
	writeJSONFrame(t, ctx, workerConn, aiWorkerInbound{
		Type: "task.error", TaskID: second.TaskID, EngineUsed: "openrouter", Code: "OPENROUTER_STREAM_429", Message: "private upstream details",
	})
	for {
		frame := readPublicAIFrame(t, ctx, clientConn)
		if frame.Type != "task.error" {
			continue
		}
		if frame.Code != "ENGINE_BUSY" || strings.Contains(frame.Message, "private") {
			t.Fatalf("unexpected public error: %+v", frame)
		}
		break
	}
	var internalCode string
	if err := f.db.QueryRowContext(ctx, `SELECT engine_used, error_code FROM ai_task_runs WHERE id=?`, second.TaskID).Scan(&engine, &internalCode); err != nil {
		t.Fatal(err)
	}
	if engine != "openrouter" || internalCode != "OPENROUTER_STREAM_429" {
		t.Fatalf("lost internal error: %q %q", engine, internalCode)
	}
}

func TestAITutorFirstMessageMustBeSavedBeforeSessionIsEstablished(t *testing.T) {
	ts, f, studentToken, _ := setupAITestServer(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()

	if _, err := f.db.ExecContext(ctx, `CREATE TRIGGER reject_ai_message
		BEFORE INSERT ON ai_messages WHEN NEW.content = '保存失败'
		BEGIN SELECT RAISE(ABORT, 'test message insert failure'); END`); err != nil {
		t.Fatal(err)
	}

	client := connectDirectAITestClient(t, ctx, ts, studentToken)
	readPublicAIFrame(t, ctx, client) // initial availability
	writeJSONFrame(t, ctx, client, aiClientInbound{
		Type: "chat.send", ClientMsgID: "failed-first", Mode: aiModeChat, Text: "保存失败",
	})
	failed := readPublicAIFrame(t, ctx, client)
	if failed.Type != "task.error" || failed.Code != "DB_ERROR" || failed.SessionID != "" || failed.TaskID != "" {
		t.Fatalf("a rejected message appeared accepted: %+v", failed)
	}
	sessions := f.request("GET", "/api/v1/ai/sessions", studentToken, nil, http.StatusOK)
	if len(sessions["sessions"].([]any)) != 0 {
		t.Fatalf("a rejected first message left a session behind: %v", sessions)
	}

	writeJSONFrame(t, ctx, client, aiClientInbound{
		Type: "chat.send", ClientMsgID: "accepted-first", Mode: aiModeExplain, Text: "解释一道题",
	})
	accepted := readPublicAIFrame(t, ctx, client)
	if accepted.Type != "task.error" || accepted.Code != "WORKER_OFFLINE" || accepted.SessionID == "" || accepted.TaskID == "" {
		t.Fatalf("a saved turn with an upstream error did not establish its session: %+v", accepted)
	}
	history := f.request("GET", "/api/v1/ai/sessions/"+accepted.SessionID+"/messages", studentToken, nil, http.StatusOK)
	if history["mode"] != aiModeExplain || len(history["messages"].([]any)) != 1 {
		t.Fatalf("unexpected history after retry with another mode: %v", history)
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

func TestAISessionPinRenameSoftDelete(t *testing.T) {
	_, f, studentToken, _ := setupAITestServer(t)

	var userID string
	if err := f.db.QueryRow(`SELECT id FROM users WHERE role='student' LIMIT 1`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	_, err := f.db.Exec(
		`INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES
		 ('sess_1', ?, '第一题', 'socratic', ?, ?),
		 ('sess_2', ?, '第二题', 'explain', ?, ?)`,
		userID, now-100, now-100,
		userID, now-10, now-10,
	)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, mode, status, created_at) VALUES
		 ('msg_1', 'sess_1', ?, 'assistant', '这是第一题的详细解析内容', 'socratic', 'completed', ?)`,
		userID, now-90,
	)
	if err != nil {
		t.Fatal(err)
	}

	// Pin and rename sess_1 -> should move ahead of newer sess_2.
	upd := f.request("PATCH", "/api/v1/ai/sessions/sess_1", studentToken, map[string]any{
		"title":  "数学竞赛题解答",
		"pinned": true,
	}, 200)
	sessMap := upd["session"].(map[string]any)
	if sessMap["title"] != "数学竞赛题解答" || sessMap["pinned"] != true {
		t.Fatalf("unexpected update response: %+v", upd)
	}

	listOut := f.request("GET", "/api/v1/ai/sessions", studentToken, nil, 200)
	sessions := listOut["sessions"].([]any)
	if len(sessions) != 2 {
		t.Fatalf("expected 2 sessions, got %d", len(sessions))
	}
	first := sessions[0].(map[string]any)
	if first["id"] != "sess_1" || first["title"] != "数学竞赛题解答" || first["pinned"] != true {
		t.Fatalf("expected pinned sess_1 first, got %+v", first)
	}
	if first["preview"] != "这是第一题的详细解析内容" {
		t.Fatalf("expected preview text, got %+v", first["preview"])
	}

	// Search by title and by message content; wildcards are literal.
	byTitle := f.request("GET", "/api/v1/ai/sessions?q=%E7%AB%9E%E8%B5%9B", studentToken, nil, 200)["sessions"].([]any)
	if len(byTitle) != 1 || byTitle[0].(map[string]any)["id"] != "sess_1" {
		t.Fatalf("expected title search to find sess_1, got %+v", byTitle)
	}
	byContent := f.request("GET", "/api/v1/ai/sessions?q=%E8%AF%A6%E7%BB%86%E8%A7%A3%E6%9E%90", studentToken, nil, 200)["sessions"].([]any)
	if len(byContent) != 1 || byContent[0].(map[string]any)["id"] != "sess_1" {
		t.Fatalf("expected content search to find sess_1, got %+v", byContent)
	}
	if none := f.request("GET", "/api/v1/ai/sessions?q=%25", studentToken, nil, 200)["sessions"].([]any); len(none) != 0 {
		t.Fatalf("expected literal %% search to match nothing, got %+v", none)
	}

	// Soft-delete sess_1 -> hidden from list & messages 404, but row still exists in DB with deleted_at > 0.
	f.request("DELETE", "/api/v1/ai/sessions/sess_1", studentToken, nil, 200)
	f.request("GET", "/api/v1/ai/sessions/sess_1/messages", studentToken, nil, 404)

	listAfter := f.request("GET", "/api/v1/ai/sessions", studentToken, nil, 200)
	sessionsAfter := listAfter["sessions"].([]any)
	if len(sessionsAfter) != 1 || sessionsAfter[0].(map[string]any)["id"] != "sess_2" {
		t.Fatalf("expected only sess_2 after soft delete, got %+v", sessionsAfter)
	}

	var deletedAt int64
	if err := f.db.QueryRow(`SELECT deleted_at FROM ai_sessions WHERE id='sess_1'`).Scan(&deletedAt); err != nil {
		t.Fatalf("expected soft-deleted row to remain in DB: %v", err)
	}
	if deletedAt <= 0 {
		t.Fatalf("expected deleted_at > 0, got %d", deletedAt)
	}
}

func TestDeriveSessionTitleFromReply(t *testing.T) {
	cases := []struct {
		name  string
		reply string
		want  string
	}{
		{
			name:  "markdown heading",
			reply: "### 二次函数顶点坐标\n已知 $y = x^2 - 4x + 3$",
			want:  "二次函数顶点坐标",
		},
		{
			name:  "skips generic greeting opener to next line",
			reply: "好的，我们一起来看这道题！\n已知 $\\triangle ABC$ 中，$\\angle A = 60^\\circ$，求证 $AB = AC$。",
			want:  "已知 △ABC 中，∠A = 60°，求证 AB…",
		},
		{
			name:  "strips bold and latex fractions",
			reply: "**题目解析**：解方程 $\\frac{x+1}{2} = 3$",
			want:  "题目解析：解方程 x+1/2 = 3",
		},
		{
			name:  "skips svg block before text",
			reply: "```svg\n<svg><circle cx=\"10\" cy=\"10\" r=\"5\"/></svg>\n```\n根据串联电路规律可知总电阻相加。",
			want:  "根据串联电路规律可知总电阻相加",
		},
		{
			name:  "svg only returns empty",
			reply: "<svg><rect width=\"10\" height=\"10\"/></svg>",
			want:  "",
		},
	}
	for _, tc := range cases {
		if got := deriveSessionTitleFromReply(tc.reply); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestImageSessionTitleAutoExtractedOnListAndPersist(t *testing.T) {
	_, f, studentToken, _ := setupAITestServer(t)
	var studentID string
	if err := f.db.QueryRow(`SELECT id FROM users WHERE role='student' LIMIT 1`).Scan(&studentID); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()

	// Seed a historical image-only session still titled "图片提问" and a user-renamed session.
	if _, err := f.db.Exec(
		`INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES
		 ('sess_img', ?, '图片提问', 'explain', ?, ?),
		 ('sess_custom', ?, '我的物理错题', 'explain', ?, ?)`,
		studentID, now-20, now-20, studentID, now-10, now-10,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, mode, status, created_at) VALUES
		 ('m1', 'sess_img', ?, 'user', '', '["https://img.example/1.jpg"]', 'explain', 'completed', ?),
		 ('m2', 'sess_img', ?, 'assistant', ?, '[]', 'explain', 'completed', ?),
		 ('m3', 'sess_custom', ?, 'assistant', ?, '[]', 'explain', 'completed', ?)`,
		studentID, now-20,
		studentID, "好的，我们一起来看这道题！\n### 勾股定理求斜边长\n已知两直角边为 3 和 4。", now-19,
		studentID, "### 牛顿第二定律\n合外力等于质量乘以加速度。", now-10,
	); err != nil {
		t.Fatal(err)
	}

	res := f.request("GET", "/api/v1/ai/sessions", studentToken, nil, 200)
	sessions := res["sessions"].([]any)
	titles := map[string]string{}
	for _, raw := range sessions {
		item := raw.(map[string]any)
		titles[item["id"].(string)] = item["title"].(string)
	}
	if titles["sess_img"] != "勾股定理求斜边长" {
		t.Fatalf("expected sess_img title upgraded to 勾股定理求斜边长, got %q", titles["sess_img"])
	}
	if titles["sess_custom"] != "我的物理错题" {
		t.Fatalf("expected custom title preserved, got %q", titles["sess_custom"])
	}

	var persisted string
	if err := f.db.QueryRow(`SELECT title FROM ai_sessions WHERE id='sess_img'`).Scan(&persisted); err != nil {
		t.Fatal(err)
	}
	if persisted != "勾股定理求斜边长" {
		t.Fatalf("expected upgraded title persisted in DB, got %q", persisted)
	}
}

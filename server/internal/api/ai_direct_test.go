package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type aiTestTransport func(*http.Request) (*http.Response, error)

func (transport aiTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func aiTestResponse(status int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestAIRoutingDefaultsAndRejectsUnconfiguredRoutes(t *testing.T) {
	_, f, student, parent := setupAITestServer(t)
	const route = "/api/v1/admin/ai/routing"
	serverFirst := aiRoutingSettings{Tutor: aiRouteMacMini, Chat: aiRouteServerFirst}
	defaults := f.request("GET", route, parent, nil, http.StatusOK)
	if defaults["tutor"] != aiRouteMacMini || defaults["chat"] != aiRouteMacMini {
		t.Fatalf("unexpected defaults: %v", defaults)
	}
	f.request("GET", route, student, nil, http.StatusForbidden)
	f.request("PUT", route, student, serverFirst, http.StatusForbidden)
	f.request("PUT", route, parent, serverFirst, http.StatusBadRequest)
	f.request("PUT", route, parent, aiRoutingSettings{Tutor: "invalid", Chat: aiRouteMacMini}, http.StatusBadRequest)
}

func TestAIServerFirstRoutesIndependentlyWithoutWorker(t *testing.T) {
	const tutorEndpoint = "https://kuaipao.test/v1/responses"
	client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
		var data map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Errorf("decode direct request: %v", err)
			return aiTestResponse(http.StatusBadRequest, "")
		}
		switch r.URL.String() {
		case openRouterChatURL:
			if r.Header.Get("Authorization") != "Bearer test-chat" || string(data["model"]) != `"chat-model"` ||
				!strings.Contains(string(data["messages"]), "hello") || string(data["stream"]) != "true" {
				t.Error("incorrect direct chat request")
			}
			return aiTestResponse(http.StatusOK, "data: {\"choices\":[{\"delta\":{\"content\":\"chat answer\"}}]}\n\ndata: [DONE]\n\n")
		case tutorEndpoint:
			if r.Header.Get("Authorization") != "Bearer test-tutor" || string(data["model"]) != `"tutor-model"` ||
				!strings.Contains(string(data["instructions"]), "直接精讲") || !strings.Contains(string(data["input"]), "x+y") {
				t.Error("incorrect direct tutor request")
			}
			return aiTestResponse(http.StatusOK, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"tutor answer\"}\n\ndata: {\"type\":\"response.completed\"}\n\n")
		default:
			t.Error("unexpected direct endpoint")
			return aiTestResponse(http.StatusNotFound, "")
		}
	})}
	ts, f, student, parent := setupAITestServerWithDirect(t, AIDirectConfig{
		OpenRouterKey: "test-chat", OpenRouterModel: "chat-model", KuaipaoURL: tutorEndpoint, KuaipaoKey: "test-tutor", KuaipaoModel: "tutor-model",
	}, client)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	ws := connectDirectAITestClient(t, ctx, ts, student)

	const route = "/api/v1/admin/ai/routing"
	f.request("PUT", route, parent, aiRoutingSettings{Tutor: aiRouteMacMini, Chat: aiRouteServerFirst}, http.StatusOK)
	status := f.request("GET", "/api/v1/ai/status", student, nil, http.StatusOK)
	availability := status["availability"].(map[string]any)
	if status["online"] != true || availability["chat"] != true || availability["chatImages"] != false || availability["tutor"] != false {
		t.Fatalf("unexpected availability: %v", status)
	}
	in := aiClientInbound{Type: "chat.send", ClientMsgID: "chat", Mode: aiModeChat, Text: "hello"}
	writeJSONFrame(t, ctx, ws, in)
	done, answer := readDirectAITestResult(t, ctx, ws)
	if done.Type != "task.done" || done.Content != "chat answer" || answer != done.Content {
		t.Fatalf("unexpected chat stream: %+v, content %q", done, answer)
	}

	in = aiClientInbound{Type: "chat.send", ClientMsgID: "tutor-off", Mode: aiModeExplain, Text: "x+y"}
	writeJSONFrame(t, ctx, ws, in)
	unavailable, _ := readDirectAITestResult(t, ctx, ws)
	if unavailable.Code != "WORKER_OFFLINE" {
		t.Fatalf("tutor route should be independent: %+v", unavailable)
	}
	f.request("PUT", route, parent, aiRoutingSettings{Tutor: aiRouteServerFirst, Chat: aiRouteMacMini}, http.StatusOK)
	in.ClientMsgID = "tutor-on"
	writeJSONFrame(t, ctx, ws, in)
	done, answer = readDirectAITestResult(t, ctx, ws)
	if done.Type != "task.done" || done.Content != "tutor answer" || answer != done.Content {
		t.Fatalf("unexpected tutor stream: %+v, content %q", done, answer)
	}
	var engine string
	if err := f.db.QueryRow("SELECT engine_used FROM ai_task_runs WHERE id = ?", done.TaskID).Scan(&engine); err != nil || engine != "kuaipao-direct" {
		t.Fatalf("direct engine wasn't recorded: %s %v", engine, err)
	}
	restarted, err := New(f.db, f.s.config)
	if err != nil {
		t.Fatal(err)
	}
	persisted := restarted.aiHub.statusSnapshot().Availability
	if !persisted.Tutor || persisted.Chat {
		t.Fatalf("routing did not survive restart: %+v", persisted)
	}
}

func TestAIDirectFallbackPreservesTaskAndProtectsVisibleText(t *testing.T) {
	startedUpstream := make(chan struct{})
	cancelledUpstream := make(chan struct{})
	client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		body, _ := io.ReadAll(r.Body)
		switch {
		case strings.Contains(string(body), "quota"):
			return aiTestResponse(http.StatusOK, "data: {\"choices\":[{\"delta\":{\"content\":\" \"}}]}\n\ndata: {\"error\":{\"code\":429,\"message\":\"private upstream details\"}}\n\n")
		case strings.Contains(string(body), "partial stream"):
			return aiTestResponse(http.StatusOK, "data: {\"choices\":[{\"delta\":{\"content\":\"partial answer\"}}]}\n\n")
		case strings.Contains(string(body), "cancel request"):
			close(startedUpstream)
			<-r.Context().Done()
			close(cancelledUpstream)
			return nil, r.Context().Err()
		default:
			t.Error("image chat unexpectedly used OpenRouter")
			return aiTestResponse(http.StatusBadRequest, "")
		}
	})}
	ts, f, student, parent := setupAITestServerWithDirect(t, AIDirectConfig{OpenRouterKey: "test-chat", OpenRouterModel: "chat-model"}, client)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	worker, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": {"worker-secret-test-123"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer worker.CloseNow()
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "worker.hello", WorkerID: "bridge", Engines: []string{"magpie"}})
	ws := connectDirectAITestClient(t, ctx, ts, student)
	for {
		if frame := readPublicAIFrame(t, ctx, ws); frame.Type == "worker.availability" && frame.Workers == 1 {
			break
		}
	}
	f.request("PUT", "/api/v1/admin/ai/routing", parent, aiRoutingSettings{Tutor: aiRouteMacMini, Chat: aiRouteServerFirst}, http.StatusOK)

	in := aiClientInbound{Type: "chat.send", ClientMsgID: "quota", Mode: aiModeChat, Text: "quota"}
	writeJSONFrame(t, ctx, ws, in)
	ack := readDirectAITestAck(t, ctx, ws, in.ClientMsgID)
	dispatch := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if dispatch.TaskID != ack.TaskID || dispatch.SessionID != ack.SessionID || !dispatch.PreferResponses {
		t.Fatalf("fallback changed the logical task or did not select the backup: %+v %+v", ack, dispatch)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.delta", TaskID: dispatch.TaskID, Seq: 1, Delta: "backup"})
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: dispatch.TaskID, EngineUsed: "magpie"})
	done, answer := readDirectAITestResult(t, ctx, ws)
	if done.Content != "backup" || answer != "backup" {
		t.Fatalf("unexpected fallback result: %+v %q", done, answer)
	}
	var messages int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM ai_messages WHERE session_id = ?", ack.SessionID).Scan(&messages); err != nil || messages != 2 {
		t.Fatalf("fallback should persist one question and answer: %d %v", messages, err)
	}

	in.ClientMsgID, in.Text = "partial", "partial stream"
	writeJSONFrame(t, ctx, ws, in)
	failed, answer := readDirectAITestResult(t, ctx, ws)
	if failed.Type != "task.error" || answer != "partial answer" {
		t.Fatalf("interrupted stream was not reported: %+v %q", failed, answer)
	}

	in.ClientMsgID, in.Text = "cancel", "cancel request"
	writeJSONFrame(t, ctx, ws, in)
	ack = readDirectAITestAck(t, ctx, ws, in.ClientMsgID)
	select {
	case <-startedUpstream:
	case <-ctx.Done():
		t.Fatal("provider request did not start")
	}
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.cancel", TaskID: ack.TaskID})
	select {
	case <-cancelledUpstream:
	case <-ctx.Done():
		t.Fatal("cancelling the task did not stop the provider request")
	}

	in.ClientMsgID, in.Text, in.Images = "image", "", []string{"https://oss.example.com/photo.png"}
	writeJSONFrame(t, ctx, ws, in)
	dispatch = readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if dispatch.Type != "task.dispatch" || dispatch.Current == nil || len(dispatch.Current.Images) != 1 || dispatch.Current.Text != "" {
		t.Fatalf("cancelled or partially displayed request was retried, or image was not routed to bridge: %+v", dispatch)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: dispatch.TaskID, EngineUsed: "magpie"})
	readDirectAITestResult(t, ctx, ws)
}

func TestAIDirectTutorImageReadsOnlyOwnedOSSObjects(t *testing.T) {
	const path = "/tutor/test-student/20261212/ABCDEFGHIJKLMNOP.png"
	readCount := 0
	server := &Server{
		config: Config{OSS: &OSSConfig{
			Bucket: "test-bucket", Endpoint: "oss.example.com", AccessKeyID: "test-key",
			AccessKeySecret: "test-secret", PublicBaseURL: "https://cdn.example.com/public",
		}},
		aiDirectClient: &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
			readCount++
			if r.URL.Host != "test-bucket.oss.example.com" || r.URL.Path != path || r.URL.Query().Get("Signature") == "" {
				t.Error("image download must use a freshly signed bucket URL")
			}
			return aiTestResponse(http.StatusOK, "\x89PNG\r\n\x1a\n")
		})},
	}
	for _, invalid := range []string{
		"http://test-bucket.oss.example.com" + path,
		"https://internal.example.com" + path,
		"https://test-bucket.oss.example.com" + strings.Replace(path, "test-student", "other-student", 1),
		"https://cdn.example.com/unknown" + path,
		"https://cdn.example.com/public/tutor/test-student/20261212/../20261212/ABCDEFGHIJKLMNOP.png",
	} {
		if _, _, err := server.directAITutorImage(t.Context(), "test-student", invalid, 1024); err == nil {
			t.Fatal("untrusted image URL was accepted")
		}
	}
	if readCount != 0 {
		t.Fatal("untrusted image caused an outbound request")
	}
	valid := "https://cdn.example.com/public" + path
	if image, n, err := server.directAITutorImage(t.Context(), "test-student", valid, 1024); err != nil || n != 8 || !strings.HasPrefix(image, "data:image/png;base64,") {
		t.Fatalf("expected a PNG data URI, got %q, %d, %v", image, n, err)
	}
	if _, _, err := server.directAITutorImage(t.Context(), "test-student", valid, 7); err == nil {
		t.Fatal("oversized image was accepted")
	}
}

func connectDirectAITestClient(t *testing.T, ctx context.Context, ts *httptest.Server, token string) *websocket.Conn {
	t.Helper()
	ws, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + token}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.CloseNow() })
	return ws
}

func readDirectAITestAck(t *testing.T, ctx context.Context, ws *websocket.Conn, clientID string) aiClientOutbound {
	t.Helper()
	for {
		frame := readPublicAIFrame(t, ctx, ws)
		if frame.ClientMsgID == clientID {
			if frame.Type != "task.status" || frame.TaskID == "" {
				t.Fatalf("expected a task acknowledgement, got %+v", frame)
			}
			return frame
		}
	}
}

func readDirectAITestResult(t *testing.T, ctx context.Context, ws *websocket.Conn) (aiClientOutbound, string) {
	t.Helper()
	var output strings.Builder
	for {
		frame := readPublicAIFrame(t, ctx, ws)
		switch frame.Type {
		case "task.delta":
			output.WriteString(frame.Delta)
		case "task.done", "task.error":
			return frame, output.String()
		}
	}
}

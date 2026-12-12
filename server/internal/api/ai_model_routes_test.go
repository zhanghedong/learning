package api

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAIModelPlansAcrossPlatforms(t *testing.T) {
	const endpoint = "https://kuaipao.test/v1/responses"
	const route = "/api/v1/admin/ai/model-routing"
	const directPrompt = "直接列出等式的推导过程。"
	client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		var data struct {
			Model    string `json:"model"`
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
			return aiTestResponse(400, "")
		}
		switch {
		case r.URL.String() == openRouterChatURL && data.Model == "vendor/region-blocked":
			return aiTestResponse(403, "")
		case r.URL.String() == openRouterChatURL && data.Model == "vendor/explain":
			if len(data.Messages) == 0 || data.Messages[0].Role != "system" || data.Messages[0].Content != directPrompt+"\n"+aiSVGGuidance+"\n"+aiTutorContinuityGuidance+"\n"+aiModelIdentityGuidance {
				t.Errorf("the server fallback did not receive the saved teaching prompt: %+v", data.Messages)
			}
			return aiTestResponse(200, "data: {\"choices\":[{\"delta\":{\"content\":\"explain model\"}}]}\n\ndata: [DONE]\n\n")
		case r.URL.String() == endpoint && data.Model == "chat-backup":
			return aiTestResponse(200, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"backup model\"}\n\ndata: {\"type\":\"response.completed\"}\n\n")
		default:
			t.Errorf("unexpected endpoint and model: %s %s", r.URL, data.Model)
			return aiTestResponse(500, "")
		}
	})}
	ts, f, student, parent := setupAITestServerWithDirect(t,
		AIDirectConfig{OpenRouterKey: "test-key", KuaipaoURL: endpoint, KuaipaoKey: "test-key"}, client)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	worker, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": {"worker-secret-test-123"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer worker.CloseNow()
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "worker.hello", WorkerID: "bridge",
		Models: []aiModelOption{{ID: "magpie/image", Images: true}, {ID: "magpie/text"}}})
	ws := connectDirectAITestClient(t, ctx, ts, student)
	for {
		if frame := readPublicAIFrame(t, ctx, ws); frame.Type == "worker.availability" && frame.Workers == 1 {
			break
		}
	}
	plans := aiModelPlans{
		aiModeSocratic: {Primary: aiModelRoute{Platform: aiRouteMacMini, Model: "magpie/image", Images: true}},
		aiModeExplain: {Primary: aiModelRoute{Platform: aiRouteMacMini, Model: "magpie/text"},
			Fallback: aiModelRoute{Platform: aiPlatformOpenRouter, Model: "vendor/explain"}},
		aiModeChat: {Primary: aiModelRoute{Platform: aiPlatformOpenRouter, Model: "vendor/region-blocked"},
			Fallback: aiModelRoute{Platform: aiPlatformKuaipao, Model: "chat-backup"}},
	}
	f.request("PUT", route, student, plans, http.StatusForbidden)
	f.request("PUT", route, parent, plans, http.StatusOK)
	restarted, err := New(f.db, f.s.config)
	if err != nil || restarted.aiHub.modelPlans()[aiModeExplain] != plans[aiModeExplain] {
		t.Fatalf("plans did not survive restart: %v", err)
	}
	probe := map[string]any{"mode": aiModeChat, "route": plans[aiModeChat].Primary}
	probeResult := f.request("POST", route+"/test", parent, probe, http.StatusOK)
	if probeResult["ok"] != false || probeResult["code"] != "DIRECT_UPSTREAM_403" {
		t.Fatalf("probe used a fallback or dropped the upstream status: %v", probeResult)
	}
	probe["route"] = plans[aiModeChat].Fallback
	probeResult = f.request("POST", route+"/test", parent, probe, http.StatusOK)
	if probeResult["ok"] != true {
		t.Fatalf("expected a successful route probe: %v", probeResult)
	}
	var count int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM ai_task_runs").Scan(&count); err != nil || count != 0 {
		t.Fatalf("a probe wrote student activity: %d %v", count, err)
	}

	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", Mode: aiModeChat, Text: "hello"})
	if done, answer := readDirectAITestResult(t, ctx, ws); done.Type != "task.done" || answer != "backup model" {
		t.Fatalf("cross-provider fallback failed: %+v %q", done, answer)
	}
	f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiModeExplain, parent, map[string]string{"prompt": directPrompt}, http.StatusOK)
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", Mode: aiModeExplain, Text: "x + y"})
	dispatch := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if dispatch.Model != "magpie/text" {
		t.Fatalf("wrong model for directly explaining: %+v", dispatch)
	}
	explainSessionID := dispatch.SessionID
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.error", TaskID: dispatch.TaskID, Code: "ENGINE_ERROR"})
	if done, answer := readDirectAITestResult(t, ctx, ws); done.TaskID != dispatch.TaskID || answer != "explain model" {
		t.Fatalf("worker-to-server fallback changed the task or model: %+v %q", done, answer)
	}
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", Mode: aiModeSocratic, Images: []string{"https://example.org/question.png"}})
	dispatch = readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if dispatch.Model != "magpie/image" || dispatch.Current == nil || len(dispatch.Current.Images) != 1 {
		t.Fatalf("wrong model for image tutoring: %+v", dispatch)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: dispatch.TaskID})
	readDirectAITestResult(t, ctx, ws)
	imageHistory := f.request("GET", "/api/v1/ai/sessions/"+dispatch.SessionID+"/messages", student, nil, http.StatusOK)
	if imageHistory["mode"] != aiModeSocratic {
		t.Fatalf("image-only first turn did not establish the session mode: %v", imageHistory)
	}

	invalid := plans[aiModeSocratic]
	invalid.Primary.Model = "magpie/text"
	plans[aiModeSocratic] = invalid
	f.request("PUT", route, parent, plans, http.StatusBadRequest)

	plans[aiModeExplain] = aiModelPlan{
		Primary:  aiModelRoute{Platform: aiRouteMacMini, Model: "magpie/text"},
		Fallback: aiModelRoute{Platform: aiRouteMacMini, Model: "magpie/image", Images: true},
	}
	plans[aiModeSocratic] = aiModelPlan{Primary: aiModelRoute{Platform: aiRouteMacMini, Model: "magpie/image", Images: true}}
	f.request("PUT", route, parent, plans, http.StatusOK)
	const customPrompt = "先批改学生的草稿，再解释每一步。"
	f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiModeExplain, parent, map[string]string{"prompt": customPrompt}, http.StatusOK)
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", SessionID: explainSessionID, Mode: aiModeChat, Text: "same worker"})
	first := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if first.Mode != aiModeExplain || first.Model != "magpie/text" || first.SystemPrompt != customPrompt+"\n"+aiSVGGuidance+"\n"+aiTutorContinuityGuidance+"\n"+aiModelIdentityGuidance {
		t.Fatalf("follow-up did not use the stored mode and current routing: %+v", first)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.error", TaskID: first.TaskID, Code: "ENGINE_ERROR"})
	retry := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if retry.TaskID == first.TaskID || retry.Mode != aiModeExplain || retry.Model != "magpie/image" || retry.SystemPrompt != first.SystemPrompt {
		t.Fatalf("unexpected worker retry: %+v", retry)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: first.TaskID})
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.delta", TaskID: retry.TaskID, Seq: 1, Delta: "new attempt"})
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: retry.TaskID})
	if done, answer := readDirectAITestResult(t, ctx, ws); done.TaskID != first.TaskID || answer != "new attempt" {
		t.Fatalf("late frames from the first attempt affected the retry: %+v %q", done, answer)
	}
	history := f.request("GET", "/api/v1/ai/sessions/"+explainSessionID+"/messages", student, nil, http.StatusOK)
	if history["mode"] != aiModeExplain {
		t.Fatalf("follow-up changed the saved session mode: %v", history)
	}
	for _, message := range history["messages"].([]any) {
		if message.(map[string]any)["mode"] != aiModeExplain {
			t.Fatalf("message did not use the saved session mode: %v", message)
		}
	}
}

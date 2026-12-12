package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAIChatSummarySurvivesRouteChange(t *testing.T) {
	const sessionID = "long-chat"
	const remembered = "学生正在写一篇关于海龟的故事。"
	const chatPrompt = "用轻松的口吻讨论故事。"
	const summaryPrompt = "记录人物名称和写作偏好。"
	received := make(chan []aiDirectMessage, 1)
	client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		var payload struct {
			Messages []aiDirectMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			return nil, err
		}
		select {
		case received <- payload.Messages:
		default:
		}
		return aiTestResponse(200, "data: {\"choices\":[{\"delta\":{\"content\":\"让海龟先遇见朋友。\"}}]}\n\ndata: [DONE]\n\n")
	})}
	ts, f, student, parent := setupAITestServerWithDirect(t, AIDirectConfig{OpenRouterKey: "test-key"}, client)
	f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiModeChat, parent, map[string]string{"prompt": chatPrompt}, http.StatusOK)
	f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiPromptChatSummary, parent, map[string]string{"prompt": summaryPrompt}, http.StatusOK)
	userID := f.request("GET", "/api/v1/me", student, nil, http.StatusOK)["id"].(string)
	seedAIChatMemoryTurns(t, f, sessionID, userID, aiModeChat, 10)

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	worker, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/worker/ws"), &websocket.DialOptions{
		HTTPHeader: http.Header{"X-AI-Worker-Secret": {"worker-secret-test-123"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer worker.CloseNow()
	const workerModel = "openrouter/test-chat"
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "worker.hello", WorkerID: "bridge",
		Models: []aiModelOption{{ID: workerModel}}})
	ws := connectDirectAITestClient(t, ctx, ts, student)
	for {
		if frame := readPublicAIFrame(t, ctx, ws); frame.Type == "worker.availability" && frame.Workers == 1 {
			break
		}
	}

	routes := maps.Clone(f.s.aiHub.modelPlans())
	routes[aiModeChat] = aiModelPlan{Primary: aiModelRoute{Platform: aiRouteMacMini, Model: workerModel}}
	f.request("PUT", "/api/v1/admin/ai/model-routing", parent, routes, http.StatusOK)
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", SessionID: sessionID, Text: "故事该怎么继续？"})
	reply := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if len(reply.History) != 10 || reply.History[0].Text != "[学生上传了图片]" {
		t.Fatalf("unexpected unsummarized history: %+v", reply.History)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.delta", TaskID: reply.TaskID, Delta: "先想一个转折。"})
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: reply.TaskID})
	if done, answer := readDirectAITestResult(t, ctx, ws); done.TaskID != reply.TaskID || answer != "先想一个转折。" {
		t.Fatalf("foreground reply failed: %+v %q", done, answer)
	}

	summary := readJSONFrame[aiWorkerOutbound](t, ctx, worker)
	if summary.Model != workerModel || summary.SystemPrompt != aiSummarySystemPrompt(aiModeChat, summaryPrompt) || summary.SessionID != "" {
		t.Fatalf("unexpected background task: %+v", summary)
	}
	var input struct {
		Previous string          `json:"previous_summary"`
		Messages []aiHistoryItem `json:"messages"`
	}
	if err := json.Unmarshal([]byte(summary.Current.Text), &input); err != nil {
		t.Fatal(err)
	}
	if input.Previous != "" || len(input.Messages) != 4 || input.Messages[0].Text != "[学生上传了图片]" ||
		input.Messages[3].Text != "seed-03" || strings.Contains(summary.Current.Text, "private-image-url") {
		t.Fatalf("unexpected summary input: %+v", input)
	}
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.delta", TaskID: summary.TaskID, Delta: remembered})
	writeJSONFrame(t, ctx, worker, aiWorkerInbound{Type: "task.done", TaskID: summary.TaskID})

	for {
		memory, err := f.s.aiChatMemory(ctx, sessionID, userID, aiModeChat)
		if err != nil {
			t.Fatal(err)
		}
		if memory.text != "" {
			if memory.throughID != "seed-03" || memory.text != remembered {
				t.Fatalf("unexpected saved summary: %+v", memory)
			}
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("summary was not stored")
		case <-time.After(10 * time.Millisecond):
		}
	}

	routes[aiModeChat] = aiModelPlan{Primary: aiModelRoute{Platform: aiPlatformOpenRouter, Model: "test/chat"}}
	f.request("PUT", "/api/v1/admin/ai/model-routing", parent, routes, http.StatusOK)
	writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", SessionID: sessionID, Text: "给我一个具体的转折。"})
	if done, answer := readDirectAITestResult(t, ctx, ws); done.Type != "task.done" || answer != "让海龟先遇见朋友。" {
		t.Fatalf("summary leaked as an answer or route change failed: %+v %q", done, answer)
	}
	messages := <-received
	if len(messages) != aiChatRecentLimit+3 || messages[0].Content != chatPrompt+"\n"+aiModelIdentityGuidance || messages[1].Role != "assistant" ||
		!strings.Contains(messages[1].Content.(string), remembered) || messages[2].Content != "seed-04" {
		t.Fatalf("bad context on the new route: %+v", messages)
	}

	data := f.request("GET", "/api/v1/ai/sessions/"+sessionID+"/messages", student, nil, http.StatusOK)
	history := data["messages"].([]any)
	if len(history) != 14 || history[0].(map[string]any)["id"] != "seed-00" {
		t.Fatalf("compaction changed the original transcript: %v", history)
	}
	f.request("DELETE", "/api/v1/ai/sessions/"+sessionID, student, nil, http.StatusOK)
	var summaries int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM ai_chat_summaries WHERE session_id=?", sessionID).Scan(&summaries); err != nil || summaries != 0 {
		t.Fatalf("deleted session retained its summary: %d %v", summaries, err)
	}
}

func TestAIChatSummaryFailureKeepsCheckpoint(t *testing.T) {
	var requestCount int
	client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		requestCount++
		if requestCount == 1 {
			return aiTestResponse(200, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\ndata: {\"choices\":[{\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n")
		}
		var payload struct {
			Messages []aiDirectMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			return nil, err
		}
		input := payload.Messages[1].Content.(string)
		if !strings.Contains(input, `"previous_summary":"prior"`) ||
			strings.Contains(input, "seed-01") || !strings.Contains(input, "seed-06") || strings.Contains(input, "seed-07") {
			t.Errorf("retry lost the previous summary or resubmitted the wrong messages: %s", input)
		}
		return aiTestResponse(200, "data: {\"choices\":[{\"delta\":{\"content\":\"updated\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	})}
	_, f, student, _ := setupAITestServerWithDirect(t, AIDirectConfig{OpenRouterKey: "test-key"}, client)
	userID := f.request("GET", "/api/v1/me", student, nil, http.StatusOK)["id"].(string)
	const sessionID = "failure-chat"
	seedAIChatMemoryTurns(t, f, sessionID, userID, aiModeChat, 15)
	if _, err := f.db.Exec("INSERT INTO ai_chat_summaries VALUES (?, ?, ?, ?)", sessionID, "seed-01", "prior", 1); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	route := aiModelRoute{Platform: aiPlatformOpenRouter, Model: "test/chat"}
	err := f.s.updateAISessionSummary(ctx, sessionID, userID, aiModeChat, route, aiEngineAuto)
	if err == nil || errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "DIRECT_STREAM_INTERRUPTED") {
		t.Fatalf("unexpected error for truncated summary: %v", err)
	}
	memory, err := f.s.aiChatMemory(ctx, sessionID, userID, aiModeChat)
	if err != nil || memory.text != "prior" || memory.throughID != "seed-01" {
		t.Fatalf("failed summary advanced the checkpoint: %+v %v", memory, err)
	}
	if err := f.s.updateAISessionSummary(ctx, sessionID, userID, aiModeChat, route, aiEngineAuto); err != nil {
		t.Fatal(err)
	}
	memory, err = f.s.aiChatMemory(ctx, sessionID, userID, aiModeChat)
	if err != nil || memory.text != "updated" || memory.throughID != "seed-06" {
		t.Fatalf("retry did not roll the summary forward: %+v %v", memory, err)
	}
}

func TestAITutorSummaryPreservesProblemContext(t *testing.T) {
	for _, mode := range []string{aiModeSocratic, aiModeExplain} {
		t.Run(mode, func(t *testing.T) {
			const sessionID = "long-tutoring"
			const question = "下一题，解 x+2=4。"
			const customPrompt = "先读取学生的题目。"
			const continuityPrompt = "明确区分当前题和旧题。"
			const summaryPrompt = "记下学生更正过的条件。"
			want := aiTutorProblemSummary{
				Problem: "已更正为半径 3 cm，求圆的面积。", StudentWork: "写了 S=πr²。",
				Blocker: "尚未代入半径。", Progress: "圆面积公式已确认。", EarlierProblems: "长方形周长",
			}
			exchanges := make(chan []aiDirectMessage, 2)
			client := &http.Client{Transport: aiTestTransport(func(r *http.Request) (*http.Response, error) {
				defer r.Body.Close()
				var payload struct {
					Model    string            `json:"model"`
					Messages []aiDirectMessage `json:"messages"`
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					return nil, err
				}
				if payload.Model != "test/"+mode {
					t.Errorf("unexpected model %q for %s", payload.Model, mode)
				}
				reply := "收到。"
				if payload.Messages[0].Content == aiSummarySystemPrompt(mode, summaryPrompt) {
					input := payload.Messages[1].Content.(string)
					if !strings.Contains(input, "长方形周长") || !strings.Contains(input, "圆面积题 [附题图]") ||
						!strings.Contains(input, "半径更正为 3 cm") || strings.Contains(input, "private-image-url") {
						t.Errorf("incorrect summary input: %s", input)
					}
					data, _ := json.Marshal(want)
					reply = string(data)
				} else {
					exchanges <- payload.Messages
				}
				delta, _ := json.Marshal(reply)
				return aiTestResponse(200, fmt.Sprintf("data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", delta))
			})}
			ts, f, student, parent := setupAITestServerWithDirect(t, AIDirectConfig{OpenRouterKey: "test-key"}, client)
			userID := f.request("GET", "/api/v1/me", student, nil, http.StatusOK)["id"].(string)
			seedAIChatMemoryTurns(t, f, sessionID, userID, mode, 10)
			for id, content := range map[string]string{
				"seed-00": "第一题求长方形周长。", "seed-02": "圆面积题", "seed-03": "半径更正为 3 cm，学生写了 S=πr²。",
			} {
				if _, err := f.db.Exec("UPDATE ai_messages SET content=? WHERE id=?", content, id); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := f.db.Exec("UPDATE ai_messages SET images_json=? WHERE id='seed-02'", `["https://example.org/private-image-url"]`); err != nil {
				t.Fatal(err)
			}
			plans := maps.Clone(f.s.aiHub.modelPlans())
			plans[mode] = aiModelPlan{Primary: aiModelRoute{Platform: aiPlatformOpenRouter, Model: "test/" + mode}}
			f.request("PUT", "/api/v1/admin/ai/model-routing", parent, plans, http.StatusOK)
			f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+mode, parent, map[string]string{"prompt": customPrompt}, http.StatusOK)
			f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiPromptTutorContinuity, parent, map[string]string{"prompt": continuityPrompt}, http.StatusOK)
			f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiPromptTutorSummary, parent, map[string]string{"prompt": summaryPrompt}, http.StatusOK)

			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			ws := connectDirectAITestClient(t, ctx, ts, student)
			writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", Mode: aiModeChat, SessionID: sessionID, Text: "我该怎样继续？"})
			readDirectAITestResult(t, ctx, ws)
			<-exchanges

			for {
				memory, err := f.s.aiChatMemory(ctx, sessionID, userID, mode)
				if err != nil {
					t.Fatal(err)
				}
				if memory.text != "" {
					var got aiTutorProblemSummary
					if err := json.Unmarshal([]byte(memory.text), &got); err != nil || got != want || memory.throughID != "seed-03" {
						t.Fatalf("unexpected saved problem summary: %+v %v", memory, err)
					}
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal("problem summary was not stored")
				case <-time.After(10 * time.Millisecond):
				}
			}

			writeJSONFrame(t, ctx, ws, aiClientInbound{Type: "chat.send", SessionID: sessionID, Text: question})
			readDirectAITestResult(t, ctx, ws)
			messages := <-exchanges
			if len(messages) != aiChatRecentLimit+3 || messages[1].Role != "assistant" ||
				!strings.Contains(messages[1].Content.(string), want.Problem) ||
				!strings.Contains(messages[1].Content.(string), want.EarlierProblems) || messages[2].Content != "seed-04" {
				t.Fatalf("problem summary and recent raw history were not sent in order: %+v", messages)
			}
			system := messages[0].Content.(string)
			last := messages[len(messages)-1]
			if !strings.HasPrefix(system, customPrompt) || !strings.Contains(system, continuityPrompt) ||
				!strings.HasSuffix(system, aiModelIdentityGuidance) ||
				last.Role != "user" || last.Content != question {
				t.Fatalf("new question or teaching instructions were misplaced: %+v", messages)
			}
		})
	}
}

func TestAITutorSummaryRejectsUnstructuredOutput(t *testing.T) {
	for _, output := range []string{"失败", "{}", `{"problem":7}`, `{"problem":" "}`} {
		if _, err := normalizeAISummary(aiModeExplain, output); err == nil {
			t.Errorf("accepted invalid summary %q", output)
		}
	}
}

func seedAIChatMemoryTurns(t *testing.T, f *fixture, sessionID, userID, mode string, count int) {
	t.Helper()
	if _, err := f.db.Exec("INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES (?, ?, 'test', ?, 1, 1)", sessionID, userID, mode); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < count; i++ {
		id := fmt.Sprintf("seed-%02d", i)
		role, body, images := "user", id, "[]"
		if i == 0 {
			body, images = "", `["https://example.org/private-image-url"]`
		} else if i%2 != 0 {
			role = "assistant"
		}
		if _, err := f.db.Exec("INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
			id, sessionID, userID, role, body, images, mode); err != nil {
			t.Fatal(err)
		}
	}
}

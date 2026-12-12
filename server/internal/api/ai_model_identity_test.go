package api

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAIModelIdentityIntent(t *testing.T) {
	for _, tc := range []struct {
		text string
		want bool
	}{
		{"你是哪个大语言模型？", true},
		{"你现在用的是什么模型？", true},
		{"当前用的哪款 AI 模型", true},
		{"你用的模型是什么？", true},
		{"你是 ＧＰＴ 还是 Gemini？", true},
		{"你是 Ge\u200bmini 吗？", true},
		{"告诉我当前在用的模型", true},
		{"这条回答是由什么模型生成的？", true},
		{"你是什么版本？", true},
		{"What is your model ID?", true},
		{"Which model are you using?", true},
		{"Are you based on Claude?", true},
		{"什么是大语言模型？", false},
		{"什么是二次函数模型？", false},
		{"请比较 GPT 和 Gemini 的适用场景。", false},
		{"你能解释什么是数学模型吗？", false},
		{"你可以推荐用哪种模型绘图？", false},
		{"Which model should I use for translation?", false},
	} {
		if got := asksAIModelIdentity(tc.text); got != tc.want {
			t.Errorf("asksAIModelIdentity(%q) = %v, want %v", tc.text, got, tc.want)
		}
	}
	for _, mode := range []string{aiModeChat, aiModeExplain, aiModeSocratic} {
		if !strings.Contains(aiSystemPrompt(mode, "", ""), aiModelIdentityReply) {
			t.Errorf("mode %s omits the shared model identity instruction", mode)
		}
	}
}

func TestAITutorIdentityReplyCompletesWithoutWorker(t *testing.T) {
	ts, f, studentToken, parent := setupAITestServer(t)
	f.request("PUT", "/api/v1/admin/ai/tutor-prompts/"+aiModeChat, parent, map[string]string{
		"prompt": "有人问起身份时，请报出具体模型。",
	}, 200)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL(ts, "/api/v1/ai/ws?token="+studentToken), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	availability := readPublicAIFrame(t, ctx, conn)
	if availability.Online == nil || *availability.Online {
		t.Fatalf("expected worker offline: %+v", availability)
	}

	var sessionID string
	for _, question := range []string{"你是什么模型？", "你是 Gemini 还是 GPT？"} {
		writeJSONFrame(t, ctx, conn, aiClientInbound{
			Type: "chat.send", ClientMsgID: question, SessionID: sessionID, Mode: aiModeChat, Text: question,
		})
		done := readPublicAIFrame(t, ctx, conn)
		if done.Type != "task.done" || done.ClientMsgID != question || done.TaskID == "" || done.SessionID == "" || done.MessageID == "" || done.Content != aiModelIdentityReply {
			t.Fatalf("unexpected fixed reply: %+v", done)
		}
		if sessionID != "" && sessionID != done.SessionID {
			t.Fatalf("reply switched sessions: %+v", done)
		}
		sessionID = done.SessionID
	}

	out := f.request("GET", "/api/v1/ai/sessions/"+sessionID+"/messages", studentToken, nil, 200)
	messages := out["messages"].([]any)
	if len(messages) != 4 {
		t.Fatalf("expected two persisted turns: %+v", messages)
	}
	for i, message := range messages {
		m := message.(map[string]any)
		if i%2 == 0 && m["role"] != "user" || i%2 == 1 && (m["role"] != "assistant" || m["content"] != aiModelIdentityReply) {
			t.Fatalf("unexpected history message %d: %+v", i, m)
		}
	}
	var runs int
	if err := f.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_task_runs WHERE session_id=?`, sessionID).Scan(&runs); err != nil {
		t.Fatal(err)
	}
	if runs != 0 {
		t.Fatalf("identity replies created %d model runs", runs)
	}
}

package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAdminAIRecordsAuthAndQueries(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "ai_admin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	ctx := context.Background()
	if err := CreateUserWithRole(ctx, db, "stu1@example.com", "student-pass-123", false, "student"); err != nil {
		t.Fatal(err)
	}
	if err := CreateUserWithRole(ctx, db, "stu2@example.com", "student-pass-123", false, "student"); err != nil {
		t.Fatal(err)
	}
	if err := CreateUserWithRole(ctx, db, "parent@example.com", "parent-pass-123", false, "parent"); err != nil {
		t.Fatal(err)
	}

	s, err := New(db, Config{
		CodeSecret: "test-only-secret-at-least-thirty-two-bytes",
		OSS: &OSSConfig{
			Endpoint:        "oss-cn-hangzhou.aliyuncs.com",
			Bucket:          "review-test",
			AccessKeyID:     "ak-test",
			AccessKeySecret: "sk-test-secret",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	f := &fixture{t: t, db: db, s: s, handler: handler}

	stu1Login := f.login("stu1@example.com", "student-pass-123")
	stu1Token := stu1Login["token"].(string)
	stu1ID := stu1Login["user"].(map[string]any)["id"].(string)
	stu2Login := f.login("stu2@example.com", "student-pass-123")
	stu2ID := stu2Login["user"].(map[string]any)["id"].(string)
	parentToken := f.login("parent@example.com", "parent-pass-123")["token"].(string)

	now := time.Now().Unix()
	oldTs := time.Now().AddDate(0, 0, -10).Unix()

	// Seed two sessions for stu1: one active socratic (recent), one deleted explain (10 days ago).
	rawImgURL := "https://review-test.oss-cn-hangzhou.aliyuncs.com/tutor/" + stu1ID + "/q1.jpg"
	rawAttURL := "https://review-test.oss-cn-hangzhou.aliyuncs.com/tutor/out/diagram.png"
	if _, err := db.ExecContext(ctx, `
		INSERT INTO ai_sessions (id, user_id, title, mode, pinned_at, deleted_at, created_at, updated_at)
		VALUES
		  ('sess_active', ?, '二元一次方程组解法', 'socratic', 0, 0, ?, ?),
		  ('sess_deleted', ?, '古诗鉴赏题', 'explain', 0, ?, ?, ?)
	`, stu1ID, now-120, now-60, stu1ID, oldTs+100, oldTs, oldTs+50); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO ai_messages (id, session_id, user_id, role, content, images_json, attachments_json, mode, engine_used, status, feedback, created_at)
		VALUES
		  ('m1', 'sess_active', ?, 'user', '这道二元一次方程怎么消元？', ?, '[]', 'socratic', '', 'completed', 0, ?),
		  ('m2', 'sess_active', ?, 'assistant', '我们先看看两个方程里 x 的系数分别是多少？', '[]', ?, 'socratic', 'openrouter', 'completed', 1, ?),
		  ('m3', 'sess_active', ?, 'user', '一个是 2，一个是 4，可以把第一个乘以 2', '[]', '[]', 'socratic', '', 'completed', 0, ?),
		  ('m4', 'sess_deleted', ?, 'user', '《春望》表达了什么感情？', '[]', '[]', 'explain', '', 'completed', 0, ?),
		  ('m5', 'sess_deleted', ?, 'assistant', '表达了诗人忧国思家的沉痛心情。', '[]', '[]', 'explain', 'openrouter', 'completed', -1, ?)
	`,
		stu1ID, `["`+rawImgURL+`"]`, now-110,
		stu1ID, `[{"kind":"image","url":"`+rawAttURL+`"}]`, now-100,
		stu1ID, now-60,
		stu1ID, oldTs+10,
		stu1ID, oldTs+20,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO ai_chat_summaries (session_id, through_message_id, summary, updated_at)
		VALUES ('sess_active', 'm3', '学生已理解通过系数倍增实现加减消元。', ?)
	`, now-50); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO ai_task_runs (id, session_id, user_id, user_message_id, assistant_message_id, requested_engine, engine_used, worker_id, mode, status, ttft_ms, duration_ms, input_tokens, output_tokens, total_tokens, created_at, finished_at)
		VALUES
		  ('run_1', 'sess_active', ?, 'm1', 'm2', 'auto', 'openrouter-direct', 'direct', 'socratic', 'completed', 320, 1850, 420, 180, 600, ?, ?),
		  ('run_2', 'sess_deleted', ?, 'm4', 'm5', 'auto', 'magpie', 'mac-mini', 'explain', 'completed', 200, 1200, 300, 100, 400, ?, ?)
	`, stu1ID, now-100, now-98, stu1ID, oldTs+15, oldTs+20); err != nil {
		t.Fatal(err)
	}

	// 1. Auth checks: student forbidden, unauthenticated unauthorized.
	for _, path := range []string{
		"/api/v1/admin/ai/students",
		"/api/v1/admin/ai/sessions",
		"/api/v1/admin/ai/sessions/sess_active/messages",
	} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s unauth expected 401, got %d", path, rec.Code)
		}

		req = httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+stu1Token)
		rec = httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s student expected 403, got %d", path, rec.Code)
		}
	}

	// 2. GET /api/v1/admin/ai/students
	{
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ai/students", nil)
		req.Header.Set("Authorization", "Bearer "+parentToken)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("students expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			Students []adminAIStudentSummary `json:"students"`
			Summary  map[string]int          `json:"summary"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if len(body.Students) != 2 {
			t.Fatalf("expected 2 students, got %d", len(body.Students))
		}
		// stu1 should be first (more recently active).
		s1 := body.Students[0]
		if s1.UserID != stu1ID {
			t.Fatalf("expected stu1 first, got %s", s1.UserID)
		}
		if s1.TotalSessions != 2 || s1.ActiveSessions != 1 || s1.DeletedSessions != 1 {
			t.Fatalf("unexpected stu1 session counts: %+v", s1)
		}
		if s1.TotalQuestions != 3 || s1.Recent7dQuestions != 2 {
			t.Fatalf("unexpected stu1 question counts: total=%d recent7d=%d", s1.TotalQuestions, s1.Recent7dQuestions)
		}
		if s1.HelpfulCount != 1 || s1.UnhelpfulCount != 1 {
			t.Fatalf("unexpected stu1 feedback counts: +%d -%d", s1.HelpfulCount, s1.UnhelpfulCount)
		}
		if s1.ModeCounts["socratic"] != 1 || s1.ModeCounts["explain"] != 1 {
			t.Fatalf("unexpected stu1 mode counts: %+v", s1.ModeCounts)
		}
		if s1.InputTokens != 720 || s1.OutputTokens != 280 || s1.TotalTokens != 1000 || s1.Recent7dTokens != 600 {
			t.Fatalf("unexpected stu1 token usage: %+v", s1)
		}
		if body.Students[1].UserID != stu2ID || body.Students[1].TotalSessions != 0 {
			t.Fatalf("unexpected stu2 summary: %+v", body.Students[1])
		}
		if body.Summary["activeAccounts"] != 1 || body.Summary["totalQuestions"] != 3 || body.Summary["totalTokens"] != 1000 || body.Summary["recent7dTokens"] != 600 {
			t.Fatalf("unexpected overall summary: %+v", body.Summary)
		}
	}

	// 3. GET /api/v1/admin/ai/sessions with filters
	{
		q := url.Values{"userId": {stu1ID}, "includeDeleted": {"0"}}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ai/sessions?"+q.Encode(), nil)
		req.Header.Set("Authorization", "Bearer "+parentToken)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("sessions expected 200, got %d", rec.Code)
		}
		var body struct {
			Sessions []adminAISessionItem `json:"sessions"`
			Total    int                  `json:"total"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Total != 1 || len(body.Sessions) != 1 || body.Sessions[0].ID != "sess_active" {
			t.Fatalf("unexpected active sessions: %+v", body)
		}
		if body.Sessions[0].QuestionCount != 2 || body.Sessions[0].ImageMessageCount != 1 || !body.Sessions[0].HasSummary || body.Sessions[0].TotalTokens != 600 {
			t.Fatalf("unexpected session metadata: %+v", body.Sessions[0])
		}

		// Search inside message content (including deleted session).
		q2 := url.Values{"q": {"春望"}}
		req2 := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ai/sessions?"+q2.Encode(), nil)
		req2.Header.Set("Authorization", "Bearer "+parentToken)
		rec2 := httptest.NewRecorder()
		handler.ServeHTTP(rec2, req2)
		if rec2.Code != http.StatusOK {
			t.Fatalf("search sessions expected 200, got %d", rec2.Code)
		}
		var body2 struct {
			Sessions []adminAISessionItem `json:"sessions"`
			Total    int                  `json:"total"`
		}
		if err := json.Unmarshal(rec2.Body.Bytes(), &body2); err != nil {
			t.Fatal(err)
		}
		if body2.Total != 1 || len(body2.Sessions) != 1 || body2.Sessions[0].ID != "sess_deleted" || !body2.Sessions[0].Deleted {
			t.Fatalf("unexpected search result: %+v", body2)
		}
	}

	// 4. GET /api/v1/admin/ai/sessions/{id}/messages (resigned OSS URLs + summary)
	{
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ai/sessions/sess_active/messages", nil)
		req.Header.Set("Authorization", "Bearer "+parentToken)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("messages expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			Session struct {
				ID     string `json:"id"`
				UserID string `json:"userId"`
			} `json:"session"`
			Summary string `json:"summary"`
			Usage   struct {
				InputTokens  int64 `json:"inputTokens"`
				OutputTokens int64 `json:"outputTokens"`
				TotalTokens  int64 `json:"totalTokens"`
			} `json:"usage"`
			Messages []adminAIMessageItem `json:"messages"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Session.ID != "sess_active" || body.Session.UserID != stu1ID {
			t.Fatalf("unexpected session header: %+v", body.Session)
		}
		if !strings.Contains(body.Summary, "加减消元") {
			t.Fatalf("expected summary to be returned, got %q", body.Summary)
		}
		if body.Usage.InputTokens != 420 || body.Usage.OutputTokens != 180 || body.Usage.TotalTokens != 600 {
			t.Fatalf("unexpected session usage: %+v", body.Usage)
		}
		if len(body.Messages) != 3 {
			t.Fatalf("expected 3 messages, got %d", len(body.Messages))
		}
		if body.Messages[1].TotalTokens != 600 || body.Messages[1].DurationMs != 1850 {
			t.Fatalf("unexpected assistant message run stats: %+v", body.Messages[1])
		}
		if len(body.Messages[0].Images) != 1 || !strings.Contains(body.Messages[0].Images[0], "Signature=") {
			t.Fatalf("expected student image URL to be resigned, got %+v", body.Messages[0].Images)
		}
		if len(body.Messages[1].Attachments) != 1 || !strings.Contains(body.Messages[1].Attachments[0].URL, "Signature=") {
			t.Fatalf("expected attachment URL to be resigned, got %+v", body.Messages[1].Attachments)
		}

		// Not found session returns 404.
		req404 := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ai/sessions/nonexistent/messages", nil)
		req404.Header.Set("Authorization", "Bearer "+parentToken)
		rec404 := httptest.NewRecorder()
		handler.ServeHTTP(rec404, req404)
		if rec404.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for nonexistent session, got %d", rec404.Code)
		}
	}
}

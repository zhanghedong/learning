package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestAdvanceScheduleGoldenVectors(t *testing.T) {
	cases := []struct {
		box     int
		rating  string
		date    string
		wantBox int
		wantDue string
	}{
		{0, "good", "2026-12-01", 1, "2026-12-02"},
		{0, "fuzzy", "2026-12-01", 1, "2026-12-02"},
		{0, "forgot", "2026-12-01", 1, "2026-12-02"},
		{1, "good", "2026-12-02", 2, "2026-12-05"},
		{1, "fuzzy", "2026-12-02", 1, "2026-12-03"},
		{2, "good", "2026-12-05", 3, "2026-12-12"},
		{2, "fuzzy", "2026-12-05", 2, "2026-12-07"},
		{3, "good", "2026-12-12", 4, "2026-12-26"},
		{4, "good", "2026-12-01", 5, "2026-12-31"},
		{5, "good", "2026-12-01", 5, "2026-12-31"},
		{4, "forgot", "2026-12-05", 1, "2026-12-06"},
		{5, "fuzzy", "2026-12-05", 5, "2026-12-07"},
	}
	for _, tc := range cases {
		gotBox, gotDue, err := AdvanceSchedule(tc.box, tc.rating, tc.date)
		if err != nil {
			t.Fatalf("AdvanceSchedule(%d, %s, %s) err = %v", tc.box, tc.rating, tc.date, err)
		}
		if gotBox != tc.wantBox || gotDue != tc.wantDue {
			t.Fatalf("AdvanceSchedule(%d, %s, %s) = (%d, %s), want (%d, %s)", tc.box, tc.rating, tc.date, gotBox, gotDue, tc.wantBox, tc.wantDue)
		}
	}
}

func doJSON(t *testing.T, handler http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.RemoteAddr = "127.0.0.1:12345"
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func loginTestUser(t *testing.T, handler http.Handler, identifier, password string) (string, User) {
	t.Helper()
	rec := doJSON(t, handler, "POST", "/api/v1/auth/login", "", map[string]string{
		"identifier": identifier, "password": password,
	})
	if rec.Code != 200 {
		t.Fatalf("login %s failed: %d %s", identifier, rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
		User  User   `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Token, out.User
}

func TestLearningMVPFlowAndEdgeCases(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "review.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err := CreateUserWithRole(context.Background(), db, "parent@example.com", "secret123", false, "parent"); err != nil {
		t.Fatal(err)
	}
	if err := CreateUser(context.Background(), db, "student@example.com", "secret123", false); err != nil {
		t.Fatal(err)
	}

	srv, err := New(db, Config{CodeSecret: "0123456789abcdef0123456789abcdef"})
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()

	parentToken, parentUser := loginTestUser(t, h, "parent@example.com", "secret123")
	studentToken, studentUser := loginTestUser(t, h, "student@example.com", "secret123")
	if parentUser.Role != "parent" || studentUser.Role != "student" {
		t.Fatalf("unexpected roles: parent=%s student=%s", parentUser.Role, studentUser.Role)
	}

	// 1. Student cannot access admin routes
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/seed-demo", studentToken, nil); rec.Code != 403 {
		t.Fatalf("expected 403 for student on admin seed, got %d", rec.Code)
	}

	// 2. Parent seeds demo textbooks and publishes
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/seed-demo", parentToken, nil); rec.Code != 200 {
		t.Fatalf("seed-demo failed: %d %s", rec.Code, rec.Body.String())
	}

	// 3. Student fetches catalog and downloads whole textbook snapshot with verified sha256
	catRec := doJSON(t, h, "GET", "/api/v1/learning/catalog", studentToken, nil)
	if catRec.Code != 200 {
		t.Fatalf("catalog failed: %d %s", catRec.Code, catRec.Body.String())
	}
	var cat struct {
		Subjects  []LearningSubject         `json:"subjects"`
		Textbooks []LearningTextbookSummary `json:"textbooks"`
	}
	if err := json.Unmarshal(catRec.Body.Bytes(), &cat); err != nil {
		t.Fatal(err)
	}
	if len(cat.Textbooks) < 4 {
		t.Fatalf("expected >=4 seeded textbooks, got %d", len(cat.Textbooks))
	}

	contentRec := doJSON(t, h, "GET", "/api/v1/learning/content?textbookId=tb_pep_cn_8a", studentToken, nil)
	if contentRec.Code != 200 {
		t.Fatalf("content failed: %d %s", contentRec.Code, contentRec.Body.String())
	}
	var contentResp struct {
		Version  int             `json:"version"`
		SHA256   string          `json:"sha256"`
		Snapshot json.RawMessage `json:"snapshot"`
	}
	if err := json.Unmarshal(contentRec.Body.Bytes(), &contentResp); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(contentResp.Snapshot)
	if hex.EncodeToString(sum[:]) != contentResp.SHA256 {
		t.Fatalf("sha256 mismatch: computed=%s got=%s", hex.EncodeToString(sum[:]), contentResp.SHA256)
	}

	// 4. Submit review events: applied + idempotent retry + multi-device conflict + archived tolerance
	loc, _ := time.LoadLocation("Asia/Shanghai")
	today := time.Now().In(loc).Format("2006-01-02")
	yesterday := time.Now().In(loc).AddDate(0, 0, -1).Format("2006-01-02")

	// Archive one card in draft
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/items", parentToken, map[string]any{
		"id": "it_cn8a_3", "nodeId": "nd_cn8a_l1", "templateType": "word", "businessKey": "溃退", "archived": true,
		"cards": []map[string]any{
			{"id": "cd_cn8a_3", "prompt": map[string]string{"pinyin": "kuì tuì"}, "answer": map[string]string{"hanzi": "溃退"}, "archived": true},
		},
	}); rec.Code != 200 {
		t.Fatalf("archive card failed: %d %s", rec.Code, rec.Body.String())
	}

	// Device A submits yesterday review on cd_cn8a_1 and archived cd_cn8a_3
	revRec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-1", CardID: "cd_cn8a_1", Rating: "good", ReviewedOn: yesterday, BaseStateVersion: 0},
			{EventID: "ev-arch", CardID: "cd_cn8a_3", Rating: "good", ReviewedOn: yesterday, BaseStateVersion: 0},
		},
	})
	if revRec.Code != 200 {
		t.Fatalf("reviews failed: %d %s", revRec.Code, revRec.Body.String())
	}
	var revOut struct {
		Results   []reviewEventResult `json:"results"`
		LatestSeq int64               `json:"latestSeq"`
	}
	_ = json.Unmarshal(revRec.Body.Bytes(), &revOut)
	if len(revOut.Results) != 2 || revOut.Results[0].Outcome != "applied" || revOut.Results[0].CardState.Box != 1 || revOut.Results[0].CardState.StateVersion != 1 {
		t.Fatalf("unexpected revOut[0]: %+v", revOut.Results)
	}
	if revOut.Results[1].Outcome != "archived" || !revOut.Results[1].Archived {
		t.Fatalf("expected archived outcome without failing batch, got %+v", revOut.Results[1])
	}

	// Retry same eventId ev-1 -> MUST return duplicate (not conflict!)
	retryRec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-1", CardID: "cd_cn8a_1", Rating: "good", ReviewedOn: yesterday, BaseStateVersion: 0},
		},
	})
	if retryRec.Code != 200 {
		t.Fatalf("retry failed: %d %s", retryRec.Code, retryRec.Body.String())
	}
	_ = json.Unmarshal(retryRec.Body.Bytes(), &revOut)
	if revOut.Results[0].Outcome != "duplicate" {
		t.Fatalf("expected duplicate on retry, got %s", revOut.Results[0].Outcome)
	}

	// Device B submits stale base_state_version=0 on cd_cn8a_1 -> conflict_practice
	conflictRec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-2-conflict", CardID: "cd_cn8a_1", Rating: "good", ReviewedOn: today, BaseStateVersion: 0},
		},
	})
	if conflictRec.Code != 200 {
		t.Fatalf("conflict batch failed: %d %s", conflictRec.Code, conflictRec.Body.String())
	}
	_ = json.Unmarshal(conflictRec.Body.Bytes(), &revOut)
	if revOut.Results[0].Outcome != "conflict_practice" || revOut.Results[0].CardState.StateVersion != 1 {
		t.Fatalf("expected conflict_practice keeping stateVersion=1, got %+v", revOut.Results[0])
	}

	// Next day valid review with base_state_version=1 -> applied, box 1 -> 2
	day2Rec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-3-day2", CardID: "cd_cn8a_1", Rating: "good", ReviewedOn: today, BaseStateVersion: 1},
		},
	})
	if day2Rec.Code != 200 {
		t.Fatalf("day2 failed: %d %s", day2Rec.Code, day2Rec.Body.String())
	}
	_ = json.Unmarshal(day2Rec.Body.Bytes(), &revOut)
	if revOut.Results[0].Outcome != "applied" || revOut.Results[0].CardState.Box != 2 || revOut.Results[0].CardState.StateVersion != 2 {
		t.Fatalf("expected box 2 stateVersion 2, got %+v", revOut.Results[0])
	}

	// 5. Incremental state sync & settings
	stateRec := doJSON(t, h, "GET", "/api/v1/learning/state?since_seq=0", studentToken, nil)
	if stateRec.Code != 200 {
		t.Fatalf("state failed: %d %s", stateRec.Code, stateRec.Body.String())
	}
	var stOut struct {
		States    []LearningCardState `json:"states"`
		LatestSeq int64               `json:"latestSeq"`
	}
	_ = json.Unmarshal(stateRec.Body.Bytes(), &stOut)
	if len(stOut.States) != 1 || stOut.States[0].Box != 2 || stOut.LatestSeq < 2 {
		t.Fatalf("unexpected state sync output: %+v", stOut)
	}

	// 6. Backup preserves users.role and learning tables
	backupPath := filepath.Join(t.TempDir(), "backup.db")
	if err := Backup(context.Background(), db, backupPath); err != nil {
		t.Fatalf("Backup failed: %v", err)
	}
	bdb, err := Open(backupPath)
	if err != nil {
		t.Fatalf("Open backup failed: %v", err)
	}
	defer bdb.Close()
	var role string
	if err := bdb.QueryRow(`SELECT role FROM users WHERE id=?`, parentUser.ID).Scan(&role); err != nil || role != "parent" {
		t.Fatalf("backup lost user role: role=%s err=%v", role, err)
	}
	var eventCount int
	if err := bdb.QueryRow(`SELECT COUNT(*) FROM learning_review_events`).Scan(&eventCount); err != nil || eventCount < 4 {
		t.Fatalf("backup lost learning_review_events: count=%d err=%v", eventCount, err)
	}
}

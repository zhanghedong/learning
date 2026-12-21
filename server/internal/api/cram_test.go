package api

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
)

func TestCramSessionLifecycleAndFeedSRS(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "review.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := CreateUser(context.Background(), db, "cram_student@example.com", "secret123", false); err != nil {
		t.Fatal(err)
	}
	srv, err := New(db, Config{CodeSecret: "0123456789abcdef0123456789abcdef"})
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	token, _ := loginTestUser(t, h, "cram_student@example.com", "secret123")

	// 1. Initially empty cram state
	w := doJSON(t, h, "GET", "/api/v1/learning/cram/state", token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET cram/state status=%d body=%s", w.Code, w.Body.String())
	}
	var stateResp struct {
		Sessions    []cramSessionDTO     `json:"sessions"`
		CardHistory []cramCardHistoryDTO `json:"cardHistory"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &stateResp); err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if len(stateResp.Sessions) != 0 || len(stateResp.CardHistory) != 0 {
		t.Fatalf("expected empty initial cram state, got %+v", stateResp)
	}

	// 2. Upsert active cram session
	sess := cramSessionDTO{
		ID:             "cram_midterm_1",
		Title:          "期中 · Unit 1–3",
		Status:         "active",
		FilterMode:     "all",
		Shuffle:        false,
		NodeIDs:        []string{"nd_1", "nd_2"},
		TotalCards:     3,
		Round:          1,
		RoundQueue:     []string{"c2", "c3"},
		RetryQueue:     []string{"c1"},
		MasteredIDs:    []string{},
		MissCounts:     map[string]int{"c1": 1},
		FirstPassCount: 0,
		DurationMs:     12000,
		CreatedAt:      "2026-12-21T09:00:00Z",
		UpdatedAt:      "2026-12-21T09:05:00Z",
	}
	w = doJSON(t, h, "PUT", "/api/v1/learning/cram/sessions/cram_midterm_1", token, sess)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT cram session status=%d body=%s", w.Code, w.Body.String())
	}

	// 3. Stale update should not overwrite newer server state
	stale := sess
	stale.Round = 1
	stale.UpdatedAt = "2026-12-21T09:01:00Z"
	stale.Title = "旧标题"
	w = doJSON(t, h, "PUT", "/api/v1/learning/cram/sessions/cram_midterm_1", token, stale)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT stale status=%d", w.Code)
	}

	// 4. Upsert card miss history and verify MAX merge
	w = doJSON(t, h, "POST", "/api/v1/learning/cram/history/upsert", token, map[string]any{
		"items": []cramCardHistoryDTO{
			{CardID: "c1", TotalSessions: 1, TotalMissCount: 2, LastMissedAt: "2026-12-21T09:05:00Z", UpdatedAt: "2026-12-21T09:05:00Z"},
		},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("POST history upsert status=%d body=%s", w.Code, w.Body.String())
	}
	w = doJSON(t, h, "POST", "/api/v1/learning/cram/history/upsert", token, map[string]any{
		"items": []cramCardHistoryDTO{
			{CardID: "c1", TotalSessions: 2, TotalMissCount: 1, LastMissedAt: "2026-12-21T09:06:00Z", UpdatedAt: "2026-12-21T09:06:00Z"},
		},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("POST history upsert 2 status=%d", w.Code)
	}

	// 5. Read back state and verify title preserved & history merged with MAX
	w = doJSON(t, h, "GET", "/api/v1/learning/cram/state", token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET cram/state 2 status=%d", w.Code)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &stateResp); err != nil {
		t.Fatalf("decode state 2: %v", err)
	}
	if len(stateResp.Sessions) != 1 || stateResp.Sessions[0].Title != "期中 · Unit 1–3" {
		t.Fatalf("unexpected sessions: %+v", stateResp.Sessions)
	}
	if len(stateResp.CardHistory) != 1 || stateResp.CardHistory[0].TotalMissCount != 2 || stateResp.CardHistory[0].TotalSessions != 2 {
		t.Fatalf("expected MAX merged card history, got %+v", stateResp.CardHistory)
	}

	// 6. Opt-in feed to tomorrow's SRS
	w = doJSON(t, h, "POST", "/api/v1/learning/cram/feed-srs", token, map[string]any{
		"cardIds": []string{"c1"},
		"dueOn":   "2026-12-22",
	})
	if w.Code != http.StatusOK {
		t.Fatalf("POST feed-srs status=%d body=%s", w.Code, w.Body.String())
	}

	// Verify learning/state shows c1 due on 2026-12-22 with box 1
	w = doJSON(t, h, "GET", "/api/v1/learning/state?since_seq=0", token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET learning/state status=%d", w.Code)
	}
	var ls struct {
		States []struct {
			CardID string `json:"cardId"`
			Box    int    `json:"box"`
			DueOn  string `json:"dueOn"`
		} `json:"states"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &ls); err != nil {
		t.Fatalf("decode learning/state: %v", err)
	}
	if len(ls.States) != 1 || ls.States[0].CardID != "c1" || ls.States[0].Box != 1 || ls.States[0].DueOn != "2026-12-22" {
		t.Fatalf("unexpected SRS state after feed-srs: %+v", ls.States)
	}

	// 7. Archive session via DELETE
	w = doJSON(t, h, "DELETE", "/api/v1/learning/cram/sessions/cram_midterm_1", token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("DELETE cram session status=%d", w.Code)
	}
	w = doJSON(t, h, "GET", "/api/v1/learning/cram/state", token, nil)
	_ = json.Unmarshal(w.Body.Bytes(), &stateResp)
	if len(stateResp.Sessions) != 0 {
		t.Fatalf("expected archived session to be excluded, got %+v", stateResp.Sessions)
	}
}

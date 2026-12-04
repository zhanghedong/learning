package api

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func TestPhase2BatchImportFeedbackAndRewards(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "phase2.db")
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
	parentToken, _ := loginTestUser(t, h, "parent@example.com", "secret123")
	studentToken, studentUser := loginTestUser(t, h, "student@example.com", "secret123")

	// Seed demo textbooks
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/seed-demo", parentToken, nil); rec.Code != 200 {
		t.Fatalf("seed failed: %d", rec.Code)
	}

	// 1. Batch import dryRun preview & commit, preserving stable cardId on typo fix
	importReq := map[string]any{
		"dryRun": true,
		"items": []map[string]any{
			{
				"itemId": "it_cn8a_1", "nodeId": "nd_cn8a_l1", "templateType": "word", "businessKey": "锐不可当",
				"prompt": map[string]string{"pinyin": "ruì bù kě dāng", "meta": "人教八上 · 第1课 · 修订"},
				"answer": map[string]string{"hanzi": "锐不可当", "meaning": "修订后的释义"},
			},
			{
				"nodeId": "nd_cn8a_l1", "templateType": "word", "businessKey": "督战",
				"prompt": map[string]string{"pinyin": "dū zhàn"},
				"answer": map[string]string{"hanzi": "督战", "meaning": "监督作战"},
			},
		},
	}
	dryRec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/import", parentToken, importReq)
	if dryRec.Code != 200 {
		t.Fatalf("dryRun import failed: %d %s", dryRec.Code, dryRec.Body.String())
	}
	var impOut struct {
		Creates int `json:"creates"`
		Updates int `json:"updates"`
		Preview []struct {
			Action string `json:"action"`
			CardID string `json:"cardId"`
		} `json:"preview"`
	}
	_ = json.Unmarshal(dryRec.Body.Bytes(), &impOut)
	if impOut.Updates != 1 || impOut.Creates != 1 || impOut.Preview[0].CardID != "cd_cn8a_1" {
		t.Fatalf("unexpected dryRun import preview: %+v", impOut)
	}

	importReq["dryRun"] = false
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/import", parentToken, importReq); rec.Code != 200 {
		t.Fatalf("commit import failed: %d %s", rec.Code, rec.Body.String())
	}

	// 2. Personal cards + Feedback
	if rec := doJSON(t, h, "POST", "/api/v1/learning/personal-cards", studentToken, map[string]any{
		"id": "pc_1", "front": "屏息敛声", "back": "抑制语声和呼吸", "note": "易错读音 bǐng",
	}); rec.Code != 200 {
		t.Fatalf("personal card failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, "POST", "/api/v1/learning/feedback", studentToken, map[string]any{
		"id": "fb_1", "cardId": "cd_cn8a_1", "textbookId": "tb_pep_cn_8a", "category": "拼音有误", "note": "核对声调",
	}); rec.Code != 200 {
		t.Fatalf("feedback failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/feedback/fb_1/resolve", studentToken, map[string]string{"status": "resolved"}); rec.Code != 403 {
		t.Fatalf("expected 403 for student resolving feedback, got %d", rec.Code)
	}
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/feedback/fb_1/resolve", parentToken, map[string]string{"status": "resolved"}); rec.Code != 200 {
		t.Fatalf("parent resolve feedback failed: %d %s", rec.Code, rec.Body.String())
	}

	// 3. Honest points (+1 even on 'forgot'), idempotent retry (no double points), redemption & refund
	loc, _ := time.LoadLocation("Asia/Shanghai")
	today := time.Now().In(loc).Format("2006-01-02")

	revRec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-p2-1", CardID: "cd_cn8a_1", Rating: "forgot", ReviewedOn: today, BaseStateVersion: 0},
			{EventID: "ev-p2-2", CardID: "cd_cn8a_2", Rating: "good", ReviewedOn: today, BaseStateVersion: 0},
		},
	})
	if revRec.Code != 200 {
		t.Fatalf("reviews failed: %d %s", revRec.Code, revRec.Body.String())
	}
	var revOut struct {
		PointsEarned int `json:"pointsEarned"`
	}
	_ = json.Unmarshal(revRec.Body.Bytes(), &revOut)
	if revOut.PointsEarned != 2 {
		t.Fatalf("expected +2 honest points (forgot + good), got %d", revOut.PointsEarned)
	}

	// Retry same events -> 0 extra points!
	retryRec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-p2-1", CardID: "cd_cn8a_1", Rating: "forgot", ReviewedOn: today, BaseStateVersion: 0},
		},
	})
	_ = json.Unmarshal(retryRec.Body.Bytes(), &revOut)
	if revOut.PointsEarned != 0 {
		t.Fatalf("expected 0 extra points on duplicate retry, got %d", revOut.PointsEarned)
	}

	// Parent grants +50 manual bonus -> balance = 52
	if rec := doJSON(t, h, "POST", "/api/v1/admin/rewards/adjust", parentToken, map[string]any{
		"userId": studentUser.ID, "delta": 50, "reason": "英语听写满分",
	}); rec.Code != 200 {
		t.Fatalf("adjust points failed: %d %s", rec.Code, rec.Body.String())
	}

	// Student redeems rw_film (40 pts) -> balance = 12
	rdRec := doJSON(t, h, "POST", "/api/v1/rewards/redemptions", studentToken, map[string]string{"rewardId": "rw_film"})
	if rdRec.Code != 200 {
		t.Fatalf("redemption failed: %d %s", rdRec.Code, rdRec.Body.String())
	}
	var rdOut struct {
		ID         string `json:"id"`
		NewBalance int    `json:"newBalance"`
	}
	_ = json.Unmarshal(rdRec.Body.Bytes(), &rdOut)
	if rdOut.NewBalance != 12 {
		t.Fatalf("expected balance 12 after redemption, got %d", rdOut.NewBalance)
	}

	// Parent rejects redemption -> refunds +40 -> balance back to 52!
	if rec := doJSON(t, h, "POST", "/api/v1/admin/rewards/redemptions/"+rdOut.ID+"/decide", parentToken, map[string]string{"status": "rejected"}); rec.Code != 200 {
		t.Fatalf("reject redemption failed: %d %s", rec.Code, rec.Body.String())
	}
	sumRec := doJSON(t, h, "GET", "/api/v1/rewards/summary", studentToken, nil)
	var sumOut struct {
		Balance int `json:"balance"`
	}
	_ = json.Unmarshal(sumRec.Body.Bytes(), &sumOut)
	if sumOut.Balance != 52 {
		t.Fatalf("expected refunded balance 52, got %d", sumOut.Balance)
	}
}

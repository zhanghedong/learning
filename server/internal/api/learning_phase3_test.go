package api

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPhase3WeeklyReportAndLegacyMigration(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "phase3.db")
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
	studentToken, _ := loginTestUser(t, h, "student@example.com", "secret123")

	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/seed-demo", parentToken, nil); rec.Code != 200 {
		t.Fatalf("seed failed: %d", rec.Code)
	}

	// 1. Legacy migration: dryRun + commit + idempotent skip
	migBody := map[string]any{
		"dryRun": false,
		"marks": []map[string]string{
			{"cardId": "cd_cn8a_1", "mark": "got"},
			{"cardId": "cd_cn8a_2", "mark": "review"},
		},
	}
	migRec := doJSON(t, h, "POST", "/api/v1/learning/migrate-legacy", studentToken, migBody)
	if migRec.Code != 200 {
		t.Fatalf("migrate failed: %d %s", migRec.Code, migRec.Body.String())
	}
	var migOut struct {
		Migrated int `json:"migrated"`
		Skipped  int `json:"skipped"`
	}
	_ = json.Unmarshal(migRec.Body.Bytes(), &migOut)
	if migOut.Migrated != 2 || migOut.Skipped != 0 {
		t.Fatalf("unexpected migrate out: %+v", migOut)
	}
	// Running again must skip both without overwriting
	migRec2 := doJSON(t, h, "POST", "/api/v1/learning/migrate-legacy", studentToken, migBody)
	_ = json.Unmarshal(migRec2.Body.Bytes(), &migOut)
	if migOut.Migrated != 0 || migOut.Skipped != 2 {
		t.Fatalf("expected idempotent skip=2, got %+v", migOut)
	}

	// 2. Submit a 'forgot' review today on cd_en8a_1 and verify weekly report
	loc, _ := time.LoadLocation("Asia/Shanghai")
	today := time.Now().In(loc).Format("2006-01-02")
	if rec := doJSON(t, h, "POST", "/api/v1/learning/reviews", studentToken, map[string]any{
		"events": []reviewEventInput{
			{EventID: "ev-p3-1", CardID: "cd_en8a_1", Rating: "forgot", ReviewedOn: today, BaseStateVersion: 0},
			{EventID: "ev-p3-2", CardID: "cd_en8a_2", Rating: "good", ReviewedOn: today, BaseStateVersion: 0},
		},
	}); rec.Code != 200 {
		t.Fatalf("review failed: %d %s", rec.Code, rec.Body.String())
	}

	// Student forbidden on weekly report
	if rec := doJSON(t, h, "GET", "/api/v1/admin/reports/weekly", studentToken, nil); rec.Code != 403 {
		t.Fatalf("expected 403 for student on weekly report, got %d", rec.Code)
	}

	repRec := doJSON(t, h, "GET", "/api/v1/admin/reports/weekly", parentToken, nil)
	if repRec.Code != 200 {
		t.Fatalf("weekly report failed: %d %s", repRec.Code, repRec.Body.String())
	}
	var rep struct {
		DaysReviewed    int            `json:"daysReviewed"`
		TotalReviews    int            `json:"totalReviews"`
		PointsBalance   int            `json:"pointsBalance"`
		Daily           []WeeklyDayStat `json:"daily"`
		BoxDistribution map[string]int `json:"boxDistribution"`
		WeakCards       []WeakCardStat `json:"weakCards"`
	}
	_ = json.Unmarshal(repRec.Body.Bytes(), &rep)
	if rep.DaysReviewed != 1 || rep.TotalReviews != 2 || len(rep.Daily) != 7 || rep.PointsBalance != 2 {
		t.Fatalf("unexpected weekly report summary: %+v", rep)
	}
	if len(rep.WeakCards) != 1 || rep.WeakCards[0].CardID != "cd_en8a_1" || rep.WeakCards[0].ForgotCount != 1 {
		t.Fatalf("unexpected weakCards: %+v", rep.WeakCards)
	}
	if rep.BoxDistribution["2"] != 1 || rep.BoxDistribution["1"] != 3 {
		t.Fatalf("unexpected boxDistribution: %+v", rep.BoxDistribution)
	}

	// 3. Admin user creation with 11-digit Chinese mobile phone + role toggle + self-demotion guard
	if rec := doJSON(t, h, "POST", "/api/v1/admin/users", studentToken, map[string]any{
		"identifier": "13900139000", "password": "password123", "role": "student",
	}); rec.Code != 403 {
		t.Fatalf("expected 403 for student creating user, got %d", rec.Code)
	}
	createRec := doJSON(t, h, "POST", "/api/v1/admin/users", parentToken, map[string]any{
		"identifier": "13900139000", "password": "password123", "role": "student", "mustChangePassword": false,
	})
	if createRec.Code != 201 {
		t.Fatalf("admin create phone user failed: %d %s", createRec.Code, createRec.Body.String())
	}
	// New phone user can login directly with 11-digit phone number
	_, phoneUser := loginTestUser(t, h, "13900139000", "password123")
	if phoneUser.Phone != "+8613900139000" || phoneUser.Role != "student" {
		t.Fatalf("unexpected phone user: %+v", phoneUser)
	}
	// Parent can promote phone user to parent
	if rec := doJSON(t, h, "POST", "/api/v1/admin/users/"+phoneUser.ID+"/role", parentToken, map[string]string{"role": "parent"}); rec.Code != 200 {
		t.Fatalf("update role failed: %d %s", rec.Code, rec.Body.String())
	}
	// Parent cannot demote themselves
	listRec := doJSON(t, h, "GET", "/api/v1/admin/users", parentToken, nil)
	if listRec.Code != 200 {
		t.Fatalf("list users failed: %d", listRec.Code)
	}
	var listOut struct {
		Users []AdminUserItem `json:"users"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listOut)
	if len(listOut.Users) != 3 {
		t.Fatalf("expected 3 users, got %d", len(listOut.Users))
	}

	// 4. Admin reset password to last 6 digits of phone (and protect admin@studynote.me)
	resetRec := doJSON(t, h, "POST", "/api/v1/admin/users/"+phoneUser.ID+"/reset-password", parentToken, nil)
	if resetRec.Code != 200 {
		t.Fatalf("reset password failed: %d %s", resetRec.Code, resetRec.Body.String())
	}
	// Phone user can now login with last 6 digits "139000"
	_, relogged := loginTestUser(t, h, "13900139000", "139000")
	if relogged.ID != phoneUser.ID {
		t.Fatalf("unexpected relogged user: %+v", relogged)
	}
	// Cannot reset admin@studynote.me
	if err := CreateUserWithRole(t.Context(), srv.db, "admin@studynote.me", "AdminPass123!", false, "parent"); err != nil {
		t.Fatalf("create admin@studynote.me failed: %v", err)
	}
	_, adminUser := loginTestUser(t, h, "admin@studynote.me", "AdminPass123!")
	if rec := doJSON(t, h, "POST", "/api/v1/admin/users/"+adminUser.ID+"/reset-password", parentToken, nil); rec.Code != 403 {
		t.Fatalf("expected 403 resetting admin@studynote.me, got %d %s", rec.Code, rec.Body.String())
	}

	// 5. Admin textbook unpublish (archived) and re-publish (published) toggle
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/status", parentToken, map[string]string{"status": "archived"}); rec.Code != 200 {
		t.Fatalf("archive textbook failed: %d %s", rec.Code, rec.Body.String())
	}
	cat1 := doJSON(t, h, "GET", "/api/v1/learning/catalog", studentToken, nil)
	if strings.Contains(cat1.Body.String(), `"tb_pep_cn_8a"`) {
		t.Fatalf("archived textbook should be hidden from student catalog: %s", cat1.Body.String())
	}
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/status", parentToken, map[string]string{"status": "published"}); rec.Code != 200 {
		t.Fatalf("re-publish textbook failed: %d %s", rec.Code, rec.Body.String())
	}
	cat2 := doJSON(t, h, "GET", "/api/v1/learning/catalog", studentToken, nil)
	if !strings.Contains(cat2.Body.String(), `"tb_pep_cn_8a"`) {
		t.Fatalf("re-published textbook should appear in student catalog: %s", cat2.Body.String())
	}

	// 6. Admin card archive / unarchive toggle
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/cards/cd_cn8a_1/status", studentToken, map[string]bool{"archived": true}); rec.Code != 403 {
		t.Fatalf("expected 403 for student toggling card status, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/cards/cd_cn8a_1/status", parentToken, map[string]any{}); rec.Code != 400 {
		t.Fatalf("expected 400 for missing archived field, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/cards/nonexistent/status", parentToken, map[string]bool{"archived": true}); rec.Code != 404 {
		t.Fatalf("expected 404 for unknown card, got %d %s", rec.Code, rec.Body.String())
	}

	archRec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/cards/cd_cn8a_1/status", parentToken, map[string]bool{"archived": true})
	if archRec.Code != 200 {
		t.Fatalf("archive card failed: %d %s", archRec.Code, archRec.Body.String())
	}
	var archOut struct {
		ID              string `json:"id"`
		Archived        bool   `json:"archived"`
		ActiveCardCount int    `json:"activeCardCount"`
	}
	if err := json.Unmarshal(archRec.Body.Bytes(), &archOut); err != nil {
		t.Fatalf("decode archive card response: %v", err)
	}
	if archOut.ID != "cd_cn8a_1" || !archOut.Archived || archOut.ActiveCardCount != 2 {
		t.Fatalf("unexpected archive card response: %+v", archOut)
	}

	pubAfterArch := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/publish", parentToken, nil)
	if pubAfterArch.Code != 200 {
		t.Fatalf("publish after card archive failed: %d %s", pubAfterArch.Code, pubAfterArch.Body.String())
	}
	contentAfterArch := doJSON(t, h, "GET", "/api/v1/learning/content?textbookId=tb_pep_cn_8a", studentToken, nil)
	if contentAfterArch.Code != 200 {
		t.Fatalf("get content after archive failed: %d %s", contentAfterArch.Code, contentAfterArch.Body.String())
	}
	if strings.Contains(contentAfterArch.Body.String(), `"cd_cn8a_1"`) {
		t.Fatalf("archived card should not appear in published snapshot: %s", contentAfterArch.Body.String())
	}

	unarchRec := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/cards/cd_cn8a_1/status", parentToken, map[string]bool{"archived": false})
	if unarchRec.Code != 200 {
		t.Fatalf("unarchive card failed: %d %s", unarchRec.Code, unarchRec.Body.String())
	}
	if err := json.Unmarshal(unarchRec.Body.Bytes(), &archOut); err != nil {
		t.Fatalf("decode unarchive card response: %v", err)
	}
	if archOut.Archived || archOut.ActiveCardCount != 3 {
		t.Fatalf("unexpected unarchive card response: %+v", archOut)
	}

	pubAfterUnarch := doJSON(t, h, "POST", "/api/v1/admin/content/textbooks/tb_pep_cn_8a/publish", parentToken, nil)
	if pubAfterUnarch.Code != 200 {
		t.Fatalf("publish after card unarchive failed: %d %s", pubAfterUnarch.Code, pubAfterUnarch.Body.String())
	}
	contentAfterUnarch := doJSON(t, h, "GET", "/api/v1/learning/content?textbookId=tb_pep_cn_8a", studentToken, nil)
	if !strings.Contains(contentAfterUnarch.Body.String(), `"cd_cn8a_1"`) {
		t.Fatalf("re-published card should appear in published snapshot: %s", contentAfterUnarch.Body.String())
	}
}

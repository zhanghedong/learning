package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func TestOSSResignTutorMessagesAndHistory(t *testing.T) {
	_, f, studentToken, _ := setupAITestServer(t)
	var studentID string
	if err := f.db.QueryRow(`SELECT id FROM users WHERE role='student' LIMIT 1`).Scan(&studentID); err != nil {
		t.Fatal(err)
	}

	ossCfg := &OSSConfig{
		Endpoint:        "oss-cn-hangzhou.aliyuncs.com",
		Bucket:          "review-private",
		AccessKeyID:     "test-ak",
		AccessKeySecret: "test-sk",
	}
	f.s.config.OSS = ossCfg

	pastExpiry := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	ownImgKey := "tutor/" + studentID + "/20260101/ABCDEFGH23456789.jpg"
	otherImgKey := "tutor/other-user/20260101/ABCDEFGH23456789.jpg"
	attKey := "tutor/out/20260101/task_123/fig 1.png"

	expiredOwnImg := ossCfg.signOSSURL(http.MethodGet, ownImgKey, "", pastExpiry)
	expiredOtherImg := ossCfg.signOSSURL(http.MethodGet, otherImgKey, "", pastExpiry)
	externalImg := "https://cdn.example.com/public.png"
	expiredAtt := ossCfg.signOSSURL(http.MethodGet, attKey, "", pastExpiry)

	imgsJSON, _ := json.Marshal([]string{expiredOwnImg, expiredOtherImg, externalImg})
	attsJSON, _ := json.Marshal([]aiAttachment{{Kind: "image", URL: expiredAtt}})

	now := time.Now().Unix()
	if _, err := f.db.Exec(
		`INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES ('sess_oss', ?, 'OSS 测试', 'explain', ?, ?)`,
		studentID, now-100, now-100,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, attachments_json, mode, status, created_at) VALUES
		 ('m_user', 'sess_oss', ?, 'user', '看图', ?, '[]', 'explain', 'completed', ?),
		 ('m_ai', 'sess_oss', ?, 'assistant', '配图如下', '[]', ?, 'explain', 'completed', ?)`,
		studentID, string(imgsJSON), now-100,
		studentID, string(attsJSON), now-99,
	); err != nil {
		t.Fatal(err)
	}

	res := f.request("GET", "/api/v1/ai/sessions/sess_oss/messages", studentToken, nil, 200)
	msgs := res["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("expected 2 messages, got %d", len(msgs))
	}

	userMsg := msgs[0].(map[string]any)
	gotImgs := userMsg["images"].([]any)
	if len(gotImgs) != 3 {
		t.Fatalf("expected 3 images, got %d", len(gotImgs))
	}

	// 1. Owned tutor image must be freshly resigned with future expiry.
	freshOwn := gotImgs[0].(string)
	if freshOwn == expiredOwnImg {
		t.Fatalf("expected owned image URL to be resigned, still got expired URL")
	}
	assertSignedOSSExpiry(t, freshOwn, time.Now().UTC().Add(47*time.Hour))

	// 2. Another user's object key must NOT be resigned.
	if gotImgs[1].(string) != expiredOtherImg {
		t.Fatalf("expected other user's image URL not to be resigned")
	}

	// 3. External URL must be preserved verbatim.
	if gotImgs[2].(string) != externalImg {
		t.Fatalf("expected external image URL preserved, got %q", gotImgs[2].(string))
	}

	// 4. Generated attachment under tutor/out/ must be freshly resigned (preserving space escaping).
	aiMsg := msgs[1].(map[string]any)
	gotAtts := aiMsg["attachments"].([]any)
	if len(gotAtts) != 1 {
		t.Fatalf("expected 1 attachment, got %d", len(gotAtts))
	}
	freshAtt := gotAtts[0].(map[string]any)["url"].(string)
	if freshAtt == expiredAtt {
		t.Fatalf("expected attachment URL to be resigned, still got expired URL")
	}
	assertSignedOSSExpiry(t, freshAtt, time.Now().UTC().Add(47*time.Hour))

	// 5. loadRecentHistory should also resign owned images for multi-turn context.
	hist, err := f.s.loadRecentHistory(context.Background(), "sess_oss", studentID, 6)
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 2 || len(hist[0].Images) != 3 {
		t.Fatalf("unexpected history: %+v", hist)
	}
	if hist[0].Images[0] != freshOwn {
		t.Fatalf("expected loadRecentHistory to produce same bucketed resigned URL, got %q vs %q", hist[0].Images[0], freshOwn)
	}
	if hist[0].Images[1] != expiredOtherImg {
		t.Fatalf("expected loadRecentHistory not to resign other user's image")
	}
}

func TestOSSReadSignURLStableWithinSameUTCDay(t *testing.T) {
	ossCfg := &OSSConfig{
		Endpoint:        "oss-cn-hangzhou.aliyuncs.com",
		Bucket:          "review-private",
		AccessKeyID:     "test-ak",
		AccessKeySecret: "test-sk",
	}
	raw := "https://review-private.oss-cn-hangzhou.aliyuncs.com/tutor/u1/20260101/ABCDEFGH23456789.jpg?Expires=1&Signature=old"
	t1 := time.Date(2026, 12, 18, 2, 10, 0, 0, time.UTC)
	t2 := time.Date(2026, 12, 18, 23, 50, 0, 0, time.UTC)
	t3 := time.Date(2026, 12, 19, 0, 5, 0, 0, time.UTC)

	allow := func(key string) bool { return isOwnedTutorImageKey("u1", key) }
	u1 := ossCfg.resignReadURL(raw, allow, t1)
	u2 := ossCfg.resignReadURL(raw, allow, t2)
	u3 := ossCfg.resignReadURL(raw, allow, t3)

	if u1 != u2 {
		t.Fatalf("expected identical signed URL within same UTC day:\n%s\n%s", u1, u2)
	}
	if u2 == u3 {
		t.Fatalf("expected new signed URL on next UTC day, got identical %s", u3)
	}

	// When PublicBaseURL is set, resignReadURL must leave URLs untouched.
	ossCfg.PublicBaseURL = "https://img.example.com"
	if got := ossCfg.resignReadURL(raw, allow, t1); got != raw {
		t.Fatalf("expected PublicBaseURL mode to leave URL unchanged, got %q", got)
	}
}

func assertSignedOSSExpiry(t *testing.T, rawURL string, minExpiry time.Time) {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatalf("parse url %q: %v", rawURL, err)
	}
	q := u.Query()
	if q.Get("OSSAccessKeyId") == "" || q.Get("Signature") == "" {
		t.Fatalf("missing OSS signature params in %q", rawURL)
	}
	expSec, err := strconv.ParseInt(q.Get("Expires"), 10, 64)
	if err != nil {
		t.Fatalf("invalid Expires in %q: %v", rawURL, err)
	}
	exp := time.Unix(expSec, 0).UTC()
	if exp.Before(minExpiry) {
		t.Fatalf("expected expiry >= %s, got %s", minExpiry, exp)
	}
}

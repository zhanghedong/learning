package privatechat_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"review/server/internal/api"
)

type testEnv struct {
	t       *testing.T
	handler http.Handler
	dbPath  string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "test.db")
	db, err := api.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	ctx := context.Background()
	if err := api.CreateUserWithRole(ctx, db, "13800000001", "pass1234", false, "parent"); err != nil {
		t.Fatalf("create op: %v", err)
	}
	if err := api.CreateUserWithRole(ctx, db, "13800000002", "pass1234", false, "student"); err != nil {
		t.Fatalf("create userB: %v", err)
	}
	if err := api.CreateUserWithRole(ctx, db, "13800000003", "pass1234", false, "parent"); err != nil {
		t.Fatalf("create non-op parent: %v", err)
	}
	if err := api.SetPrivateChatOperator(ctx, db, "13800000001", true); err != nil {
		t.Fatalf("set operator: %v", err)
	}

	svc, err := api.New(db, api.Config{CodeSecret: "0123456789abcdef0123456789abcdef"})
	if err != nil {
		t.Fatalf("new api: %v", err)
	}
	return &testEnv{t: t, handler: svc.Handler(), dbPath: dbPath}
}

func (e *testEnv) do(method, path, token, grant string, body any, extraHeaders ...[2]string) (*http.Response, map[string]any) {
	e.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			e.t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, "https://example.test"+path, &buf)
	req.RemoteAddr = "127.0.0.1:12345"
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if grant != "" {
		req.Header.Set("X-Room-Grant", grant)
	}
	for _, h := range extraHeaders {
		req.Header.Set(h[0], h[1])
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp, out
}

func (e *testEnv) login(id, pass string) (string, string) {
	resp, out := e.do("POST", "/api/v1/auth/login", "", "", map[string]string{"identifier": id, "password": pass})
	if resp.StatusCode != 200 {
		e.t.Fatalf("login %s failed: %d %v", id, resp.StatusCode, out)
	}
	user := out["user"].(map[string]any)
	return out["token"].(string), user["id"].(string)
}

func TestPrivateChatEndToEndPhase1(t *testing.T) {
	env := newTestEnv(t)
	tokA, idA := env.login("13800000001", "pass1234")
	tokB, idB := env.login("13800000002", "pass1234")
	tokOtherParent, _ := env.login("13800000003", "pass1234")

	// 1. Non-operator parent cannot access admin private-chat endpoints.
	resp, _ := env.do("GET", "/api/v1/admin/private-chat/rooms", tokOtherParent, "", nil)
	if resp.StatusCode != 403 {
		t.Fatalf("expected 403 for non-operator parent, got %d", resp.StatusCode)
	}

	// 2. Before room exists, portal returns eligible: false.
	resp, out := env.do("GET", "/api/v1/private-chat/portal", tokA, "", nil)
	if resp.StatusCode != 200 || out["eligible"] != false {
		t.Fatalf("expected eligible=false, got %d %v", resp.StatusCode, out)
	}

	// 3. Operator creates room & portal theme.
	resp, roomOut := env.do("POST", "/api/v1/admin/private-chat/rooms", tokA, "", map[string]any{
		"name":      "双人测试房",
		"userAId":   idA,
		"userBId":   idB,
		"entryCode": "star-2026",
	})
	if resp.StatusCode != 201 {
		t.Fatalf("create room failed: %d %v", resp.StatusCode, roomOut)
	}
	roomID := roomOut["id"].(string)

	resp, _ = env.do("POST", "/api/v1/admin/private-chat/portals", tokA, "", map[string]any{
		"themeKey": "default",
		"title":    "秘密星空",
		"subtitle": "输入暗号进入",
		"isActive": true,
		"priority": 10,
	})
	if resp.StatusCode != 201 {
		t.Fatalf("create portal failed: %d", resp.StatusCode)
	}

	// 4. Now portal returns eligible: true with theme.
	resp, out = env.do("GET", "/api/v1/private-chat/portal", tokA, "", nil)
	if resp.StatusCode != 200 || out["eligible"] != true || out["title"] != "秘密星空" {
		t.Fatalf("unexpected portal: %d %v", resp.StatusCode, out)
	}

	// 5. Wrong entry code returns 403 entry_denied (not 401).
	resp, out = env.do("POST", "/api/v1/private-chat/enter", tokA, "", map[string]any{"code": "wrong", "deviceLabel": "A-Phone"})
	if resp.StatusCode != 403 {
		t.Fatalf("expected 403 on wrong code, got %d %v", resp.StatusCode, out)
	}

	// 6. Both A and B enter room.
	resp, enterA := env.do("POST", "/api/v1/private-chat/enter", tokA, "", map[string]any{"code": "star-2026", "deviceLabel": "A-Phone"})
	if resp.StatusCode != 200 {
		t.Fatalf("A enter failed: %d %v", resp.StatusCode, enterA)
	}
	grantA := enterA["roomGrant"].(string)

	resp, enterB := env.do("POST", "/api/v1/private-chat/enter", tokB, "", map[string]any{"code": "star-2026", "deviceLabel": "B-Phone"})
	if resp.StatusCode != 200 {
		t.Fatalf("B enter failed: %d %v", resp.StatusCode, enterB)
	}
	grantB := enterB["roomGrant"].(string)

	// 7. Reauth + Create keys for A and B.
	makeVault := func(kv, vr int, pk string) map[string]any {
		return map[string]any{
			"keyVersion":          kv,
			"vaultRevision":       vr,
			"publicKey":           pk,
			"kdfSalt":             "AAAAAAAAAAAAAAAAAAAAAA",
			"kdfParams":           map[string]any{"alg": "pbkdf2-sha256", "iter": 600000},
			"vaultNonce":          "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
			"encryptedPrivateKey": "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
		}
	}

	resp, reauthA := env.do("POST", "/api/v1/private-chat/reauth", tokA, grantA, map[string]any{
		"action": "create", "targetId": idA, "accountPassword": "pass1234",
	})
	if resp.StatusCode != 200 {
		t.Fatalf("reauth A failed: %d %v", resp.StatusCode, reauthA)
	}
	resp, out = env.do("POST", "/api/v1/private-chat/keys", tokA, grantA, map[string]any{
		"proof": reauthA["proof"], "expectedKeyVersion": 0, "expectedVaultRevision": 0,
		"myVault": makeVault(1, 1, "pkA_v1"),
	})
	if resp.StatusCode != 200 {
		t.Fatalf("create keys A failed: %d %v", resp.StatusCode, out)
	}

	resp, reauthB := env.do("POST", "/api/v1/private-chat/reauth", tokB, grantB, map[string]any{
		"action": "create", "targetId": idB, "accountPassword": "pass1234",
	})
	if resp.StatusCode != 200 {
		t.Fatalf("reauth B failed: %d %v", resp.StatusCode, reauthB)
	}
	resp, out = env.do("POST", "/api/v1/private-chat/keys", tokB, grantB, map[string]any{
		"proof": reauthB["proof"], "expectedKeyVersion": 0, "expectedVaultRevision": 0,
		"myVault": makeVault(1, 1, "pkB_v1"),
	})
	if resp.StatusCode != 200 {
		t.Fatalf("create keys B failed: %d %v", resp.StatusCode, out)
	}

	// 8. A sends encrypted message; verify idempotency and conflict.
	msgPayload := map[string]any{
		"messageId":   "msg-001",
		"keyVersionA": 1,
		"keyVersionB": 1,
		"mediaId":     nil,
		"envelope":    map[string]any{"v": 1, "msgSalt": "salt1", "nonce": "nonce1", "ct": "cipher1"},
	}
	resp, sent1 := env.do("POST", "/api/v1/private-chat/rooms/"+roomID+"/messages", tokA, grantA, msgPayload)
	if resp.StatusCode != 200 {
		t.Fatalf("send msg failed: %d %v", resp.StatusCode, sent1)
	}
	// Exact retry returns same seq.
	resp, sentRetry := env.do("POST", "/api/v1/private-chat/rooms/"+roomID+"/messages", tokA, grantA, msgPayload)
	if resp.StatusCode != 200 || sentRetry["seq"] != sent1["seq"] {
		t.Fatalf("idempotent retry failed: %d %v vs %v", resp.StatusCode, sentRetry, sent1)
	}
	// Conflicting content with same messageId returns 409.
	msgConflict := map[string]any{
		"messageId":   "msg-001",
		"keyVersionA": 1,
		"keyVersionB": 1,
		"mediaId":     nil,
		"envelope":    map[string]any{"v": 1, "msgSalt": "salt1", "nonce": "nonce1", "ct": "tampered"},
	}
	resp, _ = env.do("POST", "/api/v1/private-chat/rooms/"+roomID+"/messages", tokA, grantA, msgConflict)
	if resp.StatusCode != 409 {
		t.Fatalf("expected 409 message_conflict, got %d", resp.StatusCode)
	}

	// 9. B fetches events and sees message + publicKeys.
	resp, evB := env.do("GET", "/api/v1/private-chat/rooms/"+roomID+"/events?afterSeq=0&limit=50", tokB, grantB, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("events B failed: %d %v", resp.StatusCode, evB)
	}
	events := evB["events"].([]any)
	if len(events) < 3 {
		t.Fatalf("expected at least 3 events (2 identity_changed + 1 message), got %d", len(events))
	}

	// 10. A recalls msg-001; B syncing from 0 sees null envelope on old message event + recalled event.
	resp, recOut := env.do("DELETE", "/api/v1/private-chat/rooms/"+roomID+"/messages/msg-001", tokA, grantA, nil)
	if resp.StatusCode != 200 || recOut["recalledAt"] == nil {
		t.Fatalf("recall failed: %d %v", resp.StatusCode, recOut)
	}
	resp, evAfterRecall := env.do("GET", "/api/v1/private-chat/rooms/"+roomID+"/events?afterSeq=0&limit=50", tokB, grantB, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("events after recall failed: %d", resp.StatusCode)
	}
	for _, raw := range evAfterRecall["events"].([]any) {
		ev := raw.(map[string]any)
		if ev["kind"] == "message" {
			msg := ev["message"].(map[string]any)
			if msg["envelope"] != nil || msg["recalledAt"] == nil {
				t.Fatalf("recalled message still leaked envelope: %v", msg)
			}
		}
	}

	// 11. Operator changes entryCode -> existing grants immediately invalidated (403 room_locked).
	resp, _ = env.do("PATCH", "/api/v1/admin/private-chat/rooms/"+roomID, tokA, "", map[string]any{
		"entryCode": "new-secret-2026",
	})
	if resp.StatusCode != 200 {
		t.Fatalf("patch room failed: %d", resp.StatusCode)
	}
	resp, _ = env.do("GET", "/api/v1/private-chat/rooms/"+roomID+"/state", tokA, grantA, nil)
	if resp.StatusCode != 403 {
		t.Fatalf("expected 403 room_locked after entryCode change, got %d", resp.StatusCode)
	}
}

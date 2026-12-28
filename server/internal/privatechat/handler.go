package privatechat

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (s *Service) RegisterRoutes(mux *http.ServeMux) {
	// User routes
	mux.HandleFunc("GET /api/v1/private-chat/portal", s.wrap(s.handlePortal))
	mux.HandleFunc("POST /api/v1/private-chat/enter", s.wrap(s.handleEnter))
	mux.HandleFunc("GET /api/v1/private-chat/rooms/{roomId}/state", s.wrap(s.handleRoomState))
	mux.HandleFunc("DELETE /api/v1/private-chat/rooms/{roomId}/grant", s.wrap(s.handleRevokeGrant))
	mux.HandleFunc("POST /api/v1/private-chat/reauth", s.wrap(s.handleReauth))
	mux.HandleFunc("POST /api/v1/private-chat/keys", s.wrap(s.handleCreateKeys))
	mux.HandleFunc("POST /api/v1/private-chat/keys/init", s.wrap(s.handleInitKeysSilent))
	mux.HandleFunc("PUT /api/v1/private-chat/keys/backup", s.wrap(s.handleRewrapBackup))
	mux.HandleFunc("POST /api/v1/private-chat/keys/reset", s.wrap(s.handleResetKeys))
	mux.HandleFunc("GET /api/v1/private-chat/devices", s.wrap(s.handleListDevices))
	mux.HandleFunc("DELETE /api/v1/private-chat/devices/{deviceId}", s.wrap(s.handleRevokeDevice))
	mux.HandleFunc("GET /api/v1/private-chat/rooms/{roomId}/events", s.wrap(s.handleListEvents))
	mux.HandleFunc("POST /api/v1/private-chat/rooms/{roomId}/messages", s.wrap(s.handleSendMessage))
	mux.HandleFunc("GET /api/v1/private-chat/rooms/{roomId}/messages/{messageId}/receipt", s.wrap(s.handleGetReceipt))
	mux.HandleFunc("DELETE /api/v1/private-chat/rooms/{roomId}/messages/{messageId}", s.wrap(s.handleRecallMessage))
	mux.HandleFunc("GET /api/v1/private-chat/ws", s.handleWS)

	// Media endpoints (private OSS encrypted blob workflow)
	mux.HandleFunc("POST /api/v1/private-chat/rooms/{roomId}/media/upload-url", s.wrap(s.handleMediaUploadURL))
	mux.HandleFunc("POST /api/v1/private-chat/rooms/{roomId}/media/{mediaId}/complete", s.wrap(s.handleMediaComplete))
	mux.HandleFunc("GET /api/v1/private-chat/rooms/{roomId}/media/{mediaId}/download-url", s.wrap(s.handleMediaDownloadURL))

	// Admin routes
	mux.HandleFunc("GET /api/v1/admin/private-chat/rooms", s.wrap(s.handleAdminListRooms))
	mux.HandleFunc("POST /api/v1/admin/private-chat/rooms", s.wrap(s.handleAdminCreateRoom))
	mux.HandleFunc("PATCH /api/v1/admin/private-chat/rooms/{roomId}", s.wrap(s.handleAdminPatchRoom))
	mux.HandleFunc("GET /api/v1/admin/private-chat/portals", s.wrap(s.handleAdminListPortals))
	mux.HandleFunc("POST /api/v1/admin/private-chat/portals", s.wrap(s.handleAdminCreatePortal))
	mux.HandleFunc("PUT /api/v1/admin/private-chat/portals/{id}", s.wrap(s.handleAdminUpdatePortal))
}

func (s *Service) wrap(fn func(http.ResponseWriter, *http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if err := fn(w, r); err != nil {
			writeErr(w, err)
		}
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	var ae *apiErr
	if !errors.As(err, &ae) {
		slog.Error("privatechat handler failed", "error", err)
		ae = &apiErr{500, "internal_error", "服务暂时不可用，请稍后重试"}
	}
	if ae.status == 429 {
		w.Header().Set("Retry-After", "60")
	}
	_ = writeJSON(w, ae.status, map[string]any{
		"error": map[string]string{"code": ae.code, "message": ae.message},
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, v any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return &apiErr{413, "too_large", "请求数据过大"}
		}
		return errBad("请求格式不正确")
	}
	if err := d.Decode(&struct{}{}); err != io.EOF {
		return errBad("请求只能包含一个 JSON 对象")
	}
	return nil
}

func clientHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Service) requireAuth(r *http.Request) (AuthPrincipal, error) {
	p, err := s.auth(r)
	if err != nil {
		return AuthPrincipal{}, errUnauth()
	}
	if p.MustChangePassword {
		return AuthPrincipal{}, errForbidden("must_change_password", "请先修改初始密码")
	}
	return p, nil
}

func (s *Service) requireOperator(r *http.Request) (AuthPrincipal, error) {
	p, err := s.requireAuth(r)
	if err != nil {
		return AuthPrincipal{}, err
	}
	if p.Role != "parent" {
		return AuthPrincipal{}, errForbidden("forbidden", "无权访问管理接口")
	}
	ok, err := s.isOperator(r.Context(), s.db, p.UserID)
	if err != nil {
		return AuthPrincipal{}, err
	}
	if !ok {
		return AuthPrincipal{}, errForbidden("forbidden", "未获得私密彩蛋管理权限")
	}
	return p, nil
}

func (s *Service) authenticateGrant(r *http.Request, expectedRoomID string) (grantAuth, error) {
	p, err := s.requireAuth(r)
	if err != nil {
		return grantAuth{}, err
	}
	rawGrant := strings.TrimSpace(r.Header.Get("X-Room-Grant"))
	if rawGrant == "" || len(rawGrant) > 256 {
		return grantAuth{}, errForbidden("room_locked", "房间授权已失效，请重新进入")
	}
	gh := hashToken(rawGrant)
	nowUnix := s.now().Unix()

	var ga grantAuth
	ga.principal = p
	ga.grantHash = gh
	var devRevoked sql.NullInt64
	var roomStatus string
	var roomGate int
	err = s.db.QueryRowContext(r.Context(), `
		SELECT d.id, d.revoked_at, g.room_id, g.gate_version, g.expires_at, r.status, r.gate_version, r.user_a_id, r.user_b_id
		FROM private_chat_grants g
		JOIN private_chat_devices d ON g.device_id = d.id
		JOIN private_chat_rooms r ON g.room_id = r.id
		WHERE g.grant_hash = ? AND d.session_hash = ? AND d.user_id = ?
	`, gh, p.SessionHash, p.UserID).Scan(
		&ga.deviceID, &devRevoked, &ga.roomID, &ga.gateVersion, &ga.expiresAt,
		&roomStatus, &roomGate, &ga.userAId, &ga.userBId,
	)
	if errors.Is(err, sql.ErrNoRows) {
		// Distinguish device revocation from ordinary expired/missing grant.
		var rev sql.NullInt64
		if derr := s.db.QueryRowContext(r.Context(), `SELECT revoked_at FROM private_chat_devices WHERE session_hash=?`, p.SessionHash).Scan(&rev); derr == nil && rev.Valid {
			return grantAuth{}, errForbidden("device_revoked", "当前设备授权已失效，请重新登录")
		}
		return grantAuth{}, errForbidden("room_locked", "房间授权已失效，请重新进入")
	}
	if err != nil {
		return grantAuth{}, err
	}
	if devRevoked.Valid {
		return grantAuth{}, errForbidden("device_revoked", "该设备私聊权限已被撤销，请重新登录")
	}
	if ga.expiresAt <= nowUnix || roomStatus != "active" || ga.gateVersion != roomGate {
		return grantAuth{}, errForbidden("room_locked", "房间授权已失效，请重新进入")
	}
	if ga.userAId != p.UserID && ga.userBId != p.UserID {
		return grantAuth{}, errForbidden("room_locked", "无权访问该房间")
	}
	if expectedRoomID != "" && ga.roomID != expectedRoomID {
		return grantAuth{}, errForbidden("room_locked", "房间授权与目标房间不匹配")
	}
	return ga, nil
}

// --- User Handlers ---

func (s *Service) handlePortal(w http.ResponseWriter, r *http.Request) error {
	p, err := s.requireAuth(r)
	if err != nil {
		return err
	}
	eligible, err := s.hasActiveRoom(r.Context(), s.db, p.UserID)
	if err != nil {
		return err
	}
	if !eligible {
		return writeJSON(w, 200, PortalResponse{Eligible: false})
	}
	egg, err := s.resolvePortal(r.Context(), s.db)
	if err != nil {
		return err
	}
	if egg == nil {
		return writeJSON(w, 200, PortalResponse{Eligible: true})
	}
	return writeJSON(w, 200, PortalResponse{
		Eligible:  true,
		ThemeKey:  egg.ThemeKey,
		Title:     egg.Title,
		Subtitle:  egg.Subtitle,
		CustomURL: egg.CustomURL,
	})
}

func (s *Service) handleEnter(w http.ResponseWriter, r *http.Request) error {
	p, err := s.requireAuth(r)
	if err != nil {
		return err
	}
	if s.rateLimit != nil {
		if err := s.rateLimit("pc_enter_user:"+p.UserID, 5, time.Minute); err != nil {
			return errRateLimited()
		}
		if err := s.rateLimit("pc_enter_ip:"+clientHost(r), 20, time.Minute); err != nil {
			return errRateLimited()
		}
	}
	var in struct {
		Code        string `json:"code"`
		DeviceLabel string `json:"deviceLabel"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	in.Code = strings.TrimSpace(in.Code)
	if in.Code == "" || len(in.Code) > 128 {
		return errForbidden("entry_denied", "口令不正确，请重试")
	}
	resp, err := s.enterRoom(r.Context(), p, in.Code, in.DeviceLabel)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, resp)
}

func (s *Service) handleRoomState(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	state, err := s.loadRoomStateTx(r.Context(), s.db, ga.roomID, ga.userAId, ga.userBId, ga.principal.UserID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, state)
}

func (s *Service) handleRevokeGrant(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(r.Context(), `DELETE FROM private_chat_grants WHERE grant_hash=?`, ga.grantHash); err != nil {
		return err
	}
	s.hub.disconnectGrant(ga.deviceID, ga.roomID)
	return writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Service) handleReauth(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	if s.rateLimit != nil {
		if err := s.rateLimit("pc_reauth_user:"+ga.principal.UserID, 5, time.Minute); err != nil {
			return errRateLimited()
		}
	}
	var in struct {
		Action          string `json:"action"`
		TargetID        string `json:"targetId"`
		AccountPassword string `json:"accountPassword"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	switch in.Action {
	case "create", "rewrap", "rotate", "reset":
		if in.TargetID != ga.principal.UserID {
			return errBad("无效的 targetId")
		}
	case "revoke":
		if in.TargetID == "" {
			return errBad("缺少目标设备 ID")
		}
	default:
		return errBad("不支持的二次验证操作")
	}
	if !s.verifyPassword(ga.principal.PasswordHash, in.AccountPassword) {
		return errForbidden("reauth_failed", "账号密码不正确")
	}
	proof, exp, err := s.createReauthProof(r.Context(), ga.deviceID, in.Action, in.TargetID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"proof": proof, "expiresAt": exp})
}

func (s *Service) handleCreateKeys(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	var in struct {
		Proof                 string       `json:"proof"`
		ExpectedKeyVersion    int          `json:"expectedKeyVersion"`
		ExpectedVaultRevision int          `json:"expectedVaultRevision"`
		MyVault               VaultPayload `json:"myVault"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	kv, vr, pk, err := s.createKeys(r.Context(), ga, in.Proof, in.ExpectedKeyVersion, in.ExpectedVaultRevision, in.MyVault)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"keyVersion": kv, "vaultRevision": vr, "publicKey": pk})
}

func (s *Service) handleInitKeysSilent(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	var in struct {
		PublicKey string `json:"publicKey"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	kv, pk, err := s.initKeysSilent(r.Context(), ga, strings.TrimSpace(in.PublicKey))
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"keyVersion": kv, "publicKey": pk})
}

func (s *Service) handleRewrapBackup(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	var in struct {
		Proof                 string       `json:"proof"`
		ExpectedKeyVersion    int          `json:"expectedKeyVersion"`
		ExpectedVaultRevision int          `json:"expectedVaultRevision"`
		MyVault               VaultPayload `json:"myVault"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	kv, vr, pk, err := s.rewrapBackup(r.Context(), ga, in.Proof, in.ExpectedKeyVersion, in.ExpectedVaultRevision, in.MyVault)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"keyVersion": kv, "vaultRevision": vr, "publicKey": pk})
}

func (s *Service) handleResetKeys(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	var in struct {
		Proof                 string       `json:"proof"`
		Mode                  string       `json:"mode"`
		Confirmed             bool         `json:"confirmed"`
		ExpectedKeyVersion    int          `json:"expectedKeyVersion"`
		ExpectedVaultRevision int          `json:"expectedVaultRevision"`
		MyVault               VaultPayload `json:"myVault"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	if !in.Confirmed {
		return errBad("请先二次确认身份变更")
	}
	kv, vr, pk, err := s.resetKeys(r.Context(), ga, in.Proof, in.Mode, in.ExpectedKeyVersion, in.ExpectedVaultRevision, in.MyVault)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"keyVersion": kv, "vaultRevision": vr, "publicKey": pk})
}

func (s *Service) handleListDevices(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	devices, err := s.listDevices(r.Context(), ga.principal.UserID, ga.deviceID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"devices": devices})
}

func (s *Service) handleRevokeDevice(w http.ResponseWriter, r *http.Request) error {
	ga, err := s.authenticateGrant(r, "")
	if err != nil {
		return err
	}
	targetID := r.PathValue("deviceId")
	proof := strings.TrimSpace(r.Header.Get("X-Reauth-Proof"))
	if err := s.revokeDevice(r.Context(), ga, proof, targetID); err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Service) handleListEvents(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	var afterSeq int64
	if raw := q.Get("afterSeq"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			return errBad("无效的 afterSeq")
		}
		afterSeq = v
	}
	var untilSeq *int64
	if raw := q.Get("untilSeq"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			return errBad("无效的 untilSeq")
		}
		untilSeq = &v
	}
	limit := defaultEventLimit
	if raw := q.Get("limit"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			return errBad("无效的 limit")
		}
		limit = v
	}
	resp, err := s.listEvents(r.Context(), ga, afterSeq, untilSeq, limit)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, resp)
}

func (s *Service) handleSendMessage(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	var in struct {
		MessageID   string   `json:"messageId"`
		KeyVersionA int      `json:"keyVersionA"`
		KeyVersionB int      `json:"keyVersionB"`
		MediaID     *string  `json:"mediaId"`
		Envelope    Envelope `json:"envelope"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	seq, createdAt, recalledAt, err := s.sendMessage(r.Context(), ga, in.MessageID, in.KeyVersionA, in.KeyVersionB, in.MediaID, in.Envelope)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{
		"messageId":  in.MessageID,
		"seq":        strconv.FormatInt(seq, 10),
		"createdAt":  createdAt,
		"recalledAt": recalledAt,
	})
}

func (s *Service) handleGetReceipt(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	messageID := r.PathValue("messageId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	seq, createdAt, recalledAt, err := s.getReceipt(r.Context(), ga, messageID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{
		"messageId":  messageID,
		"seq":        strconv.FormatInt(seq, 10),
		"createdAt":  createdAt,
		"recalledAt": recalledAt,
	})
}

func (s *Service) handleRecallMessage(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	messageID := r.PathValue("messageId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	seq, recalledAt, err := s.recallMessage(r.Context(), ga, messageID)
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{
		"messageId":  messageID,
		"seq":        strconv.FormatInt(seq, 10),
		"recalledAt": recalledAt,
	})
}

// --- Admin Handlers ---

func (s *Service) handleAdminListRooms(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.requireOperator(r); err != nil {
		return err
	}
	rooms, err := s.adminListRooms(r.Context())
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"rooms": rooms})
}

func (s *Service) handleAdminCreateRoom(w http.ResponseWriter, r *http.Request) error {
	op, err := s.requireOperator(r)
	if err != nil {
		return err
	}
	var in struct {
		Name      string `json:"name"`
		UserAId   string `json:"userAId"`
		UserBId   string `json:"userBId"`
		EntryCode string `json:"entryCode"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	room, err := s.adminCreateRoom(r.Context(), in.Name, in.UserAId, in.UserBId, in.EntryCode)
	if err != nil {
		return err
	}
	slog.Info("privatechat admin create room", "operator", op.UserID, "room_id", room.ID)
	return writeJSON(w, 201, room)
}

func (s *Service) handleAdminPatchRoom(w http.ResponseWriter, r *http.Request) error {
	op, err := s.requireOperator(r)
	if err != nil {
		return err
	}
	roomID := r.PathValue("roomId")
	var in struct {
		Name      *string `json:"name"`
		Status    *string `json:"status"`
		EntryCode *string `json:"entryCode"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	room, err := s.adminPatchRoom(r.Context(), roomID, in.Name, in.Status, in.EntryCode)
	if err != nil {
		return err
	}
	slog.Info("privatechat admin patch room", "operator", op.UserID, "room_id", room.ID, "status", room.Status, "gate_version", room.GateVersion)
	return writeJSON(w, 200, room)
}

func (s *Service) handleAdminListPortals(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.requireOperator(r); err != nil {
		return err
	}
	portals, err := s.adminListPortals(r.Context())
	if err != nil {
		return err
	}
	return writeJSON(w, 200, map[string]any{"portals": portals})
}

func (s *Service) handleAdminCreatePortal(w http.ResponseWriter, r *http.Request) error {
	op, err := s.requireOperator(r)
	if err != nil {
		return err
	}
	var in AdminPortal
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	portal, err := s.adminUpsertPortal(r.Context(), "", in)
	if err != nil {
		return err
	}
	slog.Info("privatechat admin create portal", "operator", op.UserID, "portal_id", portal.ID, "theme", portal.ThemeKey)
	return writeJSON(w, 201, portal)
}

func (s *Service) handleAdminUpdatePortal(w http.ResponseWriter, r *http.Request) error {
	op, err := s.requireOperator(r)
	if err != nil {
		return err
	}
	id := r.PathValue("id")
	var in AdminPortal
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	portal, err := s.adminUpsertPortal(r.Context(), id, in)
	if err != nil {
		return err
	}
	slog.Info("privatechat admin update portal", "operator", op.UserID, "portal_id", portal.ID, "theme", portal.ThemeKey)
	return writeJSON(w, 200, portal)
}

package privatechat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var mmddRe = regexp.MustCompile(`^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$`)

type sqlQuerier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// SetOperator grants or revokes private chat operator privileges for a user ID.
func SetOperator(ctx context.Context, db *sql.DB, userID string, grant bool) error {
	if grant {
		_, err := db.ExecContext(ctx, `INSERT OR REPLACE INTO private_chat_operators(user_id, granted_at) VALUES(?, ?)`, userID, time.Now().Unix())
		return err
	}
	_, err := db.ExecContext(ctx, `DELETE FROM private_chat_operators WHERE user_id=?`, userID)
	return err
}

func (s *Service) isOperator(ctx context.Context, q sqlQuerier, userID string) (bool, error) {
	var ok int
	err := q.QueryRowContext(ctx, `SELECT 1 FROM private_chat_operators WHERE user_id=?`, userID).Scan(&ok)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *Service) hasActiveRoom(ctx context.Context, q sqlQuerier, userID string) (bool, error) {
	var ok int
	err := q.QueryRowContext(ctx, `SELECT 1 FROM private_chat_rooms WHERE status='active' AND (user_a_id=? OR user_b_id=?) LIMIT 1`, userID, userID).Scan(&ok)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *Service) resolvePortal(ctx context.Context, q sqlQuerier) (*EggSurprise, error) {
	loc, lerr := time.LoadLocation(businessTimezone)
	if lerr != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	nowMmdd := s.now().In(loc).Format("01-02")

	rows, err := q.QueryContext(ctx, `SELECT id, theme_key, title, subtitle, custom_url, start_mmdd, end_mmdd, priority, updated_at
		FROM private_chat_portals WHERE is_active=1 ORDER BY priority DESC, updated_at DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var fallback *AdminPortal
	for rows.Next() {
		var p AdminPortal
		if err := rows.Scan(&p.ID, &p.ThemeKey, &p.Title, &p.Subtitle, &p.CustomURL, &p.StartMmdd, &p.EndMmdd, &p.Priority, &p.UpdatedAt); err != nil {
			return nil, err
		}
		if p.StartMmdd == "" && p.EndMmdd == "" {
			if fallback == nil {
				cp := p
				fallback = &cp
			}
			continue
		}
		if matchMmddRange(nowMmdd, p.StartMmdd, p.EndMmdd) {
			return &EggSurprise{
				ThemeKey:  p.ThemeKey,
				Title:     p.Title,
				Subtitle:  p.Subtitle,
				CustomURL: p.CustomURL,
			}, nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if fallback != nil {
		return &EggSurprise{
			ThemeKey:  fallback.ThemeKey,
			Title:     fallback.Title,
			Subtitle:  fallback.Subtitle,
			CustomURL: fallback.CustomURL,
		}, nil
	}
	// No active Easter egg configured -> client enters chat directly.
	return nil, nil
}

func matchMmddRange(nowMmdd, startMmdd, endMmdd string) bool {
	if !mmddRe.MatchString(startMmdd) || !mmddRe.MatchString(endMmdd) {
		return false
	}
	if startMmdd <= endMmdd {
		return nowMmdd >= startMmdd && nowMmdd <= endMmdd
	}
	// Cross-year range, e.g., 12-24 to 01-03.
	return nowMmdd >= startMmdd || nowMmdd <= endMmdd
}

func (s *Service) isGrantStillValid(ctx context.Context, grantHash, roomID, deviceID string) bool {
	nowUnix := s.now().Unix()
	var ok int
	err := s.db.QueryRowContext(ctx, `
		SELECT 1
		FROM private_chat_grants g
		JOIN private_chat_devices d ON g.device_id = d.id
		JOIN sessions sess ON d.session_hash = sess.token_hash
		JOIN users u ON d.user_id = u.id
		JOIN private_chat_rooms r ON g.room_id = r.id
		WHERE g.grant_hash = ?
		  AND g.room_id = ?
		  AND g.device_id = ?
		  AND g.expires_at > ?
		  AND d.revoked_at IS NULL
		  AND sess.expires_at > ?
		  AND u.status = 'active'
		  AND u.must_change_password = 0
		  AND r.status = 'active'
		  AND g.gate_version = r.gate_version
		  AND (r.user_a_id = d.user_id OR r.user_b_id = d.user_id)
	`, grantHash, roomID, deviceID, nowUnix, nowUnix).Scan(&ok)
	return err == nil && ok == 1
}

func (s *Service) loadRoomStateTx(ctx context.Context, q sqlQuerier, roomID, userAId, userBId, myUserId string) (RoomStateResponse, error) {
	resp := RoomStateResponse{
		RoomID:   roomID,
		UserAId:  userAId,
		UserBId:  userBId,
		MyUserId: myUserId,
	}
	pkA, err := loadLatestPublicKey(ctx, q, userAId)
	if err != nil {
		return resp, err
	}
	pkB, err := loadLatestPublicKey(ctx, q, userBId)
	if err != nil {
		return resp, err
	}
	resp.CurrentKeys = CurrentKeys{A: pkA, B: pkB}

	vault, err := loadUserVault(ctx, q, myUserId)
	if err != nil {
		return resp, err
	}
	resp.MyVault = vault

	var latestSeq int64
	if err := q.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM private_chat_events WHERE room_id=?`, roomID).Scan(&latestSeq); err != nil {
		return resp, err
	}
	resp.LatestSeq = strconv.FormatInt(latestSeq, 10)
	return resp, nil
}

func loadLatestPublicKey(ctx context.Context, q sqlQuerier, userID string) (*PublicKeyInfo, error) {
	var info PublicKeyInfo
	err := q.QueryRowContext(ctx, `SELECT user_id, key_version, public_key FROM private_chat_public_keys WHERE user_id=? ORDER BY key_version DESC LIMIT 1`, userID).
		Scan(&info.UserID, &info.KeyVersion, &info.PublicKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &info, nil
}

func loadUserVault(ctx context.Context, q sqlQuerier, userID string) (*VaultPayload, error) {
	var v VaultPayload
	var kdfParamsRaw string
	err := q.QueryRowContext(ctx, `
		SELECT v.key_version, v.vault_revision, pk.public_key, v.kdf_salt, v.kdf_params, v.vault_nonce, v.encrypted_private_key
		FROM private_chat_vaults v
		JOIN private_chat_public_keys pk ON pk.user_id = v.user_id AND pk.key_version = v.key_version
		WHERE v.user_id = ?
	`, userID).Scan(&v.KeyVersion, &v.VaultRevision, &v.PublicKey, &v.KDFSalt, &kdfParamsRaw, &v.VaultNonce, &v.EncryptedPrivateKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(kdfParamsRaw), &v.KDFParams); err != nil {
		return nil, err
	}
	return &v, nil
}

func (s *Service) enterRoom(ctx context.Context, p AuthPrincipal, code, deviceLabel string) (EnterResponse, error) {
	var out EnterResponse
	nowUnix := s.now().Unix()

	// Step 1: Check device revocation first, then fetch user's active rooms (outside tx to keep argon2 verify off the write lock).
	var existingDeviceID string
	var revokedAt sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT id, revoked_at FROM private_chat_devices WHERE session_hash=?`, p.SessionHash).Scan(&existingDeviceID, &revokedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	if revokedAt.Valid {
		return out, errForbidden("device_revoked", "当前设备授权已失效，请重新登录")
	}

	type candidateRoom struct {
		id          string
		userAId     string
		userBId     string
		hash        string
		gateVersion int
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, user_a_id, user_b_id, entry_code_hash, gate_version
		FROM private_chat_rooms
		WHERE status='active' AND (user_a_id=? OR user_b_id=?)
	`, p.UserID, p.UserID)
	if err != nil {
		return out, err
	}
	var candidates []candidateRoom
	for rows.Next() {
		var c candidateRoom
		if err := rows.Scan(&c.id, &c.userAId, &c.userBId, &c.hash, &c.gateVersion); err != nil {
			rows.Close()
			return out, err
		}
		candidates = append(candidates, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return out, err
	}

	var matched *candidateRoom
	for i := range candidates {
		if verifyEntryCode(candidates[i].hash, code) {
			matched = &candidates[i]
			break
		}
	}
	if matched == nil {
		return out, errForbidden("entry_denied", "口令不正确，请重试")
	}

	// Step 2: Transactionally upsert device, re-check room gateVersion/status, and issue roomGrant.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()

	var curGate int
	var curStatus string
	if err := tx.QueryRowContext(ctx, `SELECT gate_version, status FROM private_chat_rooms WHERE id=?`, matched.id).Scan(&curGate, &curStatus); err != nil {
		return out, errForbidden("entry_denied", "口令不正确，请重试")
	}
	if curStatus != "active" || curGate != matched.gateVersion {
		return out, errForbidden("entry_denied", "口令不正确，请重试")
	}

	deviceLabel = strings.TrimSpace(deviceLabel)
	if len(deviceLabel) > 64 {
		deviceLabel = deviceLabel[:64]
	}

	var deviceID string
	var devRevoked sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT id, revoked_at FROM private_chat_devices WHERE session_hash=?`, p.SessionHash).Scan(&deviceID, &devRevoked)
	if errors.Is(err, sql.ErrNoRows) {
		deviceID = randomID("dev_")
		if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_devices(id, user_id, session_hash, label, created_at, last_seen_at) VALUES(?,?,?,?,?,?)`,
			deviceID, p.UserID, p.SessionHash, deviceLabel, nowUnix, nowUnix); err != nil {
			return out, err
		}
	} else if err != nil {
		return out, err
	} else if devRevoked.Valid {
		return out, errForbidden("device_revoked", "当前设备授权已失效，请重新登录")
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE private_chat_devices SET last_seen_at=?, label=CASE WHEN ?<>'' THEN ? ELSE label END WHERE id=?`,
			nowUnix, deviceLabel, deviceLabel, deviceID); err != nil {
			return out, err
		}
	}

	rawGrant := randomSecret()
	grantHash := hashToken(rawGrant)
	grantExp := nowUnix + int64(roomGrantTTL.Seconds())
	if p.SessionExpiresAt > 0 && p.SessionExpiresAt < grantExp {
		grantExp = p.SessionExpiresAt
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM private_chat_grants WHERE device_id=? AND room_id=?`, deviceID, matched.id); err != nil {
		return out, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_grants(grant_hash, device_id, room_id, gate_version, expires_at) VALUES(?,?,?,?,?)`,
		grantHash, deviceID, matched.id, curGate, grantExp); err != nil {
		return out, err
	}

	state, err := s.loadRoomStateTx(ctx, tx, matched.id, matched.userAId, matched.userBId, p.UserID)
	if err != nil {
		return out, err
	}
	egg, err := s.resolvePortal(ctx, tx)
	if err != nil {
		return out, err
	}
	if err := tx.Commit(); err != nil {
		return out, err
	}

	out = EnterResponse{
		RoomStateResponse: state,
		DeviceID:          deviceID,
		RoomGrant:         rawGrant,
		GrantExpiresAt:    grantExp,
		Egg:               egg,
	}
	return out, nil
}

func (s *Service) createReauthProof(ctx context.Context, deviceID, action, targetID string) (string, int64, error) {
	nowUnix := s.now().Unix()
	exp := nowUnix + int64(reauthTTL.Seconds())
	raw := randomSecret()
	if _, err := s.db.ExecContext(ctx, `INSERT INTO private_chat_reauth(proof_hash, device_id, action, target_id, expires_at) VALUES(?,?,?,?,?)`,
		hashToken(raw), deviceID, action, targetID, exp); err != nil {
		return "", 0, err
	}
	return raw, exp, nil
}

func consumeReauthTx(ctx context.Context, tx *sql.Tx, rawProof, deviceID, action, targetID string, nowUnix int64) error {
	if rawProof == "" {
		return errForbidden("reauth_failed", "请先重新验证账号密码")
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM private_chat_reauth WHERE proof_hash=? AND device_id=? AND action=? AND target_id=? AND expires_at>?`,
		hashToken(rawProof), deviceID, action, targetID, nowUnix)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return errForbidden("reauth_failed", "账号二次验证已失效或无效，请重新验证")
	}
	return nil
}

func validateVaultInput(v VaultPayload) error {
	if v.PublicKey == "" || len(v.PublicKey) > 128 {
		return errBad("公钥格式不正确")
	}
	if v.KDFSalt == "" || len(v.KDFSalt) > 128 {
		return errBad("KDF 盐值格式不正确")
	}
	if v.VaultNonce == "" || len(v.VaultNonce) > 128 {
		return errBad("保险箱 Nonce 格式不正确")
	}
	if v.EncryptedPrivateKey == "" || len(v.EncryptedPrivateKey) > 64*1024 {
		return errBad("保险箱密文格式不正确")
	}
	if v.KDFParams.Alg != "pbkdf2-sha256" || v.KDFParams.Iter != 600000 {
		return errBad("不支持的 KDF 参数")
	}
	return nil
}

func (s *Service) createKeys(ctx context.Context, ga grantAuth, proof string, expectedKV, expectedVR int, v VaultPayload) (int, int, string, error) {
	if expectedKV != 0 || expectedVR != 0 {
		return 0, 0, "", errConflict("vault_conflict", "保险箱版本不匹配")
	}
	if err := validateVaultInput(v); err != nil {
		return 0, 0, "", err
	}
	if v.KeyVersion != 1 || v.VaultRevision != 1 {
		return 0, 0, "", errBad("首次创建版本号必须为 1")
	}

	nowUnix := s.now().Unix()
	kdfJSON, _ := json.Marshal(v.KDFParams)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, "", err
	}
	defer tx.Rollback()

	if err := consumeReauthTx(ctx, tx, proof, ga.deviceID, "create", ga.principal.UserID, nowUnix); err != nil {
		return 0, 0, "", err
	}
	var existing int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM private_chat_vaults WHERE user_id=?`, ga.principal.UserID).Scan(&existing); err != nil {
		return 0, 0, "", err
	}
	if existing > 0 {
		return 0, 0, "", errConflict("vault_conflict", "该账号已创建身份与保险箱，请刷新后恢复")
	}

	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_public_keys(user_id, key_version, public_key, created_at) VALUES(?, 1, ?, ?)`,
		ga.principal.UserID, v.PublicKey, nowUnix); err != nil {
		return 0, 0, "", err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_vaults(user_id, key_version, vault_revision, encrypted_private_key, kdf_salt, kdf_params, vault_nonce, updated_at) VALUES(?, 1, 1, ?, ?, ?, ?, ?)`,
		ga.principal.UserID, v.EncryptedPrivateKey, v.KDFSalt, string(kdfJSON), v.VaultNonce, nowUnix); err != nil {
		return 0, 0, "", err
	}

	// Emit identity_changed event for all rooms this user belongs to.
	notifiedRooms, err := appendIdentityChangedTx(ctx, tx, ga.principal.UserID, 1, nowUnix)
	if err != nil {
		return 0, 0, "", err
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, "", err
	}
	for roomID, seq := range notifiedRooms {
		s.hub.notifyRoomChanged(roomID, seq, nowUnix)
	}
	return 1, 1, v.PublicKey, nil
}

func (s *Service) initKeysSilent(ctx context.Context, ga grantAuth, publicKey string) (int, string, error) {
	if publicKey == "" || len(publicKey) > 128 {
		return 0, "", errBad("公钥格式不正确")
	}
	nowUnix := s.now().Unix()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, "", err
	}
	defer tx.Rollback()

	var existing int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM private_chat_public_keys WHERE user_id=?`, ga.principal.UserID).Scan(&existing); err != nil {
		return 0, "", err
	}
	if existing > 0 {
		return 0, "", errConflict("vault_conflict", "该账号已初始化安全身份")
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_public_keys(user_id, key_version, public_key, created_at) VALUES(?, 1, ?, ?)`,
		ga.principal.UserID, publicKey, nowUnix); err != nil {
		return 0, "", err
	}
	notifiedRooms, err := appendIdentityChangedTx(ctx, tx, ga.principal.UserID, 1, nowUnix)
	if err != nil {
		return 0, "", err
	}
	if err := tx.Commit(); err != nil {
		return 0, "", err
	}
	for roomID, seq := range notifiedRooms {
		s.hub.notifyRoomChanged(roomID, seq, nowUnix)
	}
	return 1, publicKey, nil
}

func (s *Service) rewrapBackup(ctx context.Context, ga grantAuth, proof string, expectedKV, expectedVR int, v VaultPayload) (int, int, string, error) {
	if expectedKV < 1 || expectedVR < 0 {
		return 0, 0, "", errBad("无效的期望版本号")
	}
	if err := validateVaultInput(v); err != nil {
		return 0, 0, "", err
	}
	if v.KeyVersion != expectedKV {
		return 0, 0, "", errBad("目标版本号不符合备份规则")
	}

	nowUnix := s.now().Unix()
	kdfJSON, _ := json.Marshal(v.KDFParams)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, "", err
	}
	defer tx.Rollback()

	if err := consumeReauthTx(ctx, tx, proof, ga.deviceID, "rewrap", ga.principal.UserID, nowUnix); err != nil {
		return 0, 0, "", err
	}

	var curKV, curVR int
	var curPK string
	err = tx.QueryRowContext(ctx, `
		SELECT v.key_version, v.vault_revision, pk.public_key
		FROM private_chat_vaults v
		JOIN private_chat_public_keys pk ON pk.user_id = v.user_id AND pk.key_version = v.key_version
		WHERE v.user_id = ?
	`, ga.principal.UserID).Scan(&curKV, &curVR, &curPK)
	if errors.Is(err, sql.ErrNoRows) {
		// First-time optional cloud backup after WhatsApp-style silent init
		if expectedVR != 0 {
			return 0, 0, "", errConflict("vault_conflict", "尚未开启云端备份")
		}
		latest, lerr := loadLatestPublicKey(ctx, tx, ga.principal.UserID)
		if lerr != nil {
			return 0, 0, "", lerr
		}
		if latest == nil || latest.KeyVersion != expectedKV || latest.PublicKey != v.PublicKey {
			return 0, 0, "", errConflict("vault_conflict", "身份公钥版本不匹配")
		}
		if v.VaultRevision != expectedKV {
			return 0, 0, "", errBad("首次备份修订号须等于当前身份版本")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO private_chat_vaults(user_id, key_version, vault_revision, encrypted_private_key, kdf_salt, kdf_params, vault_nonce, updated_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)
		`, ga.principal.UserID, expectedKV, v.VaultRevision, v.EncryptedPrivateKey, v.KDFSalt, string(kdfJSON), v.VaultNonce, nowUnix); err != nil {
			return 0, 0, "", err
		}
		if err := tx.Commit(); err != nil {
			return 0, 0, "", err
		}
		return expectedKV, v.VaultRevision, latest.PublicKey, nil
	}
	if err != nil {
		return 0, 0, "", err
	}
	if curKV != expectedKV || curVR != expectedVR {
		return 0, 0, "", errConflict("vault_conflict", "保险箱已被其他设备更新，请刷新后重试")
	}
	if v.VaultRevision != expectedVR+1 {
		return 0, 0, "", errBad("目标版本号不符合改口令规则")
	}
	if v.PublicKey != curPK {
		return 0, 0, "", errBad("更换恢复口令不能变更身份公钥")
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE private_chat_vaults
		SET vault_revision=?, encrypted_private_key=?, kdf_salt=?, kdf_params=?, vault_nonce=?, updated_at=?
		WHERE user_id=? AND key_version=? AND vault_revision=?
	`, curVR+1, v.EncryptedPrivateKey, v.KDFSalt, string(kdfJSON), v.VaultNonce, nowUnix, ga.principal.UserID, curKV, curVR)
	if err != nil {
		return 0, 0, "", err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return 0, 0, "", errConflict("vault_conflict", "保险箱版本冲突")
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, "", err
	}
	return curKV, curVR + 1, curPK, nil
}

func (s *Service) resetKeys(ctx context.Context, ga grantAuth, proof, mode string, expectedKV, expectedVR int, v VaultPayload) (int, int, string, error) {
	if mode != "rotate" && mode != "reset" {
		return 0, 0, "", errBad("无效的重置模式")
	}
	if expectedKV < 1 || expectedVR < expectedKV {
		return 0, 0, "", errBad("无效的期望版本号")
	}
	if err := validateVaultInput(v); err != nil {
		return 0, 0, "", err
	}
	if v.KeyVersion != expectedKV+1 || v.VaultRevision != expectedVR+1 {
		return 0, 0, "", errBad("目标版本号不符合身份变更规则")
	}

	nowUnix := s.now().Unix()
	kdfJSON, _ := json.Marshal(v.KDFParams)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, "", err
	}
	defer tx.Rollback()

	if err := consumeReauthTx(ctx, tx, proof, ga.deviceID, mode, ga.principal.UserID, nowUnix); err != nil {
		return 0, 0, "", err
	}

	var curKV, curVR int
	var hasVault bool
	err = tx.QueryRowContext(ctx, `SELECT key_version, vault_revision FROM private_chat_vaults WHERE user_id=?`, ga.principal.UserID).Scan(&curKV, &curVR)
	if errors.Is(err, sql.ErrNoRows) {
		latest, lerr := loadLatestPublicKey(ctx, tx, ga.principal.UserID)
		if lerr != nil {
			return 0, 0, "", lerr
		}
		if latest == nil {
			return 0, 0, "", errConflict("vault_conflict", "尚未创建身份")
		}
		curKV = latest.KeyVersion
		curVR = latest.KeyVersion
		hasVault = false
	} else if err != nil {
		return 0, 0, "", err
	} else {
		hasVault = true
	}
	if curKV != expectedKV || (hasVault && curVR != expectedVR) {
		return 0, 0, "", errConflict("vault_conflict", "保险箱版本冲突，请刷新后重试")
	}

	nextKV := curKV + 1
	nextVR := curVR + 1
	if !hasVault {
		nextVR = nextKV
	}

	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_public_keys(user_id, key_version, public_key, created_at) VALUES(?, ?, ?, ?)`,
		ga.principal.UserID, nextKV, v.PublicKey, nowUnix); err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return 0, 0, "", errBad("新公钥不能与历史公钥重复")
		}
		return 0, 0, "", err
	}
	if hasVault {
		if _, err := tx.ExecContext(ctx, `
			UPDATE private_chat_vaults
			SET key_version=?, vault_revision=?, encrypted_private_key=?, kdf_salt=?, kdf_params=?, vault_nonce=?, updated_at=?
			WHERE user_id=? AND key_version=? AND vault_revision=?
		`, nextKV, nextVR, v.EncryptedPrivateKey, v.KDFSalt, string(kdfJSON), v.VaultNonce, nowUnix, ga.principal.UserID, curKV, curVR); err != nil {
			return 0, 0, "", err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO private_chat_vaults(user_id, key_version, vault_revision, encrypted_private_key, kdf_salt, kdf_params, vault_nonce, updated_at)
			VALUES(?, ?, ?, ?, ?, ?, ?, ?)
		`, ga.principal.UserID, nextKV, nextVR, v.EncryptedPrivateKey, v.KDFSalt, string(kdfJSON), v.VaultNonce, nowUnix); err != nil {
			return 0, 0, "", err
		}
	}

	// Revoke all other devices of this user.
	if _, err := tx.ExecContext(ctx, `UPDATE private_chat_devices SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL`,
		nowUnix, ga.principal.UserID, ga.deviceID); err != nil {
		return 0, 0, "", err
	}
	// Expire all grants of this user (including operating device so it must re-enter).
	if _, err := tx.ExecContext(ctx, `DELETE FROM private_chat_grants WHERE device_id IN (SELECT id FROM private_chat_devices WHERE user_id=?)`, ga.principal.UserID); err != nil {
		return 0, 0, "", err
	}

	notifiedRooms, err := appendIdentityChangedTx(ctx, tx, ga.principal.UserID, nextKV, nowUnix)
	if err != nil {
		return 0, 0, "", err
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, "", err
	}

	// Disconnect all WS connections of this user, and notify peers in affected rooms.
	s.hub.disconnectUser(ga.principal.UserID)
	for roomID, seq := range notifiedRooms {
		s.hub.notifyRoomChanged(roomID, seq, nowUnix)
	}
	return nextKV, nextVR, v.PublicKey, nil
}

func appendIdentityChangedTx(ctx context.Context, tx *sql.Tx, userID string, keyVersion int, nowUnix int64) (map[string]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM private_chat_rooms WHERE user_a_id=? OR user_b_id=?`, userID, userID)
	if err != nil {
		return nil, err
	}
	var roomIDs []string
	for rows.Next() {
		var rid string
		if err := rows.Scan(&rid); err != nil {
			rows.Close()
			return nil, err
		}
		roomIDs = append(roomIDs, rid)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make(map[string]int64, len(roomIDs))
	for _, rid := range roomIDs {
		res, err := tx.ExecContext(ctx, `INSERT INTO private_chat_events(room_id, kind, key_user_id, key_version, created_at) VALUES(?, 'identity_changed', ?, ?, ?)`,
			rid, userID, keyVersion, nowUnix)
		if err != nil {
			return nil, err
		}
		seq, _ := res.LastInsertId()
		out[rid] = seq
	}
	return out, nil
}

func (s *Service) listDevices(ctx context.Context, userID, currentDeviceID string) ([]DeviceInfo, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, label, created_at, last_seen_at, revoked_at
		FROM private_chat_devices
		WHERE user_id=?
		ORDER BY last_seen_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []DeviceInfo
	for rows.Next() {
		var d DeviceInfo
		var rev sql.NullInt64
		if err := rows.Scan(&d.DeviceID, &d.Label, &d.CreatedAt, &d.LastSeenAt, &rev); err != nil {
			return nil, err
		}
		d.IsCurrent = d.DeviceID == currentDeviceID
		if rev.Valid {
			v := rev.Int64
			d.RevokedAt = &v
		}
		list = append(list, d)
	}
	if list == nil {
		list = []DeviceInfo{}
	}
	return list, rows.Err()
}

func (s *Service) revokeDevice(ctx context.Context, ga grantAuth, proof, targetDeviceID string) error {
	nowUnix := s.now().Unix()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if err := consumeReauthTx(ctx, tx, proof, ga.deviceID, "revoke", targetDeviceID, nowUnix); err != nil {
		return err
	}
	var ownerID string
	err = tx.QueryRowContext(ctx, `SELECT user_id FROM private_chat_devices WHERE id=?`, targetDeviceID).Scan(&ownerID)
	if errors.Is(err, sql.ErrNoRows) || ownerID != ga.principal.UserID {
		return errNotFound("设备不存在")
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE private_chat_devices SET revoked_at=COALESCE(revoked_at, ?) WHERE id=?`, nowUnix, targetDeviceID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM private_chat_grants WHERE device_id=?`, targetDeviceID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.hub.disconnectDevice(targetDeviceID)
	return nil
}

func (s *Service) sendMessage(ctx context.Context, ga grantAuth, messageID string, kvA, kvB int, mediaID *string, env Envelope) (seq int64, createdAt int64, recalledAt *int64, err error) {
	if messageID == "" || len(messageID) > 64 {
		return 0, 0, nil, errBad("无效的 messageId")
	}
	if env.V != 1 || env.MsgSalt == "" || env.Nonce == "" || env.CT == "" {
		return 0, 0, nil, errBad("密文信封格式不正确")
	}
	if mediaID != nil {
		mid := strings.TrimSpace(*mediaID)
		if mid == "" || len(mid) > 64 {
			return 0, 0, nil, errBad("无效的 mediaId")
		}
		mediaID = &mid
	}

	digest := computeRequestDigest(ga.roomID, ga.principal.UserID, messageID, kvA, kvB, mediaID, env)
	envJSON, _ := json.Marshal(env)
	nowUnix := s.now().Unix()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, nil, err
	}
	defer tx.Rollback()

	// Re-verify grant & room state inside write tx.
	var curGate int
	var curStatus string
	if err := tx.QueryRowContext(ctx, `SELECT gate_version, status FROM private_chat_rooms WHERE id=?`, ga.roomID).Scan(&curGate, &curStatus); err != nil || curStatus != "active" || curGate != ga.gateVersion {
		return 0, 0, nil, errForbidden("room_locked", "房间授权已失效，请重新进入")
	}

	// Idempotency check on (room_id, message_id).
	var exSender, exDigest string
	var exCreated int64
	var exRecalled sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT sender_id, request_digest, created_at, recalled_at FROM private_chat_messages WHERE room_id=? AND message_id=?`,
		ga.roomID, messageID).Scan(&exSender, &exDigest, &exCreated, &exRecalled)
	if err == nil {
		if exSender != ga.principal.UserID || exDigest != digest {
			return 0, 0, nil, errConflict("message_conflict", "消息 ID 冲突")
		}
		var origSeq int64
		if err := tx.QueryRowContext(ctx, `SELECT seq FROM private_chat_events WHERE room_id=? AND message_id=? AND kind='message'`, ga.roomID, messageID).Scan(&origSeq); err != nil {
			return 0, 0, nil, err
		}
		var rec *int64
		if exRecalled.Valid {
			v := exRecalled.Int64
			rec = &v
		}
		return origSeq, exCreated, rec, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, nil, err
	}

	// Check current key versions of A and B.
	pkA, err := loadLatestPublicKey(ctx, tx, ga.userAId)
	if err != nil {
		return 0, 0, nil, err
	}
	pkB, err := loadLatestPublicKey(ctx, tx, ga.userBId)
	if err != nil {
		return 0, 0, nil, err
	}
	if pkA == nil || pkB == nil || pkA.KeyVersion != kvA || pkB.KeyVersion != kvB {
		return 0, 0, nil, errConflict("identity_changed", "双方安全身份已变化，请刷新并重新核对后再发送")
	}

	var mediaVal any = nil
	if mediaID != nil {
		res, err := tx.ExecContext(ctx, `
			UPDATE private_chat_media
			SET state='attached', updated_at=?
			WHERE id=? AND room_id=? AND uploader_id=? AND state='ready'
		`, nowUnix, *mediaID, ga.roomID, ga.principal.UserID)
		if err != nil {
			return 0, 0, nil, err
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return 0, 0, nil, errConflict("media_conflict", "媒体未就绪、无权使用或已被其他消息关联")
		}
		mediaVal = *mediaID
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO private_chat_messages(room_id, message_id, sender_id, key_version_a, key_version_b, media_id, request_digest, envelope, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, ga.roomID, messageID, ga.principal.UserID, kvA, kvB, mediaVal, digest, string(envJSON), nowUnix); err != nil {
		return 0, 0, nil, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO private_chat_events(room_id, kind, message_id, created_at) VALUES(?, 'message', ?, ?)`,
		ga.roomID, messageID, nowUnix)
	if err != nil {
		return 0, 0, nil, err
	}
	seq, _ = res.LastInsertId()

	if err := tx.Commit(); err != nil {
		return 0, 0, nil, err
	}
	s.hub.notifyRoomChanged(ga.roomID, seq, nowUnix)
	return seq, nowUnix, nil, nil
}

func (s *Service) getReceipt(ctx context.Context, ga grantAuth, messageID string) (seq int64, createdAt int64, recalledAt *int64, err error) {
	var senderID string
	var rec sql.NullInt64
	err = s.db.QueryRowContext(ctx, `SELECT sender_id, created_at, recalled_at FROM private_chat_messages WHERE room_id=? AND message_id=?`,
		ga.roomID, messageID).Scan(&senderID, &createdAt, &rec)
	if errors.Is(err, sql.ErrNoRows) || senderID != ga.principal.UserID {
		return 0, 0, nil, errNotFound("消息未提交")
	}
	if err != nil {
		return 0, 0, nil, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT seq FROM private_chat_events WHERE room_id=? AND message_id=? AND kind='message'`,
		ga.roomID, messageID).Scan(&seq); err != nil {
		return 0, 0, nil, err
	}
	if rec.Valid {
		v := rec.Int64
		recalledAt = &v
	}
	return seq, createdAt, recalledAt, nil
}

func (s *Service) recallMessage(ctx context.Context, ga grantAuth, messageID string) (seq int64, recalledAt int64, err error) {
	nowUnix := s.now().Unix()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback()

	var senderID string
	var existingRec sql.NullInt64
	var mediaID sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT sender_id, recalled_at, media_id FROM private_chat_messages WHERE room_id=? AND message_id=?`,
		ga.roomID, messageID).Scan(&senderID, &existingRec, &mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, errNotFound("消息不存在")
	}
	if err != nil {
		return 0, 0, err
	}
	if senderID != ga.principal.UserID {
		return 0, 0, errForbidden("forbidden", "只能撤回自己发送的消息")
	}
	if existingRec.Valid {
		if err := tx.QueryRowContext(ctx, `SELECT seq FROM private_chat_events WHERE room_id=? AND message_id=? AND kind='recalled'`,
			ga.roomID, messageID).Scan(&seq); err != nil {
			return 0, 0, err
		}
		return seq, existingRec.Int64, nil
	}

	if _, err := tx.ExecContext(ctx, `UPDATE private_chat_messages SET envelope=NULL, recalled_at=? WHERE room_id=? AND message_id=?`,
		nowUnix, ga.roomID, messageID); err != nil {
		return 0, 0, err
	}
	if mediaID.Valid && mediaID.String != "" {
		if _, err := tx.ExecContext(ctx, `UPDATE private_chat_media SET state='delete_pending', updated_at=? WHERE id=? AND state='attached'`,
			nowUnix, mediaID.String); err != nil {
			return 0, 0, err
		}
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO private_chat_events(room_id, kind, message_id, created_at) VALUES(?, 'recalled', ?, ?)`,
		ga.roomID, messageID, nowUnix)
	if err != nil {
		return 0, 0, err
	}
	seq, _ = res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	s.hub.notifyRoomChanged(ga.roomID, seq, nowUnix)
	return seq, nowUnix, nil
}

func (s *Service) listEvents(ctx context.Context, ga grantAuth, afterSeq int64, untilSeq *int64, limit int) (EventsResponse, error) {
	if afterSeq < 0 {
		return EventsResponse{}, errBad("无效的 afterSeq")
	}
	if limit <= 0 {
		limit = defaultEventLimit
	}
	if limit > maxEventLimit {
		limit = maxEventLimit
	}

	var resolvedUntil int64
	if untilSeq == nil {
		if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM private_chat_events WHERE room_id=?`, ga.roomID).Scan(&resolvedUntil); err != nil {
			return EventsResponse{}, err
		}
	} else {
		if *untilSeq < 0 {
			return EventsResponse{}, errBad("无效的 untilSeq")
		}
		resolvedUntil = *untilSeq
	}

	resp := EventsResponse{
		UntilSeq:     strconv.FormatInt(resolvedUntil, 10),
		NextAfterSeq: strconv.FormatInt(afterSeq, 10),
		Events:       []EventItem{},
		PublicKeys:   []PublicKeyInfo{},
	}
	if resolvedUntil <= afterSeq {
		return resp, nil
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT e.seq, e.kind, e.room_id, e.created_at, e.message_id, e.key_user_id, e.key_version,
		       m.sender_id, m.key_version_a, m.key_version_b, m.media_id, m.created_at, m.recalled_at, m.envelope
		FROM private_chat_events e
		LEFT JOIN private_chat_messages m ON e.kind='message' AND m.room_id=e.room_id AND m.message_id=e.message_id
		WHERE e.room_id=? AND e.seq>? AND e.seq<=?
		ORDER BY e.seq ASC
		LIMIT ?
	`, ga.roomID, afterSeq, resolvedUntil, limit+1)
	if err != nil {
		return EventsResponse{}, err
	}
	defer rows.Close()

	type keyRef struct {
		userID string
		ver    int
	}
	keyRefs := make(map[keyRef]struct{})
	approxBytes := 0
	lastSeq := afterSeq

	for rows.Next() {
		var seq int64
		var kind, roomID string
		var createdAt int64
		var msgID, keyUserID sql.NullString
		var keyVer sql.NullInt64
		var mSender, mMediaID, mEnv sql.NullString
		var mKvA, mKvB, mCreated, mRecalled sql.NullInt64

		if err := rows.Scan(&seq, &kind, &roomID, &createdAt, &msgID, &keyUserID, &keyVer,
			&mSender, &mKvA, &mKvB, &mMediaID, &mCreated, &mRecalled, &mEnv); err != nil {
			return EventsResponse{}, err
		}

		if len(resp.Events) >= limit {
			resp.HasMore = true
			break
		}

		item := EventItem{
			Seq:       strconv.FormatInt(seq, 10),
			Kind:      kind,
			RoomID:    roomID,
			CreatedAt: createdAt,
		}
		itemBytes := 128
		switch kind {
		case "message":
			em := &EventMessage{
				MessageID:   msgID.String,
				SenderID:    mSender.String,
				KeyVersionA: int(mKvA.Int64),
				KeyVersionB: int(mKvB.Int64),
				CreatedAt:   mCreated.Int64,
			}
			if mMediaID.Valid {
				v := mMediaID.String
				em.MediaID = &v
			}
			if mRecalled.Valid {
				v := mRecalled.Int64
				em.RecalledAt = &v
			} else if mEnv.Valid {
				var env Envelope
				if err := json.Unmarshal([]byte(mEnv.String), &env); err == nil {
					em.Envelope = &env
					itemBytes += len(mEnv.String)
				}
			}
			item.Message = em
			keyRefs[keyRef{ga.userAId, em.KeyVersionA}] = struct{}{}
			keyRefs[keyRef{ga.userBId, em.KeyVersionB}] = struct{}{}
		case "recalled":
			item.MessageID = msgID.String
		case "identity_changed":
			item.UserID = keyUserID.String
			item.KeyVersion = int(keyVer.Int64)
			keyRefs[keyRef{item.UserID, item.KeyVersion}] = struct{}{}
		}

		if len(resp.Events) > 0 && approxBytes+itemBytes > maxPageBytes {
			resp.HasMore = true
			break
		}
		approxBytes += itemBytes
		resp.Events = append(resp.Events, item)
		lastSeq = seq
	}
	if err := rows.Err(); err != nil {
		return EventsResponse{}, err
	}

	resp.NextAfterSeq = strconv.FormatInt(lastSeq, 10)
	for ref := range keyRefs {
		var pk string
		err := s.db.QueryRowContext(ctx, `SELECT public_key FROM private_chat_public_keys WHERE user_id=? AND key_version=?`,
			ref.userID, ref.ver).Scan(&pk)
		if err == nil {
			resp.PublicKeys = append(resp.PublicKeys, PublicKeyInfo{
				UserID:     ref.userID,
				KeyVersion: ref.ver,
				PublicKey:  pk,
			})
		}
	}
	return resp, nil
}

// Admin operations

func (s *Service) adminListRooms(ctx context.Context) ([]AdminRoom, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, user_a_id, user_b_id, gate_version, status, created_at, updated_at FROM private_chat_rooms ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminRoom{}
	for rows.Next() {
		var r AdminRoom
		if err := rows.Scan(&r.ID, &r.Name, &r.UserAId, &r.UserBId, &r.GateVersion, &r.Status, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Service) checkEntryCodeConflict(ctx context.Context, userA, userB, excludeRoomID, code string) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, entry_code_hash FROM private_chat_rooms
		WHERE (user_a_id IN (?,?) OR user_b_id IN (?,?)) AND id <> ?
	`, userA, userB, userA, userB, excludeRoomID)
	if err != nil {
		return err
	}
	type pair struct{ id, hash string }
	var list []pair
	for rows.Next() {
		var p pair
		if err := rows.Scan(&p.id, &p.hash); err != nil {
			rows.Close()
			return err
		}
		list = append(list, p)
	}
	rows.Close()
	for _, p := range list {
		if verifyEntryCode(p.hash, code) {
			return errConflict("entry_code_conflict", "同一成员的其他房间已使用相同暗号，请更换暗号")
		}
	}
	return nil
}

func resolveUserIDTx(ctx context.Context, tx *sql.Tx, input string) (string, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return "", errBad("用户标识不能为空")
	}
	var uid string
	if err := tx.QueryRowContext(ctx, `SELECT id FROM users WHERE id=? AND status='active'`, input).Scan(&uid); err == nil {
		return uid, nil
	}
	// Also allow phone (11-digit CN mobile or +E164) or email lookup via user_identities.
	candidates := []string{strings.ToLower(input)}
	digits := strings.NewReplacer(" ", "", "-", "").Replace(input)
	if len(digits) == 11 && digits[0] == '1' {
		candidates = append(candidates, "+86"+digits)
	} else if strings.HasPrefix(digits, "+") {
		candidates = append(candidates, digits)
	}
	for _, c := range candidates {
		err := tx.QueryRowContext(ctx, `
			SELECT u.id FROM user_identities i JOIN users u ON u.id=i.user_id
			WHERE i.normalized_value=? AND u.status='active'
		`, c).Scan(&uid)
		if err == nil {
			return uid, nil
		}
	}
	return "", errBad("找不到对应的已激活用户：" + input)
}

func (s *Service) adminCreateRoom(ctx context.Context, name, user1, user2, entryCode string) (AdminRoom, error) {
	user1 = strings.TrimSpace(user1)
	user2 = strings.TrimSpace(user2)
	name = strings.TrimSpace(name)
	entryCode = strings.TrimSpace(entryCode)
	if user1 == "" || user2 == "" {
		return AdminRoom{}, errBad("需要两个不同的用户")
	}
	if len(entryCode) < 2 || len(entryCode) > 128 {
		return AdminRoom{}, errBad("暗号长度需在 2 到 128 字符之间")
	}

	// Resolve identifiers (users.id, phone, or email) first.
	txResolve, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AdminRoom{}, err
	}
	resolvedA, errA := resolveUserIDTx(ctx, txResolve, user1)
	resolvedB, errB := resolveUserIDTx(ctx, txResolve, user2)
	_ = txResolve.Rollback()
	if errA != nil {
		return AdminRoom{}, errA
	}
	if errB != nil {
		return AdminRoom{}, errB
	}
	if resolvedA == resolvedB {
		return AdminRoom{}, errBad("需要两个不同的用户")
	}
	userA, userB := resolvedA, resolvedB
	if userA > userB {
		userA, userB = userB, userA
	}
	if err := s.checkEntryCodeConflict(ctx, userA, userB, "", entryCode); err != nil {
		return AdminRoom{}, err
	}
	hash := hashEntryCode(entryCode)
	nowUnix := s.now().Unix()
	id := randomID("rm_")

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AdminRoom{}, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `INSERT INTO private_chat_rooms(id, name, user_a_id, user_b_id, entry_code_hash, gate_version, status, created_at, updated_at) VALUES(?,?,?,?,?,1,'active',?,?)`,
		id, name, userA, userB, hash, nowUnix, nowUnix); err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return AdminRoom{}, errConflict("room_exists", "这两位用户之间已存在私密房间")
		}
		return AdminRoom{}, err
	}
	if err := tx.Commit(); err != nil {
		return AdminRoom{}, err
	}
	return AdminRoom{
		ID: id, Name: name, UserAId: userA, UserBId: userB,
		GateVersion: 1, Status: "active", CreatedAt: nowUnix, UpdatedAt: nowUnix,
	}, nil
}

func (s *Service) adminPatchRoom(ctx context.Context, roomID string, name, status, entryCode *string) (AdminRoom, error) {
	var r AdminRoom
	err := s.db.QueryRowContext(ctx, `SELECT id, name, user_a_id, user_b_id, gate_version, status, created_at, updated_at FROM private_chat_rooms WHERE id=?`, roomID).
		Scan(&r.ID, &r.Name, &r.UserAId, &r.UserBId, &r.GateVersion, &r.Status, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return AdminRoom{}, errNotFound("房间不存在")
	}
	if err != nil {
		return AdminRoom{}, err
	}

	var newHash *string
	bumpGate := false
	if name != nil {
		r.Name = strings.TrimSpace(*name)
	}
	if status != nil {
		st := strings.TrimSpace(*status)
		if st != "active" && st != "disabled" {
			return AdminRoom{}, errBad("状态仅支持 active 或 disabled")
		}
		if st != r.Status {
			r.Status = st
			bumpGate = true
		}
	}
	if entryCode != nil {
		code := strings.TrimSpace(*entryCode)
		if len(code) < 2 || len(code) > 128 {
			return AdminRoom{}, errBad("暗号长度需在 2 到 128 字符之间")
		}
		if err := s.checkEntryCodeConflict(ctx, r.UserAId, r.UserBId, roomID, code); err != nil {
			return AdminRoom{}, err
		}
		h := hashEntryCode(code)
		newHash = &h
		bumpGate = true
	}

	nowUnix := s.now().Unix()
	if bumpGate {
		r.GateVersion++
	}
	r.UpdatedAt = nowUnix

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AdminRoom{}, err
	}
	defer tx.Rollback()

	if newHash != nil {
		_, err = tx.ExecContext(ctx, `UPDATE private_chat_rooms SET name=?, status=?, entry_code_hash=?, gate_version=?, updated_at=? WHERE id=?`,
			r.Name, r.Status, *newHash, r.GateVersion, nowUnix, roomID)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE private_chat_rooms SET name=?, status=?, gate_version=?, updated_at=? WHERE id=?`,
			r.Name, r.Status, r.GateVersion, nowUnix, roomID)
	}
	if err != nil {
		return AdminRoom{}, err
	}
	if bumpGate {
		if _, err := tx.ExecContext(ctx, `DELETE FROM private_chat_grants WHERE room_id=?`, roomID); err != nil {
			return AdminRoom{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return AdminRoom{}, err
	}
	if bumpGate {
		s.hub.disconnectRoom(roomID)
	}
	return r, nil
}

func (s *Service) adminListPortals(ctx context.Context) ([]AdminPortal, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, theme_key, title, subtitle, custom_url, start_mmdd, end_mmdd, is_active, priority, updated_at FROM private_chat_portals ORDER BY priority DESC, updated_at DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminPortal{}
	for rows.Next() {
		var p AdminPortal
		var active int
		if err := rows.Scan(&p.ID, &p.ThemeKey, &p.Title, &p.Subtitle, &p.CustomURL, &p.StartMmdd, &p.EndMmdd, &active, &p.Priority, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.IsActive = active == 1
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Service) adminUpsertPortal(ctx context.Context, id string, in AdminPortal) (AdminPortal, error) {
	switch in.ThemeKey {
	case "default", "christmas", "valentine", "birthday", "custom":
	default:
		return AdminPortal{}, errBad("不支持的主题类型")
	}
	in.CustomURL = strings.TrimSpace(in.CustomURL)
	if !s.allowedPortalURL(in.CustomURL) {
		return AdminPortal{}, errBad("customUrl 必须是已批准的 HTTPS 静态彩蛋地址")
	}
	if in.ThemeKey == "custom" && in.CustomURL == "" {
		return AdminPortal{}, errBad("custom 主题必须提供 customUrl")
	}
	in.StartMmdd = strings.TrimSpace(in.StartMmdd)
	in.EndMmdd = strings.TrimSpace(in.EndMmdd)
	if (in.StartMmdd == "") != (in.EndMmdd == "") {
		return AdminPortal{}, errBad("起止日期需同时填写或同时留空")
	}
	if in.StartMmdd != "" && (!mmddRe.MatchString(in.StartMmdd) || !mmddRe.MatchString(in.EndMmdd)) {
		return AdminPortal{}, errBad("日期格式需为 MM-DD，例如 12-24")
	}
	if id == "" {
		id = randomID("ptl_")
	}
	in.ID = id
	in.UpdatedAt = s.now().Unix()
	activeInt := 0
	if in.IsActive {
		activeInt = 1
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO private_chat_portals(id, theme_key, title, subtitle, custom_url, start_mmdd, end_mmdd, is_active, priority, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET
			theme_key=excluded.theme_key, title=excluded.title, subtitle=excluded.subtitle,
			custom_url=excluded.custom_url, start_mmdd=excluded.start_mmdd, end_mmdd=excluded.end_mmdd,
			is_active=excluded.is_active, priority=excluded.priority, updated_at=excluded.updated_at
	`, in.ID, in.ThemeKey, strings.TrimSpace(in.Title), strings.TrimSpace(in.Subtitle), in.CustomURL, in.StartMmdd, in.EndMmdd, activeInt, in.Priority, in.UpdatedAt)
	if err != nil {
		return AdminPortal{}, err
	}
	return in, nil
}

// Cleanup removes expired grants and reauth proofs.
func (s *Service) Cleanup(ctx context.Context) error {
	nowUnix := s.now().Unix()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM private_chat_grants WHERE expires_at<=?`, nowUnix); err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM private_chat_reauth WHERE expires_at<=?`, nowUnix); err != nil {
		return err
	}
	return s.cleanupMediaObjects(ctx)
}

func (s *Service) debugString() string {
	return fmt.Sprintf("privatechat.Service")
}

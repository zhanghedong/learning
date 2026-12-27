package privatechat

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	mediaURLTTL       = 15 * time.Minute
	mediaOrphanTTL    = 24 * time.Hour
	maxPlainMediaSize = 50 * 1024 * 1024 // 50 MiB
	chunkSizeBytes    = 2 * 1024 * 1024  // 2 MiB
	// 8 + 50MiB + 20 * ceil(50MiB / 2MiB) = 52,429,308
	maxCiphertextSize = 8 + maxPlainMediaSize + 20*((maxPlainMediaSize+chunkSizeBytes-1)/chunkSizeBytes)
)

// MediaOSSConfig holds Aliyun OSS credentials for private chat encrypted blob storage.
type MediaOSSConfig struct {
	Endpoint        string
	Bucket          string
	AccessKeyID     string
	AccessKeySecret string
	HTTPClient      *http.Client
}

func (c *MediaOSSConfig) enabled() bool {
	return c != nil && c.Endpoint != "" && c.Bucket != "" && c.AccessKeyID != "" && c.AccessKeySecret != ""
}

func (c *MediaOSSConfig) client() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (c *MediaOSSConfig) signURL(method, objectKey, contentType string, extraCanonicalHeaders []string, expiresAt time.Time) string {
	exp := strconv.FormatInt(expiresAt.Unix(), 10)
	canonicalResource := "/" + c.Bucket + "/" + objectKey
	lines := []string{method, "", contentType, exp}
	lines = append(lines, extraCanonicalHeaders...)
	lines = append(lines, canonicalResource)
	stringToSign := strings.Join(lines, "\n")

	mac := hmac.New(sha1.New, []byte(c.AccessKeySecret))
	mac.Write([]byte(stringToSign))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	q := url.Values{}
	q.Set("OSSAccessKeyId", c.AccessKeyID)
	q.Set("Expires", exp)
	q.Set("Signature", sig)

	escaped := escapeObjectKey(objectKey)
	return fmt.Sprintf("https://%s.%s/%s?%s", c.Bucket, c.Endpoint, escaped, q.Encode())
}

func escapeObjectKey(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func (c *MediaOSSConfig) headObjectSize(ctx context.Context, objectKey string, now time.Time) (int64, bool, error) {
	u := c.signURL(http.MethodHead, objectKey, "", nil, now.Add(2*time.Minute))
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, u, nil)
	if err != nil {
		return 0, false, err
	}
	resp, err := c.client().Do(req)
	if err != nil {
		return 0, false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return 0, false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return 0, false, fmt.Errorf("oss head status %d", resp.StatusCode)
	}
	return resp.ContentLength, true, nil
}

func (c *MediaOSSConfig) deleteObject(ctx context.Context, objectKey string, now time.Time) error {
	u := c.signURL(http.MethodDelete, objectKey, "", nil, now.Add(2*time.Minute))
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, u, nil)
	if err != nil {
		return err
	}
	resp, err := c.client().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusNotFound {
		return nil
	}
	return fmt.Errorf("oss delete status %d", resp.StatusCode)
}

func (s *Service) handleMediaUploadURL(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	if !s.oss.enabled() {
		return &apiErr{503, "media_unavailable", "服务端尚未配置对象存储，媒体功能暂不可用"}
	}
	var in struct {
		MediaID        string `json:"mediaId"`
		CiphertextSize int64  `json:"ciphertextSize"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		return err
	}
	if in.CiphertextSize <= 8 || in.CiphertextSize > maxCiphertextSize {
		return &apiErr{413, "too_large", "加密媒体文件超出 50 MiB 上限"}
	}

	now := s.now()
	nowUnix := now.Unix()
	exp := now.Add(mediaURLTTL)
	expUnix := exp.Unix()

	var mediaID, ossKey string
	if strings.TrimSpace(in.MediaID) != "" {
		// Renewal of an existing reserved upload
		mediaID = strings.TrimSpace(in.MediaID)
		var state string
		var size int64
		err := s.db.QueryRowContext(r.Context(), `
			SELECT oss_key, state, ciphertext_size FROM private_chat_media
			WHERE id=? AND room_id=? AND uploader_id=?
		`, mediaID, ga.roomID, ga.principal.UserID).Scan(&ossKey, &state, &size)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound("媒体预留记录不存在")
		}
		if err != nil {
			return err
		}
		if state != "reserved" {
			return errConflict("media_conflict", "媒体状态不允许续签上传")
		}
		if size != in.CiphertextSize {
			return errBad("续签上传的密文大小与预留不一致")
		}
		if _, err := s.db.ExecContext(r.Context(), `UPDATE private_chat_media SET put_expires_at=?, updated_at=? WHERE id=?`, expUnix, nowUnix, mediaID); err != nil {
			return err
		}
	} else {
		mediaID = randomID("med_")
		ossKey = fmt.Sprintf("private-chat/%s/%s.enc", ga.roomID, mediaID)
		if _, err := s.db.ExecContext(r.Context(), `
			INSERT INTO private_chat_media(id, room_id, uploader_id, oss_key, ciphertext_size, state, put_expires_at, created_at, updated_at)
			VALUES(?, ?, ?, ?, ?, 'reserved', ?, ?, ?)
		`, mediaID, ga.roomID, ga.principal.UserID, ossKey, in.CiphertextSize, expUnix, nowUnix, nowUnix); err != nil {
			return err
		}
	}

	putURL := s.oss.signURL(
		http.MethodPut,
		ossKey,
		"application/octet-stream",
		[]string{"x-oss-forbid-overwrite:true"},
		exp,
	)
	return writeJSON(w, 200, map[string]any{
		"mediaId": mediaID,
		"putUrl":  putURL,
		"requiredHeaders": map[string]string{
			"Content-Type":           "application/octet-stream",
			"x-oss-forbid-overwrite": "true",
		},
		"expiresAt": expUnix,
	})
}

func (s *Service) handleMediaComplete(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	mediaID := r.PathValue("mediaId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	if !s.oss.enabled() {
		return &apiErr{503, "media_unavailable", "服务端尚未配置对象存储"}
	}

	var ossKey, state string
	var expectedSize int64
	err = s.db.QueryRowContext(r.Context(), `
		SELECT oss_key, state, ciphertext_size FROM private_chat_media
		WHERE id=? AND room_id=? AND uploader_id=?
	`, mediaID, ga.roomID, ga.principal.UserID).Scan(&ossKey, &state, &expectedSize)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound("媒体记录不存在")
	}
	if err != nil {
		return err
	}
	if state == "ready" || state == "attached" {
		return writeJSON(w, 200, map[string]string{"mediaId": mediaID, "state": state})
	}
	if state != "reserved" {
		return errConflict("media_conflict", "媒体状态不可确认")
	}

	// Verify object on OSS outside any SQLite transaction.
	actualSize, exists, err := s.oss.headObjectSize(r.Context(), ossKey, s.now())
	if err != nil {
		return &apiErr{502, "oss_error", "无法校验已上传的加密文件，请稍后重试"}
	}
	if !exists {
		return errConflict("media_conflict", "加密文件尚未上传完成")
	}
	if actualSize != expectedSize {
		return errConflict("media_conflict", "已上传加密文件大小与预期不符")
	}

	nowUnix := s.now().Unix()
	res, err := s.db.ExecContext(r.Context(), `
		UPDATE private_chat_media SET state='ready', updated_at=? WHERE id=? AND state='reserved'
	`, nowUnix, mediaID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		// Re-check idempotent concurrent complete
		_ = s.db.QueryRowContext(r.Context(), `SELECT state FROM private_chat_media WHERE id=?`, mediaID).Scan(&state)
		if state != "ready" && state != "attached" {
			return errConflict("media_conflict", "媒体状态已变更")
		}
		return writeJSON(w, 200, map[string]string{"mediaId": mediaID, "state": state})
	}
	return writeJSON(w, 200, map[string]string{"mediaId": mediaID, "state": "ready"})
}

func (s *Service) handleMediaDownloadURL(w http.ResponseWriter, r *http.Request) error {
	roomID := r.PathValue("roomId")
	mediaID := r.PathValue("mediaId")
	ga, err := s.authenticateGrant(r, roomID)
	if err != nil {
		return err
	}
	if !s.oss.enabled() {
		return &apiErr{503, "media_unavailable", "服务端尚未配置对象存储"}
	}

	var ossKey, state string
	var recalledAt sql.NullInt64
	err = s.db.QueryRowContext(r.Context(), `
		SELECT m.oss_key, m.state, msg.recalled_at
		FROM private_chat_media m
		JOIN private_chat_messages msg ON msg.room_id = m.room_id AND msg.media_id = m.id
		WHERE m.id=? AND m.room_id=?
	`, mediaID, ga.roomID).Scan(&ossKey, &state, &recalledAt)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound("媒体不存在或无权访问")
	}
	if err != nil {
		return err
	}
	if state != "attached" || recalledAt.Valid {
		return errNotFound("媒体已撤回或不可访问")
	}

	exp := s.now().Add(mediaURLTTL)
	getURL := s.oss.signURL(http.MethodGet, ossKey, "", nil, exp)
	return writeJSON(w, 200, map[string]any{
		"getUrl":    getURL,
		"expiresAt": exp.Unix(),
	})
}

func (s *Service) cleanupMediaObjects(ctx context.Context) error {
	if !s.oss.enabled() {
		return nil
	}
	now := s.now()
	nowUnix := now.Unix()
	orphanCutoff := now.Add(-mediaOrphanTTL).Unix()

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, oss_key FROM private_chat_media
		WHERE (state='delete_pending' AND put_expires_at<=?)
		   OR (state IN ('reserved','ready') AND updated_at<=? AND put_expires_at<=?)
		LIMIT 50
	`, nowUnix, orphanCutoff, nowUnix)
	if err != nil {
		return err
	}
	type item struct{ id, key string }
	var targets []item
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.key); err != nil {
			rows.Close()
			return err
		}
		targets = append(targets, it)
	}
	rows.Close()

	for _, it := range targets {
		if err := s.oss.deleteObject(ctx, it.key, now); err != nil {
			slog.Warn("privatechat oss cleanup failed", "media_id", it.id, "error", err)
			continue
		}
		_, _ = s.db.ExecContext(ctx, `UPDATE private_chat_media SET state='deleted', updated_at=? WHERE id=?`, nowUnix, it.id)
	}
	return nil
}

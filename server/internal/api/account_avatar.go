package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"image/jpeg"
	"io"
	"net/http"
	"time"
)

const (
	maxAvatarBytes = 128 * 1024
	maxAvatarSide  = 256
	avatarMIME     = "image/jpeg"
)

type accountAvatar struct {
	JPEG []byte `json:"jpeg"`
}

func (s *Server) requestAvatarObject(ctx context.Context, method, userID string, jpeg []byte) (*http.Response, error) {
	if s.config.OSS == nil {
		return nil, &apiError{503, "oss_not_configured", "头像存储尚未配置"}
	}
	key := fmt.Sprintf("avatars/%s/avatar.jpg", userID)
	expires := time.Now().Add(time.Minute)
	contentType, acl := "", ""
	if method == http.MethodPut {
		contentType, acl = avatarMIME, "private"
	}
	signedURL := s.config.OSS.signOSSURLWithACL(method, key, contentType, acl, expires)
	req, err := http.NewRequestWithContext(ctx, method, signedURL, bytes.NewReader(jpeg))
	if err != nil {
		return nil, err
	}
	if method == http.MethodPut {
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("x-oss-object-acl", acl)
	}
	response, err := s.avatarOSSClient.Do(req)
	if err != nil {
		return nil, avatarStorageFailure()
	}
	return response, nil
}

func avatarStorageFailure() error {
	return &apiError{502, "avatar_storage_failed", "头像存储暂不可用，请稍后重试"}
}

func (s *Server) getAccountAvatar(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	response, err := s.requestAvatarObject(r.Context(), http.MethodGet, p.user.ID, nil)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		var result struct{ Code string }
		if err := xml.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&result); err == nil && result.Code == "NoSuchKey" {
			return send(w, http.StatusOK, accountAvatar{})
		}
	}
	if response.StatusCode != http.StatusOK {
		return avatarStorageFailure()
	}
	image, err := io.ReadAll(io.LimitReader(response.Body, maxAvatarBytes+1))
	if err != nil || len(image) == 0 || len(image) > maxAvatarBytes {
		return avatarStorageFailure()
	}
	return send(w, http.StatusOK, accountAvatar{JPEG: image})
}

func (s *Server) putAccountAvatar(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	if p.user.MustChangePassword {
		return &apiError{403, "password_change_required", "请先修改初始密码，再更新头像"}
	}

	var avatar accountAvatar
	requestLimit := int64(base64.StdEncoding.EncodedLen(maxAvatarBytes) + 256)
	if err := decodeWithLimit(w, r, &avatar, requestLimit); err != nil {
		return err
	}
	if len(avatar.JPEG) > maxAvatarBytes {
		return &apiError{413, "too_large", "头像不能超过 128 KB"}
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(avatar.JPEG))
	if err != nil || config.Width < 1 || config.Height < 1 ||
		config.Width > maxAvatarSide || config.Height > maxAvatarSide {
		return bad("请上传最长边不超过 256 像素的 JPEG 头像")
	}
	if _, err := jpeg.Decode(bytes.NewReader(avatar.JPEG)); err != nil {
		return bad("头像图片已损坏，请重新选择")
	}
	response, err := s.requestAvatarObject(r.Context(), http.MethodPut, p.user.ID, avatar.JPEG)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return avatarStorageFailure()
	}
	return send(w, http.StatusOK, map[string]bool{"ok": true})
}

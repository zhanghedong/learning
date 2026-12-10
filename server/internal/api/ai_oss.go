package api

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type OSSConfig struct {
	Endpoint        string // e.g. oss-cn-hangzhou.aliyuncs.com
	Bucket          string
	AccessKeyID     string
	AccessKeySecret string
	PublicBaseURL   string // optional custom domain / CDN; if empty, signs private GET URL
}

func (c *OSSConfig) validate() error {
	c.Endpoint = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(c.Endpoint, "https://"), "http://"))
	c.Endpoint = strings.TrimSuffix(c.Endpoint, "/")
	c.Bucket = strings.TrimSpace(c.Bucket)
	c.AccessKeyID = strings.TrimSpace(c.AccessKeyID)
	c.AccessKeySecret = strings.TrimSpace(c.AccessKeySecret)
	c.PublicBaseURL = strings.TrimSuffix(strings.TrimSpace(c.PublicBaseURL), "/")
	if c.Endpoint == "" || c.Bucket == "" || c.AccessKeyID == "" || c.AccessKeySecret == "" {
		return errors.New("OSS_ENDPOINT, OSS_BUCKET, OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET must all be set")
	}
	return nil
}

// signOSSURL generates an Aliyun OSS V1 presigned URL using pure Go stdlib.
func (c *OSSConfig) signOSSURL(method, objectKey, contentType string, expiresAt time.Time) string {
	return c.signOSSURLWithACL(method, objectKey, contentType, "", expiresAt)
}

func (c *OSSConfig) signOSSURLWithACL(method, objectKey, contentType, acl string, expiresAt time.Time) string {
	exp := strconv.FormatInt(expiresAt.Unix(), 10)
	canonicalResource := "/" + c.Bucket + "/" + objectKey
	stringToSign := strings.Join([]string{
		method,
		"", // Content-MD5
		contentType,
		exp,
	}, "\n")
	if acl != "" {
		stringToSign += "\nx-oss-object-acl:" + acl
	}
	stringToSign += "\n" + canonicalResource

	mac := hmac.New(sha1.New, []byte(c.AccessKeySecret))
	mac.Write([]byte(stringToSign))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	q := url.Values{}
	q.Set("OSSAccessKeyId", c.AccessKeyID)
	q.Set("Expires", exp)
	q.Set("Signature", sig)

	return fmt.Sprintf("https://%s.%s/%s?%s", c.Bucket, c.Endpoint, escapeOSSKey(objectKey), q.Encode())
}

func escapeOSSKey(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func allowedImageExt(contentType string) (string, string, bool) {
	switch strings.ToLower(strings.TrimSpace(contentType)) {
	case "image/jpeg", "image/jpg":
		return ".jpg", "image/jpeg", true
	case "image/png":
		return ".png", "image/png", true
	case "image/webp":
		return ".webp", "image/webp", true
	default:
		return "", "", false
	}
}

func (s *Server) aiPresignUpload(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	if s.config.OSS == nil {
		return &apiError{503, "oss_not_configured", "尚未配置阿里云 OSS，请联系管理员开启图片上传"}
	}
	var in struct {
		ContentType string `json:"contentType"`
		SizeBytes   int64  `json:"sizeBytes"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	ext, normalizedCT, ok := allowedImageExt(in.ContentType)
	if !ok {
		return bad("仅支持 JPEG、PNG 或 WebP 图片")
	}
	if in.SizeBytes < 0 || in.SizeBytes > 10*1024*1024 {
		return bad("单张图片大小不能超过 10MB")
	}

	now := time.Now().UTC()
	objectKey := fmt.Sprintf("tutor/%s/%s/%s%s", p.user.ID, now.Format("20060102"), randomToken()[:16], ext)

	putExpiry := now.Add(5 * time.Minute)
	uploadURL := s.config.OSS.signOSSURL(http.MethodPut, objectKey, normalizedCT, putExpiry)

	var viewURL string
	if s.config.OSS.PublicBaseURL != "" {
		viewURL = s.config.OSS.PublicBaseURL + "/" + escapeOSSKey(objectKey)
	} else {
		viewURL = s.config.OSS.signOSSURL(http.MethodGet, objectKey, "", now.Add(7*24*time.Hour))
	}

	return send(w, 200, map[string]any{
		"uploadUrl":   uploadURL,
		"viewUrl":     viewURL,
		"objectKey":   objectKey,
		"contentType": normalizedCT,
		"expiresIn":   300,
	})
}

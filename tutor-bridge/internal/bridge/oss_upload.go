package bridge

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type OSSUploader struct {
	Endpoint        string
	Bucket          string
	AccessKeyID     string
	AccessKeySecret string
	PublicBaseURL   string
	HTTPClient      *http.Client
}

func NewOSSUploader(endpoint, bucket, accessKeyID, accessKeySecret, publicBaseURL string) *OSSUploader {
	endpoint = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(endpoint), "https://"), "http://"), "/")
	bucket = strings.TrimSpace(bucket)
	accessKeyID = strings.TrimSpace(accessKeyID)
	accessKeySecret = strings.TrimSpace(accessKeySecret)
	publicBaseURL = strings.TrimSuffix(strings.TrimSpace(publicBaseURL), "/")
	if endpoint == "" || bucket == "" || accessKeyID == "" || accessKeySecret == "" {
		return nil
	}
	return &OSSUploader{
		Endpoint:        endpoint,
		Bucket:          bucket,
		AccessKeyID:     accessKeyID,
		AccessKeySecret: accessKeySecret,
		PublicBaseURL:   publicBaseURL,
		HTTPClient:      &http.Client{Timeout: 20 * time.Second},
	}
}

func (u *OSSUploader) signURL(method, objectKey, contentType string, expiresAt time.Time) string {
	exp := strconv.FormatInt(expiresAt.Unix(), 10)
	canonicalResource := "/" + u.Bucket + "/" + objectKey
	stringToSign := strings.Join([]string{method, "", contentType, exp, canonicalResource}, "\n")

	mac := hmac.New(sha1.New, []byte(u.AccessKeySecret))
	mac.Write([]byte(stringToSign))
	sig := base64.StdEncoding.EncodeToString(mac.Sum(nil))

	q := url.Values{}
	q.Set("OSSAccessKeyId", u.AccessKeyID)
	q.Set("Expires", exp)
	q.Set("Signature", sig)

	return fmt.Sprintf("https://%s.%s/%s?%s", u.Bucket, u.Endpoint, escapeOSSPath(objectKey), q.Encode())
}

func escapeOSSPath(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

func contentTypeForExt(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".png":
		return "image/png", true
	case ".jpg", ".jpeg":
		return "image/jpeg", true
	case ".webp":
		return "image/webp", true
	default:
		return "", false
	}
}

// UploadGeneratedImages scans outDir for tool-generated plots/diagrams (up to 4 images)
// and uploads them to Aliyun OSS, returning signed view URLs.
func (u *OSSUploader) UploadGeneratedImages(ctx context.Context, taskID, outDir string) ([]string, error) {
	if u == nil {
		return nil, nil
	}
	entries, err := os.ReadDir(outDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })

	client := u.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}

	var urls []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		ct, ok := contentTypeForExt(filepath.Ext(entry.Name()))
		if !ok {
			continue
		}
		fullPath := filepath.Join(outDir, entry.Name())
		info, err := entry.Info()
		if err != nil || info.Size() <= 0 || info.Size() > 10*1024*1024 {
			continue
		}
		data, err := os.ReadFile(fullPath)
		if err != nil {
			return urls, err
		}

		now := time.Now().UTC()
		objectKey := fmt.Sprintf("tutor/out/%s/%s/%s", now.Format("20060102"), sanitizeID(taskID), entry.Name())
		putURL := u.signURL(http.MethodPut, objectKey, ct, now.Add(5*time.Minute))

		req, err := http.NewRequestWithContext(ctx, http.MethodPut, putURL, bytes.NewReader(data))
		if err != nil {
			return urls, err
		}
		req.Header.Set("Content-Type", ct)
		resp, err := client.Do(req)
		if err != nil {
			return urls, err
		}
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return urls, fmt.Errorf("oss put %s failed: HTTP %d", objectKey, resp.StatusCode)
		}

		var viewURL string
		if u.PublicBaseURL != "" {
			viewURL = u.PublicBaseURL + "/" + escapeOSSPath(objectKey)
		} else {
			viewURL = u.signURL(http.MethodGet, objectKey, "", now.Add(7*24*time.Hour))
		}
		urls = append(urls, viewURL)
		if len(urls) >= 4 {
			break
		}
	}
	return urls, nil
}

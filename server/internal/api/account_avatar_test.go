package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
)

type avatarTestTransport func(*http.Request) (*http.Response, error)

func (transport avatarTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func attachAvatarStorage(t *testing.T, f *fixture, allowedKeys ...string) {
	t.Helper()
	const signingKey = "fake-test-signing-key"
	f.s.config.OSS = &OSSConfig{Bucket: "test-bucket", Endpoint: "oss.example.test", AccessKeyID: "fake-test-key", AccessKeySecret: signingKey}
	var mu sync.Mutex
	objects := make(map[string]string)
	for _, key := range allowedKeys {
		objects[key] = ""
	}
	f.s.avatarOSSClient.Transport = avatarTestTransport(func(r *http.Request) (*http.Response, error) {
		mu.Lock()
		defer mu.Unlock()
		res := func(status int, body string) *http.Response {
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}
		}
		image, ok := objects[r.URL.Path]
		if !ok || r.URL.Host != "test-bucket.oss.example.test" || r.URL.Scheme != "https" {
			t.Errorf("unexpected storage request: %s %s", r.Method, r.URL.Path)
			return res(http.StatusBadRequest, ""), nil
		}
		contentType := r.Header.Get("Content-Type")
		canonical := r.Method + "\n\n" + contentType + "\n" + r.URL.Query().Get("Expires") + "\n"
		if r.Method == http.MethodPut {
			if acl := r.Header.Get("x-oss-object-acl"); acl != "private" || contentType != avatarMIME {
				t.Error("avatar uploads must be private JPEG objects")
			}
			canonical += "x-oss-object-acl:private\n"
		}
		canonical += "/test-bucket" + r.URL.Path
		mac := hmac.New(sha1.New, []byte(signingKey))
		mac.Write([]byte(canonical))
		if query := r.URL.Query(); query.Get("OSSAccessKeyId") != "fake-test-key" || query.Get("Signature") != base64.StdEncoding.EncodeToString(mac.Sum(nil)) {
			t.Error("unexpected storage signature")
		}
		switch r.Method {
		case http.MethodPut:
			raw, err := io.ReadAll(r.Body)
			r.Body.Close()
			if err != nil || len(raw) == 0 {
				t.Error("expected binary avatar")
				return res(http.StatusBadRequest, ""), nil
			}
			objects[r.URL.Path] = string(raw)
			return res(http.StatusOK, ""), nil
		case http.MethodGet:
			if image == "" {
				return res(http.StatusNotFound, "<Error><Code>NoSuchKey</Code></Error>"), nil
			}
			return res(http.StatusOK, image), nil
		default:
			return res(http.StatusMethodNotAllowed, ""), nil
		}
	})
}

func makeAvatarJPEG(t *testing.T, width, height int, red uint8) []byte {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < picture.Bounds().Dy(); y++ {
		for x := 0; x < picture.Bounds().Dx(); x++ {
			picture.SetRGBA(x, y, color.RGBA{R: red, A: 255})
		}
	}
	var buffer bytes.Buffer
	if err := jpeg.Encode(&buffer, picture, nil); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func TestAccountAvatarUploadAndIsolation(t *testing.T) {
	f := setup(t)
	f.register("avatar-one@example.com")
	f.register("avatar-two@example.com")
	firstLogin := f.login("avatar-one@example.com", "test-password-123")
	secondLogin := f.login("avatar-two@example.com", "test-password-123")
	first, second := firstLogin["token"].(string), secondLogin["token"].(string)
	firstKey := "/avatars/" + firstLogin["user"].(map[string]any)["id"].(string) + "/avatar.jpg"
	secondKey := "/avatars/" + secondLogin["user"].(map[string]any)["id"].(string) + "/avatar.jpg"
	attachAvatarStorage(t, f, firstKey, secondKey)

	const path = "/api/v1/me/avatar"
	original := accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide, maxAvatarSide, 65)}
	replacement := accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide, maxAvatarSide, 180)}
	f.request(http.MethodGet, path, "", nil, http.StatusUnauthorized)
	f.request(http.MethodPut, path, "", original, http.StatusUnauthorized)
	if avatar := f.request(http.MethodGet, path, first, nil, 200); avatar["jpeg"] != nil {
		t.Fatal("new account should have no avatar")
	}

	f.request(http.MethodPut, path, first, original, 200)
	f.request(http.MethodPut, path, first, replacement, 200)
	otherSession := f.login("avatar-one@example.com", "test-password-123")["token"].(string)
	if avatar := f.request(http.MethodGet, path, otherSession, nil, 200); avatar["jpeg"] != base64.StdEncoding.EncodeToString(replacement.JPEG) {
		t.Fatal("updated avatar should be readable from another session of the same account")
	}
	if avatar := f.request(http.MethodGet, path, second, nil, 200); avatar["jpeg"] != nil {
		t.Fatal("second account should not see the uploaded avatar")
	}

	f.request(http.MethodPut, path, otherSession, map[string]any{"jpeg": original.JPEG, "userId": "other"}, 400)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: []byte("not an image")}, 400)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: original.JPEG[:len(original.JPEG)-10]}, 400)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide+1, maxAvatarSide, 20)}, 400)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide, maxAvatarSide+1, 20)}, 400)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: make([]byte, maxAvatarBytes+1)}, 413)
	f.request(http.MethodPut, path, otherSession, accountAvatar{JPEG: make([]byte, maxAvatarBytes*2)}, 413)
	if avatar := f.request(http.MethodGet, path, first, nil, 200); avatar["jpeg"] != base64.StdEncoding.EncodeToString(replacement.JPEG) {
		t.Fatal("rejected upload should leave the previous avatar in place")
	}
}

func TestAccountAvatarRequiresChangingInitialPassword(t *testing.T) {
	f := setup(t)
	const email = "initial-password-avatar@example.com"
	const password = "initial-password-123"
	if err := CreateUser(context.Background(), f.db, email, password, true); err != nil {
		t.Fatal(err)
	}
	token := f.login(email, password)["token"].(string)
	avatar := accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide, maxAvatarSide, 65)}
	result := f.request(http.MethodPut, "/api/v1/me/avatar", token, avatar, http.StatusForbidden)
	if result["error"].(map[string]any)["code"] != "password_change_required" {
		t.Fatal("expected password_change_required")
	}
}

func TestAccountAvatarStorageFailures(t *testing.T) {
	f := setup(t)
	f.register("avatar-storage@example.com")
	token := f.login("avatar-storage@example.com", "test-password-123")["token"].(string)
	const path = "/api/v1/me/avatar"
	avatar := accountAvatar{JPEG: makeAvatarJPEG(t, maxAvatarSide, maxAvatarSide, 65)}
	f.request(http.MethodGet, path, token, nil, http.StatusServiceUnavailable)
	f.request(http.MethodPut, path, token, avatar, http.StatusServiceUnavailable)

	attachAvatarStorage(t, f)
	for _, response := range []struct {
		status int
		body   string
	}{
		{http.StatusForbidden, "<Error><Code>AccessDenied</Code></Error>"},
		{http.StatusNotFound, "<Error><Code>NoSuchBucket</Code></Error>"},
		{http.StatusOK, strings.Repeat("a", maxAvatarBytes+1)},
	} {
		f.s.avatarOSSClient.Transport = avatarTestTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: response.status, Body: io.NopCloser(strings.NewReader(response.body))}, nil
		})
		f.request(http.MethodGet, path, token, nil, http.StatusBadGateway)
		if response.status != http.StatusOK {
			f.request(http.MethodPut, path, token, avatar, http.StatusBadGateway)
		}
	}
}

package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const androidReleasesPath = "/api/v1/admin/android-releases"

func uploadAndroidTestAPK(t *testing.T, f *fixture, token string, apk io.Reader, status int) {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("notes", "修复显示"); err != nil {
		t.Fatal(err)
	}
	part, err := form.CreateFormFile("apk", "release.apk")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.Copy(part, apk); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, androidReleasesPath, &body)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", form.FormDataContentType())
	rec := httptest.NewRecorder()
	f.handler.ServeHTTP(rec, req)
	if rec.Code != status {
		t.Fatalf("upload: got %d want %d: %s", rec.Code, status, rec.Body.String())
	}
}

func TestAndroidReleaseUploadAndHistory(t *testing.T) {
	f := setup(t)
	f.s.config.AndroidReleaseDir, f.s.config.AndroidBuildTools = t.TempDir(), t.TempDir()
	dir, tools := f.s.config.AndroidReleaseDir, f.s.config.AndroidBuildTools
	parent := "release-parent@example.com"
	if err := CreateUserWithRole(context.Background(), f.db, parent, "test-password-123", false, "parent"); err != nil {
		t.Fatal(err)
	}
	token := f.login(parent, "test-password-123")["token"].(string)
	f.register("release-student@example.com")
	student := f.login("release-student@example.com", "test-password-123")["token"].(string)
	f.request("GET", androidReleasesPath, "", nil, 401)
	uploadAndroidTestAPK(t, f, student, strings.NewReader("invalid"), 403)

	legacy := []byte(`{"versionCode":5,"versionName":"0.1.4","notes":"已有版本"}`)
	if err := os.WriteFile(filepath.Join(dir, "latest.json"), legacy, 0644); err != nil {
		t.Fatal(err)
	}
	apksigner := filepath.Join(tools, "apksigner")
	verifiedOutput := "#!/bin/sh\ncat <<'EOF'\nVerified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate SHA-256 digest: "
	if err := os.WriteFile(apksigner, []byte(verifiedOutput+strings.Repeat("0", 64)+"\nEOF\n"), 0755); err != nil {
		t.Fatal(err)
	}
	aapt := "#!/bin/sh\nprintf \"package: name='me.studynote.review' versionCode='7' versionName='0.1.6'\\n\"\n"
	if err := os.WriteFile(filepath.Join(tools, "aapt"), []byte(aapt), 0755); err != nil {
		t.Fatal(err)
	}

	revision := strings.Repeat("ab", 20)
	var apk bytes.Buffer
	archive := zip.NewWriter(&apk)
	config, err := archive.Create("assets/app.config")
	if err != nil {
		t.Fatal(err)
	}
	if err = json.NewEncoder(config).Encode(map[string]any{
		"extra": map[string]any{"buildRevision": revision, "defaultApiUrl": "https://review.studynote.me"},
	}); err != nil {
		t.Fatal(err)
	}
	if err = archive.Close(); err != nil {
		t.Fatal(err)
	}
	uploadAndroidTestAPK(t, f, token, bytes.NewReader(apk.Bytes()), 400)
	manifest, err := os.ReadFile(filepath.Join(dir, "latest.json"))
	if err != nil || !bytes.Equal(manifest, legacy) {
		t.Fatalf("invalid upload changed public manifest: %s, %v", manifest, err)
	}

	if err = os.WriteFile(apksigner, []byte(verifiedOutput+androidSigningDigest+"\nEOF\n"), 0755); err != nil {
		t.Fatal(err)
	}
	uploadAndroidTestAPK(t, f, token, bytes.NewReader(apk.Bytes()), 200)
	uploadAndroidTestAPK(t, f, token, bytes.NewReader(apk.Bytes()), 200)
	different := append(bytes.Clone(apk.Bytes()), byte(0))
	uploadAndroidTestAPK(t, f, token, bytes.NewReader(different), 409)

	latest, err := f.s.readAndroidManifest()
	if err != nil || latest.VersionCode != 7 || latest.VersionName != "0.1.6" ||
		latest.Revision != revision || latest.Notes != "修复显示" ||
		len(latest.Previous) != 1 || latest.Previous[0].VersionCode != 5 {
		t.Fatalf("unexpected manifest: %+v, %v", latest, err)
	}
	download, err := os.ReadFile(filepath.Join(dir, "review-7.apk"))
	if err != nil || !bytes.Equal(download, apk.Bytes()) {
		t.Fatalf("published APK mismatch: %v", err)
	}
	out := f.request("GET", androidReleasesPath, token, nil, 200)
	if out["enabled"] != true || len(out["releases"].([]any)) != 2 {
		t.Fatalf("unexpected version history: %v", out)
	}
}

func TestAndroidPublishSignedReleaseAPK(t *testing.T) {
	apk, tools := os.Getenv("REVIEW_TEST_RELEASE_APK"), os.Getenv("REVIEW_TEST_ANDROID_BUILD_TOOLS")
	if apk == "" || tools == "" {
		t.Skip("requires an officially signed release APK and Android SDK Build Tools")
	}
	f := setup(t)
	f.s.config.AndroidReleaseDir, f.s.config.AndroidBuildTools = t.TempDir(), tools
	parent := "signed-release@example.com"
	if err := CreateUserWithRole(t.Context(), f.db, parent, "test-password-123", false, "parent"); err != nil {
		t.Fatal(err)
	}
	token := f.login(parent, "test-password-123")["token"].(string)
	file, err := os.Open(apk)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	uploadAndroidTestAPK(t, f, token, file, 200)
	release, err := f.s.readAndroidManifest()
	if err != nil {
		t.Fatal(err)
	}
	same, err := androidAPKMatches(apk, release.SHA256)
	if err != nil || !same || release.VersionCode < 1 {
		t.Fatalf("published metadata does not match the input APK: %+v, %v", release, err)
	}
	t.Logf("verified Android %s (%d) from %s", release.VersionName, release.VersionCode, release.Revision)
}

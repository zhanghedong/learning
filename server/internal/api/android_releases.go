package api

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxAPKSize            = 200 << 20
	androidSigningDigest  = "fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c"
	androidAPKContentType = "application/vnd.android.package-archive"
	androidOSSDownloadTTL = 30 * time.Minute
)

var (
	androidPackageLine   = regexp.MustCompile(`(?m)^package: name='me\.studynote\.review' versionCode='([0-9]+)' versionName='([^'\r\n]+)'`)
	androidSigners       = regexp.MustCompile(`(?m)^Signer #([0-9]+) certificate SHA-256 digest: ([0-9a-fA-F]{64})\r?$`)
	androidBuildRevision = regexp.MustCompile(`^[0-9a-f]{40}$`)
	androidSigningScheme = regexp.MustCompile(`(?m)^Verified using v(2|3|3\.1) scheme \([^\r\n]*\): true\r?$`)
	androidAPKFilename   = regexp.MustCompile(`^review-([1-9][0-9]*)\.apk$`)
	androidOSSHTTPClient = &http.Client{Timeout: 5 * time.Minute}
)

type androidRelease struct {
	VersionCode int    `json:"versionCode"`
	VersionName string `json:"versionName"`
	Notes       string `json:"notes"`
	Revision    string `json:"revision,omitempty"`
	SHA256      string `json:"sha256,omitempty"`
	OSSKey      string `json:"ossKey,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
}

type androidReleaseManifest struct {
	androidRelease
	Previous []androidRelease `json:"previous,omitempty"`
}

func (s *Server) androidReleaseRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/android-releases", s.wrap(s.adminListAndroidReleases))
	mux.HandleFunc("POST /api/v1/admin/android-releases", s.wrap(s.adminPublishAndroidRelease))
	mux.HandleFunc("GET /downloads/android/{file}", s.downloadAndroidAPK)
}

func (s *Server) readAndroidManifest() (androidReleaseManifest, error) {
	var manifest androidReleaseManifest
	raw, err := os.ReadFile(filepath.Join(s.config.AndroidReleaseDir, "latest.json"))
	if errors.Is(err, os.ErrNotExist) {
		return manifest, nil
	}
	if err != nil {
		return manifest, err
	}
	err = json.Unmarshal(raw, &manifest)
	return manifest, err
}

func (s *Server) adminListAndroidReleases(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	releases := []androidRelease{}
	enabled := s.config.AndroidReleaseDir != "" && s.config.AndroidBuildTools != ""
	if s.config.AndroidReleaseDir != "" {
		manifest, err := s.readAndroidManifest()
		if err != nil {
			return err
		}
		if manifest.VersionCode > 0 {
			releases = append(append(releases, manifest.androidRelease), manifest.Previous...)
		}
	}
	return send(w, http.StatusOK, map[string]any{"enabled": enabled, "releases": releases})
}

func (s *Server) adminPublishAndroidRelease(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	dir, buildTools := s.config.AndroidReleaseDir, s.config.AndroidBuildTools
	if dir == "" || buildTools == "" {
		return &apiError{503, "release_disabled", "Android 发布服务尚未配置"}
	}
	if !s.androidReleaseMu.TryLock() {
		return &apiError{409, "release_in_progress", "另一个 Android 版本正在发布"}
	}
	defer s.androidReleaseMu.Unlock()

	control := http.NewResponseController(w)
	deadline := time.Now().Add(2 * time.Minute)
	_ = control.SetReadDeadline(deadline)
	_ = control.SetWriteDeadline(deadline)
	ctx, cancel := context.WithDeadline(r.Context(), deadline)
	defer cancel()
	r.Body = http.MaxBytesReader(w, r.Body, maxAPKSize+32*1024)
	form, err := r.MultipartReader()
	if err != nil {
		return bad("请选择 APK 并填写更新说明")
	}
	notesPart, err := form.NextPart()
	if err != nil || notesPart.FormName() != "notes" || notesPart.FileName() != "" {
		return bad("缺少更新说明字段")
	}
	notes, err := io.ReadAll(io.LimitReader(notesPart, 8001))
	if err != nil || len(notes) > 8000 || !utf8.Valid(notes) || len(utf16.Encode([]rune(string(notes)))) > 2000 {
		return bad("更新说明最多 2000 字")
	}
	apkPart, err := form.NextPart()
	if err != nil || apkPart.FormName() != "apk" || !strings.EqualFold(filepath.Ext(apkPart.FileName()), ".apk") {
		return bad("请选择 APK 安装包")
	}
	upload, err := os.CreateTemp(dir, ".apk-upload-*")
	if err != nil {
		return err
	}
	defer os.Remove(upload.Name())
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(upload, hash), io.LimitReader(apkPart, maxAPKSize+1))
	var syncErr error
	if copyErr == nil && size > 0 && size <= maxAPKSize {
		syncErr = upload.Sync()
	}
	closeErr := upload.Close()
	if size > maxAPKSize {
		return &apiError{413, "apk_too_large", "APK 大小不能超过 200 MB"}
	}
	if copyErr != nil || size == 0 {
		return bad("APK 上传不完整")
	}
	if err = errors.Join(syncErr, closeErr); err != nil {
		return err
	}
	if _, err = form.NextPart(); !errors.Is(err, io.EOF) {
		return bad("只接受一个 APK 安装包")
	}

	release, err := inspectAndroidAPK(ctx, buildTools, upload.Name())
	if err != nil {
		return err
	}
	release.Notes = strings.TrimSpace(string(notes))
	release.SHA256 = hex.EncodeToString(hash.Sum(nil))
	release.PublishedAt = time.Now().UTC().Format(time.RFC3339)
	saved, err := s.publishAndroidRelease(ctx, upload.Name(), release)
	if err != nil {
		return err
	}
	return send(w, http.StatusOK, saved)
}

func inspectAndroidAPK(ctx context.Context, buildTools, apk string) (androidRelease, error) {
	var release androidRelease
	for _, tool := range []string{"apksigner", "aapt"} {
		if _, err := exec.LookPath(filepath.Join(buildTools, tool)); err != nil {
			return release, &apiError{503, "apk_verifier_unavailable", "服务器 APK 校验工具不可用"}
		}
	}
	signature, err := exec.CommandContext(ctx, filepath.Join(buildTools, "apksigner"), "verify", "--verbose", "--print-certs", apk).Output()
	if err != nil {
		return release, bad("APK 签名验证失败")
	}
	signers := androidSigners.FindAllSubmatch(signature, 2)
	if !androidSigningScheme.Match(signature) || len(signers) != 1 || string(signers[0][1]) != "1" ||
		!strings.EqualFold(string(signers[0][2]), androidSigningDigest) {
		return release, bad("APK 签名与竹简正式版本不一致")
	}
	badging, err := exec.CommandContext(ctx, filepath.Join(buildTools, "aapt"), "dump", "badging", apk).Output()
	if err != nil {
		return release, bad("无法读取 APK 的包名和版本")
	}
	match := androidPackageLine.FindSubmatch(badging)
	if match == nil {
		return release, bad("APK 包名与竹简正式版本不一致")
	}
	code, err := strconv.Atoi(string(match[1]))
	name := strings.TrimSpace(string(match[2]))
	if err != nil || code < 1 || code > 2_100_000_000 || name == "" || utf8.RuneCountInString(name) > 32 {
		return release, bad("APK 版本号不符合发布要求")
	}
	archive, err := zip.OpenReader(apk)
	if err != nil {
		return release, bad("无法读取 APK 构建信息")
	}
	defer archive.Close()
	file, err := archive.Open("assets/app.config")
	if err != nil {
		return release, bad("APK 缺少构建信息")
	}
	defer file.Close()
	var config struct {
		Extra struct {
			BuildRevision string `json:"buildRevision"`
			DefaultAPIURL string `json:"defaultApiUrl"`
			AllowLocalAPI bool   `json:"allowLocalApi"`
		} `json:"extra"`
	}
	err = json.NewDecoder(io.LimitReader(file, 256*1024)).Decode(&config)
	if err != nil || !androidBuildRevision.MatchString(config.Extra.BuildRevision) ||
		config.Extra.DefaultAPIURL != "https://review.studynote.me" || config.Extra.AllowLocalAPI {
		return release, bad("请上传从已推送提交构建的正式 APK，包内须包含完整提交 SHA")
	}
	return androidRelease{VersionCode: code, VersionName: name, Revision: config.Extra.BuildRevision}, nil
}

func (s *Server) publishAndroidRelease(ctx context.Context, apk string, release androidRelease) (androidRelease, error) {
	manifest, err := s.readAndroidManifest()
	if err != nil {
		return release, err
	}
	retry := release.VersionCode == manifest.VersionCode && release.SHA256 == manifest.SHA256
	if release.VersionCode <= manifest.VersionCode && !retry {
		return release, &apiError{409, "old_build", "APK 构建号必须高于当前线上版本"}
	}

	dir := s.config.AndroidReleaseDir
	destination := filepath.Join(dir, fmt.Sprintf("review-%d.apk", release.VersionCode))
	if err = os.Chmod(apk, 0644); err != nil {
		return release, err
	}
	if err = os.Link(apk, destination); errors.Is(err, os.ErrExist) {
		same, err := androidAPKMatches(destination, release.SHA256)
		if err != nil {
			return release, err
		}
		if !same {
			return release, &apiError{409, "apk_exists", "相同构建号已有不同的 APK"}
		}
	} else if err != nil {
		return release, err
	}
	if retry {
		return manifest.androidRelease, nil
	}
	if s.config.OSS != nil && s.config.OSS.canServeAPK() {
		ossKey, err := uploadAndroidAPKToOSS(ctx, s.config.OSS, destination, release.VersionCode)
		if err != nil {
			return release, err
		}
		release.OSSKey = ossKey
	}
	// An interrupted publication can reuse this immutable APK on the next upload.
	if manifest.VersionCode > 0 {
		manifest.Previous = append([]androidRelease{manifest.androidRelease}, manifest.Previous...)
	}
	manifest.androidRelease = release
	staged, err := os.CreateTemp(dir, ".latest-*")
	if err != nil {
		return release, err
	}
	defer os.Remove(staged.Name())
	writeErr := json.NewEncoder(staged).Encode(manifest)
	chmodErr := staged.Chmod(0644)
	syncErr := staged.Sync()
	if err = errors.Join(writeErr, chmodErr, syncErr, staged.Close(), ctx.Err()); err != nil {
		return release, err
	}
	return release, os.Rename(staged.Name(), filepath.Join(dir, "latest.json"))
}

// PublishAndroidReleaseFile validates a signed APK on disk, uploads it to OSS when configured,
// and atomically updates latest.json using the same checks as the admin upload endpoint.
func PublishAndroidReleaseFile(ctx context.Context, cfg Config, apkPath, notes string) (androidRelease, error) {
	var zero androidRelease
	dir, buildTools := cfg.AndroidReleaseDir, cfg.AndroidBuildTools
	if dir == "" || buildTools == "" {
		return zero, errors.New("REVIEW_ANDROID_RELEASE_DIR and REVIEW_ANDROID_BUILD_TOOLS are required")
	}
	if len(notes) > 8000 || !utf8.ValidString(notes) || len(utf16.Encode([]rune(notes))) > 2000 {
		return zero, errors.New("更新说明最多 2000 字")
	}
	src, err := os.Open(apkPath)
	if err != nil {
		return zero, err
	}
	defer src.Close()
	upload, err := os.CreateTemp(dir, ".apk-upload-*")
	if err != nil {
		return zero, err
	}
	defer os.Remove(upload.Name())
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(upload, hash), io.LimitReader(src, maxAPKSize+1))
	var syncErr error
	if copyErr == nil && size > 0 && size <= maxAPKSize {
		syncErr = upload.Sync()
	}
	closeErr := upload.Close()
	if size > maxAPKSize {
		return zero, errors.New("APK 大小不能超过 200 MB")
	}
	if copyErr != nil || size == 0 {
		return zero, errors.New("APK 文件读取不完整")
	}
	if err = errors.Join(syncErr, closeErr); err != nil {
		return zero, err
	}
	release, err := inspectAndroidAPK(ctx, buildTools, upload.Name())
	if err != nil {
		return zero, err
	}
	release.Notes = strings.TrimSpace(notes)
	release.SHA256 = hex.EncodeToString(hash.Sum(nil))
	release.PublishedAt = time.Now().UTC().Format(time.RFC3339)
	s := &Server{config: cfg}
	return s.publishAndroidRelease(ctx, upload.Name(), release)
}

func (c *OSSConfig) canServeAPK() bool {
	return c != nil && (c.APKDownloadBaseURL != "" || c.PublicBaseURL != "")
}

func (c *OSSConfig) apkUploadBaseURL() string {
	ep := c.InternalEndpoint
	if ep == "" {
		ep = c.Endpoint
	}
	return fmt.Sprintf("https://%s.%s", c.Bucket, ep)
}

func (c *OSSConfig) apkDownloadURL(ossKey string, expiresAt time.Time) string {
	if c.APKDownloadBaseURL != "" {
		return c.signOSSURLWithBase(c.APKDownloadBaseURL, http.MethodGet, ossKey, "", "", expiresAt)
	}
	return c.PublicBaseURL + "/" + escapeOSSKey(ossKey)
}

func uploadAndroidAPKToOSS(ctx context.Context, oss *OSSConfig, apkPath string, versionCode int) (string, error) {
	file, err := os.Open(apkPath)
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	ossKey := fmt.Sprintf("downloads/android/review-%d.apk", versionCode)
	putURL := oss.signOSSURLWithBase(oss.apkUploadBaseURL(), http.MethodPut, ossKey, androidAPKContentType, "", time.Now().UTC().Add(10*time.Minute))
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, putURL, file)
	if err != nil {
		return "", err
	}
	req.ContentLength = info.Size()
	req.Header.Set("Content-Type", androidAPKContentType)
	req.Header.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="review-%d.apk"`, versionCode))
	resp, err := androidOSSHTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("upload android apk to oss: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("upload android apk to oss: status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return ossKey, nil
}

func (s *Server) findAndroidRelease(versionCode int) (androidRelease, bool) {
	manifest, err := s.readAndroidManifest()
	if err != nil {
		return androidRelease{}, false
	}
	if manifest.VersionCode == versionCode {
		return manifest.androidRelease, true
	}
	for _, prev := range manifest.Previous {
		if prev.VersionCode == versionCode {
			return prev, true
		}
	}
	return androidRelease{}, false
}

func (s *Server) downloadAndroidAPK(w http.ResponseWriter, r *http.Request) {
	match := androidAPKFilename.FindStringSubmatch(r.PathValue("file"))
	if match == nil || s.config.AndroidReleaseDir == "" {
		http.NotFound(w, r)
		return
	}
	versionCode, err := strconv.Atoi(match[1])
	if err != nil || versionCode < 1 {
		http.NotFound(w, r)
		return
	}
	if s.config.OSS != nil && s.config.OSS.canServeAPK() {
		if rel, ok := s.findAndroidRelease(versionCode); ok && rel.OSSKey != "" {
			target := s.config.OSS.apkDownloadURL(rel.OSSKey, time.Now().UTC().Add(androidOSSDownloadTTL))
			w.Header().Set("Cache-Control", "no-store")
			http.Redirect(w, r, target, http.StatusFound)
			return
		}
	}
	localPath := filepath.Join(s.config.AndroidReleaseDir, fmt.Sprintf("review-%d.apk", versionCode))
	if _, err := os.Stat(localPath); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", androidAPKContentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="review-%d.apk"`, versionCode))
	http.ServeFile(w, r, localPath)
}

func androidAPKMatches(path, digest string) (bool, error) {
	file, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer file.Close()
	hash := sha256.New()
	_, err = io.Copy(hash, io.LimitReader(file, maxAPKSize+1))
	return hex.EncodeToString(hash.Sum(nil)) == digest, err
}

package privatechat

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
)

const (
	roomGrantTTL      = 30 * time.Minute
	reauthTTL         = 5 * time.Minute
	maxBodyBytes      = 256 * 1024
	wsHeartbeatPeriod = 25 * time.Second
	defaultEventLimit = 50
	maxEventLimit     = 100
	maxPageBytes      = 200 * 1024
	businessTimezone  = "Asia/Shanghai"
)

// AuthPrincipal represents the authenticated Review account for an incoming request.
type AuthPrincipal struct {
	UserID             string
	Role               string
	PasswordHash       string
	MustChangePassword bool
	SessionHash        string
	SessionExpiresAt   int64
}

// Deps provides narrow callbacks from the host API package so privatechat never imports api.
type Deps struct {
	DB               *sql.DB
	Authenticate     func(r *http.Request) (AuthPrincipal, error)
	VerifyPassword   func(hash, password string) bool
	RateLimit        func(key string, limit int, window time.Duration) error
	AllowedPortalURL func(rawURL string) bool
	OSS              *MediaOSSConfig
	Now              func() time.Time
}

type Service struct {
	db               *sql.DB
	auth             func(r *http.Request) (AuthPrincipal, error)
	verifyPassword   func(hash, password string) bool
	rateLimit        func(key string, limit int, window time.Duration) error
	allowedPortalURL func(rawURL string) bool
	oss              *MediaOSSConfig
	now              func() time.Time
	hub              *wsHub
}

func New(deps Deps) *Service {
	nowFn := deps.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	allowURL := deps.AllowedPortalURL
	if allowURL == nil {
		allowURL = defaultAllowedPortalURL
	}
	return &Service{
		db:               deps.DB,
		auth:             deps.Authenticate,
		verifyPassword:   deps.VerifyPassword,
		rateLimit:        deps.RateLimit,
		allowedPortalURL: allowURL,
		oss:              deps.OSS,
		now:              nowFn,
		hub:              newWSHub(),
	}
}

type apiErr struct {
	status  int
	code    string
	message string
}

func (e *apiErr) Error() string { return e.message }

func errBad(msg string) error          { return &apiErr{400, "invalid_request", msg} }
func errUnauth() error                 { return &apiErr{401, "unauthorized", "登录已失效，请重新登录"} }
func errForbidden(code, msg string) error { return &apiErr{403, code, msg} }
func errNotFound(msg string) error     { return &apiErr{404, "not_found", msg} }
func errConflict(code, msg string) error { return &apiErr{409, code, msg} }
func errRateLimited() error            { return &apiErr{429, "rate_limited", "请求太频繁，请稍后再试"} }

type PublicKeyInfo struct {
	UserID     string `json:"userId"`
	KeyVersion int    `json:"keyVersion"`
	PublicKey  string `json:"publicKey"`
}

type CurrentKeys struct {
	A *PublicKeyInfo `json:"A"`
	B *PublicKeyInfo `json:"B"`
}

type KDFParams struct {
	Alg  string `json:"alg"`
	Iter int    `json:"iter"`
}

type VaultPayload struct {
	KeyVersion          int       `json:"keyVersion"`
	VaultRevision       int       `json:"vaultRevision"`
	PublicKey           string    `json:"publicKey"`
	KDFSalt             string    `json:"kdfSalt"`
	KDFParams           KDFParams `json:"kdfParams"`
	VaultNonce          string    `json:"vaultNonce"`
	EncryptedPrivateKey string    `json:"encryptedPrivateKey"`
}

type RoomStateResponse struct {
	RoomID      string        `json:"roomId"`
	UserAId     string        `json:"userAId"`
	UserBId     string        `json:"userBId"`
	MyUserId    string        `json:"myUserId"`
	CurrentKeys CurrentKeys   `json:"currentKeys"`
	MyVault     *VaultPayload `json:"myVault"`
	LatestSeq   string        `json:"latestSeq"`
}

type EggSurprise struct {
	ThemeKey  string `json:"themeKey"`
	Title     string `json:"title,omitempty"`
	Subtitle  string `json:"subtitle,omitempty"`
	CustomURL string `json:"customUrl,omitempty"`
}

type EnterResponse struct {
	RoomStateResponse
	DeviceID       string       `json:"deviceId"`
	RoomGrant      string       `json:"roomGrant"`
	GrantExpiresAt int64        `json:"grantExpiresAt"`
	Egg            *EggSurprise `json:"egg"`
}

type Envelope struct {
	V       int    `json:"v"`
	MsgSalt string `json:"msgSalt"`
	Nonce   string `json:"nonce"`
	CT      string `json:"ct"`
}

type EventMessage struct {
	MessageID   string    `json:"messageId"`
	SenderID    string    `json:"senderId"`
	KeyVersionA int       `json:"keyVersionA"`
	KeyVersionB int       `json:"keyVersionB"`
	MediaID     *string   `json:"mediaId"`
	CreatedAt   int64     `json:"createdAt"`
	RecalledAt  *int64    `json:"recalledAt"`
	Envelope    *Envelope `json:"envelope"`
}

type EventItem struct {
	Seq        string        `json:"seq"`
	Kind       string        `json:"kind"`
	RoomID     string        `json:"roomId"`
	CreatedAt  int64         `json:"createdAt"`
	Message    *EventMessage `json:"message,omitempty"`
	MessageID  string        `json:"messageId,omitempty"`
	UserID     string        `json:"userId,omitempty"`
	KeyVersion int           `json:"keyVersion,omitempty"`
}

type EventsResponse struct {
	UntilSeq     string          `json:"untilSeq"`
	NextAfterSeq string          `json:"nextAfterSeq"`
	HasMore      bool            `json:"hasMore"`
	Events       []EventItem     `json:"events"`
	PublicKeys   []PublicKeyInfo `json:"publicKeys"`
}

type DeviceInfo struct {
	DeviceID   string `json:"deviceId"`
	Label      string `json:"label"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
	IsCurrent  bool   `json:"isCurrent"`
	RevokedAt  *int64 `json:"revokedAt"`
}

type PortalResponse struct {
	Eligible  bool   `json:"eligible"`
	ThemeKey  string `json:"themeKey,omitempty"`
	Title     string `json:"title,omitempty"`
	Subtitle  string `json:"subtitle,omitempty"`
	CustomURL string `json:"customUrl,omitempty"`
}

type AdminRoom struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	UserAId     string `json:"userAId"`
	UserBId     string `json:"userBId"`
	GateVersion int    `json:"gateVersion"`
	Status      string `json:"status"`
	CreatedAt   int64  `json:"createdAt"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type AdminPortal struct {
	ID        string `json:"id"`
	ThemeKey  string `json:"themeKey"`
	Title     string `json:"title"`
	Subtitle  string `json:"subtitle"`
	CustomURL string `json:"customUrl"`
	StartMmdd string `json:"startMmdd"`
	EndMmdd   string `json:"endMmdd"`
	IsActive  bool   `json:"isActive"`
	Priority  int    `json:"priority"`
	UpdatedAt int64  `json:"updatedAt"`
}

type grantAuth struct {
	principal   AuthPrincipal
	deviceID    string
	roomID      string
	gateVersion int
	grantHash   string
	expiresAt   int64
	userAId     string
	userBId     string
}

func randomSecret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func randomID(prefix string) string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return prefix + base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(s string) string {
	sum := sha256.Sum256([]byte(s))
	return fmt.Sprintf("%x", sum)
}

func hashEntryCode(code string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	key := argon2.IDKey([]byte(code), salt, 2, 64*1024, 2, 32)
	return fmt.Sprintf("$argon2id$v=19$m=65536,t=2,p=2$%s$%s",
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key))
}

func verifyEntryCode(stored, code string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[1] != "argon2id" || parts[2] != "v=19" || parts[3] != "m=65536,t=2,p=2" {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) != 16 {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expected) != 32 {
		return false
	}
	actual := argon2.IDKey([]byte(code), salt, 2, 64*1024, 2, 32)
	return subtle.ConstantTimeCompare(expected, actual) == 1
}

func computeRequestDigest(roomID, senderID, messageID string, kvA, kvB int, mediaID *string, env Envelope) string {
	arr := []any{roomID, senderID, messageID, kvA, kvB, mediaID, env.V, env.MsgSalt, env.Nonce, env.CT}
	raw, _ := json.Marshal(arr)
	sum := sha256.Sum256(raw)
	return fmt.Sprintf("%x", sum)
}

func defaultAllowedPortalURL(rawURL string) bool {
	if rawURL == "" {
		return true
	}
	return strings.HasPrefix(rawURL, "https://review.studynote.me/easter-eggs/")
}

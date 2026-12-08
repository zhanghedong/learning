package api

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const alibabaBase = "/api/v1/alibaba/oauth"
const alibabaCookie = "__Host-review_alibaba_oauth"

// Secrets belong in the server environment; Key is an independent AES-256 key.
type AlibabaConfig struct {
	AppKey, AppSecret, CallbackURL string
	Key                            []byte
	AllowedUsers                   []string
	client                         *http.Client // test transport may be injected without changing production endpoints
}

func (c *AlibabaConfig) validate() error {
	u, e := url.Parse(c.CallbackURL)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != alibabaBase+"/callback" || c.AppKey == "" || c.AppSecret == "" || len(c.Key) != 32 || len(c.AllowedUsers) == 0 {
		return errors.New("invalid Alibaba OAuth configuration: HTTPS callback, app credentials, 32-byte encryption key and allowed users required")
	}
	return nil
}
func (s *Server) alibabaRoutes(m *http.ServeMux) {
	s.alibabaProductRoutes(m)
	m.HandleFunc("GET "+alibabaBase+"/connect", s.alibabaConnect)
	m.HandleFunc("POST "+alibabaBase+"/start", s.wrap(s.alibabaStart))
	m.HandleFunc("GET "+alibabaBase+"/callback", s.alibabaCallback)
	m.HandleFunc("GET "+alibabaBase+"/result", s.alibabaResult)
}
func (s *Server) alibabaOperator(r *http.Request) (principal, error) {
	if s.config.Alibaba == nil {
		return principal{}, &apiError{503, "not_configured", "阿里授权尚未配置，请联系管理员"}
	}
	p, e := s.principal(r)
	if e != nil {
		return p, e
	}
	if !p.user.MustChangePassword {
		for _, id := range s.config.Alibaba.AllowedUsers {
			if id == p.user.ID {
				return p, nil
			}
		}
	}
	return p, &apiError{403, "forbidden", "此账号未获准管理阿里授权，或需要先修改初始密码"}
}
func (s *Server) alibabaStart(w http.ResponseWriter, r *http.Request) error {
	p, e := s.alibabaOperator(r)
	if e != nil {
		return e
	}
	c := s.config.Alibaba
	u, _ := url.Parse(c.CallbackURL)
	if r.Header.Get("Origin") != u.Scheme+"://"+u.Host {
		return &apiError{403, "origin", "请从本站授权页面发起授权"}
	}
	if e = s.limit("alibaba-start:"+p.user.ID, 10, time.Minute); e != nil {
		return e
	}
	state, browser := randomToken()+randomToken(), randomToken()+randomToken()
	_, e = s.db.ExecContext(r.Context(), `INSERT INTO alibaba_oauth_states(state_hash,user_id,session_hash,browser_hash,expires_at) VALUES(?,?,?,?,?)`, tokenHash(state), p.user.ID, p.token, tokenHash(browser), time.Now().Add(10*time.Minute).Unix())
	if e != nil {
		return e
	}
	http.SetCookie(w, &http.Cookie{Name: alibabaCookie, Value: browser, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: 600})
	q := url.Values{"response_type": {"code"}, "client_id": {c.AppKey}, "redirect_uri": {c.CallbackURL}, "state": {state}}
	return send(w, 200, map[string]string{"authorizationUrl": "https://openapi-auth.alibaba.com/oauth/authorize?" + q.Encode()})
}
func (s *Server) alibabaCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	result := "invalid_state"
	defer func() { http.Redirect(w, r, alibabaBase+"/result?status="+result, http.StatusSeeOther) }()
	c := s.config.Alibaba
	if c == nil {
		result = "not_configured"
		return
	}
	q, e := url.ParseQuery(r.URL.RawQuery)
	if e != nil {
		return
	}
	for _, k := range []string{"state", "code", "error", "error_description"} {
		if len(q[k]) > 1 {
			return
		}
	}
	state := q.Get("state")
	cookie, e := r.Cookie(alibabaCookie)
	if e != nil || len(state) < 32 || len(state) > 128 || len(cookie.Value) > 128 {
		return
	}
	var uid string
	// DELETE RETURNING provides single-use consumption even for concurrent callbacks.
	e = s.db.QueryRowContext(r.Context(), `DELETE FROM alibaba_oauth_states WHERE state_hash=? AND browser_hash=? AND expires_at>? AND EXISTS(SELECT 1 FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token_hash=alibaba_oauth_states.session_hash AND s.user_id=alibaba_oauth_states.user_id AND s.expires_at>? AND u.status='active' AND u.must_change_password=0) RETURNING user_id`, tokenHash(state), tokenHash(cookie.Value), time.Now().Unix(), time.Now().Unix()).Scan(&uid)
	if e != nil {
		return
	}
	http.SetCookie(w, &http.Cookie{Name: alibabaCookie, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: -1})
	allowed := false
	for _, id := range c.AllowedUsers {
		if id == uid {
			allowed = true
		}
	}
	if !allowed {
		return
	}
	if q.Get("error") != "" {
		result = "denied"
		if q.Get("error") != "access_denied" {
			result = "provider_error"
		}
		return
	}
	code := q.Get("code")
	if code == "" || len(code) > 2048 {
		result = "missing_code"
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	token, e := c.exchange(ctx, code)
	if e != nil {
		slog.Warn("Alibaba token exchange failed", "reason", e.Error())
		result = "exchange_failed"
		return
	}
	seller := token.SellerID
	if seller == "" {
		seller = token.UserID
	}
	if seller == "" {
		result = "exchange_failed"
		return
	}
	payload, e := json.Marshal(token)
	if e != nil {
		result = "save_failed"
		return
	}
	encrypted, e := c.seal(payload, []byte(c.AppKey+":"+seller+":"+uid))
	if e != nil {
		result = "save_failed"
		return
	}
	// A seller cannot silently be reassigned to another Review account.
	res, e := s.db.ExecContext(ctx, `INSERT INTO alibaba_oauth_tokens(app_key,seller_id,user_id,encrypted_token,expires_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(app_key,seller_id) DO UPDATE SET encrypted_token=excluded.encrypted_token,expires_at=excluded.expires_at,updated_at=excluded.updated_at WHERE alibaba_oauth_tokens.user_id=excluded.user_id`, c.AppKey, seller, uid, encrypted, time.Now().Unix()+token.ExpiresIn, time.Now().Unix())
	if e != nil {
		result = "save_failed"
		return
	}
	n, e := res.RowsAffected()
	if e != nil || n != 1 {
		result = "save_failed"
		return
	}
	result = "success"
}

// Only the fields needed for subsequent server-side API calls are persisted.
type alibabaToken struct {
	AccessToken      string `json:"access_token"`
	RefreshToken     string `json:"refresh_token"`
	SellerID         string `json:"seller_id"`
	UserID           string `json:"user_id"`
	ExpiresIn        int64  `json:"expires_in"`
	RefreshExpiresIn int64  `json:"refresh_expires_in"`
}

func alibabaSign(path string, p url.Values, secret string) string {
	keys := make([]string, 0, len(p))
	for k := range p {
		if k != "sign" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString(path)
	for _, k := range keys {
		if p.Get(k) != "" {
			b.WriteString(k)
			b.WriteString(p.Get(k))
		}
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(b.String()))
	return strings.ToUpper(hex.EncodeToString(mac.Sum(nil)))
}
func (c *AlibabaConfig) exchange(ctx context.Context, code string) (alibabaToken, error) {
	const path = "/auth/token/create"
	p := url.Values{"app_key": {c.AppKey}, "timestamp": {strconv.FormatInt(time.Now().UnixMilli(), 10)}, "sign_method": {"sha256"}, "simplify": {"true"}, "code": {code}}
	p.Set("sign", alibabaSign(path, p, c.AppSecret))
	req, e := http.NewRequestWithContext(ctx, "POST", "https://openapi-api.alibaba.com/rest"+path, strings.NewReader(p.Encode()))
	if e != nil {
		return alibabaToken{}, errors.New("token request failed")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := c.client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, e := client.Do(req)
	if e != nil {
		return alibabaToken{}, errors.New("token request failed")
	}
	defer resp.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(resp.Body, 64*1024+1))
	if e != nil || len(raw) > 64*1024 || resp.StatusCode != 200 {
		return alibabaToken{}, errors.New("token response failed")
	}
	var data map[string]json.RawMessage
	if json.Unmarshal(raw, &data) != nil {
		return alibabaToken{}, errors.New("invalid token response")
	}
	var responseCode string
	if v := data["code"]; len(v) > 0 {
		responseCode = strings.Trim(string(v), "\"")
		if responseCode != "0" {
			safeCode := "unrecognized"
			switch responseCode {
			case "InvalidCode", "IllegalAccess", "IncompleteSignature", "InvalidSignature", "InvalidAppKey", "InvalidTimestamp", "AppNotExist", "AppInactive", "InvalidGrant", "InsufficientPermission", "isv.invalid-parameter", "isv.invalid-code", "0", "1", "15", "27", "29":
				safeCode = responseCode
			}
			return alibabaToken{}, fmt.Errorf("token rejected (%s)", safeCode)
		}
	}
	// Both numeric and string durations are emitted by the documented platform APIs.
	for _, k := range []string{"expires_in", "refresh_expires_in"} {
		if v := data[k]; len(v) > 0 && v[0] == '"' {
			var str string
			if json.Unmarshal(v, &str) != nil {
				return alibabaToken{}, errors.New("invalid expiry")
			}
			n, e := strconv.ParseInt(str, 10, 64)
			if e != nil {
				return alibabaToken{}, errors.New("invalid expiry")
			}
			data[k] = json.RawMessage(strconv.FormatInt(n, 10))
		}
	}
	raw, _ = json.Marshal(data)
	var token alibabaToken
	e = json.Unmarshal(raw, &token)
	if e != nil || token.AccessToken == "" || token.ExpiresIn <= 0 || token.ExpiresIn > 200*366*24*3600 {
		var shape []string
		for _, k := range []string{"access_token", "expires_in", "seller_id", "user_id", "data", "result", "error_response", "error", "message", "code"} {
			if v, ok := data[k]; ok {
				kind := "other"
				if len(v) > 0 {
					switch v[0] {
					case '"':
						kind = "string"
					case '{':
						kind = "object"
					case '[':
						kind = "array"
					case 'n':
						kind = "null"
					default:
						kind = "number"
					}
				}
				shape = append(shape, k+":"+kind)
			}
		}
		return token, fmt.Errorf("invalid token response (fields %s)", strings.Join(shape, ","))
	}

	// The current IOP response places seller identity inside user_info.
	// Older examples also show top-level IDs; retain compatibility with both.
	if rawIdentity, ok := data["user_info"]; ok {
		var identity struct {
			SellerID string `json:"seller_id"`
			UserID   string `json:"user_id"`
		}
		if err := json.Unmarshal(rawIdentity, &identity); err != nil {
			return token, errors.New("invalid token identity")
		}
		if token.SellerID == "" {
			token.SellerID = identity.SellerID
		}
		if token.UserID == "" {
			token.UserID = identity.UserID
		}
	}

	return token, nil
}
func (c *AlibabaConfig) seal(plain, aad []byte) ([]byte, error) {
	block, e := aes.NewCipher(c.Key)
	if e != nil {
		return nil, e
	}
	g, e := cipher.NewGCM(block)
	if e != nil {
		return nil, e
	}
	nonce := make([]byte, g.NonceSize())
	if _, e = rand.Read(nonce); e != nil {
		return nil, e
	}
	return g.Seal(nonce, nonce, plain, aad), nil
}
func (s *Server) alibabaResult(w http.ResponseWriter, r *http.Request) {
	messages := map[string]string{"success": "授权成功，凭据已安全保存。", "denied": "你已取消授权，可以重新发起。", "provider_error": "阿里授权返回错误，请重试；持续失败请联系管理员。", "invalid_state": "授权请求无效、已过期或已使用，请从原浏览器重新发起。", "missing_code": "未收到授权码，请重新发起。", "exchange_failed": "换取令牌失败，请重新授权；持续失败请检查应用权限与服务端配置。", "save_failed": "授权凭据保存失败，请联系管理员后重试。", "not_configured": "阿里授权尚未配置，请联系管理员。"}
	message := messages[r.URL.Query().Get("status")]
	if message == "" {
		message = "无法确认授权结果，请重新发起。"
	}
	s.alibabaPage(w, `<h1>阿里授权结果</h1><p>`+template.HTMLEscapeString(message)+`</p><a href="`+alibabaBase+`/connect">重新发起授权</a>`, false)
}
func (s *Server) alibabaPage(w http.ResponseWriter, body string, script bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Referrer-Policy", "no-referrer")
	policy := "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
	if script {
		policy += "; script-src 'sha256-" + connectScriptHash() + "'; connect-src 'self'"
	}
	w.Header().Set("Content-Security-Policy", policy)
	fmt.Fprint(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kunyi 阿里授权</title><style>body{font:17px system-ui;max-width:560px;margin:60px auto;padding:20px}input,button{display:block;margin:16px 0;padding:10px}p{line-height:1.7}</style>`+body+`</html>`)
}

// Connect does not persist the Review bearer token in browser storage or URLs.
func (s *Server) alibabaConnect(w http.ResponseWriter, r *http.Request) {
	if s.config.Alibaba == nil {
		http.Redirect(w, r, alibabaBase+"/result?status=not_configured", 303)
		return
	}
	s.alibabaPage(w, `<h1>Kunyi 阿里国际站授权</h1><p>使用获准管理阿里授权的 Review 账号登录，然后前往阿里确认卖家授权。重新发起会替换当前浏览器上一次未完成的授权。</p><form id="connect"><label>Review 账号<input id="identifier" autocomplete="username" required></label><label>密码<input id="password" type="password" autocomplete="current-password" required></label><button id="submit">登录并前往阿里授权</button></form><p id="message" role="status"></p><script>`+connectScript+`</script>`, true)
}

const connectScript = `document.getElementById('connect').addEventListener('submit',async e=>{e.preventDefault();const b=document.getElementById('submit'),m=document.getElementById('message');b.disabled=true;m.textContent='正在发起授权…';try{let r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:document.getElementById('identifier').value,password:document.getElementById('password').value})});document.getElementById('password').value='';let d=await r.json();if(!r.ok)throw Error(d.error?.message||'登录失败');r=await fetch('/api/v1/alibaba/oauth/start',{method:'POST',headers:{Authorization:'Bearer '+d.token}});d=await r.json();if(!r.ok)throw Error(d.error?.message||'授权发起失败');location.assign(d.authorizationUrl)}catch(err){m.textContent=err.message;b.disabled=false}});`

func connectScriptHash() string {
	sum := sha256.Sum256([]byte(connectScript))
	return base64.StdEncoding.EncodeToString(sum[:])
}

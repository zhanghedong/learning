package api

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type alibabaTransport func(*http.Request) (*http.Response, error)

func (f alibabaTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestAlibabaSignOfficialVector(t *testing.T) {
	p := url.Values{"app_key": {"12345678"}, "code": {"3_500102_JxZ05Ux3cnnSSUm6dCxYg6Q26"}, "timestamp": {"1517820392000"}, "sign_method": {"sha256"}, "simplify": {"true"}}
	if got := alibabaSign("/auth/token/create", p, "helloworld"); got != "0B409A354C6FB222EE2C8095002ACDB2D30566151D1A2361AEE7D2627B9BCBEA" {
		t.Fatal(got)
	}
}
func TestAlibabaOAuth(t *testing.T) {
	f := setup(t)
	f.register("operator@example.com")
	login := f.login("operator@example.com", "test-password-123")
	token := login["token"].(string)
	uid := login["user"].(map[string]any)["id"].(string)
	c := &AlibabaConfig{AppKey: "505486", AppSecret: "test-secret", CallbackURL: "https://review.studynote.me" + alibabaBase + "/callback", Key: []byte(strings.Repeat("k", 32)), AllowedUsers: []string{uid}}
	var calls atomic.Int32
	c.client = &http.Client{Transport: alibabaTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.Method != "POST" || r.URL.String() != "https://openapi-api.alibaba.com/rest/auth/token/create" {
			t.Error("unexpected token endpoint")
		}
		r.ParseForm()
		if r.Form.Get("sign") != alibabaSign("/auth/token/create", r.Form, c.AppSecret) {
			t.Error("invalid signature")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"code":"0","access_token":"private-access","refresh_token":"private-refresh","user_info":{"seller_id":"seller-1","user_id":"user-1"},"expires_in":"3600","refresh_expires_in":7200}`)), Header: http.Header{}}, nil
	})}
	f.s.config.Alibaba = c
	f.handler = f.s.Handler()
	start := func() (string, *http.Cookie) {
		r := httptest.NewRequest("POST", alibabaBase+"/start", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Origin", "https://review.studynote.me")
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		var out map[string]string
		json.Unmarshal(w.Body.Bytes(), &out)
		u, _ := url.Parse(out["authorizationUrl"])
		if u.Host != "openapi-auth.alibaba.com" || u.Query().Get("redirect_uri") != c.CallbackURL {
			t.Fatal("wrong authorize URL")
		}
		cookie := w.Result().Cookies()[0]
		if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode {
			t.Fatal("unsafe cookie")
		}
		return u.Query().Get("state"), cookie
	}
	callback := func(state string, cookie *http.Cookie, extra string) string {
		r := httptest.NewRequest("GET", alibabaBase+"/callback?state="+state+extra, nil)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, r)
		if w.Code != 303 {
			t.Errorf("callback %d", w.Code)
		}
		return w.Header().Get("Location")
	}
	state, cookie := start()
	if !strings.Contains(callback(state, nil, "&code=x"), "invalid_state") {
		t.Fatal("missing browser binding")
	}
	var wg sync.WaitGroup
	out := make(chan string, 2)
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); out <- callback(state, cookie, "&code=x") }()
	}
	wg.Wait()
	close(out)
	successes := 0
	for x := range out {
		if strings.HasSuffix(x, "success") {
			successes++
		}
	}
	if successes != 1 || calls.Load() != 1 {
		t.Fatal("state replay accepted", successes, calls.Load())
	}
	var encrypted []byte
	var owner string
	if e := f.db.QueryRow(`SELECT encrypted_token,user_id FROM alibaba_oauth_tokens`).Scan(&encrypted, &owner); e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(encrypted), "private-") || owner != uid {
		t.Fatal("unsafe storage")
	}
	block, _ := aes.NewCipher(c.Key)
	g, _ := cipher.NewGCM(block)
	plain, e := g.Open(nil, encrypted[:g.NonceSize()], encrypted[g.NonceSize():], []byte(c.AppKey+":seller-1:"+uid))
	if e != nil || !strings.Contains(string(plain), "private-access") {
		t.Fatal("cannot decrypt token")
	}
	state, cookie = start()
	if !strings.Contains(callback(state, cookie, "&error=access_denied"), "denied") || calls.Load() != 1 {
		t.Fatal("cancel handling")
	}
	state, cookie = start()
	f.db.Exec(`UPDATE alibaba_oauth_states SET expires_at=0`)
	if !strings.Contains(callback(state, cookie, "&code=x"), "invalid_state") {
		t.Fatal("expired state accepted")
	}
	state, cookie = start()
	f.db.Exec(`DELETE FROM sessions`)
	if !strings.Contains(callback(state, cookie, "&code=x"), "invalid_state") {
		t.Fatal("revoked session accepted")
	}
}
func TestAlibabaDisabledAndConfig(t *testing.T) {
	f := setup(t)
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, httptest.NewRequest("GET", alibabaBase+"/callback?code=secret", nil))
	if !strings.Contains(w.Header().Get("Location"), "not_configured") {
		t.Fatal("disabled callback")
	}
	c := AlibabaConfig{AppKey: "1", AppSecret: "secret", CallbackURL: "http://example.com" + alibabaBase + "/callback", Key: make([]byte, 32), AllowedUsers: []string{"x"}}
	if c.validate() == nil {
		t.Fatal("HTTP callback allowed")
	}
}

func TestAlibabaTokenFailures(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"provider error", `{"code":"InvalidCode","message":"private-code"}`, 200},
		{"http failure", `private-secret`, 500},
		{"malformed", `not-json`, 200},
		{"missing token", `{"code":"0","expires_in":3600}`, 200},
		{"expired", `{"code":"0","access_token":"secret","expires_in":0}`, 200},
		{"bad duration", `{"code":"0","access_token":"secret","expires_in":"bad"}`, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := &AlibabaConfig{AppKey: "x", AppSecret: "secret", client: &http.Client{Transport: alibabaTransport(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}}
			_, e := c.exchange(t.Context(), "private-code")
			if e == nil || strings.Contains(e.Error(), "private-") {
				t.Fatal("invalid or sensitive error", e)
			}
		})
	}
}
func TestAlibabaStartAccessAndResult(t *testing.T) {
	f := setup(t)
	f.register("limited@example.com")
	token := f.login("limited@example.com", "test-password-123")["token"].(string)
	f.s.config.Alibaba = &AlibabaConfig{AppKey: "505486", AppSecret: "secret", CallbackURL: "https://review.studynote.me" + alibabaBase + "/callback", Key: make([]byte, 32), AllowedUsers: []string{"different-user"}}
	f.request("POST", alibabaBase+"/start", token, nil, 403)
	var uid string
	f.db.QueryRow(`SELECT id FROM users`).Scan(&uid)
	f.s.config.Alibaba.AllowedUsers = []string{uid}
	// Missing/foreign Origin is rejected even with a valid bearer token.
	f.request("POST", alibabaBase+"/start", token, nil, 403)
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, httptest.NewRequest("GET", alibabaBase+"/result?status=%3Cscript%3Esecret%3C/script%3E", nil))
	if strings.Contains(w.Body.String(), "secret") || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("unsafe result page")
	}
	w = httptest.NewRecorder()
	f.handler.ServeHTTP(w, httptest.NewRequest("GET", alibabaBase+"/connect", nil))
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), connectScriptHash()) {
		t.Fatal("missing script CSP hash")
	}
}

func TestAlibabaNestedIdentity(t *testing.T) {
	for _, body := range []string{
		`{"code":"0","access_token":"test-only","expires_in":3600,"seller_id":"seller","user_id":"user"}`,
		`{"code":"0","access_token":"test-only","expires_in":3600,"user_info":{"seller_id":"seller","user_id":"user"}}`,
	} {
		c := &AlibabaConfig{AppKey: "test", AppSecret: "test", client: &http.Client{Transport: alibabaTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}}
		token, e := c.exchange(t.Context(), "test-code")
		if e != nil || token.SellerID != "seller" || token.UserID != "user" {
			t.Fatal("identity parsing failed", e)
		}
	}
}

package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAlibabaProductsAuthorizationProjection(t *testing.T) {
	f := setup(t)
	f.register("catalog@example.com")
	f.register("other@example.com")
	login := f.login("catalog@example.com", "test-password-123")
	bearer := login["token"].(string)
	uid := login["user"].(map[string]any)["id"].(string)
	other := f.login("other@example.com", "test-password-123")
	otherID := other["user"].(map[string]any)["id"].(string)
	c := &AlibabaConfig{AppKey: "test", AppSecret: "private-secret", CallbackURL: "https://review.studynote.me" + alibabaBase + "/callback", Key: []byte(strings.Repeat("k", 32)), AllowedUsers: []string{uid}}
	calls := 0
	response := `{"code":"0","success":true,"access_token":"must-not-leak","product_info":[{"basic_info":{"product_id":1601527475739,"title":"<script>alert(1)</script>","description":"private description","status":"online","audit_status":"approved","model_number":"A1","product_images":[{"image_url":"javascript:alert(1)"},{"image_url":"https://sc04.alicdn.com/kf/test.jpg"}]},"trade_info":{"price":{"currency":"USD","range_price":{"min_price":"2","max_price":"5"}}}}],"page":{"total_item":"857","total_page":"72"}}`
	c.client = &http.Client{Transport: alibabaTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		r.ParseForm()
		if r.URL.Path != "/rest/alibaba/icbu/product/search/v2" || r.Form.Get("access_token") != "seller-access" || r.Form.Get("page_index") != "2" || r.Form.Get("sign") != alibabaSign("/alibaba/icbu/product/search/v2", r.Form, c.AppSecret) {
			t.Error("incorrect product request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
	})}
	f.s.config.Alibaba = c
	plain, _ := json.Marshal(alibabaToken{AccessToken: "seller-access", RefreshToken: "seller-refresh", SellerID: "mine", ExpiresIn: 3600})
	encrypted, e := c.seal(plain, []byte("test:mine:"+uid))
	if e != nil {
		t.Fatal(e)
	}
	_, e = f.db.Exec(`INSERT INTO alibaba_oauth_tokens VALUES(?,?,?,?,?,?)`, "test", "mine", uid, encrypted, time.Now().Add(time.Hour).Unix(), time.Now().Unix())
	if e != nil {
		t.Fatal(e)
	}
	_, e = f.db.Exec(`INSERT INTO alibaba_oauth_tokens VALUES(?,?,?,?,?,?)`, "test", "other", otherID, encrypted, time.Now().Add(time.Hour).Unix(), time.Now().Unix())
	if e != nil {
		t.Fatal(e)
	}
	f.request("GET", "/api/v1/alibaba/products?seller_id=mine", "", nil, 401)
	f.request("GET", "/api/v1/alibaba/shops", other["token"].(string), nil, 403)
	f.request("GET", "/api/v1/alibaba/products?seller_id=other", bearer, nil, 404)
	for _, q := range []string{"page=0", "page=bad", "page_size=21", "page=1&page=2"} {
		f.request("GET", "/api/v1/alibaba/products?seller_id=mine&"+q, bearer, nil, 400)
	}
	if calls != 0 {
		t.Fatal("unauthorized requests reached provider")
	}
	shops := f.request("GET", "/api/v1/alibaba/shops", bearer, nil, 200)["shops"].([]any)
	if len(shops) != 1 || shops[0].(map[string]any)["sellerId"] != "mine" {
		t.Fatal("shop isolation failed")
	}
	out := f.request("GET", "/api/v1/alibaba/products?seller_id=mine&page=2", bearer, nil, 200)
	if out["total"] != float64(857) || out["page"] != float64(2) {
		t.Fatal(out)
	}
	item := out["products"].([]any)[0].(map[string]any)
	if item["id"] != "1601527475739" || item["image"] != "https://sc04.alicdn.com/kf/test.jpg" || item["price"] != "2 – 5" {
		t.Fatal(item)
	}
	raw, _ := json.Marshal(out)
	for _, secret := range []string{"must-not-leak", "seller-access", "seller-refresh", "private description", "private-secret"} {
		if strings.Contains(string(raw), secret) {
			t.Fatal("sensitive response field leaked")
		}
	}
	response = `{"code":"InsufficientPermission","message":"private-secret"}`
	f.request("GET", "/api/v1/alibaba/products?seller_id=mine&page=2", bearer, nil, 403)
	f.db.Exec(`UPDATE alibaba_oauth_tokens SET expires_at=0 WHERE seller_id='mine'`)
	f.request("GET", "/api/v1/alibaba/products?seller_id=mine&page=2", bearer, nil, 409)
	if calls != 2 {
		t.Fatal("expired credential used")
	}
}
func TestAlibabaUIHeadersAndDecryption(t *testing.T) {
	f := setup(t)
	for _, path := range []string{"/api/v1/alibaba/", "/api/v1/alibaba/assets/script", "/api/v1/alibaba/assets/style"} {
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code)
		}
		if strings.HasSuffix(path, "/alibaba/") && !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatal("missing CSP")
		}
	}
	c := &AlibabaConfig{Key: make([]byte, 32)}
	for _, raw := range [][]byte{nil, make([]byte, 12), make([]byte, 64)} {
		if _, e := c.unseal(raw, []byte("wrong")); e == nil {
			t.Fatal("corrupt credential accepted")
		}
	}
}

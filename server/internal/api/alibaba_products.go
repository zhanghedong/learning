package api

import (
	"crypto/aes"
	"crypto/cipher"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

//go:embed alibaba_ui/*
var alibabaUI embed.FS

func (s *Server) alibabaProductRoutes(m *http.ServeMux) {
	m.HandleFunc("GET /api/v1/alibaba/{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src https://*.alicdn.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		data, _ := alibabaUI.ReadFile("alibaba_ui/index.html")
		w.Write(data)
	})
	for route, name := range map[string]string{"script": "app.js", "style": "app.css"} {
		m.HandleFunc("GET /api/v1/alibaba/assets/"+route, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(name, ".js") {
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			} else {
				w.Header().Set("Content-Type", "text/css; charset=utf-8")
			}
			data, _ := alibabaUI.ReadFile("alibaba_ui/" + name)
			w.Write(data)
		})
	}
	m.HandleFunc("GET /api/v1/alibaba/shops", s.wrap(s.alibabaShops))
	m.HandleFunc("GET /api/v1/alibaba/products", s.wrap(s.alibabaProducts))
}
func (s *Server) alibabaShops(w http.ResponseWriter, r *http.Request) error {
	p, e := s.alibabaOperator(r)
	if e != nil {
		return e
	}
	rows, e := s.db.QueryContext(r.Context(), `SELECT seller_id,expires_at FROM alibaba_oauth_tokens WHERE app_key=? AND user_id=? ORDER BY seller_id`, s.config.Alibaba.AppKey, p.user.ID)
	if e != nil {
		return e
	}
	defer rows.Close()
	type shop struct {
		SellerID  string `json:"sellerId"`
		ExpiresAt int64  `json:"expiresAt"`
	}
	shops := []shop{}
	for rows.Next() {
		var v shop
		if e = rows.Scan(&v.SellerID, &v.ExpiresAt); e != nil {
			return e
		}
		shops = append(shops, v)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	return send(w, 200, map[string]any{"shops": shops})
}
func (c *AlibabaConfig) unseal(data, aad []byte) ([]byte, error) {
	block, e := aes.NewCipher(c.Key)
	if e != nil {
		return nil, e
	}
	g, e := cipher.NewGCM(block)
	if e != nil {
		return nil, e
	}
	if len(data) < g.NonceSize()+g.Overhead() {
		return nil, errors.New("invalid stored credential")
	}
	return g.Open(nil, data[:g.NonceSize()], data[g.NonceSize():], aad)
}
func (s *Server) alibabaProducts(w http.ResponseWriter, r *http.Request) error {
	p, e := s.alibabaOperator(r)
	if e != nil {
		return e
	}
	if e = s.limit("alibaba-products:"+p.user.ID, 60, time.Minute); e != nil {
		return e
	}
	q := r.URL.Query()
	page, size := 1, 12
	for key, dst := range map[string]*int{"page": &page, "page_size": &size} {
		if values, ok := q[key]; ok {
			if len(values) != 1 {
				return bad("分页参数不正确")
			}
			n, err := strconv.Atoi(values[0])
			if err != nil || n < 1 || n > 100000 {
				return bad("分页参数不正确")
			}
			*dst = n
		}
	}
	if size > 20 {
		return bad("每页最多20条商品")
	}
	seller := q.Get("seller_id")
	if seller == "" || len(seller) > 128 {
		return bad("请选择已授权店铺")
	}
	model, sku := strings.TrimSpace(q.Get("model_number")), strings.TrimSpace(q.Get("sku_code"))
	if len(model) > 200 || len(sku) > 200 {
		return bad("查询条件过长")
	}
	c := s.config.Alibaba
	var encrypted []byte
	var expiry int64
	e = s.db.QueryRowContext(r.Context(), `SELECT encrypted_token,expires_at FROM alibaba_oauth_tokens WHERE app_key=? AND seller_id=? AND user_id=?`, c.AppKey, seller, p.user.ID).Scan(&encrypted, &expiry)
	if errors.Is(e, sql.ErrNoRows) {
		return &apiError{404, "shop_not_found", "该店铺未授权给当前账号"}
	}
	if e != nil {
		return e
	}
	if expiry <= time.Now().Unix() {
		return &apiError{409, "authorization_expired", "店铺授权已过期，请重新授权"}
	}
	plain, e := c.unseal(encrypted, []byte(c.AppKey+":"+seller+":"+p.user.ID))
	if e != nil {
		return errors.New("stored Alibaba credential cannot be opened")
	}
	var token alibabaToken
	if json.Unmarshal(plain, &token) != nil || token.AccessToken == "" {
		return errors.New("invalid stored Alibaba credential")
	}
	params := url.Values{"app_key": {c.AppKey}, "timestamp": {strconv.FormatInt(time.Now().UnixMilli(), 10)}, "sign_method": {"sha256"}, "simplify": {"true"}, "access_token": {token.AccessToken}, "page_index": {strconv.Itoa(page)}, "page_size": {strconv.Itoa(size)}}
	if model != "" {
		params.Set("model_number", model)
	}
	if sku != "" {
		params.Set("sku_code", sku)
	}
	const path = "/alibaba/icbu/product/search/v2"
	params.Set("sign", alibabaSign(path, params, c.AppSecret))
	req, e := http.NewRequestWithContext(r.Context(), "POST", "https://openapi-api.alibaba.com/rest"+path, strings.NewReader(params.Encode()))
	if e != nil {
		return e
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := c.client
	if client == nil {
		client = &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	resp, e := client.Do(req)
	if e != nil {
		return &apiError{502, "alibaba_unavailable", "阿里商品服务暂时不可用，请稍后重试"}
	}
	defer resp.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024+1))
	if e != nil || len(raw) > 8*1024*1024 || resp.StatusCode != 200 {
		return &apiError{502, "alibaba_unavailable", "阿里商品服务响应异常，请稍后重试"}
	}
	var out struct {
		Code    json.RawMessage `json:"code"`
		Success json.RawMessage `json:"success"`
		Items   []struct {
			Basic struct {
				ID     json.RawMessage `json:"product_id"`
				Title  string          `json:"title"`
				Status string          `json:"status"`
				Audit  string          `json:"audit_status"`
				Model  string          `json:"model_number"`
				Images []struct {
					URL string `json:"image_url"`
				} `json:"product_images"`
			} `json:"basic_info"`
			Category struct {
				Name string `json:"category_name"`
			} `json:"category_info"`
			Trade struct {
				Price struct {
					Currency string `json:"currency"`
					Range    struct {
						Min json.RawMessage `json:"min_price"`
						Max json.RawMessage `json:"max_price"`
					} `json:"range_price"`
					Tiered []struct {
						Price json.RawMessage `json:"price"`
					} `json:"tiered_price"`
				} `json:"price"`
			} `json:"trade_info"`
		} `json:"product_info"`
		Page struct {
			Total json.RawMessage `json:"total_item"`
			Index json.RawMessage `json:"page_index"`
			Pages json.RawMessage `json:"total_page"`
		} `json:"page"`
	}
	fail := &apiError{502, "alibaba_response", "商品查询未成功，请稍后重试"}
	if json.Unmarshal(raw, &out) != nil {
		return fail
	}
	code := alibabaScalar(out.Code)
	if code == "InsufficientPermission" {
		return &apiError{403, "product_permission_required", "应用尚无商品查询权限，请联系管理员"}
	}
	if code == "IllegalAccessToken" || code == "InvalidAccessToken" {
		return &apiError{409, "authorization_expired", "阿里授权已失效，请重新授权"}
	}
	if code != "0" || alibabaScalar(out.Success) != "true" {
		return fail
	}
	products := []alibabaProduct{}
	for _, v := range out.Items {
		item := alibabaProduct{ID: alibabaScalar(v.Basic.ID), Title: v.Basic.Title, Status: v.Basic.Status, Audit: v.Basic.Audit, Model: v.Basic.Model, Category: v.Category.Name, Currency: v.Trade.Price.Currency}
		for _, im := range v.Basic.Images {
			u, err := url.Parse(im.URL)
			if err == nil && u.Scheme == "https" && strings.HasSuffix(strings.ToLower(u.Hostname()), ".alicdn.com") && u.User == nil {
				item.Image = u.String()
				break
			}
		}
		min, max := alibabaScalar(v.Trade.Price.Range.Min), alibabaScalar(v.Trade.Price.Range.Max)
		if min != "" {
			item.Price = min
			if max != "" && max != min {
				item.Price += " – " + max
			}
		} else if len(v.Trade.Price.Tiered) > 0 {
			item.Price = alibabaScalar(v.Trade.Price.Tiered[0].Price)
		}
		products = append(products, item)
	}
	total, _ := strconv.Atoi(alibabaScalar(out.Page.Total))
	pages, _ := strconv.Atoi(alibabaScalar(out.Page.Pages))
	if pages < 1 {
		pages = (total + size - 1) / size
	}
	if pages < 1 {
		pages = 1
	}
	return send(w, 200, map[string]any{"products": products, "total": total, "page": page, "pageSize": size, "totalPages": pages, "queriedAt": time.Now().Unix()})
}

type alibabaProduct struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Image    string `json:"image"`
	Status   string `json:"status"`
	Audit    string `json:"audit"`
	Model    string `json:"model"`
	Category string `json:"category"`
	Currency string `json:"currency"`
	Price    string `json:"price"`
}

func alibabaScalar(v json.RawMessage) string {
	if len(v) == 0 || string(v) == "null" {
		return ""
	}
	var s string
	if v[0] == '"' {
		if json.Unmarshal(v, &s) != nil {
			return ""
		}
		return s
	}
	return string(v)
}

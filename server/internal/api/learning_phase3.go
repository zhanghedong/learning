package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (s *Server) phase3Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/reports/weekly", s.wrap(s.adminWeeklyReport))
	mux.HandleFunc("POST /api/v1/learning/migrate-legacy", s.wrap(s.migrateLegacyProgress))
	mux.HandleFunc("GET /api/v1/admin/users", s.wrap(s.adminListUsers))
	mux.HandleFunc("POST /api/v1/admin/users", s.wrap(s.withPasswordSlot(s.adminCreateUser)))
	mux.HandleFunc("POST /api/v1/admin/users/{id}/role", s.wrap(s.adminUpdateUserRole))
	mux.HandleFunc("POST /api/v1/admin/users/{id}/reset-password", s.wrap(s.withPasswordSlot(s.adminResetUserPassword)))
}

type WeeklyDayStat struct {
	Date       string `json:"date"`
	Total      int    `json:"total"`
	Forgot     int    `json:"forgot"`
	Fuzzy      int    `json:"fuzzy"`
	Good       int    `json:"good"`
	DurationMs int64  `json:"durationMs"`
	RapidGood  int    `json:"rapidGood"`
}

type WeakCardStat struct {
	CardID       string          `json:"cardId"`
	TextbookID   string          `json:"textbookId"`
	TemplateType string          `json:"templateType"`
	ForgotCount  int             `json:"forgotCount"`
	Prompt       json.RawMessage `json:"prompt"`
	Answer       json.RawMessage `json:"answer"`
}

func (s *Server) adminWeeklyReport(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	userID := strings.TrimSpace(r.URL.Query().Get("userId"))
	if userID == "" {
		err := s.db.QueryRowContext(r.Context(), `SELECT id FROM users WHERE role='student' ORDER BY created_at ASC LIMIT 1`).Scan(&userID)
		if err != nil {
			return send(w, 200, map[string]any{
				"daysReviewed": 0, "totalReviews": 0, "totalDurationMs": 0, "avgCardMs": 0, "rapidGoodCount": 0,
				"daily": []WeeklyDayStat{}, "boxDistribution": map[string]int{}, "weakCards": []WeakCardStat{},
			})
		}
	}

	loc, _ := time.LoadLocation("Asia/Shanghai")
	nowLocal := time.Now().In(loc)
	startDate := nowLocal.AddDate(0, 0, -6).Format("2006-01-02")
	endDate := nowLocal.Format("2006-01-02")

	// 1. Daily review stats over last 7 days
	dRows, err := s.db.QueryContext(r.Context(), `
		SELECT reviewed_on,
		       COUNT(*) AS total,
		       SUM(CASE WHEN rating='forgot' THEN 1 ELSE 0 END) AS forgot_cnt,
		       SUM(CASE WHEN rating='fuzzy' THEN 1 ELSE 0 END) AS fuzzy_cnt,
		       SUM(CASE WHEN rating='good' THEN 1 ELSE 0 END) AS good_cnt,
		       COALESCE(SUM(duration_ms), 0) AS duration_ms,
		       SUM(CASE WHEN duration_ms > 0 AND duration_ms < 1500 AND rating='good' AND base_state_version=0 THEN 1 ELSE 0 END) AS rapid_good,
		       SUM(CASE WHEN duration_ms > 0 THEN 1 ELSE 0 END) AS timed_cnt
		FROM learning_review_events
		WHERE user_id=? AND outcome='applied' AND reviewed_on>=? AND reviewed_on<=?
		GROUP BY reviewed_on
		ORDER BY reviewed_on ASC
	`, userID, startDate, endDate)
	if err != nil {
		return err
	}
	defer dRows.Close()
	dayMap := map[string]WeeklyDayStat{}
	daysReviewed := 0
	totalReviews := 0
	var totalDurationMs int64
	rapidGoodCount := 0
	timedReviews := 0
	for dRows.Next() {
		var st WeeklyDayStat
		var timedCnt int
		if err := dRows.Scan(&st.Date, &st.Total, &st.Forgot, &st.Fuzzy, &st.Good, &st.DurationMs, &st.RapidGood, &timedCnt); err != nil {
			return err
		}
		dayMap[st.Date] = st
		daysReviewed++
		totalReviews += st.Total
		totalDurationMs += st.DurationMs
		rapidGoodCount += st.RapidGood
		timedReviews += timedCnt
	}
	avgCardMs := int64(0)
	if timedReviews > 0 {
		avgCardMs = totalDurationMs / int64(timedReviews)
	}
	daily := make([]WeeklyDayStat, 0, 7)
	for i := 6; i >= 0; i-- {
		d := nowLocal.AddDate(0, 0, -i).Format("2006-01-02")
		if st, ok := dayMap[d]; ok {
			daily = append(daily, st)
		} else {
			daily = append(daily, WeeklyDayStat{Date: d})
		}
	}

	// 2. Mastery box distribution
	boxDist := map[string]int{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}
	bRows, err := s.db.QueryContext(r.Context(), `SELECT box, COUNT(*) FROM learning_card_states WHERE user_id=? AND box>0 GROUP BY box`, userID)
	if err != nil {
		return err
	}
	defer bRows.Close()
	for bRows.Next() {
		var box, cnt int
		if err := bRows.Scan(&box, &cnt); err != nil {
			return err
		}
		boxDist[string(rune('0'+box))] = cnt
	}

	// 3. Top weak cards (most 'forgot' events in last 30 days)
	since30 := nowLocal.AddDate(0, 0, -30).Format("2006-01-02")
	wRows, err := s.db.QueryContext(r.Context(), `
		SELECT e.card_id, COALESCE(c.textbook_id, ''), COALESCE(i.template_type, ''), COUNT(*) AS forgot_cnt,
		       COALESCE(c.prompt_json, '{}'), COALESCE(c.answer_json, '{}')
		FROM learning_review_events e
		LEFT JOIN learning_cards c ON c.id = e.card_id
		LEFT JOIN learning_items i ON i.id = c.item_id
		WHERE e.user_id=? AND e.rating='forgot' AND e.reviewed_on>=?
		GROUP BY e.card_id
		ORDER BY forgot_cnt DESC, MAX(e.created_at) DESC
		LIMIT 15
	`, userID, since30)
	if err != nil {
		return err
	}
	defer wRows.Close()
	weakCards := []WeakCardStat{}
	for wRows.Next() {
		var wc WeakCardStat
		var pStr, aStr string
		if err := wRows.Scan(&wc.CardID, &wc.TextbookID, &wc.TemplateType, &wc.ForgotCount, &pStr, &aStr); err != nil {
			return err
		}
		wc.Prompt = json.RawMessage(pStr)
		wc.Answer = json.RawMessage(aStr)
		weakCards = append(weakCards, wc)
	}

	bal, _ := s.userPointsBalance(r.Context(), userID)

	return send(w, 200, map[string]any{
		"userId":          userID,
		"startDate":       startDate,
		"endDate":         endDate,
		"daysReviewed":    daysReviewed,
		"totalReviews":    totalReviews,
		"totalDurationMs": totalDurationMs,
		"avgCardMs":       avgCardMs,
		"rapidGoodCount":  rapidGoodCount,
		"pointsBalance":   bal,
		"daily":           daily,
		"boxDistribution": boxDist,
		"weakCards":       weakCards,
	})
}

// migrateLegacyProgress performs a safe, idempotent one-time mapping from legacy marks ("got" / "review")
// into initial SRS states without overwriting any card that already has SRS progress.
func (s *Server) migrateLegacyProgress(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in struct {
		DryRun bool `json:"dryRun"`
		Marks  []struct {
			CardID string `json:"cardId"`
			Mark   string `json:"mark"` // "got" -> box 2 (+3d), "review" -> box 1 (+1d)
		} `json:"marks"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if len(in.Marks) == 0 || len(in.Marks) > 500 {
		return bad("marks 数量应在 1~500 之间")
	}

	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Now().In(loc)
	today := now.Format("2006-01-02")
	nowStr := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var maxSeq int64
	if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(MAX(sync_seq), 0) FROM learning_card_states WHERE user_id=?`, p.user.ID).Scan(&maxSeq); err != nil {
		return err
	}

	migrated, skipped := 0, 0
	for _, m := range in.Marks {
		cid := strings.TrimSpace(m.CardID)
		if cid == "" || (m.Mark != "got" && m.Mark != "review") {
			skipped++
			continue
		}
		var exists int
		if err := tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM learning_card_states WHERE user_id=? AND card_id=?`, p.user.ID, cid).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			skipped++
			continue
		}
		box := 1
		dueOn := now.AddDate(0, 0, 1).Format("2006-01-02")
		rating := "forgot"
		if m.Mark == "got" {
			box = 2
			dueOn = now.AddDate(0, 0, 3).Format("2006-01-02")
			rating = "good"
		}
		if !in.DryRun {
			maxSeq++
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_card_states (user_id, card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
			`, p.user.ID, cid, box, dueOn, today, today, rating, maxSeq, nowStr); err != nil {
				return err
			}
		}
		migrated++
	}
	if !in.DryRun {
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return send(w, 200, map[string]any{
		"dryRun":    in.DryRun,
		"migrated":  migrated,
		"skipped":   skipped,
		"latestSeq": maxSeq,
	})
}

// ================= ADMIN USER & ROLE MANAGEMENT =================

type AdminUserItem struct {
	ID                 string `json:"id"`
	Email              string `json:"email,omitempty"`
	Phone              string `json:"phone,omitempty"`
	Role               string `json:"role"`
	Status             string `json:"status"`
	MustChangePassword bool   `json:"mustChangePassword"`
	CreatedAt          string `json:"createdAt"`
}

func (s *Server) adminListUsers(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT id, role, status, must_change_password, created_at
		FROM users
		ORDER BY created_at ASC
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	users := []AdminUserItem{}
	for rows.Next() {
		var u AdminUserItem
		var createdUnix int64
		if err := rows.Scan(&u.ID, &u.Role, &u.Status, &u.MustChangePassword, &createdUnix); err != nil {
			return err
		}
		u.CreatedAt = time.Unix(createdUnix, 0).UTC().Format(time.RFC3339)
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range users {
		tmp := User{ID: users[i].ID}
		if err := s.identities(r.Context(), &tmp); err != nil {
			return err
		}
		users[i].Email = tmp.Email
		users[i].Phone = tmp.Phone
	}
	return send(w, 200, map[string]any{"users": users})
}

func (s *Server) adminCreateUser(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	var in struct {
		Identifier         string `json:"identifier"`
		Password           string `json:"password"`
		Role               string `json:"role"`
		MustChangePassword bool   `json:"mustChangePassword"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Role == "" {
		in.Role = "student"
	}
	kind, normalized, err := normalize(in.Identifier)
	if err != nil {
		return bad(err.Error())
	}
	if !validPassword(in.Password) {
		return bad("密码至少 6 个字符，最多 256 字节")
	}
	if err := CreateUserWithRole(r.Context(), s.db, in.Identifier, in.Password, in.MustChangePassword, in.Role); err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return &apiError{409, "already_exists", "该手机号或邮箱已注册"}
		}
		return bad(err.Error())
	}
	return send(w, 201, map[string]any{
		"ok":         true,
		"kind":       kind,
		"identifier": normalized,
		"role":       in.Role,
	})
}

func (s *Server) adminUpdateUserRole(w http.ResponseWriter, r *http.Request) error {
	p, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	targetID := r.PathValue("id")
	var in struct {
		Role string `json:"role"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Role != "parent" && in.Role != "student" {
		return bad("role 必须为 parent 或 student")
	}
	if targetID == p.user.ID && in.Role != "parent" {
		return bad("不能将当前登录的家长账号降级为学生")
	}
	res, err := s.db.ExecContext(r.Context(), `UPDATE users SET role=? WHERE id=?`, in.Role, targetID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return &apiError{404, "not_found", "账号不存在"}
	}
	return send(w, 200, map[string]any{"id": targetID, "role": in.Role})
}

func (s *Server) adminResetUserPassword(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	targetID := r.PathValue("id")
	var exists int
	if err := s.db.QueryRowContext(r.Context(), `SELECT COUNT(1) FROM users WHERE id=?`, targetID).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return &apiError{404, "not_found", "账号不存在"}
	}
	tmp := User{ID: targetID}
	if err := s.identities(r.Context(), &tmp); err != nil {
		return err
	}
	if strings.EqualFold(strings.TrimSpace(tmp.Email), "admin@studynote.me") {
		return &apiError{403, "forbidden", "管理员账号 admin@studynote.me 不允许在此重置密码"}
	}
	var digits strings.Builder
	for _, ch := range tmp.Phone {
		if ch >= '0' && ch <= '9' {
			digits.WriteRune(ch)
		}
	}
	d := digits.String()
	if len(d) < 6 {
		return bad("该账号未绑定有效手机号，无法按手机号后 6 位重置")
	}
	newPassword := d[len(d)-6:]
	hash := hashPassword(newPassword)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(r.Context(), `UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?`, hash, targetID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE user_id=?`, targetID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if s.privateChat != nil {
		s.privateChat.DisconnectUser(targetID)
	}
	return send(w, 200, map[string]any{
		"ok":      true,
		"id":      targetID,
		"phone":   tmp.Phone,
		"message": "已重置为手机号后 6 位",
	})
}

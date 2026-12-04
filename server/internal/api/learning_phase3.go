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
}

type WeeklyDayStat struct {
	Date   string `json:"date"`
	Total  int    `json:"total"`
	Forgot int    `json:"forgot"`
	Fuzzy  int    `json:"fuzzy"`
	Good   int    `json:"good"`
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
				"daysReviewed": 0, "totalReviews": 0, "daily": []WeeklyDayStat{},
				"boxDistribution": map[string]int{}, "weakCards": []WeakCardStat{},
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
		       SUM(CASE WHEN rating='good' THEN 1 ELSE 0 END) AS good_cnt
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
	for dRows.Next() {
		var st WeeklyDayStat
		if err := dRows.Scan(&st.Date, &st.Total, &st.Forgot, &st.Fuzzy, &st.Good); err != nil {
			return err
		}
		dayMap[st.Date] = st
		daysReviewed++
		totalReviews += st.Total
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

package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (s *Server) phase2Routes(mux *http.ServeMux) {
	// Learner Phase 2 routes
	mux.HandleFunc("GET /api/v1/learning/personal-cards", s.wrap(s.listPersonalCards))
	mux.HandleFunc("POST /api/v1/learning/personal-cards", s.wrap(s.upsertPersonalCard))
	mux.HandleFunc("POST /api/v1/learning/feedback", s.wrap(s.createFeedback))

	mux.HandleFunc("GET /api/v1/rewards/summary", s.wrap(s.getRewardsSummary))
	mux.HandleFunc("GET /api/v1/rewards/history", s.wrap(s.getRewardsHistory))
	mux.HandleFunc("POST /api/v1/rewards/redemptions", s.wrap(s.createRedemption))
	mux.HandleFunc("POST /api/v1/rewards/redeem-wish", s.wrap(s.redeemWishGoal))

	// Parent Admin Phase 2 routes
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/import", s.wrap(s.adminImportTextbookItems))
	mux.HandleFunc("GET /api/v1/admin/content/feedback", s.wrap(s.adminListFeedback))
	mux.HandleFunc("POST /api/v1/admin/content/feedback/{id}/resolve", s.wrap(s.adminResolveFeedback))

	mux.HandleFunc("GET /api/v1/admin/rewards/overview", s.wrap(s.adminRewardsOverview))
	mux.HandleFunc("POST /api/v1/admin/rewards/catalog", s.wrap(s.adminUpsertReward))
	mux.HandleFunc("POST /api/v1/admin/rewards/adjust", s.wrap(s.adminAdjustPoints))
	mux.HandleFunc("POST /api/v1/admin/rewards/redemptions/{id}/decide", s.wrap(s.adminDecideRedemption))
}

// awardReviewPointsTx settles honest-completion points idempotently inside the review transaction.
// +1 per applied card (up to dailyLimit/day), +5 daily bonus on reaching >= min(5, dailyLimit) cards/day,
// +20 weekly streak bonus on reaching >= 5 distinct reviewed days in the ISO week.
func awardReviewPointsTx(ctx context.Context, tx *sql.Tx, userID, eventID, reviewedOn string, dailyLimit int, nowStr string) (int, error) {
	earned := 0

	var dailyApplied int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM learning_review_events
		WHERE user_id=? AND reviewed_on=? AND outcome='applied'
	`, userID, reviewedOn).Scan(&dailyApplied); err != nil {
		return 0, err
	}

	if dailyApplied <= dailyLimit {
		res, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
			VALUES (?, ?, ?, 1, 'review', ?, ?)
		`, "lg_"+randomToken()[:12], userID, "rev:"+eventID, fmt.Sprintf("完成正式复习卡片 (%s)", reviewedOn), nowStr)
		if err != nil {
			return 0, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			earned += 1
		}
	}

	dailyGoal := 5
	if dailyLimit < dailyGoal {
		dailyGoal = dailyLimit
	}
	if dailyApplied >= dailyGoal {
		res, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
			VALUES (?, ?, ?, 5, 'daily_bonus', ?, ?)
		`, "lg_"+randomToken()[:12], userID, "daily:"+reviewedOn, fmt.Sprintf("每日复习达标奖 (%s)", reviewedOn), nowStr)
		if err != nil {
			return 0, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			earned += 5
		}
	}

	if dt, err := time.Parse("2006-01-02", reviewedOn); err == nil {
		isoYear, isoWeek := dt.ISOWeek()
		// Find Monday..Sunday of that ISO week
		weekday := int(dt.Weekday())
		if weekday == 0 {
			weekday = 7
		}
		monday := dt.AddDate(0, 0, -(weekday - 1)).Format("2006-01-02")
		sunday := dt.AddDate(0, 0, 7-weekday).Format("2006-01-02")
		var weekDays int
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(DISTINCT reviewed_on) FROM learning_review_events
			WHERE user_id=? AND outcome='applied' AND reviewed_on>=? AND reviewed_on<=?
		`, userID, monday, sunday).Scan(&weekDays); err != nil {
			return 0, err
		}
		if weekDays >= 5 {
			weekKey := fmt.Sprintf("week:%04d-W%02d", isoYear, isoWeek)
			res, err := tx.ExecContext(ctx, `
				INSERT OR IGNORE INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
				VALUES (?, ?, ?, 20, 'weekly_streak', ?, ?)
			`, "lg_"+randomToken()[:12], userID, weekKey, fmt.Sprintf("本周坚持 5 天奖励 (%04d-W%02d)", isoYear, isoWeek), nowStr)
			if err != nil {
				return 0, err
			}
			if n, _ := res.RowsAffected(); n == 1 {
				earned += 20
			}
		}
	}

	return earned, nil
}

// ================= PERSONAL CARDS =================

type PersonalCard struct {
	ID            string `json:"id"`
	Front         string `json:"front"`
	Back          string `json:"back"`
	Note          string `json:"note"`
	StarredCardID string `json:"starredCardId,omitempty"`
	Archived      bool   `json:"archived"`
	UpdatedAt     string `json:"updatedAt"`
}

func (s *Server) listPersonalCards(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT id, front, back, note, starred_card_id, archived, updated_at
		FROM learning_personal_cards
		WHERE user_id=? AND archived=0
		ORDER BY updated_at DESC
	`, p.user.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []PersonalCard{}
	for rows.Next() {
		var c PersonalCard
		var arch int
		if err := rows.Scan(&c.ID, &c.Front, &c.Back, &c.Note, &c.StarredCardID, &arch, &c.UpdatedAt); err != nil {
			return err
		}
		c.Archived = arch != 0
		out = append(out, c)
	}
	return send(w, 200, map[string]any{"cards": out})
}

func (s *Server) upsertPersonalCard(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in PersonalCard
	if err := decode(w, r, &in); err != nil {
		return err
	}
	in.Front = strings.TrimSpace(in.Front)
	in.Back = strings.TrimSpace(in.Back)
	if in.Front == "" || in.Back == "" {
		return bad("正面和背面内容不能为空")
	}
	if in.ID == "" {
		in.ID = "pc_" + randomToken()[:12]
	}
	now := time.Now().UTC().Format(time.RFC3339)
	arch := 0
	if in.Archived {
		arch = 1
	}
	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO learning_personal_cards (user_id, id, front, back, note, starred_card_id, archived, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, id) DO UPDATE SET
			front=excluded.front, back=excluded.back, note=excluded.note,
			starred_card_id=excluded.starred_card_id, archived=excluded.archived, updated_at=excluded.updated_at
	`, p.user.ID, in.ID, in.Front, in.Back, strings.TrimSpace(in.Note), strings.TrimSpace(in.StarredCardID), arch, now)
	if err != nil {
		return err
	}
	in.UpdatedAt = now
	return send(w, 200, in)
}

// ================= CARD FEEDBACK (标疑/纠错) =================

type FeedbackItem struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	CardID     string `json:"cardId"`
	TextbookID string `json:"textbookId"`
	Category   string `json:"category"`
	Note       string `json:"note"`
	Status     string `json:"status"`
	CreatedAt  string `json:"createdAt"`
	ResolvedAt string `json:"resolvedAt,omitempty"`
}

func (s *Server) createFeedback(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in struct {
		ID         string `json:"id"`
		CardID     string `json:"cardId"`
		TextbookID string `json:"textbookId"`
		Category   string `json:"category"`
		Note       string `json:"note"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	in.CardID = strings.TrimSpace(in.CardID)
	in.Category = strings.TrimSpace(in.Category)
	if in.CardID == "" || in.Category == "" {
		return bad("cardId 和问题类型不能为空")
	}
	if in.ID == "" {
		in.ID = "fb_" + randomToken()[:12]
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.ExecContext(r.Context(), `
		INSERT OR IGNORE INTO learning_feedback (id, user_id, card_id, textbook_id, category, note, status, created_at)
		VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
	`, in.ID, p.user.ID, in.CardID, strings.TrimSpace(in.TextbookID), in.Category, strings.TrimSpace(in.Note), now)
	if err != nil {
		return err
	}
	return send(w, 200, map[string]any{"id": in.ID, "status": "open", "createdAt": now})
}

func (s *Server) adminListFeedback(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT id, user_id, card_id, textbook_id, category, note, status, created_at, resolved_at
		FROM learning_feedback
		ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC
		LIMIT 100
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []FeedbackItem{}
	for rows.Next() {
		var f FeedbackItem
		if err := rows.Scan(&f.ID, &f.UserID, &f.CardID, &f.TextbookID, &f.Category, &f.Note, &f.Status, &f.CreatedAt, &f.ResolvedAt); err != nil {
			return err
		}
		out = append(out, f)
	}
	return send(w, 200, map[string]any{"feedback": out})
}

func (s *Server) adminResolveFeedback(w http.ResponseWriter, r *http.Request) error {
	p, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	id := r.PathValue("id")
	var in struct {
		Status string `json:"status"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Status != "resolved" && in.Status != "dismissed" {
		return bad("status 必须为 resolved 或 dismissed")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(r.Context(), `
		UPDATE learning_feedback SET status=?, resolved_at=?, resolved_by=? WHERE id=?
	`, in.Status, now, p.user.ID, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return &apiError{404, "not_found", "反馈记录不存在"}
	}
	return send(w, 200, map[string]any{"id": id, "status": in.Status, "resolvedAt": now})
}

// ================= BATCH IMPORT WITH STABLE IDs & DRY-RUN PREVIEW =================

type batchImportItem struct {
	ItemID       string          `json:"itemId"`
	CardID       string          `json:"cardId"`
	NodeID       string          `json:"nodeId"`
	TemplateType string          `json:"templateType"`
	BusinessKey  string          `json:"businessKey"`
	Prompt       json.RawMessage `json:"prompt"`
	Answer       json.RawMessage `json:"answer"`
	Archived     bool            `json:"archived"`
}

func (s *Server) adminImportTextbookItems(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	var in struct {
		DryRun bool              `json:"dryRun"`
		Items  []batchImportItem `json:"items"`
	}
	if err := decodeWithLimit(w, r, &in, adminMaxBodyBytes); err != nil {
		return err
	}
	if len(in.Items) == 0 {
		return bad("导入列表不能为空")
	}

	// Build lookup maps for existing items by ID and by (nodeId|businessKey)
	existingByID := map[string]string{}     // itemId -> cardId
	existingByKey := map[string][2]string{} // nodeId|businessKey -> [itemId, cardId]
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT i.id, i.node_id, i.business_key, COALESCE(c.id, '')
		FROM learning_items i
		LEFT JOIN learning_cards c ON c.item_id = i.id AND c.card_type = 'default'
		WHERE i.textbook_id = ?
	`, textbookID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var iid, nid, bkey, cid string
		if err := rows.Scan(&iid, &nid, &bkey, &cid); err != nil {
			rows.Close()
			return err
		}
		existingByID[iid] = cid
		if bkey != "" {
			existingByKey[nid+"|"+bkey] = [2]string{iid, cid}
		}
	}
	rows.Close()

	type previewRow struct {
		Action      string `json:"action"` // create | update
		ItemID      string `json:"itemId"`
		CardID      string `json:"cardId"`
		BusinessKey string `json:"businessKey"`
	}
	preview := make([]previewRow, 0, len(in.Items))
	creates, updates := 0, 0
	now := time.Now().UTC().Format(time.RFC3339)

	var tx *sql.Tx
	if !in.DryRun {
		tx, err = s.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
	}

	for idx, it := range in.Items {
		if it.NodeID == "" || len(it.Prompt) == 0 || len(it.Answer) == 0 {
			return bad(fmt.Sprintf("第 %d 行缺少 nodeId / prompt / answer", idx+1))
		}
		if it.TemplateType == "" {
			it.TemplateType = "word"
		}
		action := "create"
		resolvedItemID := strings.TrimSpace(it.ItemID)
		resolvedCardID := strings.TrimSpace(it.CardID)

		if resolvedItemID != "" {
			if prevCardID, ok := existingByID[resolvedItemID]; ok {
				action = "update"
				if resolvedCardID == "" && prevCardID != "" {
					resolvedCardID = prevCardID
				}
			}
		} else if it.BusinessKey != "" {
			if pair, ok := existingByKey[it.NodeID+"|"+it.BusinessKey]; ok {
				action = "update"
				resolvedItemID = pair[0]
				if resolvedCardID == "" && pair[1] != "" {
					resolvedCardID = pair[1]
				}
			}
		}

		if resolvedItemID == "" {
			resolvedItemID = "it_" + randomToken()[:12]
		}
		if resolvedCardID == "" {
			resolvedCardID = "cd_" + randomToken()[:12]
		}
		if action == "create" {
			creates++
		} else {
			updates++
		}
		preview = append(preview, previewRow{Action: action, ItemID: resolvedItemID, CardID: resolvedCardID, BusinessKey: it.BusinessKey})

		if !in.DryRun {
			arch := 0
			if it.Archived {
				arch = 1
			}
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_items (id, textbook_id, node_id, template_type, business_key, payload_json, sort_order, archived, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					node_id=excluded.node_id, template_type=excluded.template_type, business_key=excluded.business_key,
					archived=excluded.archived, updated_at=excluded.updated_at
			`, resolvedItemID, textbookID, it.NodeID, it.TemplateType, it.BusinessKey, idx+1, arch, now, now); err != nil {
				return err
			}
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_cards (id, item_id, textbook_id, node_id, card_type, prompt_json, answer_json, sort_order, archived, created_at, updated_at)
				VALUES (?, ?, ?, ?, 'default', ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					node_id=excluded.node_id, prompt_json=excluded.prompt_json, answer_json=excluded.answer_json,
					archived=excluded.archived, updated_at=excluded.updated_at
			`, resolvedCardID, resolvedItemID, textbookID, it.NodeID, string(it.Prompt), string(it.Answer), idx+1, arch, now, now); err != nil {
				return err
			}
		}
	}

	if tx != nil {
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return send(w, 200, map[string]any{
		"dryRun":  in.DryRun,
		"creates": creates,
		"updates": updates,
		"preview": preview,
	})
}

// ================= REWARDS & REDEMPTIONS =================

type RewardItem struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	IconName   string `json:"iconName"`
	Cost       int    `json:"cost"`
	LimitLabel string `json:"limitLabel"`
	Active     bool   `json:"active"`
	SortOrder  int    `json:"sortOrder"`
}

type LedgerEntry struct {
	ID        string `json:"id"`
	Delta     int    `json:"delta"`
	Kind      string `json:"kind"`
	Reason    string `json:"reason"`
	CreatedAt string `json:"createdAt"`
}

type RedemptionRecord struct {
	ID          string `json:"id"`
	UserID      string `json:"userId"`
	RewardID    string `json:"rewardId"`
	RewardTitle string `json:"rewardTitle"`
	Cost        int    `json:"cost"`
	Status      string `json:"status"`
	CreatedAt   string `json:"createdAt"`
	DecidedAt   string `json:"decidedAt,omitempty"`
}

func (s *Server) userPointsBalance(ctx context.Context, userID string) (int, error) {
	var bal int
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(delta), 0) FROM reward_ledger WHERE user_id=?`, userID).Scan(&bal)
	return bal, err
}

func (s *Server) getRewardsSummary(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	balance, err := s.userPointsBalance(r.Context(), p.user.ID)
	if err != nil {
		return err
	}

	// Current ISO week reviewed days in Asia/Shanghai
	loc, _ := time.LoadLocation("Asia/Shanghai")
	nowLocal := time.Now().In(loc)
	wd := int(nowLocal.Weekday())
	if wd == 0 {
		wd = 7
	}
	monday := nowLocal.AddDate(0, 0, -(wd - 1)).Format("2006-01-02")
	sunday := nowLocal.AddDate(0, 0, 7-wd).Format("2006-01-02")
	var weekDaysDone int
	_ = s.db.QueryRowContext(r.Context(), `
		SELECT COUNT(DISTINCT reviewed_on) FROM learning_review_events
		WHERE user_id=? AND outcome='applied' AND reviewed_on>=? AND reviewed_on<=?
	`, p.user.ID, monday, sunday).Scan(&weekDaysDone)

	rRows, err := s.db.QueryContext(r.Context(), `SELECT id, title, icon_name, cost, limit_label, active, sort_order FROM reward_catalog WHERE active=1 ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return err
	}
	defer rRows.Close()
	rewards := []RewardItem{}
	for rRows.Next() {
		var rw RewardItem
		var act int
		if err := rRows.Scan(&rw.ID, &rw.Title, &rw.IconName, &rw.Cost, &rw.LimitLabel, &act, &rw.SortOrder); err != nil {
			return err
		}
		rw.Active = act != 0
		rewards = append(rewards, rw)
	}

	lRows, err := s.db.QueryContext(r.Context(), `SELECT id, delta, kind, reason, created_at FROM reward_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 30`, p.user.ID)
	if err != nil {
		return err
	}
	defer lRows.Close()
	ledger := []LedgerEntry{}
	for lRows.Next() {
		var le LedgerEntry
		if err := lRows.Scan(&le.ID, &le.Delta, &le.Kind, &le.Reason, &le.CreatedAt); err != nil {
			return err
		}
		ledger = append(ledger, le)
	}

	dRows, err := s.db.QueryContext(r.Context(), `SELECT id, user_id, reward_id, reward_title, cost, status, created_at, decided_at FROM reward_redemptions WHERE user_id=? ORDER BY created_at DESC LIMIT 20`, p.user.ID)
	if err != nil {
		return err
	}
	defer dRows.Close()
	redemptions := []RedemptionRecord{}
	for dRows.Next() {
		var rd RedemptionRecord
		if err := dRows.Scan(&rd.ID, &rd.UserID, &rd.RewardID, &rd.RewardTitle, &rd.Cost, &rd.Status, &rd.CreatedAt, &rd.DecidedAt); err != nil {
			return err
		}
		redemptions = append(redemptions, rd)
	}

	return send(w, 200, map[string]any{
		"balance":      balance,
		"weekDaysDone": weekDaysDone,
		"rewards":      rewards,
		"redemptions":  redemptions,
		"ledger":       ledger,
	})
}

func (s *Server) getRewardsHistory(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	kind := q.Get("type")
	if kind != "redemptions" {
		kind = "all"
	}
	offset := 0
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}
	limit := 30
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			if n > 100 {
				n = 100
			}
			limit = n
		}
	}

	if kind == "redemptions" {
		rows, err := s.db.QueryContext(r.Context(), `
			SELECT id, user_id, reward_id, reward_title, cost, status, created_at, decided_at
			FROM reward_redemptions
			WHERE user_id=?
			ORDER BY created_at DESC, id DESC
			LIMIT ? OFFSET ?
		`, p.user.ID, limit+1, offset)
		if err != nil {
			return err
		}
		defer rows.Close()
		items := []RedemptionRecord{}
		for rows.Next() {
			var rd RedemptionRecord
			if err := rows.Scan(&rd.ID, &rd.UserID, &rd.RewardID, &rd.RewardTitle, &rd.Cost, &rd.Status, &rd.CreatedAt, &rd.DecidedAt); err != nil {
				return err
			}
			items = append(items, rd)
		}
		hasMore := len(items) > limit
		if hasMore {
			items = items[:limit]
		}
		return send(w, 200, map[string]any{
			"type":       "redemptions",
			"items":      items,
			"hasMore":    hasMore,
			"nextOffset": offset + len(items),
		})
	}

	rows, err := s.db.QueryContext(r.Context(), `
		SELECT id, delta, kind, reason, created_at
		FROM reward_ledger
		WHERE user_id=?
		ORDER BY created_at DESC, id DESC
		LIMIT ? OFFSET ?
	`, p.user.ID, limit+1, offset)
	if err != nil {
		return err
	}
	defer rows.Close()
	items := []LedgerEntry{}
	for rows.Next() {
		var le LedgerEntry
		if err := rows.Scan(&le.ID, &le.Delta, &le.Kind, &le.Reason, &le.CreatedAt); err != nil {
			return err
		}
		items = append(items, le)
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	return send(w, 200, map[string]any{
		"type":       "all",
		"items":      items,
		"hasMore":    hasMore,
		"nextOffset": offset + len(items),
	})
}

func (s *Server) createRedemption(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in struct {
		RewardID string `json:"rewardId"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var title string
	var cost int
	err = tx.QueryRowContext(r.Context(), `SELECT title, cost FROM reward_catalog WHERE id=? AND active=1`, in.RewardID).Scan(&title, &cost)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "奖励项不存在或已下架"}
	}
	if err != nil {
		return err
	}

	var balance int
	if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(SUM(delta), 0) FROM reward_ledger WHERE user_id=?`, p.user.ID).Scan(&balance); err != nil {
		return err
	}
	if balance < cost {
		return bad(fmt.Sprintf("积分不足（当前 %d 分，需要 %d 分）", balance, cost))
	}

	now := time.Now().UTC().Format(time.RFC3339)
	rdID := "rd_" + randomToken()[:12]
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO reward_redemptions (id, user_id, reward_id, reward_title, cost, status, created_at)
		VALUES (?, ?, ?, ?, ?, 'pending', ?)
	`, rdID, p.user.ID, in.RewardID, title, cost, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
		VALUES (?, ?, ?, ?, 'redemption', ?, ?)
	`, "lg_"+randomToken()[:12], p.user.ID, "redeem:"+rdID, -cost, "兑换申请："+title, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"id":          rdID,
		"rewardTitle": title,
		"cost":        cost,
		"status":      "pending",
		"newBalance":  balance - cost,
	})
}

func (s *Server) redeemWishGoal(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in struct {
		Title string `json:"title"`
		Cost  int    `json:"cost"`
	}
	if r.Body != nil {
		_ = decode(w, r, &in)
	}
	title := strings.TrimSpace(in.Title)
	cost := in.Cost

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if title == "" || cost <= 0 {
		var savedTitle string
		var savedCost int
		err := tx.QueryRowContext(r.Context(), `
			SELECT wish_title, wish_cost FROM learning_user_settings WHERE user_id=?
		`, p.user.ID).Scan(&savedTitle, &savedCost)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if title == "" {
			title = strings.TrimSpace(savedTitle)
		}
		if cost <= 0 {
			cost = savedCost
		}
	}
	if title == "" || cost <= 0 {
		return bad("请先设定一个心愿名称与所需积分")
	}

	var balance int
	if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(SUM(delta), 0) FROM reward_ledger WHERE user_id=?`, p.user.ID).Scan(&balance); err != nil {
		return err
	}
	if balance < cost {
		return bad(fmt.Sprintf("积分不足（当前 %d 分，需要 %d 分）", balance, cost))
	}

	now := time.Now().UTC().Format(time.RFC3339)
	rdID := "rd_" + randomToken()[:12]
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO reward_redemptions (id, user_id, reward_id, reward_title, cost, status, created_at, decided_at, decided_by)
		VALUES (?, ?, 'wish', ?, ?, 'fulfilled', ?, ?, ?)
	`, rdID, p.user.ID, title, cost, now, now, p.user.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
		VALUES (?, ?, ?, ?, 'redemption', ?, ?)
	`, "lg_"+randomToken()[:12], p.user.ID, "redeem:"+rdID, -cost, "兑换心愿："+title, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `
		UPDATE learning_user_settings SET wish_title='', wish_cost=0, updated_at=? WHERE user_id=?
	`, now, p.user.ID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"id":          rdID,
		"rewardTitle": title,
		"cost":        cost,
		"status":      "fulfilled",
		"newBalance":  balance - cost,
	})
}

func (s *Server) adminRewardsOverview(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	rRows, err := s.db.QueryContext(r.Context(), `SELECT id, title, icon_name, cost, limit_label, active, sort_order FROM reward_catalog ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return err
	}
	defer rRows.Close()
	rewards := []RewardItem{}
	for rRows.Next() {
		var rw RewardItem
		var act int
		if err := rRows.Scan(&rw.ID, &rw.Title, &rw.IconName, &rw.Cost, &rw.LimitLabel, &act, &rw.SortOrder); err != nil {
			return err
		}
		rw.Active = act != 0
		rewards = append(rewards, rw)
	}

	dRows, err := s.db.QueryContext(r.Context(), `
		SELECT id, user_id, reward_id, reward_title, cost, status, created_at, decided_at
		FROM reward_redemptions
		ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
		LIMIT 50
	`)
	if err != nil {
		return err
	}
	defer dRows.Close()
	redemptions := []RedemptionRecord{}
	for dRows.Next() {
		var rd RedemptionRecord
		if err := dRows.Scan(&rd.ID, &rd.UserID, &rd.RewardID, &rd.RewardTitle, &rd.Cost, &rd.Status, &rd.CreatedAt, &rd.DecidedAt); err != nil {
			return err
		}
		redemptions = append(redemptions, rd)
	}
	return send(w, 200, map[string]any{"rewards": rewards, "redemptions": redemptions})
}

func (s *Server) adminUpsertReward(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	var in RewardItem
	if err := decode(w, r, &in); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || in.Cost <= 0 {
		return bad("奖励名称不能为空且积分必须大于 0")
	}
	if in.ID == "" {
		in.ID = "rw_" + randomToken()[:10]
	}
	if in.IconName == "" {
		in.IconName = "gift"
	}
	if in.LimitLabel == "" {
		in.LimitLabel = "随时可兑"
	}
	act := 0
	if in.Active {
		act = 1
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(r.Context(), `
		INSERT INTO reward_catalog (id, title, icon_name, cost, limit_label, active, sort_order, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			title=excluded.title, icon_name=excluded.icon_name, cost=excluded.cost,
			limit_label=excluded.limit_label, active=excluded.active, sort_order=excluded.sort_order, updated_at=excluded.updated_at
	`, in.ID, in.Title, in.IconName, in.Cost, in.LimitLabel, act, in.SortOrder, now, now)
	if err != nil {
		return err
	}
	return send(w, 200, in)
}

func (s *Server) adminAdjustPoints(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	var in struct {
		UserID string `json:"userId"`
		Delta  int    `json:"delta"`
		Reason string `json:"reason"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if in.Delta == 0 || in.Reason == "" {
		return bad("积分变动值和原因不能为空")
	}
	userID := strings.TrimSpace(in.UserID)
	if userID == "" {
		// Default to the first student account in single-child household
		err := s.db.QueryRowContext(r.Context(), `SELECT id FROM users WHERE role='student' ORDER BY created_at ASC LIMIT 1`).Scan(&userID)
		if err != nil {
			return bad("未找到学生账号，请指定 userId")
		}
	}
	now := time.Now().UTC().Format(time.RFC3339)
	id := "lg_" + randomToken()[:12]
	if _, err := s.db.ExecContext(r.Context(), `
		INSERT INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
		VALUES (?, ?, ?, ?, 'parent_adjust', ?, ?)
	`, id, userID, "manual:"+id, in.Delta, in.Reason, now); err != nil {
		return err
	}
	bal, _ := s.userPointsBalance(r.Context(), userID)
	return send(w, 200, map[string]any{"id": id, "userId": userID, "delta": in.Delta, "newBalance": bal})
}

func (s *Server) adminDecideRedemption(w http.ResponseWriter, r *http.Request) error {
	p, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	id := r.PathValue("id")
	var in struct {
		Status string `json:"status"` // fulfilled | rejected
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Status != "fulfilled" && in.Status != "rejected" {
		return bad("status 必须为 fulfilled 或 rejected")
	}

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var userID, title, curStatus string
	var cost int
	err = tx.QueryRowContext(r.Context(), `SELECT user_id, reward_title, cost, status FROM reward_redemptions WHERE id=?`, id).Scan(&userID, &title, &cost, &curStatus)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "兑换记录不存在"}
	}
	if err != nil {
		return err
	}
	if curStatus != "pending" {
		return bad("该兑换申请已处理，无法重复操作")
	}

	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := tx.ExecContext(r.Context(), `
		UPDATE reward_redemptions SET status=?, decided_at=?, decided_by=? WHERE id=?
	`, in.Status, now, p.user.ID, id); err != nil {
		return err
	}

	if in.Status == "rejected" {
		if _, err := tx.ExecContext(r.Context(), `
			INSERT OR IGNORE INTO reward_ledger (id, user_id, source_event_id, delta, kind, reason, created_at)
			VALUES (?, ?, ?, ?, 'refund', ?, ?)
		`, "lg_"+randomToken()[:12], userID, "refund:"+id, cost, "兑换退回返还："+title, now); err != nil {
			return err
		}
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"id": id, "status": in.Status, "decidedAt": now})
}

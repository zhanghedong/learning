package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

var srsIntervals = [6]int{0, 1, 3, 7, 14, 30}

const adminMaxBodyBytes int64 = 4 << 20

// AdvanceSchedule computes the next SRS box and due date (YYYY-MM-DD) given current box (0..5),
// rating ("forgot"|"fuzzy"|"good"), and reviewedOn ("YYYY-MM-DD").
func AdvanceSchedule(box int, rating string, reviewedOn string) (int, string, error) {
	if box < 0 || box > 5 {
		return 0, "", bad("无效的复习档位")
	}
	base, err := time.Parse("2006-01-02", reviewedOn)
	if err != nil {
		return 0, "", bad("答题日期格式应为 YYYY-MM-DD")
	}
	var nextBox, days int
	switch rating {
	case "good":
		nextBox = box + 1
		if nextBox > 5 {
			nextBox = 5
		}
		days = srsIntervals[nextBox]
	case "fuzzy":
		if box == 0 {
			nextBox = 1
			days = 1
		} else {
			nextBox = box
			days = srsIntervals[box]
			if days > 2 {
				days = 2
			}
		}
	case "forgot":
		nextBox = 1
		days = 1
	default:
		return 0, "", bad("无效的复习结果")
	}
	return nextBox, base.AddDate(0, 0, days).Format("2006-01-02"), nil
}

func (s *Server) learningRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/learning/catalog", s.wrap(s.getLearningCatalog))
	mux.HandleFunc("GET /api/v1/learning/content", s.wrap(s.getLearningContent))
	mux.HandleFunc("GET /api/v1/learning/state", s.wrap(s.getLearningState))
	mux.HandleFunc("PUT /api/v1/learning/settings", s.wrap(s.putLearningSettings))
	mux.HandleFunc("POST /api/v1/learning/reviews", s.wrap(s.postLearningReviews))

	mux.HandleFunc("GET /api/v1/admin/content/subjects", s.wrap(s.adminListSubjects))
	mux.HandleFunc("POST /api/v1/admin/content/subjects", s.wrap(s.adminUpsertSubject))
	mux.HandleFunc("GET /api/v1/admin/content/textbooks", s.wrap(s.adminListTextbooks))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks", s.wrap(s.adminUpsertTextbook))
	mux.HandleFunc("GET /api/v1/admin/content/textbooks/{id}", s.wrap(s.adminGetTextbook))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/nodes", s.wrap(s.adminUpsertNode))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/items", s.wrap(s.adminUpsertItem))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/cards/{cardId}/status", s.wrap(s.adminSetCardStatus))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/publish", s.wrap(s.adminPublishTextbook))
	mux.HandleFunc("POST /api/v1/admin/content/textbooks/{id}/status", s.wrap(s.adminSetTextbookStatus))
	mux.HandleFunc("POST /api/v1/admin/content/seed-demo", s.wrap(s.adminSeedDemo))
	s.phase2Routes(mux)
	s.phase3Routes(mux)
	s.cramRoutes(mux)
}

func (s *Server) learningPrincipal(r *http.Request) (principal, error) {
	p, err := s.principal(r)
	if err != nil {
		return p, err
	}
	if p.user.MustChangePassword {
		return p, &apiError{403, "password_change_required", "请先修改初始密码"}
	}
	return p, nil
}

func (s *Server) parentPrincipal(r *http.Request) (principal, error) {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return p, err
	}
	if p.user.Role != "parent" {
		return p, &apiError{403, "forbidden", "需要家长权限才能执行此操作"}
	}
	return p, nil
}

type LearningSubject struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ColorKey  string `json:"colorKey"`
	IconName  string `json:"iconName"`
	SortOrder int    `json:"sortOrder"`
}

type LearningTextbookSummary struct {
	ID               string `json:"id"`
	SubjectID        string `json:"subjectId"`
	Stage            string `json:"stage"`
	GradeLabel       string `json:"gradeLabel"`
	Publisher        string `json:"publisher"`
	Title            string `json:"title"`
	Description      string `json:"description"`
	PublishedVersion int    `json:"publishedVersion"`
	Status           string `json:"status"`
	CardCount        int    `json:"cardCount"`
	SHA256           string `json:"sha256,omitempty"`
	UpdatedAt        string `json:"updatedAt"`
}

type LearningNode struct {
	ID         string  `json:"id"`
	TextbookID string  `json:"textbookId"`
	ParentID   *string `json:"parentId,omitempty"`
	Title      string  `json:"title"`
	SortOrder  int     `json:"sortOrder"`
}

type LearningItem struct {
	ID           string          `json:"id"`
	TextbookID   string          `json:"textbookId"`
	NodeID       string          `json:"nodeId"`
	TemplateType string          `json:"templateType"`
	BusinessKey  string          `json:"businessKey"`
	Payload      json.RawMessage `json:"payload"`
	SortOrder    int             `json:"sortOrder"`
	Archived     bool            `json:"archived"`
}

type LearningCard struct {
	ID           string          `json:"id"`
	ItemID       string          `json:"itemId"`
	TextbookID   string          `json:"textbookId"`
	NodeID       string          `json:"nodeId"`
	TemplateType string          `json:"templateType"`
	CardType     string          `json:"cardType"`
	Prompt       json.RawMessage `json:"prompt"`
	Answer       json.RawMessage `json:"answer"`
	SortOrder    int             `json:"sortOrder"`
	Archived     bool            `json:"archived"`
}

type LearningCardState struct {
	CardID         string `json:"cardId"`
	Box            int    `json:"box"`
	DueOn          string `json:"dueOn"`
	LastReviewedOn string `json:"lastReviewedOn"`
	FirstLearnedOn string `json:"firstLearnedOn"`
	LastRating     string `json:"lastRating"`
	StateVersion   int    `json:"stateVersion"`
	SyncSeq        int64  `json:"syncSeq"`
	UpdatedAt      string `json:"updatedAt"`
}

type LearningSettings struct {
	StagePreset      string   `json:"stagePreset"`
	DailyLimit       int      `json:"dailyLimit"`
	NewLimit         int      `json:"newLimit"`
	Timezone         string   `json:"timezone"`
	EnabledTextbooks []string `json:"enabledTextbooks"`
	DisabledNodes    []string `json:"disabledNodes"`
	DeferredCards    []string `json:"deferredCards"`
	WishTitle        string   `json:"wishTitle"`
	WishCost         int      `json:"wishCost"`
	UpdatedAt        string   `json:"updatedAt,omitempty"`
}

type PublishedTextbookSnapshot struct {
	Textbook LearningTextbookSummary `json:"textbook"`
	Version  int                     `json:"version"`
	Nodes    []LearningNode          `json:"nodes"`
	Items    []LearningItem          `json:"items"`
	Cards    []LearningCard          `json:"cards"`
}

func (s *Server) listSubjects(r *http.Request) ([]LearningSubject, error) {
	rows, err := s.db.QueryContext(r.Context(), `SELECT id, name, color_key, icon_name, sort_order FROM learning_subjects ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LearningSubject{}
	for rows.Next() {
		var sub LearningSubject
		if err := rows.Scan(&sub.ID, &sub.Name, &sub.ColorKey, &sub.IconName, &sub.SortOrder); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}

func (s *Server) getLearningCatalog(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.learningPrincipal(r); err != nil {
		return err
	}
	subjects, err := s.listSubjects(r)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT t.id, t.subject_id, t.stage, t.grade_label, t.publisher, t.title, t.description,
		       t.published_version, t.status, COALESCE(v.card_count, 0), COALESCE(v.sha256, ''), t.updated_at
		FROM learning_textbooks t
		LEFT JOIN learning_textbook_versions v
		  ON v.textbook_id = t.id AND v.version = t.published_version
		WHERE t.published_version > 0 AND t.status = 'published'
		ORDER BY t.stage ASC, t.subject_id ASC, t.id ASC
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	books := []LearningTextbookSummary{}
	for rows.Next() {
		var b LearningTextbookSummary
		if err := rows.Scan(&b.ID, &b.SubjectID, &b.Stage, &b.GradeLabel, &b.Publisher, &b.Title, &b.Description,
			&b.PublishedVersion, &b.Status, &b.CardCount, &b.SHA256, &b.UpdatedAt); err != nil {
			return err
		}
		books = append(books, b)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"subjects": subjects, "textbooks": books})
}

func (s *Server) getLearningContent(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.learningPrincipal(r); err != nil {
		return err
	}
	textbookID := strings.TrimSpace(r.URL.Query().Get("textbookId"))
	if textbookID == "" {
		return bad("缺少 textbookId")
	}
	versionStr := strings.TrimSpace(r.URL.Query().Get("version"))
	var version int
	if versionStr != "" {
		v, err := strconv.Atoi(versionStr)
		if err != nil || v <= 0 {
			return bad("version 必须为正整数")
		}
		version = v
	} else {
		err := s.db.QueryRowContext(r.Context(), `SELECT published_version FROM learning_textbooks WHERE id=? AND status='published'`, textbookID).Scan(&version)
		if errors.Is(err, sql.ErrNoRows) || version <= 0 {
			return &apiError{404, "not_found", "教材不存在或尚未发布"}
		}
		if err != nil {
			return err
		}
	}
	var sha, contentJSON, publishedAt string
	err := s.db.QueryRowContext(r.Context(), `SELECT sha256, content_json, published_at FROM learning_textbook_versions WHERE textbook_id=? AND version=?`, textbookID, version).Scan(&sha, &contentJSON, &publishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "指定教材版本不存在"}
	}
	if err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"textbookId":  textbookID,
		"version":     version,
		"sha256":      sha,
		"publishedAt": publishedAt,
		"snapshot":    json.RawMessage(contentJSON),
	})
}

func (s *Server) loadUserSettings(r *http.Request, userID string) (LearningSettings, error) {
	out := LearningSettings{
		StagePreset:      "junior",
		DailyLimit:       25,
		NewLimit:         5,
		Timezone:         "Asia/Shanghai",
		EnabledTextbooks: []string{},
		DisabledNodes:    []string{},
		DeferredCards:    []string{},
	}
	var enabledJSON, disabledNodesJSON, deferredCardsJSON string
	err := s.db.QueryRowContext(r.Context(), `
		SELECT stage_preset, daily_limit, new_limit, timezone, enabled_textbooks_json, disabled_nodes_json, deferred_cards_json, wish_title, wish_cost, updated_at
		FROM learning_user_settings WHERE user_id=?
	`, userID).Scan(&out.StagePreset, &out.DailyLimit, &out.NewLimit, &out.Timezone, &enabledJSON, &disabledNodesJSON, &deferredCardsJSON, &out.WishTitle, &out.WishCost, &out.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if enabledJSON != "" {
		_ = json.Unmarshal([]byte(enabledJSON), &out.EnabledTextbooks)
	}
	if disabledNodesJSON != "" {
		_ = json.Unmarshal([]byte(disabledNodesJSON), &out.DisabledNodes)
	}
	if deferredCardsJSON != "" {
		_ = json.Unmarshal([]byte(deferredCardsJSON), &out.DeferredCards)
	}
	if out.EnabledTextbooks == nil {
		out.EnabledTextbooks = []string{}
	}
	if out.DisabledNodes == nil {
		out.DisabledNodes = []string{}
	}
	if out.DeferredCards == nil {
		out.DeferredCards = []string{}
	}
	return out, nil
}

func (s *Server) getLearningState(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var sinceSeq int64
	if raw := strings.TrimSpace(r.URL.Query().Get("since_seq")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			return bad("since_seq 必须为非负整数")
		}
		sinceSeq = v
	}
	settings, err := s.loadUserSettings(r, p.user.ID)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at
		FROM learning_card_states
		WHERE user_id=? AND sync_seq>?
		ORDER BY sync_seq ASC
	`, p.user.ID, sinceSeq)
	if err != nil {
		return err
	}
	defer rows.Close()
	states := []LearningCardState{}
	latestSeq := sinceSeq
	for rows.Next() {
		var st LearningCardState
		if err := rows.Scan(&st.CardID, &st.Box, &st.DueOn, &st.LastReviewedOn, &st.FirstLearnedOn, &st.LastRating, &st.StateVersion, &st.SyncSeq, &st.UpdatedAt); err != nil {
			return err
		}
		if st.SyncSeq > latestSeq {
			latestSeq = st.SyncSeq
		}
		states = append(states, st)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	loc, locErr := time.LoadLocation(settings.Timezone)
	if locErr != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	nowLocal := time.Now().UTC().In(loc)
	todayStr := nowLocal.Format("2006-01-02")
	startStr := nowLocal.AddDate(0, 0, -6).Format("2006-01-02")

	type dailyDurPoint struct {
		Date       string `json:"date"`
		DurationMs int64  `json:"durationMs"`
		Reviews    int    `json:"reviews"`
	}
	durMap := map[string]dailyDurPoint{}
	if dRows, dErr := s.db.QueryContext(r.Context(), `
		SELECT reviewed_on, COALESCE(SUM(duration_ms), 0), COUNT(*)
		FROM learning_review_events
		WHERE user_id=? AND outcome='applied' AND reviewed_on>=? AND reviewed_on<=?
		GROUP BY reviewed_on
	`, p.user.ID, startStr, todayStr); dErr == nil {
		for dRows.Next() {
			var pt dailyDurPoint
			if scanErr := dRows.Scan(&pt.Date, &pt.DurationMs, &pt.Reviews); scanErr == nil {
				durMap[pt.Date] = pt
			}
		}
		dRows.Close()
	}
	weeklyDurations := make([]dailyDurPoint, 0, 7)
	for i := 6; i >= 0; i-- {
		d := nowLocal.AddDate(0, 0, -i).Format("2006-01-02")
		if pt, ok := durMap[d]; ok {
			weeklyDurations = append(weeklyDurations, pt)
		} else {
			weeklyDurations = append(weeklyDurations, dailyDurPoint{Date: d})
		}
	}
	todayDurationMs := durMap[todayStr].DurationMs
	return send(w, 200, map[string]any{
		"settings":        settings,
		"states":          states,
		"latestSeq":       latestSeq,
		"todayDurationMs": todayDurationMs,
		"weeklyDurations": weeklyDurations,
	})
}

func (s *Server) putLearningSettings(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in LearningSettings
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.StagePreset == "" {
		in.StagePreset = "junior"
	}
	if in.StagePreset != "primary" && in.StagePreset != "junior" && in.StagePreset != "senior" {
		return bad("无效的学段预设")
	}
	if in.DailyLimit < 1 || in.DailyLimit > 200 {
		return bad("每日上限应在 1~200 之间")
	}
	if in.NewLimit < 0 || in.NewLimit > 100 {
		return bad("每日新卡数应在 0~100 之间")
	}
	if in.Timezone == "" {
		in.Timezone = "Asia/Shanghai"
	}
	if _, err := time.LoadLocation(in.Timezone); err != nil {
		return bad("无效的时区")
	}
	if in.EnabledTextbooks == nil {
		in.EnabledTextbooks = []string{}
	}
	if in.DisabledNodes == nil {
		in.DisabledNodes = []string{}
	}
	if in.DeferredCards == nil {
		in.DeferredCards = []string{}
	}
	in.WishTitle = strings.TrimSpace(in.WishTitle)
	if len([]rune(in.WishTitle)) > 60 {
		return bad("心愿名称不能超过 60 个字")
	}
	if in.WishCost < 0 || in.WishCost > 100000 {
		return bad("心愿目标积分应在 0~100000 之间")
	}
	enabledBytes, _ := json.Marshal(in.EnabledTextbooks)
	disabledNodesBytes, _ := json.Marshal(in.DisabledNodes)
	deferredCardsBytes, _ := json.Marshal(in.DeferredCards)
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO learning_user_settings (user_id, stage_preset, daily_limit, new_limit, timezone, enabled_textbooks_json, disabled_nodes_json, deferred_cards_json, wish_title, wish_cost, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET
			stage_preset=excluded.stage_preset,
			daily_limit=excluded.daily_limit,
			new_limit=excluded.new_limit,
			timezone=excluded.timezone,
			enabled_textbooks_json=excluded.enabled_textbooks_json,
			disabled_nodes_json=excluded.disabled_nodes_json,
			deferred_cards_json=excluded.deferred_cards_json,
			wish_title=excluded.wish_title,
			wish_cost=excluded.wish_cost,
			updated_at=excluded.updated_at
	`, p.user.ID, in.StagePreset, in.DailyLimit, in.NewLimit, in.Timezone, string(enabledBytes), string(disabledNodesBytes), string(deferredCardsBytes), in.WishTitle, in.WishCost, now)
	if err != nil {
		return err
	}
	in.UpdatedAt = now
	return send(w, 200, in)
}

type reviewEventInput struct {
	EventID          string `json:"eventId"`
	CardID           string `json:"cardId"`
	Rating           string `json:"rating"`
	ReviewedOn       string `json:"reviewedOn"`
	BaseStateVersion int    `json:"baseStateVersion"`
	DurationMs       int    `json:"durationMs,omitempty"`
}

func clampReviewDurationMs(durationMs int, templateType string) int {
	if durationMs <= 0 {
		return 0
	}
	maxMs := 180000
	switch templateType {
	case "word", "english":
		maxMs = 60000
	case "qa":
		maxMs = 90000
	case "poem":
		maxMs = 180000
	}
	if durationMs > maxMs {
		return maxMs
	}
	return durationMs
}

type reviewEventResult struct {
	EventID   string             `json:"eventId"`
	CardID    string             `json:"cardId"`
	Outcome   string             `json:"outcome"` // applied | duplicate | conflict_practice | archived
	Archived  bool               `json:"archived,omitempty"`
	CardState *LearningCardState `json:"cardState,omitempty"`
}

func reviewRequestHash(ev reviewEventInput) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%d", ev.CardID, ev.Rating, ev.ReviewedOn, ev.BaseStateVersion)))
	return hex.EncodeToString(h[:])
}

func validateReviewedOnWindow(reviewedOn, tzName string, now time.Time) error {
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	parsed, err := time.Parse("2006-01-02", reviewedOn)
	if err != nil {
		return bad("reviewedOn 格式应为 YYYY-MM-DD")
	}
	serverTodayStr := now.In(loc).Format("2006-01-02")
	serverToday, _ := time.Parse("2006-01-02", serverTodayStr)
	earliest := serverToday.AddDate(0, 0, -90)
	latest := serverToday.AddDate(0, 0, 1)
	if parsed.Before(earliest) || parsed.After(latest) {
		return bad("答题日期超出允许范围（请检查设备时间）")
	}
	return nil
}

func (s *Server) postLearningReviews(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var in struct {
		Events []reviewEventInput `json:"events"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if len(in.Events) == 0 || len(in.Events) > 100 {
		return bad("单次提交事件数必须在 1~100 之间")
	}
	settings, err := s.loadUserSettings(r, p.user.ID)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var maxSeq int64
	if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(MAX(sync_seq), 0) FROM learning_card_states WHERE user_id=?`, p.user.ID).Scan(&maxSeq); err != nil {
		return err
	}

	results := make([]reviewEventResult, 0, len(in.Events))
	totalPointsEarned := 0
	for _, ev := range in.Events {
		ev.EventID = strings.TrimSpace(ev.EventID)
		ev.CardID = strings.TrimSpace(ev.CardID)
		if ev.EventID == "" || len(ev.EventID) > 128 || ev.CardID == "" || len(ev.CardID) > 128 {
			return bad("eventId 或 cardId 无效")
		}
		if ev.Rating != "forgot" && ev.Rating != "fuzzy" && ev.Rating != "good" {
			return bad("rating 必须为 forgot / fuzzy / good")
		}
		if ev.BaseStateVersion < 0 {
			return bad("baseStateVersion 不能为负数")
		}
		if err := validateReviewedOnWindow(ev.ReviewedOn, settings.Timezone, now); err != nil {
			return err
		}

		reqHash := reviewRequestHash(ev)

		// 1. Idempotency check MUST run BEFORE base_state_version check.
		var prevHash, prevOutcome, prevStateJSON string
		err := tx.QueryRowContext(r.Context(), `
			SELECT request_hash, outcome, result_state_json
			FROM learning_review_events
			WHERE user_id=? AND event_id=?
		`, p.user.ID, ev.EventID).Scan(&prevHash, &prevOutcome, &prevStateJSON)
		if err == nil {
			if prevHash != reqHash {
				return &apiError{409, "idempotency_conflict", "相同的 eventId 携带了不同的请求内容"}
			}
			var st LearningCardState
			_ = json.Unmarshal([]byte(prevStateJSON), &st)
			results = append(results, reviewEventResult{
				EventID:   ev.EventID,
				CardID:    ev.CardID,
				Outcome:   "duplicate",
				Archived:  prevOutcome == "archived",
				CardState: &st,
			})
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		// 2. Load current card state (if any).
		cur := LearningCardState{CardID: ev.CardID}
		err = tx.QueryRowContext(r.Context(), `
			SELECT box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at
			FROM learning_card_states
			WHERE user_id=? AND card_id=?
		`, p.user.ID, ev.CardID).Scan(&cur.Box, &cur.DueOn, &cur.LastReviewedOn, &cur.FirstLearnedOn, &cur.LastRating, &cur.StateVersion, &cur.SyncSeq, &cur.UpdatedAt)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		// 3. Check if card exists and is archived (tolerate archived cards without failing batch).
		var archivedFlag int
		var templateType string
		cardErr := tx.QueryRowContext(r.Context(), `
			SELECT c.archived, COALESCE(i.template_type, '')
			FROM learning_cards c
			LEFT JOIN learning_items i ON i.id = c.item_id
			WHERE c.id=?
		`, ev.CardID).Scan(&archivedFlag, &templateType)
		clampedDurationMs := clampReviewDurationMs(ev.DurationMs, templateType)
		if errors.Is(cardErr, sql.ErrNoRows) || archivedFlag != 0 {
			stBytes, _ := json.Marshal(cur)
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_review_events (user_id, event_id, card_id, rating, reviewed_on, base_state_version, request_hash, outcome, result_state_json, duration_ms, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, 'archived', ?, ?, ?)
			`, p.user.ID, ev.EventID, ev.CardID, ev.Rating, ev.ReviewedOn, ev.BaseStateVersion, reqHash, string(stBytes), clampedDurationMs, nowStr); err != nil {
				return err
			}
			cCopy := cur
			results = append(results, reviewEventResult{
				EventID:   ev.EventID,
				CardID:    ev.CardID,
				Outcome:   "archived",
				Archived:  true,
				CardState: &cCopy,
			})
			continue
		}
		if cardErr != nil {
			return cardErr
		}

		// 4. Single-card optimistic lock + strictly advancing reviewed_on date.
		if cur.StateVersion != ev.BaseStateVersion || (cur.LastReviewedOn != "" && ev.ReviewedOn <= cur.LastReviewedOn) {
			stBytes, _ := json.Marshal(cur)
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_review_events (user_id, event_id, card_id, rating, reviewed_on, base_state_version, request_hash, outcome, result_state_json, duration_ms, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, 'conflict_practice', ?, ?, ?)
			`, p.user.ID, ev.EventID, ev.CardID, ev.Rating, ev.ReviewedOn, ev.BaseStateVersion, reqHash, string(stBytes), clampedDurationMs, nowStr); err != nil {
				return err
			}
			cCopy := cur
			results = append(results, reviewEventResult{
				EventID:   ev.EventID,
				CardID:    ev.CardID,
				Outcome:   "conflict_practice",
				CardState: &cCopy,
			})
			continue
		}

		// 5. Advance schedule atomically.
		nextBox, nextDue, err := AdvanceSchedule(cur.Box, ev.Rating, ev.ReviewedOn)
		if err != nil {
			return err
		}
		maxSeq++
		firstLearned := cur.FirstLearnedOn
		if firstLearned == "" {
			firstLearned = ev.ReviewedOn
		}
		updated := LearningCardState{
			CardID:         ev.CardID,
			Box:            nextBox,
			DueOn:          nextDue,
			LastReviewedOn: ev.ReviewedOn,
			FirstLearnedOn: firstLearned,
			LastRating:     ev.Rating,
			StateVersion:   cur.StateVersion + 1,
			SyncSeq:        maxSeq,
			UpdatedAt:      nowStr,
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_card_states (user_id, card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, card_id) DO UPDATE SET
				box=excluded.box,
				due_on=excluded.due_on,
				last_reviewed_on=excluded.last_reviewed_on,
				first_learned_on=excluded.first_learned_on,
				last_rating=excluded.last_rating,
				state_version=excluded.state_version,
				sync_seq=excluded.sync_seq,
				updated_at=excluded.updated_at
		`, p.user.ID, updated.CardID, updated.Box, updated.DueOn, updated.LastReviewedOn, updated.FirstLearnedOn, updated.LastRating, updated.StateVersion, updated.SyncSeq, updated.UpdatedAt); err != nil {
			return err
		}
		stBytes, _ := json.Marshal(updated)
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_review_events (user_id, event_id, card_id, rating, reviewed_on, base_state_version, request_hash, outcome, result_state_json, duration_ms, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?)
		`, p.user.ID, ev.EventID, ev.CardID, ev.Rating, ev.ReviewedOn, ev.BaseStateVersion, reqHash, string(stBytes), clampedDurationMs, nowStr); err != nil {
			return err
		}
		pts, err := awardReviewPointsTx(r.Context(), tx, p.user.ID, ev.EventID, ev.ReviewedOn, settings.DailyLimit, nowStr)
		if err != nil {
			return err
		}
		totalPointsEarned += pts
		results = append(results, reviewEventResult{
			EventID:   ev.EventID,
			CardID:    ev.CardID,
			Outcome:   "applied",
			CardState: &updated,
		})
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"results":      results,
		"latestSeq":    maxSeq,
		"pointsEarned": totalPointsEarned,
	})
}

// ================= ADMIN CONTENT ENDPOINTS (parent role required) =================

func (s *Server) adminListSubjects(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	subjects, err := s.listSubjects(r)
	if err != nil {
		return err
	}
	return send(w, 200, map[string]any{"subjects": subjects})
}

func (s *Server) adminUpsertSubject(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	var in LearningSubject
	if err := decodeWithLimit(w, r, &in, adminMaxBodyBytes); err != nil {
		return err
	}
	in.ID = strings.TrimSpace(in.ID)
	in.Name = strings.TrimSpace(in.Name)
	if in.ID == "" || in.Name == "" {
		return bad("科目 id 和 name 不能为空")
	}
	if in.ColorKey == "" {
		in.ColorKey = "extra"
	}
	if in.IconName == "" {
		in.IconName = "book"
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(r.Context(), `
		INSERT INTO learning_subjects (id, name, color_key, icon_name, sort_order, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET name=excluded.name, color_key=excluded.color_key, icon_name=excluded.icon_name, sort_order=excluded.sort_order
	`, in.ID, in.Name, in.ColorKey, in.IconName, in.SortOrder, now)
	if err != nil {
		return err
	}
	return send(w, 200, in)
}

func (s *Server) adminListTextbooks(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT t.id, t.subject_id, t.stage, t.grade_label, t.publisher, t.title, t.description,
		       t.published_version, t.status,
		       (SELECT COUNT(*) FROM learning_cards c WHERE c.textbook_id = t.id AND c.archived = 0),
		       t.updated_at
		FROM learning_textbooks t
		ORDER BY t.updated_at DESC, t.id ASC
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	books := []LearningTextbookSummary{}
	for rows.Next() {
		var b LearningTextbookSummary
		if err := rows.Scan(&b.ID, &b.SubjectID, &b.Stage, &b.GradeLabel, &b.Publisher, &b.Title, &b.Description,
			&b.PublishedVersion, &b.Status, &b.CardCount, &b.UpdatedAt); err != nil {
			return err
		}
		books = append(books, b)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"textbooks": books})
}

func (s *Server) adminUpsertTextbook(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	var in struct {
		ID          string `json:"id"`
		SubjectID   string `json:"subjectId"`
		Stage       string `json:"stage"`
		GradeLabel  string `json:"gradeLabel"`
		Publisher   string `json:"publisher"`
		Title       string `json:"title"`
		Description string `json:"description"`
	}
	if err := decodeWithLimit(w, r, &in, adminMaxBodyBytes); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return bad("教材标题不能为空")
	}
	if in.ID == "" {
		in.ID = "tb_" + randomToken()[:12]
	}
	if in.SubjectID == "" {
		in.SubjectID = "chinese"
	}
	if in.Stage == "" {
		in.Stage = "junior"
	}
	if in.Stage != "primary" && in.Stage != "junior" && in.Stage != "senior" && in.Stage != "extra" {
		return bad("stage 必须为 primary / junior / senior / extra")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(r.Context(), `
		INSERT INTO learning_textbooks (id, subject_id, stage, grade_label, publisher, title, description, published_version, status, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			subject_id=excluded.subject_id,
			stage=excluded.stage,
			grade_label=excluded.grade_label,
			publisher=excluded.publisher,
			title=excluded.title,
			description=excluded.description,
			updated_at=excluded.updated_at
	`, in.ID, in.SubjectID, in.Stage, in.GradeLabel, in.Publisher, in.Title, in.Description, now, now)
	if err != nil {
		return err
	}
	// Keep already-published version snapshots in sync when textbook metadata (especially title) is edited.
	vRows, qErr := s.db.QueryContext(r.Context(), `
		SELECT version, content_json FROM learning_textbook_versions WHERE textbook_id=?
	`, in.ID)
	if qErr == nil {
		type verPatch struct {
			version int
			raw     string
		}
		var patches []verPatch
		for vRows.Next() {
			var ver int
			var raw string
			if scanErr := vRows.Scan(&ver, &raw); scanErr == nil {
				patches = append(patches, verPatch{version: ver, raw: raw})
			}
		}
		vRows.Close()
		for _, p := range patches {
			var snap PublishedTextbookSnapshot
			if err := json.Unmarshal([]byte(p.raw), &snap); err != nil {
				continue
			}
			if snap.Textbook.Title == in.Title && snap.Textbook.SubjectID == in.SubjectID &&
				snap.Textbook.Stage == in.Stage && snap.Textbook.GradeLabel == in.GradeLabel &&
				snap.Textbook.Description == in.Description {
				continue
			}
			snap.Textbook.Title = in.Title
			snap.Textbook.SubjectID = in.SubjectID
			snap.Textbook.Stage = in.Stage
			snap.Textbook.GradeLabel = in.GradeLabel
			snap.Textbook.Description = in.Description
			snap.Textbook.UpdatedAt = now
			b, mErr := json.Marshal(snap)
			if mErr != nil {
				continue
			}
			sum := sha256.Sum256(b)
			_, _ = s.db.ExecContext(r.Context(), `
				UPDATE learning_textbook_versions SET content_json=?, sha256=? WHERE textbook_id=? AND version=?
			`, string(b), hex.EncodeToString(sum[:]), in.ID, p.version)
		}
	}
	return send(w, 200, map[string]any{"id": in.ID, "title": in.Title, "updatedAt": now})
}

func (s *Server) loadTextbookDraft(r *http.Request, textbookID string) (PublishedTextbookSnapshot, error) {
	var snap PublishedTextbookSnapshot
	err := s.db.QueryRowContext(r.Context(), `
		SELECT id, subject_id, stage, grade_label, publisher, title, description, published_version, status, updated_at
		FROM learning_textbooks WHERE id=?
	`, textbookID).Scan(&snap.Textbook.ID, &snap.Textbook.SubjectID, &snap.Textbook.Stage, &snap.Textbook.GradeLabel,
		&snap.Textbook.Publisher, &snap.Textbook.Title, &snap.Textbook.Description, &snap.Textbook.PublishedVersion,
		&snap.Textbook.Status, &snap.Textbook.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return snap, &apiError{404, "not_found", "教材不存在"}
	}
	if err != nil {
		return snap, err
	}

	nRows, err := s.db.QueryContext(r.Context(), `SELECT id, textbook_id, parent_id, title, sort_order FROM learning_nodes WHERE textbook_id=? ORDER BY sort_order ASC, id ASC`, textbookID)
	if err != nil {
		return snap, err
	}
	defer nRows.Close()
	snap.Nodes = []LearningNode{}
	for nRows.Next() {
		var n LearningNode
		var parent sql.NullString
		if err := nRows.Scan(&n.ID, &n.TextbookID, &parent, &n.Title, &n.SortOrder); err != nil {
			return snap, err
		}
		if parent.Valid && parent.String != "" {
			v := parent.String
			n.ParentID = &v
		}
		snap.Nodes = append(snap.Nodes, n)
	}
	if err := nRows.Err(); err != nil {
		return snap, err
	}

	iRows, err := s.db.QueryContext(r.Context(), `SELECT id, textbook_id, node_id, template_type, business_key, payload_json, sort_order, archived FROM learning_items WHERE textbook_id=? ORDER BY sort_order ASC, id ASC`, textbookID)
	if err != nil {
		return snap, err
	}
	defer iRows.Close()
	snap.Items = []LearningItem{}
	itemTemplates := map[string]string{}
	for iRows.Next() {
		var it LearningItem
		var payloadStr string
		var archived int
		if err := iRows.Scan(&it.ID, &it.TextbookID, &it.NodeID, &it.TemplateType, &it.BusinessKey, &payloadStr, &it.SortOrder, &archived); err != nil {
			return snap, err
		}
		it.Payload = json.RawMessage(payloadStr)
		it.Archived = archived != 0
		itemTemplates[it.ID] = it.TemplateType
		snap.Items = append(snap.Items, it)
	}
	if err := iRows.Err(); err != nil {
		return snap, err
	}

	cRows, err := s.db.QueryContext(r.Context(), `SELECT id, item_id, textbook_id, node_id, card_type, prompt_json, answer_json, sort_order, archived FROM learning_cards WHERE textbook_id=? ORDER BY sort_order ASC, id ASC`, textbookID)
	if err != nil {
		return snap, err
	}
	defer cRows.Close()
	snap.Cards = []LearningCard{}
	activeCount := 0
	for cRows.Next() {
		var c LearningCard
		var promptStr, answerStr string
		var archived int
		if err := cRows.Scan(&c.ID, &c.ItemID, &c.TextbookID, &c.NodeID, &c.CardType, &promptStr, &answerStr, &c.SortOrder, &archived); err != nil {
			return snap, err
		}
		c.TemplateType = itemTemplates[c.ItemID]
		c.Prompt = json.RawMessage(promptStr)
		c.Answer = json.RawMessage(answerStr)
		c.Archived = archived != 0
		if !c.Archived {
			activeCount++
		}
		snap.Cards = append(snap.Cards, c)
	}
	if err := cRows.Err(); err != nil {
		return snap, err
	}
	snap.Textbook.CardCount = activeCount
	return snap, nil
}

func (s *Server) adminGetTextbook(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	id := r.PathValue("id")
	snap, err := s.loadTextbookDraft(r, id)
	if err != nil {
		return err
	}
	return send(w, 200, snap)
}

func (s *Server) adminUpsertNode(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	var in struct {
		ID        string  `json:"id"`
		ParentID  *string `json:"parentId"`
		Title     string  `json:"title"`
		SortOrder int     `json:"sortOrder"`
	}
	if err := decodeWithLimit(w, r, &in, adminMaxBodyBytes); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return bad("目录节点标题不能为空")
	}
	if in.ID == "" {
		in.ID = "nd_" + randomToken()[:12]
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(r.Context(), `
		INSERT INTO learning_nodes (id, textbook_id, parent_id, title, sort_order, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, title=excluded.title, sort_order=excluded.sort_order, updated_at=excluded.updated_at
	`, in.ID, textbookID, in.ParentID, in.Title, in.SortOrder, now, now)
	if err != nil {
		return err
	}
	return send(w, 200, map[string]any{"id": in.ID, "textbookId": textbookID, "title": in.Title})
}

func (s *Server) adminUpsertItem(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	var in struct {
		ID           string          `json:"id"`
		NodeID       string          `json:"nodeId"`
		TemplateType string          `json:"templateType"`
		BusinessKey  string          `json:"businessKey"`
		Payload      json.RawMessage `json:"payload"`
		SortOrder    int             `json:"sortOrder"`
		Archived     bool            `json:"archived"`
		Cards        []struct {
			ID        string          `json:"id"`
			CardType  string          `json:"cardType"`
			Prompt    json.RawMessage `json:"prompt"`
			Answer    json.RawMessage `json:"answer"`
			SortOrder int             `json:"sortOrder"`
			Archived  bool            `json:"archived"`
		} `json:"cards"`
	}
	if err := decodeWithLimit(w, r, &in, adminMaxBodyBytes); err != nil {
		return err
	}
	if in.NodeID == "" {
		return bad("nodeId 不能为空")
	}
	if in.TemplateType != "word" && in.TemplateType != "poem" && in.TemplateType != "english" && in.TemplateType != "qa" {
		return bad("templateType 必须为 word / poem / english / qa")
	}
	if len(in.Payload) == 0 {
		in.Payload = json.RawMessage(`{}`)
	}
	if in.ID == "" {
		in.ID = "it_" + randomToken()[:12]
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	archivedInt := 0
	if in.Archived {
		archivedInt = 1
	}
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO learning_items (id, textbook_id, node_id, template_type, business_key, payload_json, sort_order, archived, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			node_id=excluded.node_id,
			template_type=excluded.template_type,
			business_key=excluded.business_key,
			payload_json=excluded.payload_json,
			sort_order=excluded.sort_order,
			archived=excluded.archived,
			updated_at=excluded.updated_at
	`, in.ID, textbookID, in.NodeID, in.TemplateType, in.BusinessKey, string(in.Payload), in.SortOrder, archivedInt, now, now); err != nil {
		return err
	}

	cardIDs := make([]string, 0, len(in.Cards))
	for idx, c := range in.Cards {
		cid := strings.TrimSpace(c.ID)
		if cid == "" {
			cid = "cd_" + randomToken()[:12]
		}
		ctype := c.CardType
		if ctype == "" {
			ctype = "default"
		}
		if len(c.Prompt) == 0 || len(c.Answer) == 0 {
			return bad("卡片 prompt 和 answer 不能为空")
		}
		cArch := 0
		if c.Archived || in.Archived {
			cArch = 1
		}
		order := c.SortOrder
		if order == 0 {
			order = idx + 1
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_cards (id, item_id, textbook_id, node_id, card_type, prompt_json, answer_json, sort_order, archived, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				node_id=excluded.node_id,
				card_type=excluded.card_type,
				prompt_json=excluded.prompt_json,
				answer_json=excluded.answer_json,
				sort_order=excluded.sort_order,
				archived=excluded.archived,
				updated_at=excluded.updated_at
		`, cid, in.ID, textbookID, in.NodeID, ctype, string(c.Prompt), string(c.Answer), order, cArch, now, now); err != nil {
			return err
		}
		cardIDs = append(cardIDs, cid)
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"itemId": in.ID, "cardIds": cardIDs})
}

func (s *Server) adminPublishTextbook(w http.ResponseWriter, r *http.Request) error {
	p, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	snap, err := s.loadTextbookDraft(r, textbookID)
	if err != nil {
		return err
	}
	activeCards := make([]LearningCard, 0, len(snap.Cards))
	for _, c := range snap.Cards {
		if !c.Archived {
			activeCards = append(activeCards, c)
		}
	}
	if len(activeCards) == 0 {
		return bad("至少需要 1 张未归档卡片才能发布教材")
	}

	nextVersion := snap.Textbook.PublishedVersion + 1
	snap.Version = nextVersion
	snap.Textbook.PublishedVersion = nextVersion
	snap.Textbook.Status = "published"
	snap.Textbook.CardCount = len(activeCards)
	snap.Cards = activeCards

	contentBytes, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(contentBytes)
	shaHex := hex.EncodeToString(sum[:])
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO learning_textbook_versions (textbook_id, version, sha256, card_count, content_json, published_by, published_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, textbookID, nextVersion, shaHex, len(activeCards), string(contentBytes), p.user.ID, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `
		UPDATE learning_textbooks SET published_version=?, status='published', updated_at=? WHERE id=?
	`, nextVersion, now, textbookID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"textbookId": textbookID,
		"version":    nextVersion,
		"sha256":     shaHex,
		"cardCount":  len(activeCards),
		"publishedAt": now,
	})
}

func (s *Server) adminSetTextbookStatus(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	var in struct {
		Status string `json:"status"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Status != "published" && in.Status != "archived" {
		return bad("status 必须为 published 或 archived")
	}
	var pubVer int
	err := s.db.QueryRowContext(r.Context(), `SELECT published_version FROM learning_textbooks WHERE id=?`, textbookID).Scan(&pubVer)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "教材不存在"}
	}
	if err != nil {
		return err
	}
	if in.Status == "published" && pubVer == 0 {
		return bad("请先发布至少一个版本后再上架")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.ExecContext(r.Context(), `UPDATE learning_textbooks SET status=?, updated_at=? WHERE id=?`, in.Status, now, textbookID); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"id":        textbookID,
		"status":    in.Status,
		"updatedAt": now,
	})
}

func (s *Server) adminSetCardStatus(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	textbookID := r.PathValue("id")
	cardID := r.PathValue("cardId")
	var in struct {
		Archived *bool `json:"archived"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Archived == nil {
		return bad("缺少 archived 参数")
	}
	archived := *in.Archived
	archivedInt := 0
	if archived {
		archivedInt = 1
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.ExecContext(r.Context(), `
		UPDATE learning_cards SET archived=?, updated_at=? WHERE textbook_id=? AND id=?
	`, archivedInt, now, textbookID, cardID)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return &apiError{404, "not_found", "卡片不存在"}
	}
	if _, err := tx.ExecContext(r.Context(), `
		UPDATE learning_textbooks SET updated_at=? WHERE id=?
	`, now, textbookID); err != nil {
		return err
	}
	var activeCount int
	if err := tx.QueryRowContext(r.Context(), `
		SELECT COUNT(*) FROM learning_cards WHERE textbook_id=? AND archived=0
	`, textbookID).Scan(&activeCount); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{
		"id":              cardID,
		"textbookId":      textbookID,
		"archived":        archived,
		"activeCardCount": activeCount,
		"updatedAt":       now,
	})
}

// adminSeedDemo seeds and publishes a clean Phase 1 MVP starter pack (语文 + 古诗文 + 英语 + 课外拓展).
func (s *Server) adminSeedDemo(w http.ResponseWriter, r *http.Request) error {
	p, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	type seedBook struct {
		id, subjectID, stage, grade, pub, title, nodeID, nodeTitle string
		items                                                      []struct {
			itemID, cardID, tmpl, bkey, prompt, answer string
		}
	}
	books := []seedBook{
		{
			id: "tb_pep_cn_8a", subjectID: "chinese", stage: "junior", grade: "八年级上", pub: "人教版",
			title: "人教版语文八年级上·读读写写", nodeID: "nd_cn8a_l1", nodeTitle: "第一单元 · 第1课 消息二则",
			items: []struct{ itemID, cardID, tmpl, bkey, prompt, answer string }{
				{
					"it_cn8a_1", "cd_cn8a_1", "word", "锐不可当",
					`{"pinyin":"ruì bù kě dāng","hint":"想一想这个词怎么写、是什么意思","meta":"人教八上 · 第1课 · P5"}`,
					`{"hanzi":"锐不可当","meaning":"形容勇往直前的气势，不可抵挡。","example":"我军所遇之抵抗，甚为微弱。此种情况，一方面由于人民解放军英勇善战，锐不可当。"}`,
				},
				{
					"it_cn8a_2", "cd_cn8a_2", "word", "业已",
					`{"pinyin":"yè yǐ","hint":"想一想这个词怎么写、是什么意思","meta":"人教八上 · 第1课 · P5"}`,
					`{"hanzi":"业已","meaning":"已经。","example":"国民党反动派经营了三个半月的长江防线，遇着人民解放军好似摧枯拉朽，军无斗志，纷纷溃退。长江风平浪静，我军万船齐放，直取对岸，不到二十四小时，三十万人民解放军即已突破敌阵，占领南岸广大地区，现正向繁昌、铜陵、青阳、荻港、鲁港诸城进击中。"}`,
				},
				{
					"it_cn8a_3", "cd_cn8a_3", "word", "溃退",
					`{"pinyin":"kuì tuì","hint":"想一想这个词怎么写、是什么意思","meta":"人教八上 · 第1课 · P5"}`,
					`{"hanzi":"溃退","meaning":"（军队）被打垮而后退。","example":"我西路军当面之敌亦纷纷溃退，毫无斗志。"}`,
				},
			},
		},
		{
			id: "tb_pep_poem_8a", subjectID: "poem", stage: "junior", grade: "八年级上", pub: "人教版",
			title: "八上必背古诗文（含课后释词）", nodeID: "nd_poem8a_sanxia", nodeTitle: "第三单元 · 三峡（郦道元）",
			items: []struct{ itemID, cardID, tmpl, bkey, prompt, answer string }{
				{
					"it_poem8a_1", "cd_poem8a_1", "poem", "三峡-第1段",
					`{"title":"三峡（第1段）","author":"【北魏】郦道元","lines":["自三峡七百里中，两岸连山，略无阙处。","重岩叠嶂，隐天蔽日，","自非亭午夜分，不见曦月。"],"meta":"人教八上 · 《三峡》"}`,
					`{"keywordNote":"【略无】完全没有。【阙】同“缺”，空隙、缺口。【曦】日光，这里指太阳。"}`,
				},
			},
		},
		{
			id: "tb_renai_en_8a", subjectID: "english", stage: "junior", grade: "八年级上", pub: "仁爱版",
			title: "仁爱版英语八年级上核心词表", nodeID: "nd_en8a_u1t1", nodeTitle: "Unit 1 · Topic 1",
			items: []struct{ itemID, cardID, tmpl, bkey, prompt, answer string }{
				{
					"it_en8a_1", "cd_en8a_1", "english", "prefer",
					`{"zh":"更喜欢，宁愿","meta":"仁爱八上 · Unit 1 Topic 1"}`,
					`{"word":"prefer","phonetic":"/prɪˈfɜː(r)/","pos":"v.","example":"I prefer rowing to cycling."}`,
				},
				{
					"it_en8a_2", "cd_en8a_2", "english", "practice",
					`{"zh":"练习，实践","meta":"仁爱八上 · Unit 1 Topic 1"}`,
					`{"word":"practice","phonetic":"/ˈpræktɪs/","pos":"v. & n.","example":"She practices playing the piano every evening."}`,
				},
			},
		},
		{
			id: "tb_extra_nce2", subjectID: "extra", stage: "extra", grade: "课外拓展", pub: "外研/朗文",
			title: "新概念英语2 · 高频短语精选", nodeID: "nd_nce2_g1", nodeTitle: "分组 A（L1 - L15）",
			items: []struct{ itemID, cardID, tmpl, bkey, prompt, answer string }{
				{
					"it_nce2_1", "cd_nce2_1", "english", "set out",
					`{"zh":"出发，启程（短语）","meta":"课外 · 新概念2 · L12"}`,
					`{"word":"set out","phonetic":"/set aʊt/","pos":"phr. v.","example":"He will set out on a long journey across the Atlantic."}`,
				},
			},
		},
	}

	seededIDs := make([]string, 0, len(books))
	for _, b := range books {
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_textbooks (id, subject_id, stage, grade_label, publisher, title, description, published_version, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, '', 0, 'draft', ?, ?)
			ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at
		`, b.id, b.subjectID, b.stage, b.grade, b.pub, b.title, now, now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_nodes (id, textbook_id, parent_id, title, sort_order, created_at, updated_at)
			VALUES (?, ?, NULL, ?, 1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at
		`, b.nodeID, b.id, b.nodeTitle, now, now); err != nil {
			return err
		}
		for idx, it := range b.items {
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_items (id, textbook_id, node_id, template_type, business_key, payload_json, sort_order, archived, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, '{}', ?, 0, ?, ?)
				ON CONFLICT(id) DO UPDATE SET business_key=excluded.business_key, updated_at=excluded.updated_at
			`, it.itemID, b.id, b.nodeID, it.tmpl, it.bkey, idx+1, now, now); err != nil {
				return err
			}
			if _, err := tx.ExecContext(r.Context(), `
				INSERT INTO learning_cards (id, item_id, textbook_id, node_id, card_type, prompt_json, answer_json, sort_order, archived, created_at, updated_at)
				VALUES (?, ?, ?, ?, 'default', ?, ?, ?, 0, ?, ?)
				ON CONFLICT(id) DO UPDATE SET prompt_json=excluded.prompt_json, answer_json=excluded.answer_json, updated_at=excluded.updated_at
			`, it.cardID, it.itemID, b.id, b.nodeID, it.prompt, it.answer, idx+1, now, now); err != nil {
				return err
			}
		}
		seededIDs = append(seededIDs, b.id)
	}
	if err := tx.Commit(); err != nil {
		return err
	}

	// Publish each seeded textbook if not yet published
	published := map[string]int{}
	for _, id := range seededIDs {
		snap, err := s.loadTextbookDraft(r, id)
		if err != nil {
			return err
		}
		if snap.Textbook.PublishedVersion > 0 {
			published[id] = snap.Textbook.PublishedVersion
			continue
		}
		nextVer := 1
		snap.Version = nextVer
		snap.Textbook.PublishedVersion = nextVer
		snap.Textbook.Status = "published"
		contentBytes, _ := json.Marshal(snap)
		sum := sha256.Sum256(contentBytes)
		shaHex := hex.EncodeToString(sum[:])
		if _, err := s.db.ExecContext(r.Context(), `
			INSERT INTO learning_textbook_versions (textbook_id, version, sha256, card_count, content_json, published_by, published_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, id, nextVer, shaHex, len(snap.Cards), string(contentBytes), p.user.ID, now); err != nil {
			return err
		}
		if _, err := s.db.ExecContext(r.Context(), `UPDATE learning_textbooks SET published_version=?, status='published', updated_at=? WHERE id=?`, nextVer, now, id); err != nil {
			return err
		}
		published[id] = nextVer
	}
	return send(w, 200, map[string]any{"seeded": seededIDs, "published": published})
}

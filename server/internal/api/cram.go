package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type cramSessionDTO struct {
	ID             string         `json:"id"`
	Title          string         `json:"title"`
	Status         string         `json:"status"`
	FilterMode     string         `json:"filterMode"`
	Shuffle        bool           `json:"shuffle"`
	NodeIDs        []string       `json:"nodeIds"`
	TotalCards     int            `json:"totalCards"`
	Round          int            `json:"round"`
	RoundQueue     []string       `json:"roundQueue"`
	RetryQueue     []string       `json:"retryQueue"`
	MasteredIDs    []string       `json:"masteredIds"`
	MissCounts     map[string]int `json:"missCounts"`
	FirstPassCount int            `json:"firstPassCount"`
	DurationMs     int64          `json:"durationMs"`
	CreatedAt      string         `json:"createdAt"`
	UpdatedAt      string         `json:"updatedAt"`
	CompletedAt    string         `json:"completedAt"`
}

type cramCardHistoryDTO struct {
	CardID         string `json:"cardId"`
	TotalSessions  int    `json:"totalSessions"`
	TotalMissCount int    `json:"totalMissCount"`
	LastMissedAt   string `json:"lastMissedAt"`
	LastPassedAt   string `json:"lastPassedAt"`
	UpdatedAt      string `json:"updatedAt"`
}

func (s *Server) cramRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/learning/cram/state", s.wrap(s.getCramState))
	mux.HandleFunc("PUT /api/v1/learning/cram/sessions/{id}", s.wrap(s.putCramSession))
	mux.HandleFunc("DELETE /api/v1/learning/cram/sessions/{id}", s.wrap(s.deleteCramSession))
	mux.HandleFunc("POST /api/v1/learning/cram/history/upsert", s.wrap(s.postCramHistoryUpsert))
	mux.HandleFunc("POST /api/v1/learning/cram/feed-srs", s.wrap(s.postCramFeedSRS))
}

func (s *Server) getCramState(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}

	rows, err := s.db.QueryContext(r.Context(), `
		SELECT id, title, status, filter_mode, shuffle, node_ids_json, total_cards,
		       round, round_queue_json, retry_queue_json, mastered_ids_json, miss_counts_json,
		       first_pass_count, duration_ms, created_at, updated_at, completed_at
		FROM learning_cram_sessions
		WHERE user_id = ? AND status IN ('active', 'completed')
		ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC
		LIMIT 50
	`, p.user.ID)
	if err != nil {
		return err
	}
	defer rows.Close()

	sessions := make([]cramSessionDTO, 0)
	for rows.Next() {
		var dto cramSessionDTO
		var shuffleInt int
		var nodeIDsJSON, roundQJSON, retryQJSON, masteredJSON, missJSON string
		if err := rows.Scan(
			&dto.ID, &dto.Title, &dto.Status, &dto.FilterMode, &shuffleInt,
			&nodeIDsJSON, &dto.TotalCards, &dto.Round,
			&roundQJSON, &retryQJSON, &masteredJSON, &missJSON,
			&dto.FirstPassCount, &dto.DurationMs, &dto.CreatedAt, &dto.UpdatedAt, &dto.CompletedAt,
		); err != nil {
			return err
		}
		dto.Shuffle = shuffleInt != 0
		_ = json.Unmarshal([]byte(nodeIDsJSON), &dto.NodeIDs)
		_ = json.Unmarshal([]byte(roundQJSON), &dto.RoundQueue)
		_ = json.Unmarshal([]byte(retryQJSON), &dto.RetryQueue)
		_ = json.Unmarshal([]byte(masteredJSON), &dto.MasteredIDs)
		_ = json.Unmarshal([]byte(missJSON), &dto.MissCounts)
		if dto.NodeIDs == nil {
			dto.NodeIDs = []string{}
		}
		if dto.RoundQueue == nil {
			dto.RoundQueue = []string{}
		}
		if dto.RetryQueue == nil {
			dto.RetryQueue = []string{}
		}
		if dto.MasteredIDs == nil {
			dto.MasteredIDs = []string{}
		}
		if dto.MissCounts == nil {
			dto.MissCounts = map[string]int{}
		}
		sessions = append(sessions, dto)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	hRows, err := s.db.QueryContext(r.Context(), `
		SELECT card_id, total_sessions, total_miss_count, last_missed_at, last_passed_at, updated_at
		FROM learning_cram_card_history
		WHERE user_id = ?
		ORDER BY total_miss_count DESC, updated_at DESC
	`, p.user.ID)
	if err != nil {
		return err
	}
	defer hRows.Close()

	history := make([]cramCardHistoryDTO, 0)
	for hRows.Next() {
		var h cramCardHistoryDTO
		if err := hRows.Scan(&h.CardID, &h.TotalSessions, &h.TotalMissCount, &h.LastMissedAt, &h.LastPassedAt, &h.UpdatedAt); err != nil {
			return err
		}
		history = append(history, h)
	}
	if err := hRows.Err(); err != nil {
		return err
	}

	return send(w, http.StatusOK, map[string]any{
		"sessions":    sessions,
		"cardHistory": history,
	})
}

func (s *Server) putCramSession(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" || len(id) > 80 {
		return bad("无效的速刷任务 ID")
	}

	var body cramSessionDTO
	if err := decode(w, r, &body); err != nil {
		return err
	}
	body.ID = id
	body.Title = strings.TrimSpace(body.Title)
	if body.Title == "" {
		return bad("速刷任务标题不能为空")
	}
	if len(body.Title) > 120 {
		body.Title = string([]rune(body.Title)[:120])
	}
	switch body.Status {
	case "active", "completed", "archived":
	default:
		return bad("无效的任务状态")
	}
	switch body.FilterMode {
	case "", "all":
		body.FilterMode = "all"
	case "weak", "history_miss":
	default:
		return bad("无效的筛选模式")
	}
	if body.Round < 1 {
		body.Round = 1
	}
	if body.TotalCards < 0 {
		body.TotalCards = 0
	}
	if body.FirstPassCount < 0 {
		body.FirstPassCount = 0
	}
	if body.DurationMs < 0 {
		body.DurationMs = 0
	}
	if body.NodeIDs == nil {
		body.NodeIDs = []string{}
	}
	if body.RoundQueue == nil {
		body.RoundQueue = []string{}
	}
	if body.RetryQueue == nil {
		body.RetryQueue = []string{}
	}
	if body.MasteredIDs == nil {
		body.MasteredIDs = []string{}
	}
	if body.MissCounts == nil {
		body.MissCounts = map[string]int{}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	if strings.TrimSpace(body.CreatedAt) == "" {
		body.CreatedAt = now
	}
	if strings.TrimSpace(body.UpdatedAt) == "" {
		body.UpdatedAt = now
	}

	// Ownership + LWW check
	var existingUserID, existingUpdatedAt string
	err = s.db.QueryRowContext(r.Context(), `SELECT user_id, updated_at FROM learning_cram_sessions WHERE id = ?`, id).Scan(&existingUserID, &existingUpdatedAt)
	if err == nil {
		if existingUserID != p.user.ID {
			return &apiError{http.StatusForbidden, "forbidden", "无权操作该速刷任务"}
		}
		if existingUpdatedAt > body.UpdatedAt {
			// Server has newer version; return ok without clobbering
			return send(w, http.StatusOK, map[string]any{"ok": true, "ignoredStale": true})
		}
	} else if err != sql.ErrNoRows {
		return err
	}

	nodeIDsJSON, _ := json.Marshal(body.NodeIDs)
	roundQJSON, _ := json.Marshal(body.RoundQueue)
	retryQJSON, _ := json.Marshal(body.RetryQueue)
	masteredJSON, _ := json.Marshal(body.MasteredIDs)
	missJSON, _ := json.Marshal(body.MissCounts)
	shuffleInt := 0
	if body.Shuffle {
		shuffleInt = 1
	}

	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO learning_cram_sessions (
			id, user_id, title, status, filter_mode, shuffle, node_ids_json, total_cards,
			round, round_queue_json, retry_queue_json, mastered_ids_json, miss_counts_json,
			first_pass_count, duration_ms, created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			title = excluded.title,
			status = excluded.status,
			filter_mode = excluded.filter_mode,
			shuffle = excluded.shuffle,
			node_ids_json = excluded.node_ids_json,
			total_cards = excluded.total_cards,
			round = excluded.round,
			round_queue_json = excluded.round_queue_json,
			retry_queue_json = excluded.retry_queue_json,
			mastered_ids_json = excluded.mastered_ids_json,
			miss_counts_json = excluded.miss_counts_json,
			first_pass_count = excluded.first_pass_count,
			duration_ms = excluded.duration_ms,
			updated_at = excluded.updated_at,
			completed_at = excluded.completed_at
	`, id, p.user.ID, body.Title, body.Status, body.FilterMode, shuffleInt,
		string(nodeIDsJSON), body.TotalCards, body.Round,
		string(roundQJSON), string(retryQJSON), string(masteredJSON), string(missJSON),
		body.FirstPassCount, body.DurationMs, body.CreatedAt, body.UpdatedAt, body.CompletedAt,
	)
	if err != nil {
		return err
	}

	return send(w, http.StatusOK, map[string]any{"ok": true, "session": body})
}

func (s *Server) deleteCramSession(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		return bad("无效的速刷任务 ID")
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.ExecContext(r.Context(), `
		UPDATE learning_cram_sessions SET status = 'archived', updated_at = ?
		WHERE id = ? AND user_id = ?
	`, now, id, p.user.ID)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	return send(w, http.StatusOK, map[string]any{"ok": true, "archived": affected > 0})
}

func (s *Server) postCramHistoryUpsert(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var body struct {
		Items []cramCardHistoryDTO `json:"items"`
	}
	if err := decode(w, r, &body); err != nil {
		return err
	}
	if len(body.Items) > 500 {
		return bad("单次最多同步 500 条错卡记录")
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	for _, item := range body.Items {
		cid := strings.TrimSpace(item.CardID)
		if cid == "" {
			continue
		}
		upd := strings.TrimSpace(item.UpdatedAt)
		if upd == "" {
			upd = now
		}
		_, err := tx.ExecContext(r.Context(), `
			INSERT INTO learning_cram_card_history (
				user_id, card_id, total_sessions, total_miss_count, last_missed_at, last_passed_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, card_id) DO UPDATE SET
				total_sessions = MAX(learning_cram_card_history.total_sessions, excluded.total_sessions),
				total_miss_count = MAX(learning_cram_card_history.total_miss_count, excluded.total_miss_count),
				last_missed_at = MAX(learning_cram_card_history.last_missed_at, excluded.last_missed_at),
				last_passed_at = MAX(learning_cram_card_history.last_passed_at, excluded.last_passed_at),
				updated_at = MAX(learning_cram_card_history.updated_at, excluded.updated_at)
		`, p.user.ID, cid, maxInt(0, item.TotalSessions), maxInt(0, item.TotalMissCount), item.LastMissedAt, item.LastPassedAt, upd)
		if err != nil {
			return err
		}
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, http.StatusOK, map[string]any{"ok": true, "count": len(body.Items)})
}

// postCramFeedSRS explicitly schedules selected cram-missed cards for tomorrow's SRS review
// when the learner opts in on the cram completion screen.
func (s *Server) postCramFeedSRS(w http.ResponseWriter, r *http.Request) error {
	p, err := s.learningPrincipal(r)
	if err != nil {
		return err
	}
	var body struct {
		CardIDs []string `json:"cardIds"`
		DueOn   string   `json:"dueOn"`
	}
	if err := decode(w, r, &body); err != nil {
		return err
	}
	if len(body.CardIDs) == 0 {
		return send(w, http.StatusOK, map[string]any{"ok": true, "updated": 0})
	}
	if len(body.CardIDs) > 200 {
		return bad("单次最多加入 200 张易错卡")
	}
	dueOn := strings.TrimSpace(body.DueOn)
	if _, err := time.Parse("2006-01-02", dueOn); err != nil {
		return bad("dueOn 格式应为 YYYY-MM-DD")
	}

	now := time.Now().UTC().Format(time.RFC3339)
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var maxSeq int64
	if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(MAX(sync_seq), 0) FROM learning_card_states WHERE user_id = ?`, p.user.ID).Scan(&maxSeq); err != nil {
		return err
	}

	updated := 0
	seen := make(map[string]struct{}, len(body.CardIDs))
	for _, rawID := range body.CardIDs {
		cid := strings.TrimSpace(rawID)
		if cid == "" {
			continue
		}
		if _, dup := seen[cid]; dup {
			continue
		}
		seen[cid] = struct{}{}

		maxSeq++
		var curBox, curVer int
		var firstLearned, lastReviewed, lastRating string
		err := tx.QueryRowContext(r.Context(), `
			SELECT box, state_version, first_learned_on, last_reviewed_on, last_rating
			FROM learning_card_states WHERE user_id = ? AND card_id = ?
		`, p.user.ID, cid).Scan(&curBox, &curVer, &firstLearned, &lastReviewed, &lastRating)
		if err == sql.ErrNoRows {
			_, err = tx.ExecContext(r.Context(), `
				INSERT INTO learning_card_states (
					user_id, card_id, box, due_on, last_reviewed_on, first_learned_on, last_rating, state_version, sync_seq, updated_at
				) VALUES (?, ?, 1, ?, '', '', 'fuzzy', 1, ?, ?)
			`, p.user.ID, cid, dueOn, maxSeq, now)
		} else if err == nil {
			nextBox := curBox
			if nextBox == 0 || nextBox > 1 {
				nextBox = 1
			}
			_, err = tx.ExecContext(r.Context(), `
				UPDATE learning_card_states
				SET box = ?, due_on = ?, state_version = ?, sync_seq = ?, updated_at = ?
				WHERE user_id = ? AND card_id = ?
			`, nextBox, dueOn, curVer+1, maxSeq, now, p.user.ID, cid)
		}
		if err != nil {
			return err
		}
		updated++
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	return send(w, http.StatusOK, map[string]any{"ok": true, "updated": updated, "latestSeq": maxSeq})
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

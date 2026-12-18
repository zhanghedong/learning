package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

type adminAIStudentSummary struct {
	UserID            string         `json:"userId"`
	Email             string         `json:"email,omitempty"`
	Phone             string         `json:"phone,omitempty"`
	Label             string         `json:"label"`
	Role              string         `json:"role"`
	TotalSessions     int            `json:"totalSessions"`
	ActiveSessions    int            `json:"activeSessions"`
	DeletedSessions   int            `json:"deletedSessions"`
	TotalQuestions    int            `json:"totalQuestions"`
	Recent7dQuestions int            `json:"recent7dQuestions"`
	Recent7dSessions  int            `json:"recent7dSessions"`
	LastActiveAt      int64          `json:"lastActiveAt"`
	ModeCounts        map[string]int `json:"modeCounts"`
	HelpfulCount      int            `json:"helpfulCount"`
	UnhelpfulCount    int            `json:"unhelpfulCount"`
	InputTokens       int64          `json:"inputTokens"`
	OutputTokens      int64          `json:"outputTokens"`
	TotalTokens       int64          `json:"totalTokens"`
	Recent7dTokens    int64          `json:"recent7dTokens"`
	CreatedAt         int64          `json:"createdAt"`
}

type adminAISessionItem struct {
	ID                   string `json:"id"`
	UserID               string `json:"userId"`
	UserLabel            string `json:"userLabel"`
	UserRole             string `json:"userRole"`
	Title                string `json:"title"`
	Mode                 string `json:"mode"`
	Pinned               bool   `json:"pinned"`
	Deleted              bool   `json:"deleted"`
	DeletedAt            int64  `json:"deletedAt"`
	QuestionCount        int    `json:"questionCount"`
	MessageCount         int    `json:"messageCount"`
	ImageMessageCount    int    `json:"imageMessageCount"`
	FirstQuestionPreview string `json:"firstQuestionPreview"`
	HasSummary           bool   `json:"hasSummary"`
	InputTokens          int64  `json:"inputTokens"`
	OutputTokens         int64  `json:"outputTokens"`
	TotalTokens          int64  `json:"totalTokens"`
	CreatedAt            int64  `json:"createdAt"`
	UpdatedAt            int64  `json:"updatedAt"`
}

type adminAIMessageItem struct {
	ID           string         `json:"id"`
	Role         string         `json:"role"`
	Content      string         `json:"content"`
	Images       []string       `json:"images"`
	Attachments  []aiAttachment `json:"attachments"`
	Mode         string         `json:"mode"`
	EngineUsed   string         `json:"engineUsed,omitempty"`
	Status       string         `json:"status"`
	Feedback     int            `json:"feedback"`
	InputTokens  int64          `json:"inputTokens,omitempty"`
	OutputTokens int64          `json:"outputTokens,omitempty"`
	TotalTokens  int64          `json:"totalTokens,omitempty"`
	DurationMs   int64          `json:"durationMs,omitempty"`
	CreatedAt    int64          `json:"createdAt"`
}

func formatAdminUserLabel(phone, email, userID string) string {
	parts := make([]string, 0, 2)
	if strings.TrimSpace(phone) != "" {
		parts = append(parts, strings.TrimSpace(phone))
	}
	if strings.TrimSpace(email) != "" {
		parts = append(parts, strings.TrimSpace(email))
	}
	if len(parts) > 0 {
		return strings.Join(parts, " / ")
	}
	return userID
}

func (s *Server) loadUserIdentityMap(ctx context.Context) (map[string]User, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, role FROM users`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	users := map[string]User{}
	for rows.Next() {
		var u User
		if err := rows.Scan(&u.ID, &u.Role); err != nil {
			return nil, err
		}
		users[u.ID] = u
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	idRows, err := s.db.QueryContext(ctx, `SELECT user_id, kind, normalized_value FROM user_identities`)
	if err != nil {
		return nil, err
	}
	defer idRows.Close()

	for idRows.Next() {
		var uid, kind, val string
		if err := idRows.Scan(&uid, &kind, &val); err != nil {
			return nil, err
		}
		u, ok := users[uid]
		if !ok {
			continue
		}
		switch kind {
		case "email":
			u.Email = val
		case "phone":
			u.Phone = val
		}
		users[uid] = u
	}
	return users, idRows.Err()
}

func (s *Server) adminListAIStudents(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	ctx := r.Context()
	since7d := time.Now().AddDate(0, 0, -7).Unix()

	userMap, err := s.loadUserIdentityMap(ctx)
	if err != nil {
		return err
	}

	// Base set: all students + any user who has at least one AI session.
	rows, err := s.db.QueryContext(ctx, `
		SELECT u.id, u.role, u.created_at,
		       COUNT(DISTINCT s.id) AS total_sessions,
		       SUM(CASE WHEN s.id IS NOT NULL AND s.deleted_at = 0 THEN 1 ELSE 0 END) AS active_sessions,
		       SUM(CASE WHEN s.id IS NOT NULL AND s.deleted_at != 0 THEN 1 ELSE 0 END) AS deleted_sessions,
		       SUM(CASE WHEN s.id IS NOT NULL AND s.updated_at >= ? THEN 1 ELSE 0 END) AS recent_7d_sessions,
		       COALESCE(MAX(s.updated_at), 0) AS last_session_at
		FROM users u
		LEFT JOIN ai_sessions s ON s.user_id = u.id
		WHERE u.role = 'student' OR s.id IS NOT NULL
		GROUP BY u.id, u.role, u.created_at
	`, since7d)
	if err != nil {
		return err
	}
	defer rows.Close()

	byUser := map[string]*adminAIStudentSummary{}
	list := []*adminAIStudentSummary{}
	for rows.Next() {
		var item adminAIStudentSummary
		if err := rows.Scan(
			&item.UserID, &item.Role, &item.CreatedAt,
			&item.TotalSessions, &item.ActiveSessions, &item.DeletedSessions,
			&item.Recent7dSessions, &item.LastActiveAt,
		); err != nil {
			return err
		}
		u := userMap[item.UserID]
		item.Email = u.Email
		item.Phone = u.Phone
		item.Label = formatAdminUserLabel(u.Phone, u.Email, item.UserID)
		item.ModeCounts = map[string]int{"socratic": 0, "explain": 0, "chat": 0}
		byUser[item.UserID] = &item
		list = append(list, &item)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	// Mode breakdown per user.
	mRows, err := s.db.QueryContext(ctx, `
		SELECT user_id, mode, COUNT(*)
		FROM ai_sessions
		GROUP BY user_id, mode
	`)
	if err != nil {
		return err
	}
	defer mRows.Close()
	for mRows.Next() {
		var uid, mode string
		var cnt int
		if err := mRows.Scan(&uid, &mode, &cnt); err != nil {
			return err
		}
		if item, ok := byUser[uid]; ok {
			item.ModeCounts[normalizeAIMode(mode)] += cnt
		}
	}
	if err := mRows.Err(); err != nil {
		return err
	}

	// Message-level stats (questions, 7d questions, feedback, latest message timestamp).
	msgRows, err := s.db.QueryContext(ctx, `
		SELECT user_id,
		       SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS total_questions,
		       SUM(CASE WHEN role = 'user' AND created_at >= ? THEN 1 ELSE 0 END) AS recent_7d_questions,
		       SUM(CASE WHEN role = 'assistant' AND feedback = 1 THEN 1 ELSE 0 END) AS helpful_cnt,
		       SUM(CASE WHEN role = 'assistant' AND feedback = -1 THEN 1 ELSE 0 END) AS unhelpful_cnt,
		       COALESCE(MAX(created_at), 0) AS last_msg_at
		FROM ai_messages
		GROUP BY user_id
	`, since7d)
	if err != nil {
		return err
	}
	defer msgRows.Close()
	for msgRows.Next() {
		var uid string
		var totalQ, recentQ, helpful, unhelpful int
		var lastMsgAt int64
		if err := msgRows.Scan(&uid, &totalQ, &recentQ, &helpful, &unhelpful, &lastMsgAt); err != nil {
			return err
		}
		if item, ok := byUser[uid]; ok {
			item.TotalQuestions = totalQ
			item.Recent7dQuestions = recentQ
			item.HelpfulCount = helpful
			item.UnhelpfulCount = unhelpful
			if lastMsgAt > item.LastActiveAt {
				item.LastActiveAt = lastMsgAt
			}
		}
	}
	if err := msgRows.Err(); err != nil {
		return err
	}

	// Token usage stats per user from ai_task_runs.
	runRows, err := s.db.QueryContext(ctx, `
		SELECT user_id,
		       COALESCE(SUM(input_tokens), 0),
		       COALESCE(SUM(output_tokens), 0),
		       COALESCE(SUM(total_tokens), 0),
		       COALESCE(SUM(CASE WHEN created_at >= ? THEN total_tokens ELSE 0 END), 0)
		FROM ai_task_runs
		GROUP BY user_id
	`, since7d)
	if err != nil {
		return err
	}
	defer runRows.Close()
	for runRows.Next() {
		var uid string
		var inTok, outTok, totalTok, recentTok int64
		if err := runRows.Scan(&uid, &inTok, &outTok, &totalTok, &recentTok); err != nil {
			return err
		}
		if item, ok := byUser[uid]; ok {
			item.InputTokens = inTok
			item.OutputTokens = outTok
			item.TotalTokens = totalTok
			item.Recent7dTokens = recentTok
		}
	}
	if err := runRows.Err(); err != nil {
		return err
	}

	sort.Slice(list, func(i, j int) bool {
		a, b := list[i], list[j]
		aStudent := a.Role == "student"
		bStudent := b.Role == "student"
		if aStudent != bStudent {
			return aStudent
		}
		if a.LastActiveAt != b.LastActiveAt {
			return a.LastActiveAt > b.LastActiveAt
		}
		return a.CreatedAt < b.CreatedAt
	})

	var totalSessions, totalQuestions, recent7dQuestions, activeStudents int
	var totalTokens, recent7dTokens int64
	out := make([]adminAIStudentSummary, 0, len(list))
	for _, item := range list {
		out = append(out, *item)
		totalSessions += item.TotalSessions
		totalQuestions += item.TotalQuestions
		recent7dQuestions += item.Recent7dQuestions
		totalTokens += item.TotalTokens
		recent7dTokens += item.Recent7dTokens
		if item.TotalQuestions > 0 || item.TotalSessions > 0 {
			activeStudents++
		}
	}

	return send(w, 200, map[string]any{
		"students": out,
		"summary": map[string]any{
			"totalAccounts":     len(out),
			"activeAccounts":    activeStudents,
			"totalSessions":     totalSessions,
			"totalQuestions":    totalQuestions,
			"recent7dQuestions": recent7dQuestions,
			"totalTokens":       totalTokens,
			"recent7dTokens":    recent7dTokens,
		},
	})
}

func (s *Server) adminListAISessions(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	ctx := r.Context()
	q := r.URL.Query()
	userID := strings.TrimSpace(q.Get("userId"))
	mode := strings.TrimSpace(q.Get("mode"))
	keyword := strings.TrimSpace(q.Get("q"))
	includeDeleted := q.Get("includeDeleted") != "0" && strings.ToLower(q.Get("includeDeleted")) != "false"

	limit := 50
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = min(n, 100)
		}
	}
	offset := 0
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}

	conds := []string{"1=1"}
	args := []any{}
	if userID != "" {
		conds = append(conds, "s.user_id = ?")
		args = append(args, userID)
	}
	if mode != "" {
		if mode != "socratic" && mode != "explain" && mode != "chat" {
			return bad("不支持的答疑模式")
		}
		conds = append(conds, "s.mode = ?")
		args = append(args, mode)
	}
	if !includeDeleted {
		conds = append(conds, "s.deleted_at = 0")
	}
	if keyword != "" {
		pattern := "%" + escapeLike(keyword) + "%"
		conds = append(conds, `(s.title LIKE ? ESCAPE '\' OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.session_id = s.id AND m.content LIKE ? ESCAPE '\'))`)
		args = append(args, pattern, pattern)
	}
	whereSQL := strings.Join(conds, " AND ")

	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_sessions s WHERE `+whereSQL, args...).Scan(&total); err != nil {
		return err
	}

	userMap, err := s.loadUserIdentityMap(ctx)
	if err != nil {
		return err
	}

	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.QueryContext(ctx, `
		SELECT s.id, s.user_id, s.title, s.mode, s.pinned_at, s.deleted_at, s.created_at, s.updated_at,
		       COALESCE((SELECT COUNT(*) FROM ai_messages m WHERE m.session_id = s.id AND m.role = 'user'), 0) AS question_cnt,
		       COALESCE((SELECT COUNT(*) FROM ai_messages m WHERE m.session_id = s.id), 0) AS message_cnt,
		       COALESCE((SELECT COUNT(*) FROM ai_messages m WHERE m.session_id = s.id AND m.images_json != '[]' AND m.images_json != ''), 0) AS image_msg_cnt,
		       COALESCE((SELECT m.content FROM ai_messages m WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.created_at ASC, m.rowid ASC LIMIT 1), '') AS first_question,
		       CASE WHEN EXISTS (SELECT 1 FROM ai_chat_summaries cs WHERE cs.session_id = s.id) THEN 1 ELSE 0 END AS has_summary,
		       COALESCE((SELECT SUM(r.input_tokens) FROM ai_task_runs r WHERE r.session_id = s.id), 0) AS input_tokens,
		       COALESCE((SELECT SUM(r.output_tokens) FROM ai_task_runs r WHERE r.session_id = s.id), 0) AS output_tokens,
		       COALESCE((SELECT SUM(r.total_tokens) FROM ai_task_runs r WHERE r.session_id = s.id), 0) AS total_tokens
		FROM ai_sessions s
		WHERE `+whereSQL+`
		ORDER BY s.updated_at DESC, s.created_at DESC
		LIMIT ? OFFSET ?
	`, queryArgs...)
	if err != nil {
		return err
	}
	defer rows.Close()

	sessions := []adminAISessionItem{}
	for rows.Next() {
		var item adminAISessionItem
		var pinnedAt int64
		var firstQ string
		var hasSummary int
		if err := rows.Scan(
			&item.ID, &item.UserID, &item.Title, &item.Mode,
			&pinnedAt, &item.DeletedAt, &item.CreatedAt, &item.UpdatedAt,
			&item.QuestionCount, &item.MessageCount, &item.ImageMessageCount,
			&firstQ, &hasSummary,
			&item.InputTokens, &item.OutputTokens, &item.TotalTokens,
		); err != nil {
			return err
		}
		item.Mode = normalizeAIMode(item.Mode)
		item.Pinned = pinnedAt > 0
		item.Deleted = item.DeletedAt > 0
		item.HasSummary = hasSummary == 1
		item.FirstQuestionPreview = previewAdminQuestion(firstQ)
		u := userMap[item.UserID]
		item.UserLabel = formatAdminUserLabel(u.Phone, u.Email, item.UserID)
		item.UserRole = u.Role
		sessions = append(sessions, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	return send(w, 200, map[string]any{
		"sessions": sessions,
		"total":    total,
		"limit":    limit,
		"offset":   offset,
	})
}

func previewAdminQuestion(text string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", " "), "\n", " "))
	if cleaned == "" {
		return ""
	}
	runes := []rune(cleaned)
	if len(runes) > 90 {
		return string(runes[:90]) + "…"
	}
	return cleaned
}

func (s *Server) adminGetAISessionMessages(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	ctx := r.Context()
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if sessionID == "" {
		return bad("缺少会话 ID")
	}

	var sess struct {
		ID        string `json:"id"`
		UserID    string `json:"userId"`
		UserLabel string `json:"userLabel"`
		UserRole  string `json:"userRole"`
		Title     string `json:"title"`
		Mode      string `json:"mode"`
		Pinned    bool   `json:"pinned"`
		Deleted   bool   `json:"deleted"`
		DeletedAt int64  `json:"deletedAt"`
		CreatedAt int64  `json:"createdAt"`
		UpdatedAt int64  `json:"updatedAt"`
	}
	var pinnedAt int64
	err := s.db.QueryRowContext(ctx, `
		SELECT id, user_id, title, mode, pinned_at, deleted_at, created_at, updated_at
		FROM ai_sessions
		WHERE id = ?
	`, sessionID).Scan(
		&sess.ID, &sess.UserID, &sess.Title, &sess.Mode,
		&pinnedAt, &sess.DeletedAt, &sess.CreatedAt, &sess.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "答疑会话不存在"}
	}
	if err != nil {
		return err
	}
	sess.Mode = normalizeAIMode(sess.Mode)
	sess.Pinned = pinnedAt > 0
	sess.Deleted = sess.DeletedAt > 0

	u := User{ID: sess.UserID}
	_ = s.db.QueryRowContext(ctx, `SELECT role FROM users WHERE id = ?`, sess.UserID).Scan(&u.Role)
	_ = s.identities(ctx, &u)
	sess.UserLabel = formatAdminUserLabel(u.Phone, u.Email, sess.UserID)
	sess.UserRole = u.Role

	var summary string
	var summaryUpdatedAt int64
	_ = s.db.QueryRowContext(ctx, `SELECT summary, updated_at FROM ai_chat_summaries WHERE session_id = ?`, sessionID).Scan(&summary, &summaryUpdatedAt)

	type msgRunMeta struct {
		inputTokens, outputTokens, totalTokens, durationMs int64
	}
	runByAssistantMsg := map[string]msgRunMeta{}
	var sessionInTok, sessionOutTok, sessionTotalTok int64
	if runRows, err := s.db.QueryContext(ctx, `
		SELECT assistant_message_id, input_tokens, output_tokens, total_tokens, duration_ms
		FROM ai_task_runs
		WHERE session_id = ?
	`, sessionID); err == nil {
		defer runRows.Close()
		for runRows.Next() {
			var mid string
			var meta msgRunMeta
			if err := runRows.Scan(&mid, &meta.inputTokens, &meta.outputTokens, &meta.totalTokens, &meta.durationMs); err == nil {
				sessionInTok += meta.inputTokens
				sessionOutTok += meta.outputTokens
				sessionTotalTok += meta.totalTokens
				if mid != "" {
					runByAssistantMsg[mid] = meta
				}
			}
		}
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, role, content, images_json, attachments_json, mode, engine_used, status, feedback, created_at
		FROM ai_messages
		WHERE session_id = ?
		ORDER BY created_at ASC, rowid ASC
	`, sessionID)
	if err != nil {
		return err
	}
	defer rows.Close()

	now := time.Now().UTC()
	messages := []adminAIMessageItem{}
	for rows.Next() {
		var m adminAIMessageItem
		var imgJSON, attJSON string
		if err := rows.Scan(&m.ID, &m.Role, &m.Content, &imgJSON, &attJSON, &m.Mode, &m.EngineUsed, &m.Status, &m.Feedback, &m.CreatedAt); err != nil {
			return err
		}
		m.Mode = normalizeAIMode(m.Mode)
		if meta, ok := runByAssistantMsg[m.ID]; ok {
			m.InputTokens = meta.inputTokens
			m.OutputTokens = meta.outputTokens
			m.TotalTokens = meta.totalTokens
			m.DurationMs = meta.durationMs
		}
		_ = json.Unmarshal([]byte(imgJSON), &m.Images)
		_ = json.Unmarshal([]byte(attJSON), &m.Attachments)
		if m.Images == nil {
			m.Images = []string{}
		} else {
			m.Images = s.resignTutorImageURLs(sess.UserID, m.Images, now)
		}
		if m.Attachments == nil {
			m.Attachments = []aiAttachment{}
		} else {
			m.Attachments = s.resignTutorAttachments(sess.UserID, m.Attachments, now)
		}
		messages = append(messages, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	return send(w, 200, map[string]any{
		"session":          sess,
		"summary":          summary,
		"summaryUpdatedAt": summaryUpdatedAt,
		"usage": map[string]int64{
			"inputTokens":  sessionInTok,
			"outputTokens": sessionOutTok,
			"totalTokens":  sessionTotalTok,
		},
		"messages": messages,
	})
}

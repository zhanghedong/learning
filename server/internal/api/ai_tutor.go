package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"
)

func (s *Server) aiRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/ai/worker/ws", s.aiWorkerWS)
	mux.HandleFunc("GET /api/v1/ai/ws", s.aiClientWS)
	mux.HandleFunc("GET /api/v1/ai/status", s.wrap(s.aiStatus))
	mux.HandleFunc("GET /api/v1/ai/sessions", s.wrap(s.aiListSessions))
	mux.HandleFunc("GET /api/v1/ai/sessions/{id}/messages", s.wrap(s.aiListMessages))
	mux.HandleFunc("DELETE /api/v1/ai/sessions/{id}", s.wrap(s.aiDeleteSession))
	mux.HandleFunc("POST /api/v1/ai/messages/{id}/feedback", s.wrap(s.aiMessageFeedback))
	mux.HandleFunc("GET /api/v1/ai/metrics", s.wrap(s.aiMetrics))
	mux.HandleFunc("POST /api/v1/ai/uploads/presign", s.wrap(s.aiPresignUpload))
}

func (s *Server) principalFromWS(r *http.Request) (principal, error) {
	if strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		return s.principal(r)
	}
	token := strings.TrimSpace(r.URL.Query().Get("token"))
	if token == "" || len(token) > 128 {
		return principal{}, unauthorized()
	}
	cloned := r.Clone(r.Context())
	cloned.Header = r.Header.Clone()
	cloned.Header.Set("Authorization", "Bearer "+token)
	return s.principal(cloned)
}

func (s *Server) aiWorkerWS(w http.ResponseWriter, r *http.Request) {
	if s.config.AIWorkerSecret == "" {
		writeError(w, &apiError{503, "ai_worker_disabled", "AI Worker 通道未启用"})
		return
	}
	secret := r.Header.Get("X-AI-Worker-Secret")
	if len(secret) == 0 || subtle.ConstantTimeCompare([]byte(secret), []byte(s.config.AIWorkerSecret)) != 1 {
		writeError(w, &apiError{401, "unauthorized", "Worker 鉴权失败"})
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		slog.Warn("ai worker ws accept failed", "error", err)
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2 * 1024 * 1024)

	ctx := r.Context()

	// Expect worker.hello within 10s.
	helloCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	_, raw, err := conn.Read(helloCtx)
	cancel()
	if err != nil {
		slog.Warn("ai worker hello read failed", "error", err)
		return
	}
	var hello aiWorkerInbound
	if err := json.Unmarshal(raw, &hello); err != nil || hello.Type != "worker.hello" {
		_ = conn.Close(websocket.StatusPolicyViolation, "expected worker.hello")
		return
	}
	workerID := strings.TrimSpace(hello.WorkerID)
	if workerID == "" {
		workerID = "worker-" + randomToken()[:8]
	}
	maxConc := hello.MaxConcurrency
	if maxConc <= 0 {
		maxConc = 2
	}
	if maxConc > 16 {
		maxConc = 16
	}
	worker := &aiWorkerConn{
		id:             workerID,
		engines:        hello.Engines,
		maxConcurrency: maxConc,
		send:           make(chan []byte, 128),
		closed:         make(chan struct{}),
	}

	s.aiHub.addWorker(worker)
	slog.Info("ai worker connected", "worker_id", worker.id, "engines", worker.engines, "max_concurrency", worker.maxConcurrency)
	go writeLoopWS(ctx, conn, worker.send, worker.closed)

	defer func() {
		orphaned := s.aiHub.removeWorker(worker)
		slog.Info("ai worker disconnected", "worker_id", worker.id, "orphaned_tasks", len(orphaned))
		for _, task := range orphaned {
			s.persistTaskFailure(context.Background(), task, "WORKER_DISCONNECTED", "答疑服务连接中断，请重试")
		}
	}()

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var msg aiWorkerInbound
		if err := json.Unmarshal(data, &msg); err != nil {
			continue
		}
		switch msg.Type {
		case "task.status":
			s.aiHub.handleWorkerStatus(worker, msg)
		case "task.delta":
			s.aiHub.handleWorkerDelta(worker, msg)
		case "task.attachment":
			s.aiHub.handleWorkerAttachment(worker, msg)
		case "task.done":
			task, ttftMs, durationMs := s.aiHub.finishWorkerTask(worker, msg.TaskID, msg.EngineUsed)
			if task != nil && !task.cancelled {
				if msg.DurationMs > 0 {
					durationMs = msg.DurationMs
				}
				s.persistTaskSuccess(context.Background(), task, ttftMs, durationMs)
			}
		case "task.error":
			task, _, durationMs := s.aiHub.finishWorkerTask(worker, msg.TaskID, msg.EngineUsed)
			if task != nil && !task.cancelled {
				code := msg.Code
				if code == "" {
					code = "WORKER_ERROR"
				}
				errMsg := msg.Message
				if errMsg == "" {
					errMsg = "生成失败，请稍后重试"
				}
				s.persistTaskFailureWithDuration(context.Background(), task, code, errMsg, durationMs)
			}
		}
	}
}

func (s *Server) aiClientWS(w http.ResponseWriter, r *http.Request) {
	p, err := s.principalFromWS(r)
	if err != nil {
		writeError(w, err)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		slog.Warn("ai client ws accept failed", "error", err)
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(512 * 1024)

	ctx := r.Context()
	client := &aiClientConn{
		userID: p.user.ID,
		send:   make(chan []byte, 256),
		closed: make(chan struct{}),
	}
	s.aiHub.addClient(client)
	go writeLoopWS(ctx, conn, client.send, client.closed)
	defer s.aiHub.removeClient(client)

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var msg aiClientInbound
		if err := json.Unmarshal(data, &msg); err != nil {
			s.aiHub.sendToClientConn(client, aiClientOutbound{
				Type:    "task.error",
				Code:    "INVALID_FRAME",
				Message: "消息格式不正确",
			})
			continue
		}
		switch msg.Type {
		case "chat.send":
			s.handleAIChatSend(ctx, p.user.ID, client, msg)
		case "chat.cancel":
			if task, ok := s.aiHub.cancelTask(p.user.ID, msg.TaskID); ok {
				s.persistTaskCancelled(context.Background(), task)
			}
		}
	}
}

func (s *Server) handleAIChatSend(ctx context.Context, userID string, client *aiClientConn, msg aiClientInbound) {
	text := strings.TrimSpace(msg.Text)
	images := cleanStringSlice(msg.Images, 6)
	if text == "" && len(images) == 0 {
		s.aiHub.sendToClientConn(client, aiClientOutbound{
			Type:        "task.error",
			ClientMsgID: msg.ClientMsgID,
			Code:        "EMPTY_INPUT",
			Message:     "请输入问题或上传题目图片",
		})
		return
	}
	if len(text) > 8000 {
		s.aiHub.sendToClientConn(client, aiClientOutbound{
			Type:        "task.error",
			ClientMsgID: msg.ClientMsgID,
			Code:        "INPUT_TOO_LONG",
			Message:     "单次提问文本过长，请精简后再试",
		})
		return
	}

	mode := normalizeAIMode(msg.Mode)
	engine := normalizeAIEngine(msg.Engine)
	now := time.Now().Unix()

	sessionID := strings.TrimSpace(msg.SessionID)
	if sessionID == "" {
		sessionID = "sess_" + randomToken()[:16]
		title := deriveSessionTitle(text)
		if _, err := s.db.ExecContext(ctx,
			`INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
			sessionID, userID, title, mode, now, now,
		); err != nil {
			slog.Error("create ai session failed", "error", err)
			s.aiHub.sendToClientConn(client, aiClientOutbound{
				Type:        "task.error",
				ClientMsgID: msg.ClientMsgID,
				Code:        "DB_ERROR",
				Message:     "创建会话失败，请稍后重试",
			})
			return
		}
	} else {
		var owner string
		err := s.db.QueryRowContext(ctx, `SELECT user_id FROM ai_sessions WHERE id=?`, sessionID).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) || owner != userID {
			s.aiHub.sendToClientConn(client, aiClientOutbound{
				Type:        "task.error",
				ClientMsgID: msg.ClientMsgID,
				SessionID:   sessionID,
				Code:        "SESSION_NOT_FOUND",
				Message:     "会话不存在或无权访问",
			})
			return
		}
		if err != nil {
			slog.Error("lookup ai session failed", "error", err)
			return
		}
		_, _ = s.db.ExecContext(ctx, `UPDATE ai_sessions SET mode=?, updated_at=? WHERE id=?`, mode, now, sessionID)
	}

	history, err := s.loadRecentHistory(ctx, sessionID, 6)
	if err != nil {
		slog.Warn("load ai history failed", "error", err)
	}

	imagesJSON, _ := json.Marshal(images)
	userMsgID := "msg_" + randomToken()[:16]
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, mode, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
		userMsgID, sessionID, userID, "user", text, string(imagesJSON), mode, "completed", now,
	); err != nil {
		slog.Error("insert ai user message failed", "error", err)
		s.aiHub.sendToClientConn(client, aiClientOutbound{
			Type:        "task.error",
			ClientMsgID: msg.ClientMsgID,
			SessionID:   sessionID,
			Code:        "DB_ERROR",
			Message:     "保存提问失败，请稍后重试",
		})
		return
	}

	taskID := "task_" + randomToken()[:16]
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO ai_task_runs(id, session_id, user_id, user_message_id, requested_engine, mode, status, created_at) VALUES(?,?,?,?,?,?,?,?)`,
		taskID, sessionID, userID, userMsgID, engine, mode, "queued", now,
	); err != nil {
		slog.Error("insert ai task run failed", "error", err)
	}

	task := &aiTaskState{
		taskID:          taskID,
		sessionID:       sessionID,
		userID:          userID,
		userMessageID:   userMsgID,
		clientMsgID:     msg.ClientMsgID,
		mode:            mode,
		requestedEngine: engine,
		systemPrompt:    aiSystemPrompt(mode),
		history:         history,
		current: aiHistoryItem{
			Role:   "user",
			Text:   text,
			Images: images,
		},
		createdAt: time.Now(),
	}

	if err := s.aiHub.submitTask(task); err != nil {
		s.persistTaskFailure(context.Background(), task, "WORKER_OFFLINE", "答疑老师暂时离线，请稍后再试")
		return
	}
}

func (s *Server) persistTaskSuccess(ctx context.Context, task *aiTaskState, ttftMs, durationMs int64) {
	now := time.Now().Unix()
	assistantMsgID := "msg_" + randomToken()[:16]
	attJSON, _ := json.Marshal(task.attachments)
	if len(task.attachments) == 0 {
		attJSON = []byte("[]")
	}
	content := task.content.String()

	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, attachments_json, mode, engine_used, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		assistantMsgID, task.sessionID, task.userID, "assistant", content, string(attJSON), task.mode, task.engineUsed, "completed", now,
	); err != nil {
		slog.Error("persist ai assistant message failed", "error", err)
	}
	_, _ = s.db.ExecContext(ctx,
		`UPDATE ai_task_runs SET assistant_message_id=?, engine_used=?, worker_id=?, status='completed', ttft_ms=?, duration_ms=?, finished_at=? WHERE id=?`,
		assistantMsgID, task.engineUsed, task.workerID, ttftMs, durationMs, now, task.taskID,
	)
	_, _ = s.db.ExecContext(ctx, `UPDATE ai_sessions SET updated_at=? WHERE id=?`, now, task.sessionID)

	s.aiHub.sendToUser(task.userID, aiClientOutbound{
		Type:        "task.done",
		ClientMsgID: task.clientMsgID,
		TaskID:      task.taskID,
		SessionID:   task.sessionID,
		MessageID:   assistantMsgID,
		Content:     content,
		EngineUsed:  task.engineUsed,
		TTFTMs:      ttftMs,
		DurationMs:  durationMs,
		Attachments: task.attachments,
	})
}

func (s *Server) persistTaskFailure(ctx context.Context, task *aiTaskState, code, message string) {
	var durationMs int64
	if !task.startedAt.IsZero() {
		durationMs = time.Since(task.startedAt).Milliseconds()
	}
	s.persistTaskFailureWithDuration(ctx, task, code, message, durationMs)
}

func (s *Server) persistTaskFailureWithDuration(ctx context.Context, task *aiTaskState, code, message string, durationMs int64) {
	now := time.Now().Unix()
	_, _ = s.db.ExecContext(ctx,
		`UPDATE ai_task_runs SET engine_used=?, worker_id=?, status='failed', error_code=?, duration_ms=?, finished_at=? WHERE id=?`,
		task.engineUsed, task.workerID, code, durationMs, now, task.taskID,
	)
	s.aiHub.sendToUser(task.userID, aiClientOutbound{
		Type:        "task.error",
		ClientMsgID: task.clientMsgID,
		TaskID:      task.taskID,
		SessionID:   task.sessionID,
		Code:        code,
		Message:     message,
	})
}

func (s *Server) persistTaskCancelled(ctx context.Context, task *aiTaskState) {
	now := time.Now().Unix()
	var durationMs int64
	if !task.startedAt.IsZero() {
		durationMs = time.Since(task.startedAt).Milliseconds()
	}
	assistantMsgID := ""
	if partial := strings.TrimSpace(task.content.String()); partial != "" {
		assistantMsgID = "msg_" + randomToken()[:16]
		_, _ = s.db.ExecContext(ctx,
			`INSERT INTO ai_messages(id, session_id, user_id, role, content, mode, engine_used, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
			assistantMsgID, task.sessionID, task.userID, "assistant", partial, task.mode, task.engineUsed, "cancelled", now,
		)
	}
	_, _ = s.db.ExecContext(ctx,
		`UPDATE ai_task_runs SET assistant_message_id=?, engine_used=?, worker_id=?, status='cancelled', duration_ms=?, finished_at=? WHERE id=?`,
		assistantMsgID, task.engineUsed, task.workerID, durationMs, now, task.taskID,
	)
}

func (s *Server) loadRecentHistory(ctx context.Context, sessionID string, limit int) ([]aiHistoryItem, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT role, content, images_json FROM ai_messages WHERE session_id=? AND status='completed' ORDER BY created_at DESC LIMIT ?`,
		sessionID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rev []aiHistoryItem
	for rows.Next() {
		var role, content, imagesJSON string
		if err := rows.Scan(&role, &content, &imagesJSON); err != nil {
			return nil, err
		}
		var imgs []string
		_ = json.Unmarshal([]byte(imagesJSON), &imgs)
		rev = append(rev, aiHistoryItem{Role: role, Text: content, Images: imgs})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
		rev[i], rev[j] = rev[j], rev[i]
	}
	return rev, nil
}

func (s *Server) aiStatus(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.principal(r); err != nil {
		return err
	}
	online, workers, engines, queueLen := s.aiHub.statusSnapshot()
	if engines == nil {
		engines = []string{}
	}
	return send(w, 200, map[string]any{
		"online":   online,
		"workers":  workers,
		"engines":  engines,
		"queueLen": queueLen,
	})
}

func (s *Server) aiListSessions(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(),
		`SELECT id, title, mode, created_at, updated_at FROM ai_sessions WHERE user_id=? ORDER BY updated_at DESC LIMIT 50`,
		p.user.ID,
	)
	if err != nil {
		return err
	}
	defer rows.Close()
	type sessionDTO struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		Mode      string `json:"mode"`
		CreatedAt int64  `json:"createdAt"`
		UpdatedAt int64  `json:"updatedAt"`
	}
	items := []sessionDTO{}
	for rows.Next() {
		var item sessionDTO
		if err := rows.Scan(&item.ID, &item.Title, &item.Mode, &item.CreatedAt, &item.UpdatedAt); err != nil {
			return err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"sessions": items})
}

func (s *Server) aiListMessages(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	sessionID := r.PathValue("id")
	var owner string
	err = s.db.QueryRowContext(r.Context(), `SELECT user_id FROM ai_sessions WHERE id=?`, sessionID).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) || owner != p.user.ID {
		return &apiError{404, "not_found", "会话不存在"}
	}
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(),
		`SELECT id, role, content, images_json, attachments_json, mode, engine_used, status, feedback, created_at FROM ai_messages WHERE session_id=? ORDER BY created_at ASC`,
		sessionID,
	)
	if err != nil {
		return err
	}
	defer rows.Close()
	type messageDTO struct {
		ID          string         `json:"id"`
		Role        string         `json:"role"`
		Content     string         `json:"content"`
		Images      []string       `json:"images"`
		Attachments []aiAttachment `json:"attachments"`
		Mode        string         `json:"mode"`
		EngineUsed  string         `json:"engineUsed"`
		Status      string         `json:"status"`
		Feedback    int            `json:"feedback"`
		CreatedAt   int64          `json:"createdAt"`
	}
	items := []messageDTO{}
	for rows.Next() {
		var m messageDTO
		var imgJSON, attJSON string
		if err := rows.Scan(&m.ID, &m.Role, &m.Content, &imgJSON, &attJSON, &m.Mode, &m.EngineUsed, &m.Status, &m.Feedback, &m.CreatedAt); err != nil {
			return err
		}
		_ = json.Unmarshal([]byte(imgJSON), &m.Images)
		_ = json.Unmarshal([]byte(attJSON), &m.Attachments)
		if m.Images == nil {
			m.Images = []string{}
		}
		if m.Attachments == nil {
			m.Attachments = []aiAttachment{}
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"messages": items})
}

func (s *Server) aiDeleteSession(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	sessionID := r.PathValue("id")
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM ai_sessions WHERE id=? AND user_id=?`, sessionID, p.user.ID)
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return &apiError{404, "not_found", "会话不存在"}
	}
	return send(w, 200, map[string]bool{"ok": true})
}

func (s *Server) aiMessageFeedback(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	var in struct {
		Feedback int `json:"feedback"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Feedback < -1 || in.Feedback > 1 {
		return bad("feedback 只能为 -1、0 或 1")
	}
	msgID := r.PathValue("id")
	res, err := s.db.ExecContext(r.Context(),
		`UPDATE ai_messages SET feedback=? WHERE id=? AND user_id=? AND role='assistant'`,
		in.Feedback, msgID, p.user.ID,
	)
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return &apiError{404, "not_found", "消息不存在"}
	}
	return send(w, 200, map[string]bool{"ok": true})
}

func (s *Server) aiMetrics(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	if p.user.Role != "parent" {
		return &apiError{403, "forbidden", "仅管理员/家长可查看引擎评估指标"}
	}
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT
			COALESCE(NULLIF(r.engine_used, ''), r.requested_engine) AS engine,
			COUNT(*) AS total_runs,
			SUM(CASE WHEN r.status='completed' THEN 1 ELSE 0 END) AS completed_runs,
			SUM(CASE WHEN r.status='failed' THEN 1 ELSE 0 END) AS failed_runs,
			COALESCE(ROUND(AVG(CASE WHEN r.status='completed' AND r.ttft_ms>0 THEN r.ttft_ms END)), 0) AS avg_ttft_ms,
			COALESCE(ROUND(AVG(CASE WHEN r.status='completed' AND r.duration_ms>0 THEN r.duration_ms END)), 0) AS avg_duration_ms,
			SUM(CASE WHEN m.feedback=1 THEN 1 ELSE 0 END) AS thumbs_up,
			SUM(CASE WHEN m.feedback=-1 THEN 1 ELSE 0 END) AS thumbs_down
		FROM ai_task_runs r
		LEFT JOIN ai_messages m ON r.assistant_message_id = m.id
		GROUP BY engine
		ORDER BY total_runs DESC
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type metricDTO struct {
		Engine        string  `json:"engine"`
		TotalRuns     int     `json:"totalRuns"`
		CompletedRuns int     `json:"completedRuns"`
		FailedRuns    int     `json:"failedRuns"`
		AvgTTFTMs     float64 `json:"avgTtftMs"`
		AvgDurationMs float64 `json:"avgDurationMs"`
		ThumbsUp      int     `json:"thumbsUp"`
		ThumbsDown    int     `json:"thumbsDown"`
	}
	items := []metricDTO{}
	for rows.Next() {
		var m metricDTO
		if err := rows.Scan(&m.Engine, &m.TotalRuns, &m.CompletedRuns, &m.FailedRuns, &m.AvgTTFTMs, &m.AvgDurationMs, &m.ThumbsUp, &m.ThumbsDown); err != nil {
			return err
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"metrics": items})
}

func deriveSessionTitle(text string) string {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	if text == "" {
		return "图片提问"
	}
	runes := []rune(text)
	if len(runes) > 24 {
		return string(runes[:24]) + "…"
	}
	return text
}

func cleanStringSlice(in []string, maxItems int) []string {
	out := make([]string, 0, min(len(in), maxItems))
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		out = append(out, s)
		if len(out) >= maxItems {
			break
		}
	}
	return out
}

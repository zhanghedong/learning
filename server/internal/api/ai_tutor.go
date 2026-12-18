package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/coder/websocket"
)

func (s *Server) aiRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/ai/routing", s.wrap(s.adminGetAIRouting))
	mux.HandleFunc("PUT /api/v1/admin/ai/routing", s.wrap(s.adminPutAIRouting))
	mux.HandleFunc("GET /api/v1/admin/ai/model-routing", s.wrap(s.adminGetAIModelRouting))
	mux.HandleFunc("PUT /api/v1/admin/ai/model-routing", s.wrap(s.adminPutAIModelRouting))
	mux.HandleFunc("POST /api/v1/admin/ai/model-routing/test", s.wrap(s.adminProbeAIModelRoute))
	mux.HandleFunc("GET /api/v1/admin/ai/tutor-prompts/{mode}", s.wrap(s.adminGetAITutorPrompt))
	mux.HandleFunc("PUT /api/v1/admin/ai/tutor-prompts/{mode}", s.wrap(s.adminPutAITutorPrompt))
	mux.HandleFunc("GET /api/v1/admin/ai/students", s.wrap(s.adminListAIStudents))
	mux.HandleFunc("GET /api/v1/admin/ai/sessions", s.wrap(s.adminListAISessions))
	mux.HandleFunc("GET /api/v1/admin/ai/sessions/{id}/messages", s.wrap(s.adminGetAISessionMessages))
	mux.HandleFunc("GET /api/v1/ai/worker/ws", s.aiWorkerWS)
	mux.HandleFunc("GET /api/v1/ai/ws", s.aiClientWS)
	mux.HandleFunc("GET /api/v1/ai/status", s.wrap(s.aiStatus))
	mux.HandleFunc("GET /api/v1/ai/sessions", s.wrap(s.aiListSessions))
	mux.HandleFunc("GET /api/v1/ai/sessions/{id}/messages", s.wrap(s.aiListMessages))
	mux.HandleFunc("PATCH /api/v1/ai/sessions/{id}", s.wrap(s.aiUpdateSession))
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
		models:         validWorkerModels(hello.Models),
		maxConcurrency: maxConc,
		send:           make(chan []byte, 128),
		closed:         make(chan struct{}),
	}

	s.aiHub.addWorker(worker)
	slog.Info("ai worker connected", "worker_id", worker.id, "engines", worker.engines, "max_concurrency", worker.maxConcurrency)
	go writeLoopWS(ctx, conn, worker.send, worker.closed)

	defer func() {
		s.disconnectAIWorker(worker)
		slog.Info("ai worker disconnected", "worker_id", worker.id)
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
			s.finishAIAttempt(worker, msg.TaskID, msg.EngineUsed, "", msg.DurationMs, msg.Usage)
		case "task.error":
			code := msg.Code
			if code == "" {
				code = "WORKER_ERROR"
			}
			s.finishAIAttempt(worker, msg.TaskID, msg.EngineUsed, code, msg.DurationMs, msg.Usage)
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
	now := time.Now().Unix()

	sessionID := strings.TrimSpace(msg.SessionID)
	newSession := sessionID == ""
	if newSession {
		sessionID = "sess_" + randomToken()[:16]
	} else {
		var storedMode string
		err := s.db.QueryRowContext(ctx,
			`SELECT mode FROM ai_sessions WHERE id=? AND user_id=? AND deleted_at=0`,
			sessionID, userID,
		).Scan(&storedMode)
		if err != nil {
			code, message := "SESSION_NOT_FOUND", "会话不存在或无权访问"
			if !errors.Is(err, sql.ErrNoRows) {
				slog.Error("lookup ai session failed", "error", err)
				code, message = "DB_ERROR", "读取会话失败，请稍后重试"
			}
			s.aiHub.sendToClientConn(client, aiClientOutbound{
				Type: "task.error", ClientMsgID: msg.ClientMsgID, SessionID: sessionID, Code: code, Message: message,
			})
			return
		}
		mode = normalizeAIMode(storedMode)
	}

	var history []aiHistoryItem
	fixedReply := asksAIModelIdentity(text)
	var systemPrompt string
	if !fixedReply {
		var err error
		systemPrompt, err = s.aiReplySystemPrompt(ctx, mode)
		if err != nil {
			slog.Error("load ai tutor prompt failed", "error", err)
			s.aiHub.sendToClientConn(client, aiClientOutbound{
				Type: "task.error", ClientMsgID: msg.ClientMsgID, Code: "DB_ERROR", Message: "读取答疑设置失败，请稍后重试",
			})
			return
		}
	}
	if !newSession && !fixedReply {
		var err error
		history, err = s.loadAISessionHistory(ctx, sessionID, userID, mode)
		if err != nil {
			slog.Warn("load ai session memory failed", "error", err)
			history, err = s.loadRecentHistory(ctx, sessionID, userID, 6)
		}
		if err != nil {
			slog.Warn("load ai history failed", "error", err)
		}
	}

	imagesJSON, _ := json.Marshal(images)
	userMsgID := "msg_" + randomToken()[:16]
	taskID := "task_" + randomToken()[:16]
	var assistantMsgID string
	// A new session becomes visible only once its first user message is saved.
	persistErr := func() error {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if newSession {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO ai_sessions(id, user_id, title, mode, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
				sessionID, userID, deriveSessionTitle(text), mode, now, now,
			); err != nil {
				return err
			}
		} else {
			result, err := tx.ExecContext(ctx,
				`UPDATE ai_sessions SET updated_at=? WHERE id=? AND user_id=? AND deleted_at=0`,
				now, sessionID, userID,
			)
			if err != nil {
				return err
			}
			if n, err := result.RowsAffected(); err != nil {
				return err
			} else if n == 0 {
				return sql.ErrNoRows
			}
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, mode, status, created_at)
			VALUES(?,?,?,'user',?,?,?,'completed',?)`,
			userMsgID, sessionID, userID, text, string(imagesJSON), mode, now,
		); err != nil {
			return err
		}
		if fixedReply {
			assistantMsgID = "msg_" + randomToken()[:16]
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO ai_messages(id, session_id, user_id, role, content, images_json, mode, created_at)
				VALUES(?,?,?,'assistant',?,'[]',?,?)`,
				assistantMsgID, sessionID, userID, aiModelIdentityReply, mode, now,
			); err != nil {
				return err
			}
		}
		return tx.Commit()
	}()
	if persistErr != nil {
		code, message := "DB_ERROR", "保存提问失败，请稍后重试"
		if errors.Is(persistErr, sql.ErrNoRows) {
			code, message = "SESSION_NOT_FOUND", "会话不存在或无权访问"
		} else {
			slog.Error("persist ai user turn failed", "error", persistErr)
		}
		s.aiHub.sendToClientConn(client, aiClientOutbound{
			Type: "task.error", ClientMsgID: msg.ClientMsgID, Code: code, Message: message,
		})
		return
	}
	if fixedReply {
		s.aiHub.sendToClientConn(client, aiClientOutbound{
			Type: "task.done", ClientMsgID: msg.ClientMsgID, TaskID: taskID, SessionID: sessionID, MessageID: assistantMsgID, Content: aiModelIdentityReply,
		})
		return
	}

	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO ai_task_runs(id, session_id, user_id, user_message_id, requested_engine, mode, status, created_at) VALUES(?,?,?,?,?,?,?,?)`,
		taskID, sessionID, userID, userMsgID, aiEngineAuto, mode, "queued", now,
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
		requestedEngine: aiEngineAuto,
		systemPrompt:    aiReplyPromptForTurn(systemPrompt, mode, text),
		history:         history,
		current: aiHistoryItem{
			Role:   "user",
			Text:   text,
			Images: s.resignTutorImageURLs(userID, images, time.Now().UTC()),
		},
		createdAt: time.Now(),
	}

	if code := s.dispatchAI(task, nil); code != "" {
		s.persistTaskFailure(context.Background(), task, code)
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

	_, messageErr := s.db.ExecContext(ctx,
		`INSERT INTO ai_messages(id, session_id, user_id, role, content, attachments_json, mode, engine_used, status, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		assistantMsgID, task.sessionID, task.userID, "assistant", content, string(attJSON), task.mode, task.engineUsed, "completed", now,
	)
	if messageErr != nil {
		slog.Error("persist ai assistant message failed", "error", messageErr)
	}
	usage := task.usage.normalized()
	_, _ = s.db.ExecContext(ctx,
		`UPDATE ai_task_runs SET assistant_message_id=?, engine_used=?, worker_id=?, status='completed', ttft_ms=?, duration_ms=?, input_tokens=?, output_tokens=?, total_tokens=?, finished_at=? WHERE id=?`,
		assistantMsgID, task.engineUsed, task.workerID, ttftMs, durationMs, usage.InputTokens, usage.OutputTokens, usage.TotalTokens, now, task.taskID,
	)
	if derived := deriveSessionTitleFromReply(content); derived != "" {
		_, _ = s.db.ExecContext(ctx,
			`UPDATE ai_sessions SET title=CASE WHEN title=? THEN ? ELSE title END, updated_at=? WHERE id=?`,
			defaultImageSessionTitle, derived, now, task.sessionID,
		)
	} else {
		_, _ = s.db.ExecContext(ctx, `UPDATE ai_sessions SET updated_at=? WHERE id=?`, now, task.sessionID)
	}

	slog.Info("ai task completed", "task_id", task.taskID, "engine", task.engineUsed, "model", task.activeRoute.Model, "worker_id", task.workerID, "ttft_ms", ttftMs, "duration_ms", durationMs, "input_tokens", usage.InputTokens, "output_tokens", usage.OutputTokens, "total_tokens", usage.TotalTokens)
	s.aiHub.sendToUser(task.userID, aiClientOutbound{
		Type:        "task.done",
		ClientMsgID: task.clientMsgID,
		TaskID:      task.taskID,
		SessionID:   task.sessionID,
		MessageID:   assistantMsgID,
		Content:     content,
		TTFTMs:      ttftMs,
		DurationMs:  durationMs,
		Attachments: task.attachments,
	})
	if messageErr == nil {
		s.scheduleAISessionSummary(task)
	}
}

func (s *Server) persistTaskFailure(ctx context.Context, task *aiTaskState, code string) {
	var durationMs int64
	if !task.startedAt.IsZero() {
		durationMs = time.Since(task.startedAt).Milliseconds()
	}
	s.persistTaskFailureWithDuration(ctx, task, code, durationMs)
}

func (s *Server) persistTaskFailureWithDuration(ctx context.Context, task *aiTaskState, code string, durationMs int64) {
	now := time.Now().Unix()
	if _, err := s.db.ExecContext(ctx,
		`UPDATE ai_task_runs SET engine_used=?, worker_id=?, status='failed', error_code=?, duration_ms=?, finished_at=? WHERE id=?`,
		task.engineUsed, task.workerID, code, durationMs, now, task.taskID,
	); err != nil {
		slog.Error("persist ai task failure failed", "task_id", task.taskID, "error", err)
	}
	slog.Warn("ai task failed", "task_id", task.taskID, "engine", task.engineUsed, "worker_id", task.workerID, "code", code, "duration_ms", durationMs)
	publicCode, message := publicAITaskFailure(code)
	s.aiHub.sendToUser(task.userID, aiClientOutbound{
		Type:        "task.error",
		ClientMsgID: task.clientMsgID,
		TaskID:      task.taskID,
		SessionID:   task.sessionID,
		Code:        publicCode,
		Message:     message,
	})
}

func publicAITaskFailure(code string) (string, string) {
	switch code {
	case "WORKER_DISCONNECTED":
		return code, "答疑服务连接中断，请稍后重试"
	case "WORKER_OFFLINE":
		return code, "答疑老师暂时离线，请稍后再试"
	case "AI_IMAGE_ROUTE_UNAVAILABLE":
		return code, "当前线路没有可用的图片模型"
	case "ENGINE_TIMEOUT":
		return code, "答疑生成中断，请稍后重试"
	case "OPENROUTER_HTTP_429", "OPENROUTER_STREAM_429", "DIRECT_UPSTREAM_429", "DIRECT_UPSTREAM_402", "DIRECT_BUSY":
		return "ENGINE_BUSY", "答疑服务现在比较忙，请稍后重试"
	default:
		return "ENGINE_ERROR", "这次解答没有完成，请稍后重试"
	}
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
	slog.Info("ai task cancelled", "task_id", task.taskID, "engine", task.engineUsed, "worker_id", task.workerID, "duration_ms", durationMs)
}

func (s *Server) loadRecentHistory(ctx context.Context, sessionID, userID string, limit int) ([]aiHistoryItem, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT role, content, images_json FROM ai_messages WHERE session_id=? AND status='completed' ORDER BY created_at DESC, rowid DESC LIMIT ?`,
		sessionID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().UTC()
	var rev []aiHistoryItem
	for rows.Next() {
		var role, content, imagesJSON string
		if err := rows.Scan(&role, &content, &imagesJSON); err != nil {
			return nil, err
		}
		var imgs []string
		_ = json.Unmarshal([]byte(imagesJSON), &imgs)
		imgs = s.resignTutorImageURLs(userID, imgs, now)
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
	return send(w, 200, s.aiHub.statusSnapshot())
}

func (s *Server) aiListSessions(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	// Optional keyword search over session title and message content.
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if runes := []rune(query); len(runes) > 60 {
		query = string(runes[:60])
	}
	const listSelect = `SELECT s.id, s.title, s.mode, s.pinned_at, s.created_at, s.updated_at,
		        COALESCE((SELECT m.content FROM ai_messages m WHERE m.session_id = s.id AND m.content != '' ORDER BY m.created_at DESC LIMIT 1), '') AS preview
		 FROM ai_sessions s
		 WHERE s.user_id=? AND s.deleted_at=0`
	var rows *sql.Rows
	if query == "" {
		rows, err = s.db.QueryContext(r.Context(),
			listSelect+` ORDER BY s.pinned_at DESC, s.updated_at DESC LIMIT 50`,
			p.user.ID,
		)
	} else {
		like := "%" + escapeLike(query) + "%"
		rows, err = s.db.QueryContext(r.Context(),
			listSelect+` AND (s.title LIKE ? ESCAPE '\' OR EXISTS (
				SELECT 1 FROM ai_messages m WHERE m.session_id = s.id AND m.content LIKE ? ESCAPE '\'))
			 ORDER BY s.pinned_at DESC, s.updated_at DESC LIMIT 100`,
			p.user.ID, like, like,
		)
	}
	if err != nil {
		return err
	}
	defer rows.Close()
	type sessionDTO struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		Mode      string `json:"mode"`
		Pinned    bool   `json:"pinned"`
		PinnedAt  int64  `json:"pinnedAt"`
		Preview   string `json:"preview"`
		CreatedAt int64  `json:"createdAt"`
		UpdatedAt int64  `json:"updatedAt"`
	}
	items := []sessionDTO{}
	for rows.Next() {
		var item sessionDTO
		if err := rows.Scan(&item.ID, &item.Title, &item.Mode, &item.PinnedAt, &item.CreatedAt, &item.UpdatedAt, &item.Preview); err != nil {
			return err
		}
		item.Pinned = item.PinnedAt > 0
		if runes := []rune(item.Preview); len(runes) > 360 {
			item.Preview = string(runes[:360]) + "…"
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range items {
		if items[i].Title != defaultImageSessionTitle {
			continue
		}
		var firstReply string
		_ = s.db.QueryRowContext(r.Context(),
			`SELECT content FROM ai_messages WHERE session_id=? AND role='assistant' AND status='completed' AND content != '' ORDER BY created_at ASC, rowid ASC LIMIT 1`,
			items[i].ID,
		).Scan(&firstReply)
		if firstReply == "" {
			firstReply = items[i].Preview
		}
		if derived := deriveSessionTitleFromReply(firstReply); derived != "" {
			items[i].Title = derived
			_, _ = s.db.ExecContext(r.Context(),
				`UPDATE ai_sessions SET title=? WHERE id=? AND title=?`,
				derived, items[i].ID, defaultImageSessionTitle,
			)
		}
	}
	return send(w, 200, map[string]any{"sessions": items})
}

func (s *Server) aiUpdateSession(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	sessionID := r.PathValue("id")
	var in struct {
		Title  *string `json:"title"`
		Pinned *bool   `json:"pinned"`
	}
	if err := decode(w, r, &in); err != nil {
		return err
	}
	if in.Title == nil && in.Pinned == nil {
		return bad("至少提供 title 或 pinned 字段")
	}

	var curTitle, curMode string
	var curPinnedAt, curCreatedAt, curUpdatedAt int64
	err = s.db.QueryRowContext(r.Context(),
		`SELECT title, mode, pinned_at, created_at, updated_at FROM ai_sessions WHERE id=? AND user_id=? AND deleted_at=0`,
		sessionID, p.user.ID,
	).Scan(&curTitle, &curMode, &curPinnedAt, &curCreatedAt, &curUpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "会话不存在"}
	}
	if err != nil {
		return err
	}

	nextTitle := curTitle
	if in.Title != nil {
		trimmed := strings.TrimSpace(strings.ReplaceAll(*in.Title, "\n", " "))
		if trimmed == "" {
			return bad("会话名称不能为空")
		}
		if runes := []rune(trimmed); len(runes) > 60 {
			trimmed = string(runes[:60])
		}
		nextTitle = trimmed
	}

	nextPinnedAt := curPinnedAt
	if in.Pinned != nil {
		if *in.Pinned {
			nextPinnedAt = time.Now().Unix()
		} else {
			nextPinnedAt = 0
		}
	}

	if _, err := s.db.ExecContext(r.Context(),
		`UPDATE ai_sessions SET title=?, pinned_at=? WHERE id=? AND user_id=? AND deleted_at=0`,
		nextTitle, nextPinnedAt, sessionID, p.user.ID,
	); err != nil {
		return err
	}

	return send(w, 200, map[string]any{
		"session": map[string]any{
			"id":        sessionID,
			"title":     nextTitle,
			"mode":      curMode,
			"pinned":    nextPinnedAt > 0,
			"pinnedAt":  nextPinnedAt,
			"createdAt": curCreatedAt,
			"updatedAt": curUpdatedAt,
		},
	})
}

func (s *Server) aiListMessages(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	sessionID := r.PathValue("id")
	var mode string
	err = s.db.QueryRowContext(r.Context(), `SELECT mode FROM ai_sessions WHERE id=? AND user_id=? AND deleted_at=0`, sessionID, p.user.ID).Scan(&mode)
	if errors.Is(err, sql.ErrNoRows) {
		return &apiError{404, "not_found", "会话不存在"}
	}
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(r.Context(),
		`SELECT id, role, content, images_json, attachments_json, mode, status, feedback, created_at FROM ai_messages WHERE session_id=? ORDER BY created_at ASC, rowid ASC`,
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
		Status      string         `json:"status"`
		Feedback    int            `json:"feedback"`
		CreatedAt   int64          `json:"createdAt"`
	}
	now := time.Now().UTC()
	items := []messageDTO{}
	for rows.Next() {
		var m messageDTO
		var imgJSON, attJSON string
		if err := rows.Scan(&m.ID, &m.Role, &m.Content, &imgJSON, &attJSON, &m.Mode, &m.Status, &m.Feedback, &m.CreatedAt); err != nil {
			return err
		}
		_ = json.Unmarshal([]byte(imgJSON), &m.Images)
		_ = json.Unmarshal([]byte(attJSON), &m.Attachments)
		if m.Images == nil {
			m.Images = []string{}
		} else {
			m.Images = s.resignTutorImageURLs(p.user.ID, m.Images, now)
		}
		if m.Attachments == nil {
			m.Attachments = []aiAttachment{}
		} else {
			m.Attachments = s.resignTutorAttachments(p.user.ID, m.Attachments, now)
		}
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return send(w, 200, map[string]any{"messages": items, "mode": normalizeAIMode(mode)})
}

func (s *Server) aiDeleteSession(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	sessionID := r.PathValue("id")
	now := time.Now().Unix()
	res, err := s.db.ExecContext(r.Context(),
		`UPDATE ai_sessions SET deleted_at=?, pinned_at=0 WHERE id=? AND user_id=? AND deleted_at=0`,
		now, sessionID, p.user.ID,
	)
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

// Older apps still call this route from the parent drawer. Per-engine metrics stay in ai_task_runs.
func (s *Server) aiMetrics(w http.ResponseWriter, r *http.Request) error {
	p, err := s.principal(r)
	if err != nil {
		return err
	}
	if p.user.Role != "parent" {
		return &apiError{403, "forbidden", "答疑引擎指标仅供内部使用"}
	}
	return send(w, 200, map[string]any{"metrics": []any{}})
}

// escapeLike escapes SQL LIKE wildcards so user keywords are matched literally.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

const defaultImageSessionTitle = "图片提问"

var (
	replySVGBlockRe       = regexp.MustCompile(`(?is)<svg\b[^>]*>.*?</svg\s*>`)
	replyFencedBlockRe    = regexp.MustCompile("(?ms)^ {0,3}(?:`{3,}|~{3,})[^\\n]*\\n.*?(?:^ {0,3}(?:`{3,}|~{3,})[ \\t]*$|\\z)")
	replyMarkdownImageRe  = regexp.MustCompile(`!\[[^\]]*\]\([^)\s]+\)`)
	replyMarkdownLinkRe   = regexp.MustCompile(`\[([^\]]+)\]\([^)\s]+\)`)
	replyRuleOrTableSepRe = regexp.MustCompile(`^[\s|:\-*_]+$`)
	replyMathDelimOnlyRe  = regexp.MustCompile(`^(?:\$\$|\\\[|\\\])$`)
	replyLinePrefixRe     = regexp.MustCompile(`^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)、]\s*)+`)
	replyLatexTextRe      = regexp.MustCompile(`\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}`)
	replyLatexFracRe      = regexp.MustCompile(`\\(?:d?frac)\{([^{}]*)\}\{([^{}]*)\}`)
	replyLatexCmdRe       = regexp.MustCompile(`\\[a-zA-Z]+`)
	replyGreetingPrefixRe = regexp.MustCompile(`^(?:好的|好呀|没问题|当然可以|你好|同学你好|太好了|太棒了|收到)[，,！!。、\s]*`)
	replyLeadInPrefixRe   = regexp.MustCompile(`^(?:我们一起来看(?:看)?|我们先来看(?:看)?|让我们来看(?:看)?)[：:，,\s]*`)
	replyGenericOpenerRe  = regexp.MustCompile(`^(?:这道题|这一题|这个题|本题|题目|如图|看图|图片)[。！!？?：:，,\s]*$`)
	replySpacesRe         = regexp.MustCompile(`\s+`)
)

func deriveSessionTitle(text string) string {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\n", " "))
	if text == "" {
		return defaultImageSessionTitle
	}
	runes := []rune(text)
	if len(runes) > 24 {
		return string(runes[:24]) + "…"
	}
	return text
}

func deriveSessionTitleFromReply(content string) string {
	cleaned := strings.ReplaceAll(content, "\r\n", "\n")
	cleaned = replyFencedBlockRe.ReplaceAllString(cleaned, "\n")
	cleaned = replySVGBlockRe.ReplaceAllString(cleaned, "\n")
	cleaned = replyMarkdownImageRe.ReplaceAllString(cleaned, " ")

	var fallback string
	for _, rawLine := range strings.Split(cleaned, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || replyRuleOrTableSepRe.MatchString(line) || replyMathDelimOnlyRe.MatchString(line) {
			continue
		}
		line = cleanReplyTitleLine(line)
		if line == "" {
			continue
		}
		if fallback == "" {
			fallback = line
		}
		// Skip pure filler opener lines like "好的，我们一起来看这道题！" when a more informative line follows.
		if replyGenericOpenerRe.MatchString(line) || len([]rune(line)) < 4 {
			continue
		}
		return truncateSessionTitle(line)
	}
	if fallback != "" && len([]rune(fallback)) >= 2 {
		return truncateSessionTitle(fallback)
	}
	return ""
}

func cleanReplyTitleLine(line string) string {
	s := replyLinePrefixRe.ReplaceAllString(line, "")
	s = replyMarkdownLinkRe.ReplaceAllString(s, "$1")
	s = strings.NewReplacer("**", "", "__", "", "`", "").Replace(s)
	s = replyLatexTextRe.ReplaceAllString(s, "$1")
	s = replyLatexFracRe.ReplaceAllString(s, "$1/$2")
	s = strings.NewReplacer(
		`\times`, "×",
		`\div`, "÷",
		`\cdot`, "·",
		`\pm`, "±",
		`\leq`, "≤",
		`\le`, "≤",
		`\geq`, "≥",
		`\ge`, "≥",
		`\neq`, "≠",
		`\ne`, "≠",
		`\angle `, "∠",
		`\angle`, "∠",
		`\triangle `, "△",
		`\triangle`, "△",
		`^\circ`, "°",
		`\circ`, "°",
		`\degree`, "°",
		`$$`, "",
		`\(`, "",
		`\)`, "",
		`\[`, "",
		`\]`, "",
		`$`, "",
	).Replace(s)
	s = replyLatexCmdRe.ReplaceAllString(s, "")
	s = strings.NewReplacer("{", "", "}", "", "*", "").Replace(s)
	s = replySpacesRe.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)

	if stripped := strings.TrimSpace(replyGreetingPrefixRe.ReplaceAllString(s, "")); stripped != "" {
		s = stripped
	}
	if stripped := strings.TrimSpace(replyLeadInPrefixRe.ReplaceAllString(s, "")); stripped != "" {
		s = stripped
	}
	s = strings.Trim(s, " \t：:，,。、-—")
	return strings.TrimSpace(s)
}

func truncateSessionTitle(s string) string {
	runes := []rune(s)
	if len(runes) > 24 {
		return string(runes[:24]) + "…"
	}
	return s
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

package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	aiModeSocratic = "socratic"
	aiModeExplain  = "explain"
	aiModeChat     = "chat"

	aiEngineAuto   = "auto"
	aiEngineMagpie = "magpie"
	aiEngineCodex  = "codex"
	aiEngineAgy    = "agy"
	aiEngineMock   = "mock"
)

func normalizeAIMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case aiModeExplain:
		return aiModeExplain
	case aiModeChat:
		return aiModeChat
	default:
		return aiModeSocratic
	}
}

func normalizeAIEngine(engine string) string {
	switch strings.ToLower(strings.TrimSpace(engine)) {
	case aiEngineMagpie:
		return aiEngineMagpie
	case aiEngineCodex:
		return aiEngineCodex
	case aiEngineAgy:
		return aiEngineAgy
	case aiEngineMock:
		return aiEngineMock
	default:
		return aiEngineAuto
	}
}

const aiSVGGuidance = "当题目涉及几何图形、辅助线、函数图像、物理受力分析、运动过程、电路或光路，画图能显著帮助理解时，请用 ```svg 代码块绘制清晰准确的矢量示意图：必须设置明确的 viewBox（如 viewBox=\"0 0 360 240\"），文字标注清晰不重叠，主线条可用 currentColor，关键辅助线/受力箭头可用高对比色（如 #2B6149、#D9534F、#2563EB）。若涉及物理运动（如滑块下滑、单摆、圆周运动、波的传播、电流流动）或数学动点变化，可使用 SVG 原生 <animate> / <animateTransform> / <animateMotion> 或 <style> @keyframes 做平滑循环动画演示（禁止使用 <script>）。"

func aiSystemPrompt(mode string) string {
	if mode == aiModeChat {
		// 自由聊天模式：无系统提示词、无额外约束，最快响应。
		return ""
	}
	if mode == aiModeExplain {
		return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「直接精讲」模式：如果学生附带了自己的解题过程，先逐行批改并指出错因；随后给出清晰、规范的完整解题步骤，并在最后用 1~2 句话总结核心知识点或易错点。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。" + aiSVGGuidance
	}
	return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「启发引导」模式：不要直接给出最终答案！请先肯定学生已有的思路，用简明清晰的语言点出当前最关键的一步卡点，并给出 1 个引导性问题或提示，帮助学生自己想出下一步。只有当学生明确表示已经理解并完成推演，或主动要求核对答案时，再给出完整验证。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。" + aiSVGGuidance
}

type aiHistoryItem struct {
	Role   string   `json:"role"`
	Text   string   `json:"text"`
	Images []string `json:"images,omitempty"`
}

type aiAttachment struct {
	Kind string `json:"kind"`
	URL  string `json:"url"`
}

// Inbound frame from App client.
type aiClientInbound struct {
	Type        string   `json:"type"`
	ClientMsgID string   `json:"client_msg_id,omitempty"`
	SessionID   string   `json:"session_id,omitempty"`
	Mode        string   `json:"mode,omitempty"`
	Engine      string   `json:"engine,omitempty"`
	Text        string   `json:"text,omitempty"`
	Images      []string `json:"images,omitempty"`
	TaskID      string   `json:"task_id,omitempty"`
}

// Outbound frame to App client.
type aiClientOutbound struct {
	Type        string         `json:"type"`
	ClientMsgID string         `json:"client_msg_id,omitempty"`
	TaskID      string         `json:"task_id,omitempty"`
	SessionID   string         `json:"session_id,omitempty"`
	MessageID   string         `json:"message_id,omitempty"`
	Status      string         `json:"status,omitempty"`
	Detail      string         `json:"detail,omitempty"`
	QueuePos    int            `json:"queue_pos,omitempty"`
	Seq         int            `json:"seq,omitempty"`
	Delta       string         `json:"delta,omitempty"`
	Content     string         `json:"content,omitempty"`
	Kind        string         `json:"kind,omitempty"`
	URL         string         `json:"url,omitempty"`
	EngineUsed  string         `json:"engine_used,omitempty"`
	TTFTMs      int64          `json:"ttft_ms,omitempty"`
	DurationMs  int64          `json:"duration_ms,omitempty"`
	Code        string         `json:"code,omitempty"`
	Message     string         `json:"message,omitempty"`
	Online      *bool          `json:"online,omitempty"`
	Workers     int            `json:"workers,omitempty"`
	Engines     []string       `json:"engines,omitempty"`
	Attachments []aiAttachment `json:"attachments,omitempty"`
}

// Outbound frame from Go Server to Mac mini Bridge.
type aiWorkerOutbound struct {
	Type         string          `json:"type"`
	TaskID       string          `json:"task_id"`
	SessionID    string          `json:"session_id,omitempty"`
	Mode         string          `json:"mode,omitempty"`
	Engine       string          `json:"engine,omitempty"`
	SystemPrompt string          `json:"system_prompt,omitempty"`
	History      []aiHistoryItem `json:"history,omitempty"`
	Current      *aiHistoryItem  `json:"current,omitempty"`
}

// Inbound frame from Mac mini Bridge to Go Server.
type aiWorkerInbound struct {
	Type           string   `json:"type"`
	WorkerID       string   `json:"worker_id,omitempty"`
	Engines        []string `json:"engines,omitempty"`
	MaxConcurrency int      `json:"max_concurrency,omitempty"`
	TaskID         string   `json:"task_id,omitempty"`
	Status         string   `json:"status,omitempty"`
	Detail         string   `json:"detail,omitempty"`
	Seq            int      `json:"seq,omitempty"`
	Delta          string   `json:"delta,omitempty"`
	Kind           string   `json:"kind,omitempty"`
	URL            string   `json:"url,omitempty"`
	EngineUsed     string   `json:"engine_used,omitempty"`
	DurationMs     int64    `json:"duration_ms,omitempty"`
	Code           string   `json:"code,omitempty"`
	Message        string   `json:"message,omitempty"`
}

type aiClientConn struct {
	userID string
	send   chan []byte
	closed chan struct{}
	once   sync.Once
}

func (c *aiClientConn) enqueue(payload []byte) {
	select {
	case <-c.closed:
	case c.send <- payload:
	default:
		// Slow client: drop frame rather than blocking the hub.
	}
}

func (c *aiClientConn) close() {
	c.once.Do(func() { close(c.closed) })
}

type aiWorkerConn struct {
	id             string
	engines        []string
	maxConcurrency int
	inFlight       int
	send           chan []byte
	closed         chan struct{}
	once           sync.Once
}

func (w *aiWorkerConn) supportsEngine(engine string) bool {
	if engine == "" || engine == aiEngineAuto {
		return true
	}
	if len(w.engines) == 0 {
		return true
	}
	return slices.Contains(w.engines, engine)
}

func (w *aiWorkerConn) enqueue(payload []byte) bool {
	select {
	case <-w.closed:
		return false
	case w.send <- payload:
		return true
	default:
		return false
	}
}

func (w *aiWorkerConn) close() {
	w.once.Do(func() { close(w.closed) })
}

type aiTaskState struct {
	taskID          string
	sessionID       string
	userID          string
	userMessageID   string
	clientMsgID     string
	mode            string
	requestedEngine string
	systemPrompt    string
	history         []aiHistoryItem
	current         aiHistoryItem

	workerID    string
	engineUsed  string
	createdAt   time.Time
	startedAt   time.Time
	firstDelta  time.Time
	content     strings.Builder
	attachments []aiAttachment
	cancelled   bool
}

type aiHub struct {
	mu      sync.Mutex
	clients map[string]map[*aiClientConn]struct{}
	workers map[*aiWorkerConn]struct{}
	tasks   map[string]*aiTaskState
	queue   []*aiTaskState
}

func newAIHub() *aiHub {
	return &aiHub{
		clients: make(map[string]map[*aiClientConn]struct{}),
		workers: make(map[*aiWorkerConn]struct{}),
		tasks:   make(map[string]*aiTaskState),
	}
}

func (h *aiHub) statusSnapshot() (online bool, workers int, engines []string, queueLen int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.statusSnapshotLocked()
}

func (h *aiHub) statusSnapshotLocked() (online bool, workers int, engines []string, queueLen int) {
	engineSet := make(map[string]struct{})
	for w := range h.workers {
		workers++
		for _, e := range w.engines {
			engineSet[e] = struct{}{}
		}
	}
	for e := range engineSet {
		engines = append(engines, e)
	}
	slices.Sort(engines)
	return workers > 0, workers, engines, len(h.queue)
}

func (h *aiHub) addClient(c *aiClientConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients[c.userID] == nil {
		h.clients[c.userID] = make(map[*aiClientConn]struct{})
	}
	h.clients[c.userID][c] = struct{}{}
	online, workers, engines, _ := h.statusSnapshotLocked()
	h.sendToClientConn(c, aiClientOutbound{
		Type:    "worker.availability",
		Online:  &online,
		Workers: workers,
		Engines: engines,
	})
}

func (h *aiHub) removeClient(c *aiClientConn) {
	c.close()
	h.mu.Lock()
	defer h.mu.Unlock()
	if set := h.clients[c.userID]; set != nil {
		delete(set, c)
		if len(set) == 0 {
			delete(h.clients, c.userID)
		}
	}
}

func (h *aiHub) addWorker(w *aiWorkerConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.workers[w] = struct{}{}
	h.broadcastAvailabilityLocked()
	h.scheduleLocked()
}

func (h *aiHub) removeWorker(w *aiWorkerConn) []*aiTaskState {
	w.close()
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.workers, w)

	var orphaned []*aiTaskState
	for id, t := range h.tasks {
		if t.workerID == w.id && !t.cancelled {
			orphaned = append(orphaned, t)
			delete(h.tasks, id)
		}
	}
	h.broadcastAvailabilityLocked()
	h.scheduleLocked()
	return orphaned
}

func (h *aiHub) broadcastAvailabilityLocked() {
	online, workers, engines, _ := h.statusSnapshotLocked()
	payload, err := json.Marshal(aiClientOutbound{
		Type:    "worker.availability",
		Online:  &online,
		Workers: workers,
		Engines: engines,
	})
	if err != nil {
		return
	}
	for _, set := range h.clients {
		for c := range set {
			c.enqueue(payload)
		}
	}
}

func (h *aiHub) sendToClientConn(c *aiClientConn, msg aiClientOutbound) {
	payload, err := json.Marshal(msg)
	if err != nil {
		return
	}
	c.enqueue(payload)
}

func (h *aiHub) sendToUser(userID string, msg aiClientOutbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sendToUserLocked(userID, msg)
}

func (h *aiHub) sendToUserLocked(userID string, msg aiClientOutbound) {
	set := h.clients[userID]
	if len(set) == 0 {
		return
	}
	payload, err := json.Marshal(msg)
	if err != nil {
		return
	}
	for c := range set {
		c.enqueue(payload)
	}
}

func (h *aiHub) submitTask(task *aiTaskState) error {
	h.mu.Lock()
	defer h.mu.Unlock()

	if len(h.workers) == 0 {
		return errors.New("worker_offline")
	}
	h.tasks[task.taskID] = task
	h.queue = append(h.queue, task)
	h.scheduleLocked()
	return nil
}

func (h *aiHub) pickWorkerLocked(engine string) *aiWorkerConn {
	var best *aiWorkerConn
	for w := range h.workers {
		if w.inFlight >= w.maxConcurrency {
			continue
		}
		if !w.supportsEngine(engine) {
			continue
		}
		if best == nil || w.inFlight < best.inFlight {
			best = w
		}
	}
	return best
}

func (h *aiHub) scheduleLocked() {
	if len(h.queue) == 0 {
		return
	}
	remaining := make([]*aiTaskState, 0, len(h.queue))
	for _, task := range h.queue {
		if task.cancelled {
			continue
		}
		w := h.pickWorkerLocked(task.requestedEngine)
		if w == nil {
			remaining = append(remaining, task)
			continue
		}
		frame := aiWorkerOutbound{
			Type:         "task.dispatch",
			TaskID:       task.taskID,
			SessionID:    task.sessionID,
			Mode:         task.mode,
			Engine:       task.requestedEngine,
			SystemPrompt: task.systemPrompt,
			History:      task.history,
			Current:      &task.current,
		}
		payload, err := json.Marshal(frame)
		if err != nil || !w.enqueue(payload) {
			remaining = append(remaining, task)
			continue
		}
		w.inFlight++
		task.workerID = w.id
		task.startedAt = time.Now()
		h.sendToUserLocked(task.userID, aiClientOutbound{
			Type:        "task.status",
			ClientMsgID: task.clientMsgID,
			TaskID:      task.taskID,
			SessionID:   task.sessionID,
			Status:      "dispatched",
			Detail:      "已交给答疑老师，正在准备分析...",
		})
	}
	h.queue = remaining
	for idx, task := range h.queue {
		h.sendToUserLocked(task.userID, aiClientOutbound{
			Type:        "task.status",
			ClientMsgID: task.clientMsgID,
			TaskID:      task.taskID,
			SessionID:   task.sessionID,
			Status:      "queued",
			QueuePos:    idx + 1,
			Detail:      "正在排队等待答疑老师...",
		})
	}
}

func (h *aiHub) cancelTask(userID, taskID string) (*aiTaskState, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()

	task, ok := h.tasks[taskID]
	if !ok || task.userID != userID {
		return nil, false
	}
	task.cancelled = true

	// If still queued, remove from queue immediately.
	if task.workerID == "" {
		filtered := make([]*aiTaskState, 0, len(h.queue))
		for _, q := range h.queue {
			if q.taskID != taskID {
				filtered = append(filtered, q)
			}
		}
		h.queue = filtered
		delete(h.tasks, taskID)
		h.sendToUserLocked(userID, aiClientOutbound{
			Type:      "task.status",
			TaskID:    taskID,
			SessionID: task.sessionID,
			Status:    "cancelled",
			Detail:    "已取消本次提问",
		})
		return task, true
	}

	// If running on a worker, send cancel signal and free slot.
	for w := range h.workers {
		if w.id == task.workerID {
			if payload, err := json.Marshal(aiWorkerOutbound{Type: "task.cancel", TaskID: taskID}); err == nil {
				w.enqueue(payload)
			}
			if w.inFlight > 0 {
				w.inFlight--
			}
			break
		}
	}
	delete(h.tasks, taskID)
	h.sendToUserLocked(userID, aiClientOutbound{
		Type:      "task.status",
		TaskID:    taskID,
		SessionID: task.sessionID,
		Status:    "cancelled",
		Detail:    "已停止生成",
	})
	h.scheduleLocked()
	return task, true
}

func (h *aiHub) handleWorkerStatus(w *aiWorkerConn, msg aiWorkerInbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task, ok := h.tasks[msg.TaskID]
	if !ok || task.cancelled || task.workerID != w.id {
		return
	}
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type:      "task.status",
		TaskID:    task.taskID,
		SessionID: task.sessionID,
		Status:    msg.Status,
		Detail:    msg.Detail,
	})
}

func (h *aiHub) handleWorkerDelta(w *aiWorkerConn, msg aiWorkerInbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task, ok := h.tasks[msg.TaskID]
	if !ok || task.cancelled || task.workerID != w.id {
		return
	}
	if task.firstDelta.IsZero() && msg.Delta != "" {
		task.firstDelta = time.Now()
	}
	if msg.EngineUsed != "" {
		task.engineUsed = msg.EngineUsed
	}
	task.content.WriteString(msg.Delta)
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type:      "task.delta",
		TaskID:    task.taskID,
		SessionID: task.sessionID,
		Seq:       msg.Seq,
		Delta:     msg.Delta,
	})
}

func (h *aiHub) handleWorkerAttachment(w *aiWorkerConn, msg aiWorkerInbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task, ok := h.tasks[msg.TaskID]
	if !ok || task.cancelled || task.workerID != w.id {
		return
	}
	att := aiAttachment{Kind: msg.Kind, URL: msg.URL}
	if att.Kind == "" {
		att.Kind = "image"
	}
	task.attachments = append(task.attachments, att)
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type:      "task.attachment",
		TaskID:    task.taskID,
		SessionID: task.sessionID,
		Kind:      att.Kind,
		URL:       att.URL,
	})
}

func (h *aiHub) finishWorkerTask(w *aiWorkerConn, taskID, engineUsed string) (*aiTaskState, int64, int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task, ok := h.tasks[taskID]
	if !ok || task.workerID != w.id {
		return nil, 0, 0
	}
	delete(h.tasks, taskID)
	if w.inFlight > 0 {
		w.inFlight--
	}
	if engineUsed != "" {
		task.engineUsed = engineUsed
	}
	var ttftMs int64
	if !task.firstDelta.IsZero() && !task.startedAt.IsZero() {
		ttftMs = task.firstDelta.Sub(task.startedAt).Milliseconds()
	}
	var durationMs int64
	if !task.startedAt.IsZero() {
		durationMs = time.Since(task.startedAt).Milliseconds()
	}
	h.scheduleLocked()
	return task, ttftMs, durationMs
}

func writeLoopWS(ctx context.Context, conn *websocket.Conn, send <-chan []byte, closed <-chan struct{}) {
	pingTicker := time.NewTicker(25 * time.Second)
	defer pingTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-closed:
			return
		case payload := <-send:
			wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Write(wctx, websocket.MessageText, payload)
			cancel()
			if err != nil {
				slog.Debug("ws write failed", "error", err)
				return
			}
		case <-pingTicker.C:
			pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

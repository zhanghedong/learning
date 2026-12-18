package api

import (
	"context"
	"encoding/json"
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

	aiEngineAuto = "auto"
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

const aiSVGGuidance = "当题目涉及几何图形、辅助线、函数图像、物理受力分析、运动过程、电路或光路，画图能显著帮助理解时，请用 ```svg 代码块绘制清晰准确的矢量示意图：必须设置明确的 viewBox（如 viewBox=\"0 0 360 240\"），文字标注清晰不重叠，主线条可用 currentColor，关键辅助线/受力箭头可用高对比色（如 #2B6149、#D9534F、#2563EB）。若涉及物理运动（如滑块下滑、单摆、圆周运动、波的传播、电流流动）或数学动点变化，可使用 SVG 原生 <animate> / <animateTransform> / <animateMotion> 或 <style> @keyframes 做平滑循环动画演示（禁止使用 <script>）。"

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
	Text        string   `json:"text,omitempty"`
	Images      []string `json:"images,omitempty"`
	TaskID      string   `json:"task_id,omitempty"`
}

// Outbound frame to App client.
type aiClientOutbound struct {
	Type         string          `json:"type"`
	ClientMsgID  string          `json:"client_msg_id,omitempty"`
	TaskID       string          `json:"task_id,omitempty"`
	SessionID    string          `json:"session_id,omitempty"`
	MessageID    string          `json:"message_id,omitempty"`
	Status       string          `json:"status,omitempty"`
	Detail       string          `json:"detail,omitempty"`
	QueuePos     int             `json:"queue_pos,omitempty"`
	Seq          int             `json:"seq,omitempty"`
	Delta        string          `json:"delta,omitempty"`
	Content      string          `json:"content,omitempty"`
	Kind         string          `json:"kind,omitempty"`
	URL          string          `json:"url,omitempty"`
	TTFTMs       int64           `json:"ttft_ms,omitempty"`
	DurationMs   int64           `json:"duration_ms,omitempty"`
	Code         string          `json:"code,omitempty"`
	Message      string          `json:"message,omitempty"`
	Online       *bool           `json:"online,omitempty"`
	Workers      int             `json:"workers,omitempty"`
	Availability *aiAvailability `json:"availability,omitempty"`
	Attachments  []aiAttachment  `json:"attachments,omitempty"`
}

// Outbound frame from Go Server to Mac mini Bridge.
type aiWorkerOutbound struct {
	Type            string          `json:"type"`
	TaskID          string          `json:"task_id"`
	SessionID       string          `json:"session_id,omitempty"`
	Mode            string          `json:"mode,omitempty"`
	Engine          string          `json:"engine,omitempty"`
	SystemPrompt    string          `json:"system_prompt,omitempty"`
	History         []aiHistoryItem `json:"history,omitempty"`
	Current         *aiHistoryItem  `json:"current,omitempty"`
	PreferResponses bool            `json:"prefer_responses,omitempty"`
	Model           string          `json:"model,omitempty"`
	SummaryRetry    bool            `json:"summary_retry,omitempty"`
}

type aiTokenUsage struct {
	InputTokens  int64 `json:"input_tokens,omitempty"`
	OutputTokens int64 `json:"output_tokens,omitempty"`
	TotalTokens  int64 `json:"total_tokens,omitempty"`
}

func (u aiTokenUsage) normalized() aiTokenUsage {
	if u.InputTokens < 0 {
		u.InputTokens = 0
	}
	if u.OutputTokens < 0 {
		u.OutputTokens = 0
	}
	if u.TotalTokens < 0 {
		u.TotalTokens = 0
	}
	if u.TotalTokens == 0 && (u.InputTokens > 0 || u.OutputTokens > 0) {
		u.TotalTokens = u.InputTokens + u.OutputTokens
	}
	return u
}

func (u aiTokenUsage) hasAny() bool {
	return u.InputTokens > 0 || u.OutputTokens > 0 || u.TotalTokens > 0
}

// Inbound frame from Mac mini Bridge to Go Server.
type aiWorkerInbound struct {
	Type           string          `json:"type"`
	WorkerID       string          `json:"worker_id,omitempty"`
	Engines        []string        `json:"engines,omitempty"`
	MaxConcurrency int             `json:"max_concurrency,omitempty"`
	Models         []aiModelOption `json:"models,omitempty"`
	TaskID         string          `json:"task_id,omitempty"`
	Status         string          `json:"status,omitempty"`
	Detail         string          `json:"detail,omitempty"`
	Seq            int             `json:"seq,omitempty"`
	Delta          string          `json:"delta,omitempty"`
	Kind           string          `json:"kind,omitempty"`
	URL            string          `json:"url,omitempty"`
	EngineUsed     string          `json:"engine_used,omitempty"`
	DurationMs     int64           `json:"duration_ms,omitempty"`
	Usage          *aiTokenUsage   `json:"usage,omitempty"`
	Code           string          `json:"code,omitempty"`
	Message        string          `json:"message,omitempty"`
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
	models         []aiModelOption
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
	preferResponses bool
	activeRoute     aiModelRoute
	fallbackRoute   aiModelRoute
	dispatchID      string
	internalResult  chan string
	summaryRetry    bool
	background      bool

	worker       *aiWorkerConn
	workerID     string
	cancelDirect context.CancelFunc
	engineUsed   string
	createdAt    time.Time
	startedAt    time.Time
	firstDelta   time.Time
	content      strings.Builder
	attachments  []aiAttachment
	usage        aiTokenUsage
	cancelled    bool
}

type aiHub struct {
	mu               sync.Mutex
	clients          map[string]map[*aiClientConn]struct{}
	workers          map[*aiWorkerConn]struct{}
	tasks            map[string]*aiTaskState
	queue            []*aiTaskState
	direct           aiDirectAvailability
	openRouterImages bool
	plans            aiModelPlans
	directWorker     aiWorkerConn
}

func newAIHub() *aiHub {
	return &aiHub{
		clients:      make(map[string]map[*aiClientConn]struct{}),
		workers:      make(map[*aiWorkerConn]struct{}),
		tasks:        make(map[string]*aiTaskState),
		directWorker: aiWorkerConn{id: "review-api"},
	}
}

type aiAvailability struct {
	Tutor       bool `json:"tutor"`
	TutorImages bool `json:"tutorImages"`
	Chat        bool `json:"chat"`
	ChatImages  bool `json:"chatImages"`
}

type aiStatusSnapshot struct {
	Online       bool           `json:"online"`
	Workers      int            `json:"workers"`
	QueueLen     int            `json:"queueLen"`
	Availability aiAvailability `json:"availability"`
}

func (h *aiHub) availabilityLocked() aiStatusSnapshot {
	tutor, tutorImages := false, false
	for _, mode := range []string{aiModeSocratic, aiModeExplain} {
		tutor = tutor || h.planAvailableLocked(h.plans[mode], false)
		tutorImages = tutorImages || h.planAvailableLocked(h.plans[mode], true)
	}
	chat := h.planAvailableLocked(h.plans[aiModeChat], false)
	return aiStatusSnapshot{
		Online: tutor || chat, Workers: len(h.workers), QueueLen: len(h.queue),
		Availability: aiAvailability{Tutor: tutor, TutorImages: tutorImages,
			Chat: chat, ChatImages: h.planAvailableLocked(h.plans[aiModeChat], true)},
	}
}

func (h *aiHub) statusSnapshot() aiStatusSnapshot {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.availabilityLocked()
}

func (h *aiHub) setModelPlans(plans aiModelPlans) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.plans = plans
	h.broadcastAvailabilityLocked()
}

func (h *aiHub) modelPlans() aiModelPlans {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.plans // Published plans are immutable.
}

func (h *aiHub) workerModelOptions() []aiModelOption {
	h.mu.Lock()
	defer h.mu.Unlock()
	models := map[string]bool{}
	for worker := range h.workers {
		for _, model := range worker.models {
			models[model.ID] = models[model.ID] || model.Images
		}
	}
	options := []aiModelOption{{Images: true}} // Legacy automatic runner.
	for model, images := range models {
		options = append(options, aiModelOption{model, images})
	}
	slices.SortFunc(options[1:], func(a, b aiModelOption) int { return strings.Compare(a.ID, b.ID) })
	return options
}

func (w *aiWorkerConn) supportsModel(route aiModelRoute, images bool) bool {
	return route.Model == "" || slices.ContainsFunc(w.models, func(model aiModelOption) bool {
		return model.ID == route.Model && (!images || model.Images)
	})
}

func (h *aiHub) routeAvailableLocked(route aiModelRoute, images bool) bool {
	if images && !route.Images {
		return false
	}
	switch route.Platform {
	case aiPlatformOpenRouter:
		return h.direct.Chat && (!images || h.openRouterImages)
	case aiPlatformKuaipao:
		return h.direct.Tutor && (!images || h.direct.TutorImages)
	case aiRouteMacMini:
		for worker := range h.workers {
			if worker.supportsModel(route, images) {
				return true
			}
		}
	}
	return false
}

func (h *aiHub) planAvailableLocked(plan aiModelPlan, images bool) bool {
	return h.routeAvailableLocked(plan.Primary, images) || h.routeAvailableLocked(plan.Fallback, images)
}

func (h *aiHub) availabilityFrameLocked() aiClientOutbound {
	status := h.availabilityLocked()
	return aiClientOutbound{
		Type: "worker.availability", Online: &status.Online, Workers: status.Workers, Availability: &status.Availability,
	}
}

func (h *aiHub) addClient(c *aiClientConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients[c.userID] == nil {
		h.clients[c.userID] = make(map[*aiClientConn]struct{})
	}
	h.clients[c.userID][c] = struct{}{}
	h.sendToClientConn(c, h.availabilityFrameLocked())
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

func (h *aiHub) broadcastAvailabilityLocked() {
	payload, err := json.Marshal(h.availabilityFrameLocked())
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

func (h *aiHub) pickWorkerLocked(task *aiTaskState) *aiWorkerConn {
	var best *aiWorkerConn
	for w := range h.workers {
		if w.inFlight >= w.maxConcurrency || !w.supportsEngine(task.requestedEngine) ||
			!w.supportsModel(task.activeRoute, len(task.current.Images) > 0) {
			continue
		}
		if task.background && task.activeRoute.Model == "" && !slices.Contains(w.engines, task.requestedEngine) {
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
		w := h.pickWorkerLocked(task)
		if w == nil {
			remaining = append(remaining, task)
			continue
		}
		frame := aiWorkerOutbound{
			Type:            "task.dispatch",
			TaskID:          task.dispatchID,
			SessionID:       task.sessionID,
			Mode:            task.mode,
			Engine:          task.requestedEngine,
			SystemPrompt:    task.systemPrompt,
			History:         task.history,
			Current:         &task.current,
			PreferResponses: task.preferResponses,
			Model:           task.activeRoute.Model,
			SummaryRetry:    task.summaryRetry,
		}
		payload, err := json.Marshal(frame)
		if err != nil || !w.enqueue(payload) {
			remaining = append(remaining, task)
			continue
		}
		w.inFlight++
		task.worker = w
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
	if task.worker == nil {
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

	if task.cancelDirect != nil {
		task.cancelDirect()
	} else {
		w := task.worker
		if payload, err := json.Marshal(aiWorkerOutbound{Type: "task.cancel", TaskID: task.dispatchID}); err == nil {
			w.enqueue(payload)
		}
		if w.inFlight > 0 {
			w.inFlight--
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
	task := h.workerTaskLocked(w, msg.TaskID)
	if task == nil || task.cancelled {
		return
	}
	if msg.EngineUsed != "" {
		task.engineUsed = msg.EngineUsed
	}
	var detail string
	switch msg.Status {
	case "thinking":
		detail = "正在分析题目…"
		if len(task.current.Images) != 0 {
			detail = "正在看图分析题目…"
		}
	case "streaming":
		detail = "正在整理解答…"
	case "tool":
		detail = "正在核对解题步骤…"
	default:
		return
	}
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type:      "task.status",
		TaskID:    task.taskID,
		SessionID: task.sessionID,
		Status:    msg.Status,
		Detail:    detail,
	})
}

func (h *aiHub) handleWorkerDelta(w *aiWorkerConn, msg aiWorkerInbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	task := h.workerTaskLocked(w, msg.TaskID)
	if task == nil || task.cancelled || msg.Delta == "" {
		return
	}
	if task.firstDelta.IsZero() {
		task.firstDelta = time.Now()
	}
	if msg.EngineUsed != "" {
		task.engineUsed = msg.EngineUsed
	}
	if limit := task.replyBufferLimit(); limit > 0 {
		// Wait for the length and format checks before sending any text.
		if remaining := limit - task.content.Len(); remaining > 0 {
			task.content.WriteString(msg.Delta[:min(remaining, len(msg.Delta))])
		}
		return
	}
	if !task.background || task.content.Len() <= aiChatSummaryMaxBytes {
		task.content.WriteString(msg.Delta)
	}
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
	task := h.workerTaskLocked(w, msg.TaskID)
	if task == nil || task.cancelled {
		return
	}
	if task.replyBufferLimit() > 0 {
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

func (h *aiHub) workerTaskLocked(w *aiWorkerConn, dispatchID string) *aiTaskState {
	task := h.tasks[strings.TrimSuffix(dispatchID, "_retry")]
	if task == nil || task.worker != w || task.dispatchID != dispatchID {
		return nil
	}
	return task
}

func (h *aiHub) finishTaskLocked(task *aiTaskState) (ttftMs, durationMs int64) {
	delete(h.tasks, task.taskID)
	task.cancelDirect = nil
	if !task.firstDelta.IsZero() && !task.startedAt.IsZero() {
		ttftMs = task.firstDelta.Sub(task.startedAt).Milliseconds()
	}
	if !task.startedAt.IsZero() {
		durationMs = time.Since(task.startedAt).Milliseconds()
	}
	return ttftMs, durationMs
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

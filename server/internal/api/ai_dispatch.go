package api

import (
	"context"
	"log/slog"
	"time"
)

func (s *Server) dispatchAI(task *aiTaskState, overrideRoute *aiModelRoute) string {
	h := s.aiHub
	h.mu.Lock()
	defer h.mu.Unlock()

	plan := h.plans[task.mode]
	if overrideRoute != nil {
		plan = aiModelPlan{Primary: *overrideRoute}
	}
	task.dispatchID = task.taskID
	task.activeRoute = plan.Primary
	task.fallbackRoute = plan.Fallback
	code := s.startAIAttemptLocked(task, plan.Primary)
	if code != "" && task.fallbackRoute.Platform != "" {
		code = s.startAIFallbackLocked(task, code)
	}
	return code
}

// The hub lock covers registering a task, handing it off, and transitioning between attempts.
func (s *Server) startAIAttemptLocked(task *aiTaskState, route aiModelRoute) string {
	h := s.aiHub
	images := len(task.current.Images) > 0
	if images && !route.Images {
		return "AI_IMAGE_ROUTE_UNAVAILABLE"
	}
	if !h.routeAvailableLocked(route, images) {
		if route.Platform == aiRouteMacMini {
			return "WORKER_OFFLINE"
		}
		return "DIRECT_CONFIG_ERROR"
	}
	if route.Platform == aiRouteMacMini {
		task.activeRoute = route
		if task.background && (len(h.queue) > 0 || h.pickWorkerLocked(task) == nil) {
			return "WORKER_BUSY"
		}
		h.tasks[task.taskID] = task
		h.queue = append(h.queue, task)
		h.scheduleLocked()
		return ""
	}

	if task.background && len(s.aiDirectSlots) >= cap(s.aiDirectSlots)-1 {
		return "DIRECT_BUSY"
	}
	select {
	case s.aiDirectSlots <- struct{}{}:
	default:
		return "DIRECT_BUSY"
	}

	provider := s.aiDirectProvider(route)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	task.activeRoute = route
	task.worker = &h.directWorker
	task.workerID = h.directWorker.id
	task.engineUsed = provider.engine
	task.cancelDirect = cancel
	task.startedAt = time.Now()
	h.tasks[task.taskID] = task
	h.sendToUserLocked(task.userID, aiClientOutbound{
		Type: "task.status", ClientMsgID: task.clientMsgID, TaskID: task.taskID,
		SessionID: task.sessionID, Status: "dispatched",
	})
	go func(dispatchID string) {
		defer cancel()
		failure, usage := s.streamDirectAI(ctx, task, provider)
		<-s.aiDirectSlots
		if failure.code != "DIRECT_CANCELLED" {
			s.finishAIAttempt(&h.directWorker, dispatchID, "", failure.code, 0, usage)
		}
	}(task.dispatchID)
	return ""
}

func (s *Server) startAIFallbackLocked(task *aiTaskState, code string) string {
	route := task.fallbackRoute
	task.fallbackRoute = aiModelRoute{}
	if task.worker != nil && task.worker != &s.aiHub.directWorker {
		// An old or duplicate frame must never complete the new attempt.
		task.dispatchID = task.taskID + "_retry"
	}
	oldWorker, oldWorkerID, oldEngine, oldStarted := task.worker, task.workerID, task.engineUsed, task.startedAt
	oldRoute := task.activeRoute
	task.worker, task.workerID, task.engineUsed, task.startedAt = nil, "", "", time.Time{}
	task.usage = aiTokenUsage{}
	task.preferResponses = task.mode == aiModeChat && oldRoute.Platform != aiRouteMacMini
	if fallbackCode := s.startAIAttemptLocked(task, route); fallbackCode != "" {
		task.worker, task.workerID, task.engineUsed, task.startedAt = oldWorker, oldWorkerID, oldEngine, oldStarted
		slog.Warn("ai fallback unavailable", "task_id", task.taskID, "platform", route.Platform, "model", route.Model, "code", fallbackCode)
		return code
	}
	slog.Info("ai task used fallback", "task_id", task.taskID, "mode", task.mode,
		"platform", oldRoute.Platform, "model", oldRoute.Model, "code", code,
		"fallback_platform", route.Platform, "fallback_model", route.Model)
	return ""
}

type aiAttemptResult struct {
	task           *aiTaskState
	code           string
	ttft, duration int64
}

func (s *Server) finishAIAttempt(w *aiWorkerConn, dispatchID, engine, code string, duration int64, usage *aiTokenUsage) {
	h := s.aiHub
	h.mu.Lock()
	task := h.workerTaskLocked(w, dispatchID)
	result := s.finishAIAttemptLocked(task, engine, code, duration, usage)
	h.scheduleLocked()
	h.mu.Unlock()
	s.reportAIResult(result)
}

func (s *Server) finishAIAttemptLocked(task *aiTaskState, engine, code string, duration int64, usage *aiTokenUsage) aiAttemptResult {
	if task == nil {
		return aiAttemptResult{}
	}
	h := s.aiHub
	if w := task.worker; w != nil && w.inFlight > 0 {
		w.inFlight--
	}
	if engine != "" {
		task.engineUsed = engine
	}
	if usage != nil && usage.hasAny() {
		task.usage = usage.normalized()
	}
	ttft, measured := h.finishTaskLocked(task)
	if duration <= 0 {
		duration = measured
	}
	if code != "" {
		slog.Warn("ai attempt failed", "task_id", task.taskID, "mode", task.mode,
			"platform", task.activeRoute.Platform, "model", task.activeRoute.Model, "code", code, "duration_ms", duration)
		if task.fallbackRoute.Platform != "" && task.firstDelta.IsZero() && len(task.attachments) == 0 &&
			s.startAIFallbackLocked(task, code) == "" {
			return aiAttemptResult{}
		}
	}
	if code == "" && task.replyBufferLimit() > 0 {
		reply := task.guardedReply(task.content.String())
		task.content.Reset()
		task.content.WriteString(reply)
		h.sendToUserLocked(task.userID, aiClientOutbound{
			Type: "task.delta", TaskID: task.taskID, SessionID: task.sessionID, Seq: 1, Delta: reply,
		})
	}
	return aiAttemptResult{task, code, ttft, duration}
}

func (s *Server) reportAIResult(result aiAttemptResult) {
	task := result.task
	if task == nil {
		return
	}
	if task.internalResult != nil {
		code := result.code
		if code == "" && task.firstDelta.IsZero() {
			code = "DIRECT_EMPTY"
		}
		task.internalResult <- code
		return
	}
	if result.code != "" {
		s.persistTaskFailureWithDuration(context.Background(), task, result.code, result.duration)
	} else {
		s.persistTaskSuccess(context.Background(), task, result.ttft, result.duration)
	}
}

func (s *Server) disconnectAIWorker(worker *aiWorkerConn) {
	worker.close()
	h := s.aiHub
	h.mu.Lock()
	delete(h.workers, worker)
	var affected []*aiTaskState
	for _, task := range h.tasks {
		if task.worker == worker {
			affected = append(affected, task)
		}
	}
	remaining := h.queue[:0]
	for _, task := range h.queue {
		if h.routeAvailableLocked(task.activeRoute, len(task.current.Images) > 0) {
			remaining = append(remaining, task)
		} else {
			affected = append(affected, task)
		}
	}
	clear(h.queue[len(remaining):])
	h.queue = remaining
	results := make([]aiAttemptResult, 0, len(affected))
	for _, task := range affected {
		results = append(results, s.finishAIAttemptLocked(task, "", "WORKER_DISCONNECTED", 0, nil))
	}
	h.broadcastAvailabilityLocked()
	h.scheduleLocked()
	h.mu.Unlock()
	for _, result := range results {
		s.reportAIResult(result)
	}
}

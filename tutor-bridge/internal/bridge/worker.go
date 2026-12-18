package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type WorkerConfig struct {
	ServerWSURL    string
	Secret         string
	WorkerID       string
	MaxConcurrency int
	WorkRoot       string
	TemplateDir    string
	Runners        []EngineRunner
	MagpieModels   []ModelOption
	OSS            *OSSUploader
}

type Worker struct {
	cfg     WorkerConfig
	engines []string
	models  []ModelOption
	slots   chan EngineRunner
	byName  map[string]EngineRunner
	chat    EngineRunner

	mu       sync.Mutex
	cancels  map[string]context.CancelFunc
	roundRob atomic.Uint64
}

func NewWorker(cfg WorkerConfig) (*Worker, error) {
	if cfg.ServerWSURL == "" {
		return nil, errors.New("TUTOR_SERVER_WS_URL is required")
	}
	if cfg.Secret == "" {
		return nil, errors.New("AI_WORKER_SECRET is required")
	}
	if len(cfg.Runners) == 0 {
		return nil, errors.New("at least one engine runner is required")
	}
	if cfg.WorkerID == "" {
		host, _ := os.Hostname()
		if host == "" {
			host = "mac-mini"
		}
		cfg.WorkerID = host
	}
	if cfg.MaxConcurrency <= 0 {
		cfg.MaxConcurrency = min(len(cfg.Runners), 2)
		if cfg.MaxConcurrency <= 0 {
			cfg.MaxConcurrency = 2
		}
	}
	if cfg.WorkRoot == "" {
		cfg.WorkRoot = filepath.Join(os.TempDir(), "tutor-bridge-work")
	}
	if err := os.MkdirAll(cfg.WorkRoot, 0700); err != nil {
		return nil, err
	}

	byName := make(map[string]EngineRunner, len(cfg.Runners))
	engines := make([]string, 0, len(cfg.Runners))
	for _, r := range cfg.Runners {
		if _, exists := byName[r.Name()]; !exists {
			byName[r.Name()] = r
			engines = append(engines, r.Name())
		}
	}
	var chat EngineRunner
	var models []ModelOption
	if magpie, ok := byName["magpie"].(*ResponsesHTTPRunner); ok {
		chat = newMagpieChatRunner(magpie.cfg.Timeout)
		var err error
		models, err = magpieModelOptions(magpie.cfg.Model, cfg.MagpieModels)
		if err != nil {
			return nil, err
		}
	}

	return &Worker{
		cfg:     cfg,
		engines: engines,
		models:  models,
		slots:   make(chan EngineRunner, cfg.MaxConcurrency),
		byName:  byName,
		chat:    chat,
		cancels: make(map[string]context.CancelFunc),
	}, nil
}

// RunForever connects to Go Server and automatically reconnects with exponential backoff.
func (w *Worker) RunForever(ctx context.Context) error {
	backoff := time.Second
	for {
		err := w.RunOnce(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		slog.Warn("bridge disconnected from server, will retry", "error", err, "retry_in", backoff.String())
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 30*time.Second)
	}
}

// RunOnce establishes a single WebSocket session until disconnected or ctx cancelled.
func (w *Worker) RunOnce(ctx context.Context) error {
	headers := http.Header{}
	headers.Set("X-AI-Worker-Secret", w.cfg.Secret)

	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	conn, _, err := websocket.Dial(dialCtx, w.cfg.ServerWSURL, &websocket.DialOptions{
		HTTPHeader: headers,
	})
	cancel()
	if err != nil {
		return fmt.Errorf("dial server: %w", err)
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2 * 1024 * 1024)

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	defer sessionCancel()

	sendCh := make(chan []byte, 256)
	sendFrame := func(frame WorkerFrame) {
		data, err := json.Marshal(frame)
		if err != nil {
			return
		}
		select {
		case <-sessionCtx.Done():
		case sendCh <- data:
		}
	}

	// Start writer + keepalive ping goroutine.
	writeDone := make(chan struct{})
	go func() {
		defer close(writeDone)
		pingTicker := time.NewTicker(25 * time.Second)
		defer pingTicker.Stop()
		for {
			select {
			case <-sessionCtx.Done():
				return
			case data := <-sendCh:
				wctx, wcancel := context.WithTimeout(sessionCtx, 10*time.Second)
				err := conn.Write(wctx, websocket.MessageText, data)
				wcancel()
				if err != nil {
					sessionCancel()
					return
				}
			case <-pingTicker.C:
				pctx, pcancel := context.WithTimeout(sessionCtx, 10*time.Second)
				err := conn.Ping(pctx)
				pcancel()
				if err != nil {
					sessionCancel()
					return
				}
			}
		}
	}()

	// Send worker.hello immediately.
	sendFrame(WorkerFrame{
		Type:           "worker.hello",
		WorkerID:       w.cfg.WorkerID,
		Engines:        w.engines,
		Models:         w.models,
		MaxConcurrency: w.cfg.MaxConcurrency,
	})
	slog.Info("bridge connected to server", "worker_id", w.cfg.WorkerID, "engines", w.engines, "max_concurrency", w.cfg.MaxConcurrency)

	var wg sync.WaitGroup
	defer func() {
		sessionCancel()
		wg.Wait()
		<-writeDone
	}()

	for {
		_, data, err := conn.Read(sessionCtx)
		if err != nil {
			return err
		}
		var frame ServerFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			continue
		}
		switch frame.Type {
		case "task.dispatch":
			taskCtx, cancel := context.WithCancel(sessionCtx)
			w.registerCancel(frame.TaskID, cancel)
			wg.Add(1)
			go func(task ServerFrame) {
				defer wg.Done()
				defer cancel()
				defer w.clearCancel(task.TaskID)
				w.executeTask(taskCtx, task, sendFrame)
			}(frame)
		case "task.cancel":
			w.cancelTask(frame.TaskID)
		}
	}
}

func (w *Worker) pickRunner(requested string) EngineRunner {
	if requested != "" && requested != "auto" {
		if r, ok := w.byName[requested]; ok {
			return r
		}
	}
	idx := int(w.roundRob.Add(1)-1) % len(w.cfg.Runners)
	return w.cfg.Runners[idx]
}

func (w *Worker) registerCancel(taskID string, cancel context.CancelFunc) {
	w.mu.Lock()
	w.cancels[taskID] = cancel
	w.mu.Unlock()
}

func (w *Worker) clearCancel(taskID string) {
	w.mu.Lock()
	delete(w.cancels, taskID)
	w.mu.Unlock()
}

func (w *Worker) cancelTask(taskID string) {
	w.mu.Lock()
	cancel := w.cancels[taskID]
	w.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (w *Worker) executeTask(taskCtx context.Context, task ServerFrame, sendFrame func(WorkerFrame)) {
	runner := w.runnerForTask(task)
	if runner == nil {
		sendFrame(WorkerFrame{Type: "task.error", TaskID: task.TaskID, Code: "WORKER_MODEL_UNAVAILABLE"})
		return
	}

	// Acquire local concurrency slot.
	select {
	case <-taskCtx.Done():
		return
	case w.slots <- runner:
		defer func() { <-w.slots }()
	}

	start := time.Now()
	taskDir := filepath.Join(w.cfg.WorkRoot, "task-"+sanitizeID(task.TaskID))
	if err := os.MkdirAll(taskDir, 0700); err != nil {
		sendFrame(WorkerFrame{
			Type:       "task.error",
			TaskID:     task.TaskID,
			EngineUsed: runner.Name(),
			Code:       "WORKDIR_ERROR",
			Message:    "创建隔离目录失败",
		})
		return
	}
	defer os.RemoveAll(taskDir)

	if err := copyTemplateDir(w.cfg.TemplateDir, taskDir); err != nil {
		slog.Warn("copy template dir failed", "task_id", task.TaskID, "error", err)
	}

	var seq atomic.Int64
	onStatus := func(status, detail string) {
		sendFrame(WorkerFrame{
			Type:       "task.status",
			TaskID:     task.TaskID,
			Status:     status,
			Detail:     detail,
			EngineUsed: runner.Name(),
		})
	}
	onDelta := func(delta string) {
		if delta == "" {
			return
		}
		sendFrame(WorkerFrame{
			Type:       "task.delta",
			TaskID:     task.TaskID,
			Seq:        int(seq.Add(1)),
			Delta:      delta,
			EngineUsed: runner.Name(),
		})
	}

	runCtx, usageRec := withUsageRecorder(taskCtx)
	err := runner.Run(runCtx, task, taskDir, onStatus, onDelta)
	durationMs := time.Since(start).Milliseconds()

	if err != nil {
		if errors.Is(err, context.Canceled) || taskCtx.Err() == context.Canceled {
			return
		}
		code := "ENGINE_ERROR"
		var openRouterErr *openRouterChatError
		switch {
		case errors.Is(err, context.DeadlineExceeded):
			code = "ENGINE_TIMEOUT"
		case errors.As(err, &openRouterErr):
			code = openRouterErr.code
		}
		slog.Warn("task execution failed", "task_id", task.TaskID, "engine", runner.Name(), "code", code, "duration_ms", durationMs, "error", err)
		sendFrame(WorkerFrame{
			Type:       "task.error",
			TaskID:     task.TaskID,
			EngineUsed: runner.Name(),
			DurationMs: durationMs,
			Code:       code,
			Message:    "答疑引擎执行失败，请稍后重试",
		})
		return
	}

	if w.cfg.OSS != nil {
		if attURLs, upErr := w.cfg.OSS.UploadGeneratedImages(taskCtx, task.TaskID, filepath.Join(taskDir, "out")); upErr != nil {
			slog.Warn("upload generated plots failed", "task_id", task.TaskID, "error", upErr)
		} else {
			for _, u := range attURLs {
				sendFrame(WorkerFrame{
					Type:       "task.attachment",
					TaskID:     task.TaskID,
					Kind:       "image",
					URL:        u,
					EngineUsed: runner.Name(),
				})
			}
		}
	}

	sendFrame(WorkerFrame{
		Type:       "task.done",
		TaskID:     task.TaskID,
		EngineUsed: runner.Name(),
		DurationMs: durationMs,
		Usage:      usageRec.snapshot(),
	})
}

var magpieModelID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$`)

func magpieModelOptions(defaultModel string, additional []ModelOption) ([]ModelOption, error) {
	models := []ModelOption{{ID: defaultModel, Images: true}}
	if defaultModel != magpieChatModel {
		models = append(models, ModelOption{ID: magpieChatModel, Images: true})
	}
	for _, model := range additional {
		if !magpieModelID.MatchString(model.ID) {
			return nil, errors.New("invalid MAGPIE_MODELS entry")
		}
		index := slices.IndexFunc(models, func(known ModelOption) bool { return known.ID == model.ID })
		if index >= 0 {
			models[index] = model
		} else {
			models = append(models, model)
		}
	}
	if len(models) > 100 {
		return nil, errors.New("MAGPIE_MODELS lists too many models")
	}
	// An older installation can use an automatic runner even with a nonstandard default model ID.
	return slices.DeleteFunc(models, func(model ModelOption) bool { return !magpieModelID.MatchString(model.ID) }), nil
}

func (w *Worker) runnerForTask(task ServerFrame) EngineRunner {
	hasImages := task.Current != nil && len(task.Current.Images) > 0
	if task.Model != "" {
		if !slices.ContainsFunc(w.models, func(model ModelOption) bool {
			return model.ID == task.Model && (!hasImages || model.Images)
		}) {
			return nil
		}
		if task.Model == magpieChatModel {
			return w.chat
		}
		return w.byName["magpie"]
	}

	runner := w.pickRunner(task.Engine)
	if task.Mode == "chat" && !task.PreferResponses && !hasImages && runner.Name() == "magpie" && w.chat != nil {
		return w.chat
	}
	return runner
}

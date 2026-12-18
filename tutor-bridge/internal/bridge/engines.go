package bridge

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type EngineRunner interface {
	Name() string
	Run(ctx context.Context, task ServerFrame, taskDir string, onStatus func(status, detail string), onDelta func(delta string)) error
}

type usageRecorderKey struct{}

type usageRecorder struct {
	mu    sync.Mutex
	usage *TokenUsage
}

func withUsageRecorder(ctx context.Context) (context.Context, *usageRecorder) {
	rec := &usageRecorder{}
	return context.WithValue(ctx, usageRecorderKey{}, rec), rec
}

func recordTokenUsage(ctx context.Context, u *TokenUsage) {
	if u == nil || !u.hasAny() {
		return
	}
	rec, ok := ctx.Value(usageRecorderKey{}).(*usageRecorder)
	if !ok || rec == nil {
		return
	}
	normalized := u.normalized()
	rec.mu.Lock()
	rec.usage = &normalized
	rec.mu.Unlock()
}

func (r *usageRecorder) snapshot() *TokenUsage {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.usage == nil || !r.usage.hasAny() {
		return nil
	}
	cp := *r.usage
	return &cp
}

// DeltaFlusher batches high-frequency token chunks every interval (e.g. 40ms)
// so mobile clients get smooth typewriter rendering without flooding the JS bridge.
type DeltaFlusher struct {
	mu       sync.Mutex
	buf      strings.Builder
	interval time.Duration
	emit     func(delta string)
	stopCh   chan struct{}
	doneCh   chan struct{}
}

func NewDeltaFlusher(interval time.Duration, emit func(delta string)) *DeltaFlusher {
	if interval <= 0 {
		interval = 40 * time.Millisecond
	}
	f := &DeltaFlusher{
		interval: interval,
		emit:     emit,
		stopCh:   make(chan struct{}),
		doneCh:   make(chan struct{}),
	}
	go f.loop()
	return f
}

func (f *DeltaFlusher) Write(chunk string) {
	if chunk == "" {
		return
	}
	f.mu.Lock()
	f.buf.WriteString(chunk)
	f.mu.Unlock()
}

func (f *DeltaFlusher) flush() {
	f.mu.Lock()
	if f.buf.Len() == 0 {
		f.mu.Unlock()
		return
	}
	out := f.buf.String()
	f.buf.Reset()
	f.mu.Unlock()
	f.emit(out)
}

func (f *DeltaFlusher) loop() {
	defer close(f.doneCh)
	ticker := time.NewTicker(f.interval)
	defer ticker.Stop()
	for {
		select {
		case <-f.stopCh:
			f.flush()
			return
		case <-ticker.C:
			f.flush()
		}
	}
}

func (f *DeltaFlusher) Close() {
	close(f.stopCh)
	<-f.doneCh
}

// MockRunner simulates realistic streaming for local/CI verification.
type MockRunner struct {
	EngineName string
	StepDelay  time.Duration
}

func (m *MockRunner) Name() string {
	if m.EngineName != "" {
		return m.EngineName
	}
	return "mock"
}

func (m *MockRunner) Run(ctx context.Context, task ServerFrame, _ string, onStatus func(string, string), onDelta func(string)) error {
	delay := m.StepDelay
	if delay <= 0 {
		delay = 35 * time.Millisecond
	}
	onStatus("thinking", "正在分析题目条件...")
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(delay):
	}
	onStatus("streaming", "正在整理讲解思路...")

	question := ""
	if task.Current != nil {
		question = strings.TrimSpace(task.Current.Text)
	}
	modeLabel := "启发引导"
	if task.Mode == "explain" {
		modeLabel = "直接精讲"
	}
	reply := fmt.Sprintf(
		"【%s · %s】我们一起来看看这道题：%s\n\n"+
			"先回忆二次函数顶点式：\n$$y = a(x - h)^2 + k$$\n"+
			"你可以先告诉我，题目里给出的对称轴 $x = h$ 是多少吗？",
		modeLabel, m.Name(), question,
	)
	runes := []rune(reply)
	for i := 0; i < len(runes); i += 4 {
		end := min(i+4, len(runes))
		onDelta(string(runes[i:end]))
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
	return nil
}

// CommandConfig configures a real CLI engine (codex or agy), either inside Docker (Mode A)
// or directly in an isolated directory.
type CommandConfig struct {
	EngineName       string
	Command          string // e.g. "codex exec --json -" or "agy ..."
	DockerImage      string // if non-empty, runs inside docker run --rm ...
	AuthHostDir      string // optional host auth directory mounted into container
	AuthContainerDir string // e.g. "/home/tutor/.codex"
	HomeDir          string // optional isolated HOME for non-docker mode
	ExtraEnv         []string
	CPULimit         string        // default "2"
	MemoryLimit      string        // default "2g"
	Timeout          time.Duration // idle timeout, with a five-minute minimum
}

type CommandRunner struct {
	cfg CommandConfig
}

func NewCommandRunner(cfg CommandConfig) *CommandRunner {
	if cfg.CPULimit == "" {
		cfg.CPULimit = "2"
	}
	if cfg.MemoryLimit == "" {
		cfg.MemoryLimit = "2g"
	}
	return &CommandRunner{cfg: cfg}
}

func (r *CommandRunner) Name() string { return r.cfg.EngineName }

func (r *CommandRunner) Run(ctx context.Context, task ServerFrame, taskDir string, onStatus func(string, string), onDelta func(string)) error {
	return runWithEngineIdleTimeout(ctx, r.cfg.Timeout, func(runCtx context.Context, markProgress func()) error {
		return r.runCommand(runCtx, task, taskDir, onStatus, onDelta, markProgress)
	})
}

func (r *CommandRunner) runCommand(runCtx context.Context, task ServerFrame, taskDir string, onStatus func(string, string), onDelta func(string), markProgress func()) error {
	var localImages []string
	if task.Current != nil && len(task.Current.Images) > 0 {
		onStatus("thinking", "正在下载并查看题目图片...")
		var err error
		localImages, err = downloadImages(runCtx, task.Current.Images, filepath.Join(taskDir, "images"))
		if err != nil {
			return fmt.Errorf("download images: %w", err)
		}
	}

	prompt := buildTutorPrompt(task, localImages, r.cfg.DockerImage != "")
	promptPath := filepath.Join(taskDir, "prompt.txt")
	if err := os.WriteFile(promptPath, []byte(prompt), 0600); err != nil {
		return err
	}

	onStatus("thinking", "答疑老师正在思考中...")

	var cmd *exec.Cmd
	containerName := ""
	if r.cfg.DockerImage != "" {
		containerName = "tutor-" + sanitizeID(task.TaskID)
		args := []string{
			"run", "--rm", "-i",
			"--name", containerName,
			"--cpus", r.cfg.CPULimit,
			"--memory", r.cfg.MemoryLimit,
			"--pids-limit", "128",
			"-v", taskDir + ":/work",
			"-w", "/work",
		}
		if r.cfg.AuthHostDir != "" && r.cfg.AuthContainerDir != "" {
			args = append(args, "-v", r.cfg.AuthHostDir+":"+r.cfg.AuthContainerDir+":ro")
		}
		for _, envKV := range r.cfg.ExtraEnv {
			args = append(args, "-e", envKV)
		}
		args = append(args, r.cfg.DockerImage, "sh", "-lc", r.cfg.Command)
		cmd = exec.CommandContext(runCtx, "docker", args...)
	} else {
		cmd = exec.CommandContext(runCtx, "sh", "-lc", r.cfg.Command)
		cmd.Dir = taskDir
		env := os.Environ()
		if r.cfg.HomeDir != "" {
			env = append(env, "HOME="+r.cfg.HomeDir)
		}
		env = append(env, r.cfg.ExtraEnv...)
		cmd.Env = env
	}

	cmd.Stdin = strings.NewReader(prompt)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start %s: %w", r.cfg.EngineName, err)
	}

	// Ensure docker container is forcibly removed on context cancellation.
	stopKill := context.AfterFunc(runCtx, func() {
		if containerName != "" {
			_ = exec.Command("docker", "rm", "-f", containerName).Run()
		}
	})
	defer stopKill()

	var stderrBuf strings.Builder
	var stderrWG sync.WaitGroup
	stderrWG.Add(1)
	go func() {
		defer stderrWG.Done()
		_, _ = io.Copy(&stderrBuf, io.LimitReader(stderr, 16*1024))
	}()

	flusher := NewDeltaFlusher(40*time.Millisecond, onDelta)
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)

	emittedAny := false
	for scanner.Scan() {
		line := scanner.Text()
		if strings.TrimSpace(line) != "" {
			markProgress()
		}
		if text, statusText, isJSON := extractStreamChunk(line); isJSON {
			if statusText != "" {
				onStatus("tool", statusText)
			}
			if text != "" {
				if !emittedAny {
					onStatus("streaming", "正在书写解答...")
					emittedAny = true
				}
				flusher.Write(text)
			}
			continue
		}
		// Plain text fallback for CLIs that stream raw markdown to stdout.
		if !emittedAny && strings.TrimSpace(line) != "" {
			onStatus("streaming", "正在书写解答...")
			emittedAny = true
		}
		flusher.Write(line + "\n")
	}
	flusher.Close()
	stderrWG.Wait()

	if err := cmd.Wait(); err != nil {
		if runCtx.Err() != nil {
			return runCtx.Err()
		}
		msg := strings.TrimSpace(stderrBuf.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("%s failed: %s", r.cfg.EngineName, msg)
	}
	return scanner.Err()
}

// extractStreamChunk parses common JSONL event formats from Codex / AGY / Claude CLIs.
func extractStreamChunk(line string) (textDelta string, statusDetail string, isJSON bool) {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "{") || !strings.HasSuffix(trimmed, "}") {
		return "", "", false
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
		return "", "", false
	}

	// Direct delta fields: {"delta": "..."} or {"type":"...delta...","text":"..."}
	if d, ok := obj["delta"].(string); ok && d != "" {
		return d, "", true
	}
	if deltaObj, ok := obj["delta"].(map[string]any); ok {
		if t, ok := deltaObj["text"].(string); ok && t != "" {
			return t, "", true
		}
	}

	eventType, _ := obj["type"].(string)
	switch eventType {
	case "item.completed", "message.completed", "assistant":
		if item, ok := obj["item"].(map[string]any); ok {
			if itemType, _ := item["type"].(string); itemType == "agent_message" || itemType == "message" || itemType == "text" {
				if t, ok := item["text"].(string); ok && t != "" {
					return t, "", true
				}
			}
		}
		if t, ok := obj["text"].(string); ok && t != "" {
			return t, "", true
		}
	case "tool_use", "item.started":
		if item, ok := obj["item"].(map[string]any); ok {
			if itemType, _ := item["type"].(string); itemType == "command_execution" || itemType == "tool_call" {
				return "", "正在验算或调用工具...", true
			}
		}
	}
	return "", "", true
}

func buildTutorPrompt(task ServerFrame, localImages []string, inDocker bool) string {
	var b strings.Builder
	if task.SystemPrompt != "" {
		b.WriteString("## 系统指令\n")
		b.WriteString(task.SystemPrompt)
		b.WriteString("\n\n")
	}
	if len(task.History) > 0 {
		b.WriteString("## 最近对话上下文\n")
		for _, h := range task.History {
			roleLabel := "学生"
			if h.Role == "assistant" {
				roleLabel = "老师"
			}
			b.WriteString(roleLabel)
			b.WriteString("：")
			b.WriteString(h.Text)
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}
	b.WriteString("## 当前学生提问\n")
	if task.Current != nil && strings.TrimSpace(task.Current.Text) != "" {
		b.WriteString(task.Current.Text)
		b.WriteString("\n")
	}
	if len(localImages) > 0 {
		b.WriteString("\n## 题目图片路径（请先读取图片内容再作答）\n")
		for _, img := range localImages {
			if inDocker {
				b.WriteString("- /work/images/" + filepath.Base(img) + "\n")
			} else {
				b.WriteString("- " + img + "\n")
			}
		}
	}
	return b.String()
}

func downloadImages(ctx context.Context, urls []string, destDir string) ([]string, error) {
	if err := os.MkdirAll(destDir, 0700); err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 15 * time.Second}
	paths := make([]string, 0, len(urls))
	for i, rawURL := range urls {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			resp.Body.Close()
			return nil, fmt.Errorf("image %d HTTP %d", i+1, resp.StatusCode)
		}
		ext := ".jpg"
		ct := resp.Header.Get("Content-Type")
		if strings.Contains(ct, "png") {
			ext = ".png"
		} else if strings.Contains(ct, "webp") {
			ext = ".webp"
		}
		outPath := filepath.Join(destDir, fmt.Sprintf("img-%d%s", i+1, ext))
		f, err := os.OpenFile(outPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
		if err != nil {
			resp.Body.Close()
			return nil, err
		}
		_, copyErr := io.Copy(f, io.LimitReader(resp.Body, 10*1024*1024))
		closeErr := f.Close()
		resp.Body.Close()
		if copyErr != nil {
			return nil, copyErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
		paths = append(paths, outPath)
	}
	return paths, nil
}

func copyTemplateDir(src, dst string) error {
	if src == "" {
		return nil
	}
	info, err := os.Stat(src)
	if errors.Is(err, os.ErrNotExist) || err != nil || !info.IsDir() {
		return nil
	}
	return filepath.WalkDir(src, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil || rel == "." {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0700)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0600)
	})
}

func sanitizeID(id string) string {
	var b strings.Builder
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return b.String()
}

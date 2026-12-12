package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"review/tutor-bridge/internal/bridge"
)

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}

func buildRunners() []bridge.EngineRunner {
	enginesRaw := env("ENGINES", "mock")
	var runners []bridge.EngineRunner
	for _, name := range strings.Split(enginesRaw, ",") {
		name = strings.ToLower(strings.TrimSpace(name))
		switch name {
		case "mock":
			runners = append(runners, &bridge.MockRunner{EngineName: "mock"})
		case "magpie":
			runners = append(runners, bridge.NewResponsesHTTPRunner(bridge.ResponsesHTTPConfig{
				EngineName:      "magpie",
				EndpointURL:     env("MAGPIE_RESPONSES_URL", "http://127.0.0.1:3425/v1/responses"),
				Model:           env("MAGPIE_MODEL", "codex/gpt-6.2-sol"),
				ReasoningEffort: env("MAGPIE_REASONING_EFFORT", "low"),
				BearerToken:     env("MAGPIE_BEARER_TOKEN", "magpie"),
				ActorHeader:     env("MAGPIE_ACTOR_HEADER", "magpie"),
				Timeout:         time.Duration(envInt("ENGINE_TIMEOUT_SEC", 120)) * time.Second,
			}))
		case "codex":
			runners = append(runners, bridge.NewCommandRunner(bridge.CommandConfig{
				EngineName:       "codex",
				Command:          env("CODEX_CMD", "codex exec --json -"),
				DockerImage:      env("CODEX_DOCKER_IMAGE", ""),
				AuthHostDir:      env("CODEX_AUTH_HOST_DIR", ""),
				AuthContainerDir: env("CODEX_AUTH_CONTAINER_DIR", "/home/tutor/.codex"),
				HomeDir:          env("CODEX_HOME_DIR", ""),
				CPULimit:         env("DOCKER_CPUS", "2"),
				MemoryLimit:      env("DOCKER_MEMORY", "2g"),
				Timeout:          time.Duration(envInt("ENGINE_TIMEOUT_SEC", 120)) * time.Second,
			}))
		case "agy":
			runners = append(runners, bridge.NewCommandRunner(bridge.CommandConfig{
				EngineName:       "agy",
				Command:          env("AGY_CMD", "agy chat --stream -"),
				DockerImage:      env("AGY_DOCKER_IMAGE", ""),
				AuthHostDir:      env("AGY_AUTH_HOST_DIR", ""),
				AuthContainerDir: env("AGY_AUTH_CONTAINER_DIR", "/home/tutor/.agy"),
				HomeDir:          env("AGY_HOME_DIR", ""),
				CPULimit:         env("DOCKER_CPUS", "2"),
				MemoryLimit:      env("DOCKER_MEMORY", "2g"),
				Timeout:          time.Duration(envInt("ENGINE_TIMEOUT_SEC", 120)) * time.Second,
			}))
		}
	}
	return runners
}

func main() {
	runners := buildRunners()
	var models []bridge.ModelOption
	if raw := os.Getenv("MAGPIE_MODELS"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &models); err != nil {
			slog.Error("MAGPIE_MODELS must be a JSON array of model entries")
			os.Exit(1)
		}
	}
	w, err := bridge.NewWorker(bridge.WorkerConfig{
		ServerWSURL:    env("TUTOR_SERVER_WS_URL", "ws://127.0.0.1:3108/api/v1/ai/worker/ws"),
		Secret:         os.Getenv("AI_WORKER_SECRET"),
		WorkerID:       env("WORKER_ID", "mac-mini-home"),
		MaxConcurrency: envInt("MAX_CONCURRENCY", 2),
		WorkRoot:       env("WORK_ROOT", ""),
		TemplateDir:    env("TEMPLATE_DIR", "./template"),
		Runners:        runners,
		MagpieModels:   models,
		OSS: bridge.NewOSSUploader(
			os.Getenv("OSS_ENDPOINT"),
			os.Getenv("OSS_BUCKET"),
			os.Getenv("OSS_ACCESS_KEY_ID"),
			os.Getenv("OSS_ACCESS_KEY_SECRET"),
			os.Getenv("OSS_PUBLIC_BASE_URL"),
		),
	})
	if err != nil {
		slog.Error("invalid bridge config", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	slog.Info("tutor-bridge starting")
	if err := w.RunForever(ctx); err != nil && ctx.Err() == nil {
		slog.Error("tutor-bridge exited with error", "error", err)
		os.Exit(1)
	}
	slog.Info("tutor-bridge stopped cleanly")
}

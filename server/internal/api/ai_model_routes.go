package api

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	aiPlatformOpenRouter = "openrouter"
	aiPlatformKuaipao    = "kuaipao"
)

var aiModes = []string{aiModeSocratic, aiModeExplain, aiModeChat}
var aiModelID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$`)

type aiModelRoute struct {
	Platform string `json:"platform"`
	Model    string `json:"model"`
	Images   bool   `json:"images"`
}

type aiModelPlan struct {
	Primary  aiModelRoute `json:"primary"`
	Fallback aiModelRoute `json:"fallback"`
}

type aiModelOption struct {
	ID     string `json:"id"`
	Images bool   `json:"images"`
}

type aiPlatformOptions struct {
	Configured bool            `json:"configured"`
	Images     bool            `json:"images"`
	Models     []aiModelOption `json:"models"`
}

type aiModelPlans map[string]aiModelPlan

func (s *Server) legacyModelPlans(settings aiRoutingSettings) aiModelPlans {
	mini := aiModelRoute{Platform: aiRouteMacMini, Images: true}
	configured := s.configuredAIDirect()
	tutor := aiModelPlan{Primary: mini}
	if settings.Tutor == aiRouteServerFirst && configured.Tutor && s.config.AIDirect.KuaipaoModel != "" {
		tutor = aiModelPlan{aiModelRoute{aiPlatformKuaipao, s.config.AIDirect.KuaipaoModel, configured.TutorImages}, mini}
	}
	chat := aiModelPlan{Primary: mini}
	if settings.Chat == aiRouteServerFirst && configured.Chat && s.config.AIDirect.OpenRouterModel != "" {
		chat = aiModelPlan{aiModelRoute{aiPlatformOpenRouter, s.config.AIDirect.OpenRouterModel, false}, mini}
	}
	return aiModelPlans{aiModeSocratic: tutor, aiModeExplain: tutor, aiModeChat: chat}
}

func (s *Server) loadAIModelPlans(ctx context.Context, legacy aiRoutingSettings) error {
	var raw string
	if err := s.db.QueryRowContext(ctx, "SELECT plans FROM ai_model_routes WHERE id = 1").Scan(&raw); err != nil {
		return err
	}
	var plans aiModelPlans
	if err := json.Unmarshal([]byte(raw), &plans); err != nil {
		return err
	}
	if len(plans) == 0 {
		plans = s.legacyModelPlans(legacy)
	}
	s.aiHub.setModelPlans(plans)
	return nil
}

func (s *Server) platformOptions() map[string]aiPlatformOptions {
	cfg := s.config.AIDirect
	configured := s.configuredAIDirect()
	mini := s.aiHub.workerModelOptions()
	openRouterModels := []aiModelOption{}
	if cfg.OpenRouterModel != "" {
		openRouterModels = append(openRouterModels, aiModelOption{cfg.OpenRouterModel, false})
	}
	return map[string]aiPlatformOptions{
		aiPlatformOpenRouter: {configured.Chat, s.config.OSS != nil, openRouterModels},
		aiPlatformKuaipao:    {configured.Tutor, configured.TutorImages, []aiModelOption{{cfg.KuaipaoModel, configured.TutorImages}}},
		aiRouteMacMini:       {true, true, mini},
	}
}

func (s *Server) modelRoutingResponse() any {
	return struct {
		Plans         aiModelPlans                 `json:"plans"`
		Platforms     map[string]aiPlatformOptions `json:"platforms"`
		MacMiniOnline bool                         `json:"macMiniOnline"`
	}{s.aiHub.modelPlans(), s.platformOptions(), s.aiHub.statusSnapshot().Workers > 0}
}

func (s *Server) adminGetAIModelRouting(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	return send(w, http.StatusOK, s.modelRoutingResponse())
}

func validModelRoute(route aiModelRoute, options map[string]aiPlatformOptions) bool {
	platform, ok := options[route.Platform]
	if !ok || !platform.Configured || (route.Images && !platform.Images) {
		return false
	}
	if route.Platform == aiRouteMacMini {
		return slices.ContainsFunc(platform.Models, func(model aiModelOption) bool {
			return model.ID == route.Model && (!route.Images || model.Images)
		})
	}
	return aiModelID.MatchString(route.Model)
}

func (s *Server) adminPutAIModelRouting(w http.ResponseWriter, r *http.Request) error {
	parent, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	var plans aiModelPlans
	if err := decodeWithLimit(w, r, &plans, 8192); err != nil {
		return err
	}
	if len(plans) != len(aiModes) {
		return bad("请为三种模式分别配置线路")
	}
	s.aiRoutingMu.Lock()
	defer s.aiRoutingMu.Unlock()
	current := s.aiHub.modelPlans()
	options := s.platformOptions()
	for _, mode := range aiModes {
		plan := plans[mode]
		plan.Primary.Model = strings.TrimSpace(plan.Primary.Model)
		plan.Fallback.Model = strings.TrimSpace(plan.Fallback.Model)
		// An existing selection may stay saved while a worker is disconnected or a key is rotated.
		if plan.Primary.Platform == "" ||
			(plan.Primary != current[mode].Primary && !validModelRoute(plan.Primary, options)) ||
			(plan.Fallback != (aiModelRoute{}) && plan.Fallback != current[mode].Fallback && !validModelRoute(plan.Fallback, options)) ||
			(plan.Primary.Platform == plan.Fallback.Platform && plan.Primary.Model == plan.Fallback.Model) {
			return bad("请选择已配置的平台和有效模型，主线路与备用线路须不同")
		}
		plans[mode] = plan
	}
	raw, err := json.Marshal(plans)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(r.Context(),
		"UPDATE ai_model_routes SET plans = ?, updated_by = ?, updated_at = ? WHERE id = 1",
		string(raw), parent.user.ID, time.Now().Unix()); err != nil {
		return err
	}
	s.aiHub.setModelPlans(plans)
	return send(w, http.StatusOK, s.modelRoutingResponse())
}

func validWorkerModels(models []aiModelOption) []aiModelOption {
	options := make([]aiModelOption, 0, min(len(models), 100))
	for _, model := range models {
		if aiModelID.MatchString(model.ID) {
			options = append(options, model)
		}
		if len(options) == 100 {
			break
		}
	}
	return options
}

func (s *Server) adminProbeAIModelRoute(w http.ResponseWriter, r *http.Request) error {
	parent, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	var req struct {
		Mode  string       `json:"mode"`
		Route aiModelRoute `json:"route"`
	}
	if err := decodeWithLimit(w, r, &req, 2048); err != nil {
		return err
	}
	if !slices.Contains(aiModes, req.Mode) || !validModelRoute(req.Route, s.platformOptions()) {
		return bad("请选择可用的平台和模型")
	}
	if err := s.limit("ai-model-probe:"+parent.user.ID, 12, time.Minute); err != nil {
		return err
	}
	select {
	case s.aiProbeSlot <- struct{}{}:
		defer func() { <-s.aiProbeSlot }()
	default:
		return bad("已有模型测试正在运行，请稍后再试")
	}
	result := make(chan string, 1)
	task := &aiTaskState{
		taskID:          "probe_" + randomToken()[:16],
		mode:            req.Mode,
		requestedEngine: aiEngineAuto,
		current:         aiHistoryItem{Role: "user", Text: "Reply with OK."},
		internalResult:  result,
	}
	code := s.dispatchAI(task, &req.Route)
	if code == "" {
		ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
		defer cancel()
		select {
		case code = <-result:
		case <-ctx.Done():
			s.aiHub.cancelTask(task.userID, task.taskID)
			code = "ENGINE_TIMEOUT"
		}
	}
	return send(w, http.StatusOK, map[string]any{"ok": code == "", "code": code})
}

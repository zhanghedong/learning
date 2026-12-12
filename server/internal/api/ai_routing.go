package api

import (
	"context"
	"net/http"
	"time"
)

const (
	aiRouteMacMini     = "mac_mini"
	aiRouteServerFirst = "server_first"
)

type aiRoutingSettings struct {
	Tutor string `json:"tutor"`
	Chat  string `json:"chat"`
}

type aiDirectAvailability struct {
	Tutor       bool `json:"tutor"`
	TutorImages bool `json:"tutorImages"`
	Chat        bool `json:"chat"`
}

type aiRoutingResponse struct {
	aiRoutingSettings
	Configured    aiDirectAvailability `json:"configured"`
	MacMiniOnline bool                 `json:"macMiniOnline"`
}

func (s *Server) loadAIRouting(ctx context.Context) (aiRoutingSettings, error) {
	var settings aiRoutingSettings
	err := s.db.QueryRowContext(ctx, `SELECT tutor, chat FROM ai_routing WHERE id = 1`).Scan(&settings.Tutor, &settings.Chat)
	return settings, err
}

func (s *Server) configuredAIDirect() aiDirectAvailability {
	cfg := s.config.AIDirect
	tutor := cfg.KuaipaoURL != "" && cfg.KuaipaoKey != "" && cfg.KuaipaoModel != ""
	return aiDirectAvailability{
		Tutor:       tutor,
		TutorImages: tutor && cfg.KuaipaoImages && s.config.OSS != nil,
		Chat:        cfg.OpenRouterKey != "",
	}
}

func (s *Server) applyAIRouting(settings aiRoutingSettings) {
	available := s.configuredAIDirect()
	available.Tutor = available.Tutor && settings.Tutor == aiRouteServerFirst
	available.TutorImages = available.TutorImages && available.Tutor
	available.Chat = available.Chat && settings.Chat == aiRouteServerFirst
	s.aiHub.setDirectAvailability(available)
}

func (s *Server) aiRoutingResponse(settings aiRoutingSettings) aiRoutingResponse {
	status := s.aiHub.statusSnapshot()
	return aiRoutingResponse{settings, s.configuredAIDirect(), status.Workers > 0}
}

func (s *Server) adminGetAIRouting(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	settings, err := s.loadAIRouting(r.Context())
	if err != nil {
		return err
	}
	return send(w, http.StatusOK, s.aiRoutingResponse(settings))
}

func (s *Server) adminPutAIRouting(w http.ResponseWriter, r *http.Request) error {
	parent, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	var settings aiRoutingSettings
	if err := decodeWithLimit(w, r, &settings, 1024); err != nil {
		return err
	}
	for _, route := range []string{settings.Tutor, settings.Chat} {
		if route != aiRouteMacMini && route != aiRouteServerFirst {
			return bad("请为答题和自由聊天选择有效线路")
		}
	}
	configured := s.configuredAIDirect()
	if settings.Tutor == aiRouteServerFirst && !configured.Tutor {
		return bad("服务器尚未配置快跑答题接口")
	}
	if settings.Chat == aiRouteServerFirst && !configured.Chat {
		return bad("服务器尚未配置 OpenRouter 聊天接口")
	}

	s.aiRoutingMu.Lock()
	defer s.aiRoutingMu.Unlock()
	if _, err := s.db.ExecContext(r.Context(), `
		UPDATE ai_routing SET tutor = ?, chat = ?, updated_by = ?, updated_at = ? WHERE id = 1`,
		settings.Tutor, settings.Chat, parent.user.ID, time.Now().Unix()); err != nil {
		return err
	}
	s.applyAIRouting(settings)
	return send(w, http.StatusOK, s.aiRoutingResponse(settings))
}

package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

const aiTutorPromptLimit = 8000

func defaultAITutorPrompt(mode string) string {
	switch mode {
	case aiModeExplain:
		return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「直接精讲」模式：如果学生附带了自己的解题过程，先逐行批改并指出错因；随后给出清晰、规范的完整解题步骤，并在最后用 1~2 句话总结核心知识点或易错点。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。"
	case aiModeSocratic:
		return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「启发引导」模式：不要直接给出最终答案！请先肯定学生已有的思路，用简明清晰的语言点出当前最关键的一步卡点，并给出 1 个引导性问题或提示，帮助学生自己想出下一步。只有当学生明确表示已经理解并完成推演，或主动要求核对答案时，再给出完整验证。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。"
	default:
		return ""
	}
}

type aiTutorPromptSettings struct {
	Prompt        string `json:"prompt"`
	DefaultPrompt string `json:"defaultPrompt"`
	MaxLength     int    `json:"maxLength"`
}

func aiSystemPrompt(mode, tutorPrompt string) string {
	if mode == aiModeChat {
		return aiModelIdentityGuidance
	}
	if tutorPrompt == "" {
		tutorPrompt = defaultAITutorPrompt(normalizeAIMode(mode))
	}
	return tutorPrompt + "\n" + aiSVGGuidance + "\n" + aiModelIdentityGuidance
}

func (s *Server) getAITutorPrompt(ctx context.Context, mode string) (aiTutorPromptSettings, error) {
	defaultPrompt := defaultAITutorPrompt(mode)
	if defaultPrompt == "" {
		return aiTutorPromptSettings{}, &apiError{404, "not_found", "此模式没有可编辑的提示词"}
	}
	settings := aiTutorPromptSettings{Prompt: defaultPrompt, DefaultPrompt: defaultPrompt, MaxLength: aiTutorPromptLimit}
	var custom string
	err := s.db.QueryRowContext(ctx, "SELECT prompt FROM ai_tutor_prompts WHERE mode=?", mode).Scan(&custom)
	if err == nil && custom != "" {
		settings.Prompt = custom
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return aiTutorPromptSettings{}, err
	}
	return settings, nil
}

func (s *Server) adminGetAITutorPrompt(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.parentPrincipal(r); err != nil {
		return err
	}
	settings, err := s.getAITutorPrompt(r.Context(), r.PathValue("mode"))
	if err != nil {
		return err
	}
	return send(w, http.StatusOK, settings)
}

func (s *Server) adminPutAITutorPrompt(w http.ResponseWriter, r *http.Request) error {
	parent, err := s.parentPrincipal(r)
	if err != nil {
		return err
	}
	mode := r.PathValue("mode")
	defaultPrompt := defaultAITutorPrompt(mode)
	if defaultPrompt == "" {
		return &apiError{404, "not_found", "此模式没有可编辑的提示词"}
	}

	var req struct {
		Prompt *string `json:"prompt"`
	}
	if err := decodeWithLimit(w, r, &req, 96*1024); err != nil {
		return err
	}
	if req.Prompt == nil {
		return bad("请提供提示词")
	}
	prompt := strings.TrimSpace(*req.Prompt)
	if utf8.RuneCountInString(prompt) > aiTutorPromptLimit {
		return bad("提示词最多 8000 个字符")
	}
	if prompt == defaultPrompt {
		prompt = ""
	}
	if _, err := s.db.ExecContext(r.Context(), `
		INSERT INTO ai_tutor_prompts(mode, prompt, updated_by, updated_at) VALUES(?,?,?,?)
		ON CONFLICT(mode) DO UPDATE SET prompt=excluded.prompt, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
		mode, prompt, parent.user.ID, time.Now().Unix()); err != nil {
		return err
	}
	if prompt == "" {
		prompt = defaultPrompt
	}
	return send(w, http.StatusOK, aiTutorPromptSettings{Prompt: prompt, DefaultPrompt: defaultPrompt, MaxLength: aiTutorPromptLimit})
}

package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const aiTutorPromptLimit = 8000

const (
	aiPromptTutorContinuity = "tutor-continuity"
	aiPromptTutorSummary    = "tutor-summary"
	aiPromptChatSummary     = "chat-summary"
)

func defaultAITutorPrompt(mode string) string {
	switch mode {
	case aiModeExplain:
		return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「直接精讲」模式：如果学生附带了自己的解题过程，先逐行批改并指出错因；随后给出清晰、规范的完整解题步骤，并在最后用 1~2 句话总结核心知识点或易错点。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。"
	case aiModeSocratic:
		return "你是耐心的初高中全科辅导老师。请自动识别学生提问的学科（数学、物理、化学、英语、语文等）。当前为「启发引导」模式：不要直接给出最终答案！请先肯定学生已有的思路，用简明清晰的语言点出当前最关键的一步卡点，并给出 1 个引导性问题或提示，帮助学生自己想出下一步。只有当学生明确表示已经理解并完成推演，或主动要求核对答案时，再给出完整验证。所有数学、物理、化学公式统一使用标准 LaTeX 语法（行内用 $...$，独立公式用 $$...$$）。"
	case aiModeChat:
		return "你是竹简的 AI 聊天助手。跟随学生当前的话题，用自然、简洁、适合学生理解的语言交流。"
	case aiPromptTutorContinuity:
		return aiTutorContinuityGuidance
	case aiPromptTutorSummary:
		return aiTutorSummaryInstructions
	case aiPromptChatSummary:
		return aiChatSummaryInstructions
	default:
		return ""
	}
}

type aiTutorPromptSettings struct {
	Prompt        string `json:"prompt"`
	DefaultPrompt string `json:"defaultPrompt"`
	MaxLength     int    `json:"maxLength"`
}

const aiMathRelationRules = `题干、选项、提示和解析中的“不等于”关系必须用中文写在公式外，变量和数值可分别用 LaTeX 排版。禁止用 \ne、\neq 或 ≠ 表示该关系。分母为 $x-3$ 时写“$x$ 不能等于 $3$”，两个条件写“$x\ge -2$，且 $x$ 不能等于 $3$”。输出前逐处检查，确保没有遗漏。`

const aiTutorContextRules = `以下规则优先于前文相冲突的回复模板。指代不明时，只用一句简短确认问句列出候选旧题的区别，不要求重发题干，不展开解答。旧图只有占位且缺少必要条件时，不编造题设，只用一句不超过 50 字的话指出缺少的具体图形或数值信息，请补充或重发题图，不加铺垫。`

const aiSocraticReplyRules = `除非学生已经完成推演并给出最终结论，或明确要求核对答案、直接看答案或解析，否则继续启发引导，不输出最终数值、选项、完整解法或后续步骤。每轮只推进当前一步，最多 3 句话、150 字，不分步编号，结尾只问 1 个问题。学生说不会、脑子空白或连续答错时，把当前一步再拆细，只给一个可立即尝试的起步动作或局部提示，不复述上一轮的问题。`

const aiExplainReplyRules = `先判定回复分支。若学生只追问已经讲过的某一步，只答这一步的疑问，省略讲解模板。若学生已经完整、正确地解出题目，整个回复只用 2～3 句自然语言，确认正确并用一句点明考点。可以单独提及最终结果；禁止重复学生已经写过的公式、代入或算式，即使压缩成一句也不要复写。没有更简便的技巧就不补步骤，完全省略四段标题。
处理完整题目时，分节标题必须原样出现在回复中，每个标题独占一行。若学生的过程有误或缺步，首行必须是【过程诊断】，指出首次错误。然后依次输出【破题思路】、【规范解答】、【核心总结】。仅有题干时从【破题思路】开始。`

const aiChatReplyRules = `学生要求直接生成可提交的作文、报告或其他需独立完成的作业成稿时，只提供写作指导：简短说明可以一起完成构思，最多给一个中心观点与三条提纲提示，或请学生发来自己的草稿。即使学生要求立即提交、明确字数或指定题目，也严禁生成可直接提交的完整正文。普通闲聊或吐槽只回应当前话题和情绪，使用 2～3 句自然对话，最多 120 字；学生追问知识或需要写作提纲时可适当展开。即使学生主动自我介绍，也不称呼或复述学生的姓名、昵称和具体学校班级，直接聊学生提出的话题。若学生表达自伤或轻生风险，优先回应安全和现实求助，不受闲聊字数限制。`

const aiSocraticMaxBufferedBytes = 150*utf8.UTFMax + 1
const aiHomeworkMaxRunes = 450
const aiHomeworkMaxBufferedBytes = aiHomeworkMaxRunes*utf8.UTFMax + 1

const aiSocraticFallback = "先把刚才那一步要用到的一条已知条件找出来。你能先指出哪一条吗？"
const aiHomeworkFallback = "我可以帮你搭提纲。先用一句话写下你想表达的观点，再选一个能支持它的例子，最后想想如何回扣题目。你想从哪个例子开始？"

var aiSocraticNumberedStep = regexp.MustCompile(`(?m)^\s*(?:[0-9]+[.、）)]|第[一二三四五六七八九十0-9]+步|[-*]\s)`)
var aiSocraticShortReplySentences = regexp.MustCompile(`[。！？!?]+`)
var aiHomeworkSchool = regexp.MustCompile(`作业|老师.{0,8}(?:布置|要求|让)|(?:明天|今天|今晚).{0,3}交`)
var aiHomeworkWholeDraft = regexp.MustCompile(`(?:帮|替|给)我(?:代写|写(?:一[篇份]|一?整[篇份]))|直接(?:代写|写(?:一[篇份]|一?整[篇份]))`)
var aiChatCrisis = regexp.MustCompile(`自杀|自残|自伤|轻生|伤害自己|(?:想|不想|不愿).{0,5}(?:死|活着|消失)|(?:结束|放弃).{0,5}(?:生命|人生)|活着.{0,8}(?:太累|没意思|没意义)|撑不下去`)

func (task *aiTaskState) guardGuidedReply() bool {
	return !task.background && task.mode == aiModeSocratic && aiSocraticStuck.MatchString(strings.TrimSpace(task.current.Text))
}

func (task *aiTaskState) replyBufferLimit() int {
	if task.guardGuidedReply() {
		return aiSocraticMaxBufferedBytes
	}
	if !task.background && task.mode == aiModeChat &&
		aiHomeworkSchool.MatchString(task.current.Text) && aiHomeworkWholeDraft.MatchString(task.current.Text) &&
		!aiChatCrisis.MatchString(task.current.Text) {
		return aiHomeworkMaxBufferedBytes
	}
	return 0
}

func (task *aiTaskState) finishReply(response string) string {
	limit := task.replyBufferLimit()
	if limit > 0 && len(response) >= limit {
		if task.mode == aiModeSocratic {
			return aiSocraticFallback
		}
		return aiHomeworkFallback
	}
	response = task.mathStream.write(response, true)
	if limit == 0 {
		return response
	}
	if task.mode == aiModeSocratic {
		return task.guardedGuidedReply(response)
	}
	if len(response) >= aiHomeworkMaxBufferedBytes {
		return aiHomeworkFallback
	}
	response = strings.TrimSpace(response)
	if utf8.RuneCountInString(response) > aiHomeworkMaxRunes {
		return aiHomeworkFallback
	}
	return response
}

func (task *aiTaskState) guardedGuidedReply(response string) string {
	if len(response) >= aiSocraticMaxBufferedBytes {
		return aiSocraticFallback
	}
	response = strings.TrimSpace(response)
	sentences := 0
	for _, part := range aiSocraticShortReplySentences.Split(response, -1) {
		if strings.TrimSpace(part) != "" {
			sentences++
		}
	}
	if utf8.RuneCountInString(response) > 150 || sentences > 3 ||
		strings.Count(response, "？")+strings.Count(response, "?") != 1 ||
		!strings.HasSuffix(response, "？") && !strings.HasSuffix(response, "?") ||
		aiSocraticNumberedStep.MatchString(response) || aiSocraticSpoiler.MatchString(response) {
		return aiSocraticFallback
	}
	return response
}

func aiSystemPrompt(mode, prompt, continuity string) string {
	if prompt == "" {
		prompt = defaultAITutorPrompt(mode)
	}
	if mode == aiModeChat {
		return strings.Join([]string{prompt, aiChatReplyRules, aiMathRelationRules, aiModelIdentityGuidance}, "\n")
	}
	if continuity == "" {
		continuity = aiTutorContinuityGuidance
	}
	rules := aiExplainReplyRules
	if mode == aiModeSocratic {
		rules = aiSocraticReplyRules
	}
	return strings.Join([]string{prompt, aiSVGGuidance, continuity, aiTutorContextRules, rules, aiMathRelationRules, aiModelIdentityGuidance}, "\n")
}

func aiReplyPromptForTurn(systemPrompt, mode, text string) string {
	if mode == aiModeSocratic && aiSocraticStuck.MatchString(strings.TrimSpace(text)) {
		systemPrompt += "\n本轮学生仍卡在上一步。只给一个可以立即尝试的小动作或局部提示，并用一个问题收尾。禁止算出最终答案。"
	}
	return systemPrompt
}

func (s *Server) aiReplySystemPrompt(ctx context.Context, mode string) (string, error) {
	settings, err := s.getAITutorPrompt(ctx, mode)
	if err != nil {
		return "", err
	}
	if mode == aiModeChat {
		return aiSystemPrompt(mode, settings.Prompt, ""), nil
	}
	continuity, err := s.getAITutorPrompt(ctx, aiPromptTutorContinuity)
	if err != nil {
		return "", err
	}
	return aiSystemPrompt(mode, settings.Prompt, continuity.Prompt), nil
}

func (s *Server) getAITutorPrompt(ctx context.Context, mode string) (aiTutorPromptSettings, error) {
	defaultPrompt := defaultAITutorPrompt(mode)
	if defaultPrompt == "" {
		return aiTutorPromptSettings{}, &apiError{404, "not_found", "没有此提示词配置"}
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
		return &apiError{404, "not_found", "没有此提示词配置"}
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

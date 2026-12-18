package bridge

type ModelOption struct {
	ID     string `json:"id"`
	Images bool   `json:"images"`
}

type HistoryItem struct {
	Role   string   `json:"role"`
	Text   string   `json:"text"`
	Images []string `json:"images,omitempty"`
}

// Inbound from Go Server
type ServerFrame struct {
	Type            string        `json:"type"`
	TaskID          string        `json:"task_id"`
	SessionID       string        `json:"session_id,omitempty"`
	Mode            string        `json:"mode,omitempty"`
	Engine          string        `json:"engine,omitempty"`
	SystemPrompt    string        `json:"system_prompt,omitempty"`
	History         []HistoryItem `json:"history,omitempty"`
	Current         *HistoryItem  `json:"current,omitempty"`
	PreferResponses bool          `json:"prefer_responses,omitempty"`
	Model           string        `json:"model,omitempty"`
	SummaryRetry    bool          `json:"summary_retry,omitempty"`
}

type TokenUsage struct {
	InputTokens  int64 `json:"input_tokens,omitempty"`
	OutputTokens int64 `json:"output_tokens,omitempty"`
	TotalTokens  int64 `json:"total_tokens,omitempty"`
}

func (u TokenUsage) normalized() TokenUsage {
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

func (u TokenUsage) hasAny() bool {
	return u.InputTokens > 0 || u.OutputTokens > 0 || u.TotalTokens > 0
}

type rawUpstreamUsage struct {
	InputTokens      int64 `json:"input_tokens"`
	OutputTokens     int64 `json:"output_tokens"`
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
}

func (u *rawUpstreamUsage) toTokenUsage() *TokenUsage {
	if u == nil {
		return nil
	}
	in := u.InputTokens
	if in == 0 {
		in = u.PromptTokens
	}
	out := u.OutputTokens
	if out == 0 {
		out = u.CompletionTokens
	}
	parsed := (TokenUsage{
		InputTokens:  in,
		OutputTokens: out,
		TotalTokens:  u.TotalTokens,
	}).normalized()
	if !parsed.hasAny() {
		return nil
	}
	return &parsed
}

// Outbound to Go Server
type WorkerFrame struct {
	Type           string        `json:"type"`
	WorkerID       string        `json:"worker_id,omitempty"`
	Engines        []string      `json:"engines,omitempty"`
	MaxConcurrency int           `json:"max_concurrency,omitempty"`
	Models         []ModelOption `json:"models,omitempty"`
	TaskID         string        `json:"task_id,omitempty"`
	Status         string        `json:"status,omitempty"`
	Detail         string        `json:"detail,omitempty"`
	Seq            int           `json:"seq,omitempty"`
	Delta          string        `json:"delta,omitempty"`
	Kind           string        `json:"kind,omitempty"`
	URL            string        `json:"url,omitempty"`
	EngineUsed     string        `json:"engine_used,omitempty"`
	DurationMs     int64         `json:"duration_ms,omitempty"`
	Usage          *TokenUsage   `json:"usage,omitempty"`
	Code           string        `json:"code,omitempty"`
	Message        string        `json:"message,omitempty"`
}

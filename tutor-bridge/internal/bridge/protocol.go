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
	Code           string        `json:"code,omitempty"`
	Message        string        `json:"message,omitempty"`
}

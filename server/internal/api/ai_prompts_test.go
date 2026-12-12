package api

import (
	"net/http"
	"strings"
	"testing"
)

func TestAdminAITutorPrompts(t *testing.T) {
	_, f, student, parent := setupAITestServer(t)
	const prompts = "/api/v1/admin/ai/tutor-prompts/"
	const custom = "先询问学生已经尝试过哪些方法。\n每次只提示一个步骤。"
	const other = "逐步解释原因。"

	f.request("GET", prompts+aiModeSocratic, "", nil, http.StatusUnauthorized)
	f.request("GET", prompts+aiModeSocratic, student, nil, http.StatusForbidden)
	f.request("PUT", prompts+aiModeSocratic, student, map[string]string{"prompt": custom}, http.StatusForbidden)
	f.request("PUT", prompts+aiModeChat, parent, map[string]string{"prompt": custom}, http.StatusNotFound)
	f.request("PUT", prompts+aiModeSocratic, parent, map[string]any{}, http.StatusBadRequest)
	f.request("PUT", prompts+aiModeSocratic, parent, map[string]string{"prompt": strings.Repeat("题", aiTutorPromptLimit+1)}, http.StatusBadRequest)

	socratic := f.request("GET", prompts+aiModeSocratic, parent, nil, http.StatusOK)
	if socratic["prompt"] != defaultAITutorPrompt(aiModeSocratic) || socratic["prompt"] != socratic["defaultPrompt"] {
		t.Fatalf("unexpected default: %v", socratic)
	}
	saved := f.request("PUT", prompts+aiModeSocratic, parent, map[string]string{"prompt": " " + custom + " "}, http.StatusOK)
	if saved["prompt"] != custom || saved["defaultPrompt"] != socratic["defaultPrompt"] {
		t.Fatalf("unexpected saved prompt: %v", saved)
	}
	f.request("PUT", prompts+aiModeExplain, parent, map[string]string{"prompt": other}, http.StatusOK)
	restarted, err := New(f.db, f.s.config)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := restarted.getAITutorPrompt(t.Context(), aiModeSocratic)
	if err != nil || settings.Prompt != custom {
		t.Fatalf("saved prompt not persisted: %+v, %v", settings, err)
	}

	reset := f.request("PUT", prompts+aiModeSocratic, parent, map[string]string{"prompt": defaultAITutorPrompt(aiModeSocratic)}, http.StatusOK)
	if reset["prompt"] != socratic["defaultPrompt"] {
		t.Fatalf("reset did not return the default: %v", reset)
	}
	var stored string
	if err := f.db.QueryRowContext(t.Context(), "SELECT prompt FROM ai_tutor_prompts WHERE mode=?", aiModeSocratic).Scan(&stored); err != nil || stored != "" {
		t.Fatalf("reset persisted an override: %q, %v", stored, err)
	}
	explain := f.request("GET", prompts+aiModeExplain, parent, nil, http.StatusOK)
	if explain["prompt"] != other {
		t.Fatalf("reset changed the other mode: %v", explain)
	}
}

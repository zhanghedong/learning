package api

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"review/server/migrations"
)

func TestAdminAITutorPrompts(t *testing.T) {
	_, f, student, parent := setupAITestServer(t)
	const prompts = "/api/v1/admin/ai/tutor-prompts/"
	const custom = "先询问学生已经尝试过哪些方法。\n每次只提示一个步骤。"
	const other = "逐步解释原因。"

	f.request("GET", prompts+aiModeSocratic, "", nil, http.StatusUnauthorized)
	f.request("GET", prompts+aiModeSocratic, student, nil, http.StatusForbidden)
	f.request("PUT", prompts+aiModeSocratic, student, map[string]string{"prompt": custom}, http.StatusForbidden)
	f.request("PUT", prompts+"unknown", parent, map[string]string{"prompt": custom}, http.StatusNotFound)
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

func TestAIPromptMigrationPreservesOverrides(t *testing.T) {
	path := filepath.Join(t.TempDir(), "existing.db")
	oldSchema, err := migrations.Files.ReadFile("013_ai_tutor_prompts.sql")
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(string(oldSchema)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
		CREATE TABLE ai_task_runs(id TEXT PRIMARY KEY);
		INSERT INTO schema_migrations VALUES (14);
		INSERT INTO ai_tutor_prompts VALUES ('explain', '分步解释', 'admin-test', 123);
	`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	upgraded, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var prompt, editor string
	var updatedAt int
	if err := upgraded.QueryRow("SELECT prompt, updated_by, updated_at FROM ai_tutor_prompts WHERE mode='explain'").Scan(&prompt, &editor, &updatedAt); err != nil {
		t.Fatal(err)
	}
	if prompt != "分步解释" || editor != "admin-test" || updatedAt != 123 {
		t.Fatalf("migration changed the previous override: %q %q %d", prompt, editor, updatedAt)
	}
}

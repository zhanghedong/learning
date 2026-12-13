package api

import (
	"strings"
	"testing"
)

func TestAIMathRules(t *testing.T) {
	for _, mode := range []string{aiModeSocratic, aiModeExplain, aiModeChat} {
		if !strings.Contains(aiSystemPrompt(mode, "自定义", ""), aiMathRelationRules) {
			t.Errorf("%s missing math rules", mode)
		}
	}
}

func TestAIMathStream(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{`题干：$x\ne3$`, `题干：$x$ 不能等于 $3$`},
		{`选项 A. $x\ge -2$，且 $x \neq 3$`, `选项 A. $x\ge -2$，且 $x$ 不能等于 $3$`},
		{`提示：$$x-3≠0$$`, `提示：$x-3$ 不能等于 $0$`},
		{`解析：\(a\text{不等于}b\)，\[b不能等于 c\]`, `解析：$a$ 不能等于 $b$，$b$ 不能等于 $c$`},
		{`$x\ge -2，且x\neq3$`, `$x\ge -2$，且 $x$ 不能等于 $3$`},
		{`$a\ne b\neq c$，x≠0，x\ne3`, `$a$ 不能等于 $b$ 不能等于 $c$，x不能等于0，x不能等于3`},
		{`$x$ 不能等于 $3$，$\neg P\nearrow \neqslant$`, `$x$ 不能等于 $3$，$\neg P\nearrow \neqslant$`},
		{`$x\ge -2,\quad x\neq3$`, `$x\ge -2$，且 $x$ 不能等于 $3$`},
		{`$P(x\ne 0)$`, `$P(x$ 不能等于 $0)$`},
		{`$a$ \neq $b$`, `$a$ 不能等于 $b$`},
	} {
		var s aiMathStream
		var got strings.Builder
		for _, r := range tc.input {
			got.WriteString(s.write(string(r), false))
		}
		got.WriteString(s.write("", true))
		if got.String() != tc.want {
			t.Errorf("%q got %q want %q", tc.input, got.String(), tc.want)
		}
		task := aiTaskState{mode: aiModeChat, current: aiHistoryItem{Text: "老师布置了作业，帮我写"}}
		if v := task.finishReply(tc.input); v != tc.want {
			t.Errorf("buffered %q got %q", tc.input, v)
		}
	}
}

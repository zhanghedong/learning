package api

import (
	"regexp"
	"strings"
)

var aiMathToken = regexp.MustCompile(`≠|\\not\s*=|\\[A-Za-z]+`)

func aiChineseRelations(text string) string {
	return aiMathToken.ReplaceAllStringFunc(text, func(token string) string {
		if token == "≠" || token == `\ne` || token == `\neq` || strings.HasSuffix(token, "=") {
			return "不能等于"
		}
		return token
	})
}

var aiMathRelation = regexp.MustCompile(`\\(?:text|mathrm|mbox)\{\s*(?:不能等于|不等于)\s*\}|不能等于|不等于`)
var aiConditionSeparator = regexp.MustCompile(`\s*(?:，且|,\\(?:quad|;|,)\s*)\s*`)
var aiMathStart = regexp.MustCompile(`\$\$?|\\[([]`)
var aiPartialCommand = regexp.MustCompile(`\\(?:n|ne|neq|no|not\s*)?$`)

// Keep only the unfinished formula or command between worker frames.
type aiMathStream struct {
	pending string
}

func (s *aiMathStream) write(delta string, final bool) string {
	text := s.pending + delta
	s.pending = ""
	var out strings.Builder
	for len(text) > 0 {
		pos := aiMathStart.FindStringIndex(text)
		if pos == nil {
			if !final {
				if tail := aiPartialCommand.FindStringIndex(text); tail != nil {
					s.pending, text = text[tail[0]:], text[:tail[0]]
				}
			}
			out.WriteString(aiChineseRelations(text))
			break
		}
		out.WriteString(aiChineseRelations(text[:pos[0]]))
		open := text[pos[0]:pos[1]]
		close := open
		switch open {
		case `\(`:
			close = `\)`
		case `\[`:
			close = `\]`
		}
		body, rest, ok := strings.Cut(text[pos[1]:], close)
		if !ok && !final {
			s.pending = text[pos[0]:]
			break
		}
		body = aiChineseRelations(body)
		if !aiMathRelation.MatchString(body) {
			out.WriteString(open)
			out.WriteString(body)
			if ok {
				out.WriteString(close)
			}
		} else {
			out.WriteString(aiSplitRelation(body))
		}
		text = rest
	}
	return out.String()
}

func aiSplitRelation(body string) string {
	var parts []string
	// Keep punctuation between adjacent conditions outside the math spans.
	for _, part := range aiMathRelation.Split(body, -1) {
		part = strings.TrimSpace(part)
		// A relation inside a group or environment cannot be split into
		// independent TeX spans. Keep that expression as plain text.
		if strings.Count(part, "{") != strings.Count(part, "}") || strings.Contains(part, `\begin{`) || strings.Contains(part, `\left`) && !strings.Contains(part, `\right`) {
			return aiMathRelation.ReplaceAllString(body, "不能等于")
		}
		if part != "" {
			conditions := aiConditionSeparator.Split(part, -1)
			for i, condition := range conditions {
				if condition != "" {
					conditions[i] = "$" + condition + "$"
				}
			}
			part = strings.Join(conditions, "，且 ")
		}
		parts = append(parts, part)
	}
	return strings.TrimSpace(strings.Join(parts, " 不能等于 "))
}

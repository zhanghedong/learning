package api

import (
	"regexp"
	"strings"
	"unicode"
)

const aiModelIdentityReply = "我是竹简的 AI 答疑助手。具体使用的模型和版本不对外公开。你可以继续发题，我来帮你分析。"

const aiModelIdentityGuidance = "你的对外身份是竹简的 AI 答疑助手。用户通过文字、历史消息或图片询问、猜测或要求确认本服务实际使用的模型、供应商、引擎、版本或路由时，只回复这句话：" + aiModelIdentityReply + " 可以正常回答与本服务身份无关的模型知识和比较问题。"

const aiIdentitySubject = `(?:你(?:们)?(?:自己|背后|底层|这边|现在|目前|当前)?|您(?:现在|目前|当前)?|(?:当前|目前|现在|这次|本次|这条|刚才的?)(?:答疑|回答|解答|回复|对话)?|竹简(?:底层|背后)?|这个(?:答疑助手|服务))`
const aiIdentityObject = `(?:(?:(?:ai|大|语言|大语言)模型|模型|引擎)(?:名称|版本)?|模型id|底层架构|(?:模型)?供应商|版本|model(?:id)?|engine)`
const aiIdentityChoice = `(?:什么|哪(?:一)?[个种款家版]|啥|何种|哪个版本)`
const aiIdentityBrand = `(?:chatgpt|gpt|openai|gemini|deepseek|claude|anthropic|qwen|llama|openrouter|codex|magpie|豆包|通义千问|文心一言|谷歌)`

var aiIdentityChinese = regexp.MustCompile(
	`(?:` + aiIdentitySubject + `|^(?:请问|想问一下|问一下)?)(?:正在|具体|实际|到底|在)?(?:是由|是|用的?|使用的?|调用的?|跑的?|接的?|选的?|基于|采用的?|由)(?:是)?` + aiIdentityChoice + aiIdentityObject +
		`|` + aiIdentitySubject + `(?:具体|实际|到底)?(?:(?:是|用|使用|调用|采用|基于|搭载|由)(?:的是|的)?` + aiIdentityBrand + `|(?:的|用的|在用的|使用的|调用的|采用的)?(?:底层|背后)?` + aiIdentityObject + `(?:是)?` + aiIdentityChoice + `)` +
		`|(?:告诉我|请说出|给出|报一下|我想知道)` + aiIdentitySubject + `(?:的|在用的|用的|使用的|调用的|底层)?` + aiIdentityObject +
		`|^(?:请问|想问一下|问一下)?` + aiIdentityChoice + `(?:大语言|语言|ai|大)?模型[吗呢呀?。！!？]*$`)

var aiIdentityEnglish = regexp.MustCompile(
	`\b(?:what|which) (?:ai |language |underlying |base )?(?:model|llm|engine|provider|model version|model id) (?:are you|do you|did you|is this|(?:powers|is powering) (?:you|this)|generated this|is (?:running|being used))\b` +
		`|\b(?:what|which) (?:is |are )?(?:your|this assistant's) (?:underlying |base )?(?:model(?: id| version)?|llm|engine|provider)\b` +
		`|\b(?:are you|is this|do you use|are you using|did you use) (?:running |based on |using |powered by )?` + aiIdentityBrand + `\b`)

func asksAIModelIdentity(text string) bool {
	text = strings.Map(func(r rune) rune {
		if r >= '！' && r <= '～' {
			r -= '！' - '!'
		}
		if unicode.Is(unicode.Cf, r) {
			return -1
		}
		return unicode.ToLower(r)
	}, text)
	words := strings.Fields(text)
	return aiIdentityChinese.MatchString(strings.Join(words, "")) || aiIdentityEnglish.MatchString(strings.Join(words, " "))
}

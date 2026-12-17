interface TutorFrameIdentity {
  client_msg_id?: string;
  task_id?: string;
}

export function matchesTutorRequest(
  frame: TutorFrameIdentity,
  clientMsgId: string,
  taskId: string,
): boolean {
  if (!clientMsgId) return false;
  if (frame.client_msg_id && frame.client_msg_id !== clientMsgId) return false;
  if (taskId && frame.task_id && frame.task_id !== taskId) return false;
  return frame.client_msg_id === clientMsgId || Boolean(taskId && frame.task_id === taskId);
}

export function formatTutorElapsed(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
}

const DEFAULT_IMAGE_SESSION_TITLE = '图片提问';

function truncateTitle(text: string): string {
  const chars = Array.from(text);
  return chars.length > 24 ? `${chars.slice(0, 24).join('')}…` : text;
}

function cleanReplyTitleLine(line: string): string {
  let s = line
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)、]\s*)+/, '')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:d?frac)\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\cdot/g, '·')
    .replace(/\\pm/g, '±')
    .replace(/\\leq|\\le/g, '≤')
    .replace(/\\geq|\\ge/g, '≥')
    .replace(/\\neq|\\ne/g, '≠')
    .replace(/\\angle\s*/g, '∠')
    .replace(/\\triangle\s*/g, '△')
    .replace(/\^\\circ|\\circ|\\degree/g, '°')
    .replace(/\$\$|\\\(|\\\)|\\\[|\\\]|\$/g, '')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[{}*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const noGreeting = s.replace(/^(?:好的|好呀|没问题|当然可以|你好|同学你好|太好了|太棒了|收到)[，,！!。、\s]*/, '').trim();
  if (noGreeting) s = noGreeting;
  const noLeadIn = s.replace(/^(?:我们一起来看(?:看)?|我们先来看(?:看)?|让我们来看(?:看)?)[：:，,\s]*/, '').trim();
  if (noLeadIn) s = noLeadIn;
  return s.replace(/^[ \t：:，,。、\-—]+|[ \t：:，,。、\-—]+$/g, '').trim();
}

export function deriveSessionTitleFromReply(content?: string): string {
  if (!content) return '';
  const cleaned = content
    .replace(/\r\n/g, '\n')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|$)/gm, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, '\n')
    .replace(/!\[[^\]]*\]\([^)\s]+\)/g, ' ');

  let fallback = '';
  for (const rawLine of cleaned.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^[\s|:\-*_]+$/.test(trimmed) || /^(?:\$\$|\\\[|\\\])$/.test(trimmed)) continue;
    const line = cleanReplyTitleLine(trimmed);
    if (!line) continue;
    if (!fallback) fallback = line;
    if (/^(?:这道题|这一题|这个题|本题|题目|如图|看图|图片)[。！!？?：:，,\s]*$/.test(line) || Array.from(line).length < 4) {
      continue;
    }
    return truncateTitle(line);
  }
  return Array.from(fallback).length >= 2 ? truncateTitle(fallback) : '';
}

export function resolveTutorSessionTitle(session: { title: string; preview?: string }): string {
  const title = session.title.trim();
  if (title && title !== DEFAULT_IMAGE_SESSION_TITLE) return title;
  return deriveSessionTitleFromReply(session.preview) || title || DEFAULT_IMAGE_SESSION_TITLE;
}

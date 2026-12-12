export function poemRecallPrompt(title: string, lines: readonly string[]) {
  const trimmedTitle = title.trim();
  const firstLine = lines[0]?.trim() ?? '';
  const opening = firstLine.replace(/[\p{P}\p{Z}\s]/gu, '');
  const segment = /[（(]第(?:\d+|[一二三四五六七八九十百零]+)段[）)]$/u.test(trimmedTitle);
  const suffix = trimmedTitle.match(/[（(]([^（）()]+)[）)]$/u);
  const subtitle = suffix?.[1]?.replace(/[\p{P}\p{Z}\s]/gu, '');
  const frontTitle = !segment && suffix && subtitle && opening.startsWith(subtitle)
    ? trimmedTitle.slice(0, suffix.index).trimEnd()
    : trimmedTitle;
  const characters = Array.from(opening);
  const hintLength = Math.min(2, characters.length - 1);
  const segmentHint = segment && hintLength > 0
    ? `${characters.slice(0, hintLength).join('')}……`
    : '';

  return { frontTitle, segmentHint };
}

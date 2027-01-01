export function toLocalDateKey(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatMessageDateTime(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function filterMessagesByDate<T extends { createdAt: number }>(
  messages: readonly T[],
  dateKey: string | null,
): T[] {
  if (!dateKey) return [...messages];
  return messages.filter((m) => toLocalDateKey(m.createdAt) === dateKey);
}

export function collectMessageDateCounts(
  messages: ReadonlyArray<{ createdAt: number }>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of messages) {
    const key = toLocalDateKey(m.createdAt);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export type CalendarCell = {
  key: string;
  dateKey: string | null;
  day: number | null;
};

export function buildCalendarMonthCells(year: number, monthIndex0: number): CalendarCell[] {
  const firstDayOfWeek = new Date(year, monthIndex0, 1).getDay(); // 0 = Sunday
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const mm = String(monthIndex0 + 1).padStart(2, '0');
  const cells: CalendarCell[] = [];

  for (let i = 0; i < firstDayOfWeek; i++) {
    cells.push({ key: `pad-start-${i}`, dateKey: null, day: null });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const dd = String(day).padStart(2, '0');
    const dateKey = `${year}-${mm}-${dd}`;
    cells.push({ key: dateKey, dateKey, day });
  }
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let i = 0; i < trailing; i++) {
    cells.push({ key: `pad-end-${i}`, dateKey: null, day: null });
  }
  return cells;
}

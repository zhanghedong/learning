import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCalendarMonthCells,
  collectMessageDateCounts,
  filterMessagesByDate,
  formatMessageDateTime,
  toLocalDateKey,
} from '../src/features/privateChat/utils/dateFilter.ts';

test('formatMessageDateTime and toLocalDateKey format local date and time consistently', () => {
  const localNoon = Math.floor(new Date(2027, 0, 5, 9, 7, 0).getTime() / 1000);
  assert.equal(toLocalDateKey(localNoon), '2027-01-05');
  assert.equal(formatMessageDateTime(localNoon), '2027-01-05 09:07');
});

test('filterMessagesByDate filters by selected date and returns all when null', () => {
  const day1a = { id: '1', createdAt: Math.floor(new Date(2027, 0, 1, 8, 30).getTime() / 1000) };
  const day1b = { id: '2', createdAt: Math.floor(new Date(2027, 0, 1, 21, 15).getTime() / 1000) };
  const day2 = { id: '3', createdAt: Math.floor(new Date(2027, 0, 2, 10, 0).getTime() / 1000) };
  const list = [day1a, day1b, day2];

  assert.deepEqual(
    filterMessagesByDate(list, null).map((m) => m.id),
    ['1', '2', '3'],
  );
  assert.deepEqual(
    filterMessagesByDate(list, '2027-01-01').map((m) => m.id),
    ['1', '2'],
  );
  assert.deepEqual(
    filterMessagesByDate(list, '2027-01-02').map((m) => m.id),
    ['3'],
  );
  assert.deepEqual(filterMessagesByDate(list, '2027-01-03'), []);

  const counts = collectMessageDateCounts(list);
  assert.deepEqual(counts, { '2027-01-01': 2, '2027-01-02': 1 });
});

test('buildCalendarMonthCells produces full 7-column weeks with accurate day keys', () => {
  // Jan 2027 starts on Friday (getDay() === 5) and has 31 days.
  const cells = buildCalendarMonthCells(2027, 0);
  assert.equal(cells.length % 7, 0);
  const days = cells.filter((c) => c.day !== null);
  assert.equal(days.length, 31);
  assert.equal(days[0].dateKey, '2027-01-01');
  assert.equal(days[30].dateKey, '2027-01-31');
  // 5 leading blank cells before Friday
  assert.equal(cells.slice(0, 5).every((c) => c.day === null), true);
  assert.equal(cells[5].day, 1);
});

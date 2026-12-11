import assert from 'node:assert/strict';
import test from 'node:test';
import { poemRecallPrompt } from '../src/domain/poemRecall.ts';

test('removes a first-line subtitle from a short poem title', () => {
  assert.deepEqual(poemRecallPrompt('渔家傲（天接云涛连晓雾）', ['天接云涛连晓雾，星河欲转千帆舞。']), {
    frontTitle: '渔家傲',
    segmentHint: '',
    firstLineHint: '天接云涛连晓雾，',
  });
});

test('gives long recitation segments a short opening hint', () => {
  assert.deepEqual(poemRecallPrompt('愚公移山（第2段）', ['北山愚公者，年且九十，面山而居。']), {
    frontTitle: '愚公移山（第2段）',
    segmentHint: '北山愚公……',
    firstLineHint: '',
  });
});

test('keeps ordinary poem titles unchanged', () => {
  assert.deepEqual(poemRecallPrompt('沁园春（长沙）', ['独立寒秋，湘江北去。']), {
    frontTitle: '沁园春（长沙）',
    segmentHint: '',
    firstLineHint: '独立寒秋，',
  });
});

test('leaves part of a short opening line hidden in a segmented passage', () => {
  assert.deepEqual(poemRecallPrompt('周亚夫军细柳(第二段) ', ['上自劳军。']), {
    frontTitle: '周亚夫军细柳(第二段)',
    segmentHint: '上自劳……',
    firstLineHint: '',
  });
});

test('uses the first row if a whole poem is stored as unpunctuated lines', () => {
  const { firstLineHint } = poemRecallPrompt('春望', ['国破山河在', '城春草木深']);
  assert.equal(firstLineHint, '国破山河在');
});

test('shows only the first character if the answer consists of a single sentence', () => {
  const { firstLineHint } = poemRecallPrompt('静夜思', ['床前明月光。']);
  assert.equal(firstLineHint, '床……');
});

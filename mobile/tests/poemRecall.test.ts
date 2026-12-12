import assert from 'node:assert/strict';
import test from 'node:test';
import { poemRecallPrompt } from '../src/domain/poemRecall.ts';

test('removes a first-line subtitle from a short poem title', () => {
  assert.deepEqual(poemRecallPrompt('渔家傲（天接云涛连晓雾）', ['天接云涛连晓雾，星河欲转千帆舞。']), {
    frontTitle: '渔家傲',
    segmentHint: '',
  });
});

test('hints at a numbered prose paragraph with its first two characters', () => {
  assert.deepEqual(poemRecallPrompt('愚公移山（第2段）', ['北山愚公者，年且九十，面山而居。']), {
    frontTitle: '愚公移山（第2段）',
    segmentHint: '北山……',
  });
});

test('keeps ordinary poem titles unchanged', () => {
  assert.deepEqual(poemRecallPrompt('沁园春（长沙）', ['独立寒秋，湘江北去。']), {
    frontTitle: '沁园春（长沙）',
    segmentHint: '',
  });
});

test('supports Chinese paragraph numbers and skips opening punctuation', () => {
  assert.deepEqual(poemRecallPrompt('周亚夫军细柳(第二段) ', ['「上自劳军。」']), {
    frontTitle: '周亚夫军细柳(第二段)',
    segmentHint: '上自……',
  });
});

test('keeps the opening of 雪梅 hidden despite its multiple lines', () => {
  assert.deepEqual(poemRecallPrompt('雪梅', ['梅雪争春未肯降，', '骚人阁笔费评章。']), {
    frontTitle: '雪梅',
    segmentHint: '',
  });
});

test('keeps the opening of unsegmented prose hidden', () => {
  assert.deepEqual(poemRecallPrompt('司马光', ['群儿戏于庭，一儿登瓮。']), {
    frontTitle: '司马光',
    segmentHint: '',
  });
});

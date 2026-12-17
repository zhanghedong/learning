import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveSessionTitleFromReply,
  formatTutorElapsed,
  matchesTutorRequest,
  resolveTutorSessionTitle,
} from '../src/components/tutorChatFrame.ts';

test('matches the first acknowledgment by client message ID and later deltas by task ID', () => {
  assert.equal(matchesTutorRequest({ client_msg_id: 'current', task_id: 'task1' }, 'current', ''), true);
  assert.equal(matchesTutorRequest({ task_id: 'task1' }, 'current', 'task1'), true);
  assert.equal(matchesTutorRequest({ client_msg_id: 'current' }, 'current', ''), true);
});

test('ignores account-wide frames from another turn or device', () => {
  assert.equal(matchesTutorRequest({ client_msg_id: 'old', task_id: 'task2' }, 'current', ''), false);
  assert.equal(matchesTutorRequest({ task_id: 'task2' }, 'current', 'task1'), false);
  assert.equal(matchesTutorRequest({ client_msg_id: 'current', task_id: 'task2' }, 'current', 'task1'), false);
  assert.equal(matchesTutorRequest({ task_id: 'task1' }, '', 'task1'), false);
  assert.equal(matchesTutorRequest({}, 'current', ''), false);
});

test('formats elapsed thinking and streaming durations cleanly', () => {
  assert.equal(formatTutorElapsed(-500), '0 秒');
  assert.equal(formatTutorElapsed(0), '0 秒');
  assert.equal(formatTutorElapsed(999), '0 秒');
  assert.equal(formatTutorElapsed(1000), '1 秒');
  assert.equal(formatTutorElapsed(59_900), '59 秒');
  assert.equal(formatTutorElapsed(60_000), '1 分 00 秒');
  assert.equal(formatTutorElapsed(65_400), '1 分 05 秒');
  assert.equal(formatTutorElapsed(125_000), '2 分 05 秒');
});

test('derives clean titles from AI replies for image-only sessions', () => {
  assert.equal(
    deriveSessionTitleFromReply('### 二次函数顶点坐标\n已知 $y = x^2 - 4x + 3$'),
    '二次函数顶点坐标',
  );
  assert.equal(
    deriveSessionTitleFromReply('好的，我们一起来看这道题！\n已知 $\\triangle ABC$ 中，$\\angle A = 60^\\circ$，求证 $AB = AC$。'),
    '已知 △ABC 中，∠A = 60°，求证 AB…',
  );
  assert.equal(
    deriveSessionTitleFromReply('**题目解析**：解方程 $\\frac{x+1}{2} = 3$'),
    '题目解析：解方程 x+1/2 = 3',
  );
  assert.equal(
    resolveTutorSessionTitle({ title: '图片提问', preview: '### 勾股定理求斜边长\n已知直角边 3 和 4' }),
    '勾股定理求斜边长',
  );
  assert.equal(
    resolveTutorSessionTitle({ title: '我的物理错题', preview: '### 牛顿第二定律' }),
    '我的物理错题',
  );
  assert.equal(
    resolveTutorSessionTitle({ title: '图片提问', preview: '<svg><circle/></svg>' }),
    '图片提问',
  );
});

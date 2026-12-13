import assert from 'node:assert/strict';
import test from 'node:test';
import { computeKeyboardHideScrollPlan, tutorBottomTarget, TutorScrollFollow } from '../src/components/tutorScrollFollow.ts';

const position = (offset: number, bottomOffset = 500) => ({ offset, bottomOffset });

function pauseFollow(follow: TutorScrollFollow) {
  follow.beginDrag(position(500));
  follow.scroll(position(485));
  follow.endDrag(position(485));
}

test('blocks a queued follow as soon as the user starts dragging and stays paused while the reply grows', () => {
  const follow = new TutorScrollFollow();
  assert.equal(follow.shouldFollow, true);

  follow.beginDrag(position(500));
  assert.equal(follow.shouldFollow, false);
  follow.scroll(position(499));
  follow.scroll(position(498));
  follow.endDrag(position(485));
  assert.equal(follow.paused, true);

  follow.scroll(position(485, 690));
  follow.scroll(position(685, 690));
  assert.equal(follow.shouldFollow, false);
  assert.equal(follow.paused, true);
});

test('resumes when the user drags or flings back to the latest reply', () => {
  const follow = new TutorScrollFollow();
  pauseFollow(follow);

  follow.beginDrag(position(485, 800));
  follow.endDrag(position(620, 800));
  assert.equal(follow.shouldFollow, false);
  follow.beginMomentum();
  follow.scroll(position(790, 800));
  assert.equal(follow.shouldFollow, false);
  follow.endMomentum(position(800, 800));
  assert.equal(follow.shouldFollow, true);
  assert.equal(follow.paused, false);

  pauseFollow(follow);
  follow.beginDrag(position(485));
  follow.endDrag(position(500));
  assert.equal(follow.shouldFollow, true);
});

test('ignores overscroll at the bottom and a drag without movement', () => {
  const follow = new TutorScrollFollow();
  follow.beginDrag(position(500));
  follow.scroll(position(521));
  follow.endDrag(position(521));
  follow.beginMomentum();
  follow.endMomentum(position(500));
  assert.equal(follow.shouldFollow, true);

  pauseFollow(follow);
  follow.beginDrag(position(485));
  follow.endDrag(position(485));
  assert.equal(follow.shouldFollow, false);
});

test('a predicted iOS fling keeps pending layout from scrolling before momentum starts', () => {
  const follow = new TutorScrollFollow();
  follow.beginDrag(position(500));
  follow.schedule(false, () => assert.fail('must yield to the gesture'));
  follow.endDrag(position(500, 528), true);

  assert.equal(follow.shouldFollow, false);
  assert.equal(follow.takePendingLayout(), false);

  follow.beginMomentum();
  follow.endMomentum(position(510, 528));
  assert.equal(follow.takePendingLayout(), true);
  assert.equal(follow.takePendingLayout(), false);
});

test('a new send or jump to the latest reply resets the pause and ignores events from the old drag', () => {
  const follow = new TutorScrollFollow();
  pauseFollow(follow);
  follow.beginMomentum();
  follow.reset();
  follow.scroll(position(430, 650));
  follow.endMomentum(position(425, 650));
  assert.equal(follow.shouldFollow, true);
  assert.equal(follow.paused, false);
});

test('touching the list to stop momentum preserves the current follow intent', () => {
  const follow = new TutorScrollFollow();
  follow.beginDrag(position(500));
  follow.endDrag(position(500));
  follow.beginMomentum();
  assert.equal(follow.shouldFollow, false);
  follow.interruptMomentum();
  assert.equal(follow.shouldFollow, true);

  pauseFollow(follow);
  follow.beginMomentum();
  follow.interruptMomentum();
  assert.equal(follow.shouldFollow, false);
  assert.equal(follow.paused, true);
});

test('computeKeyboardHideScrollPlan glides list smoothly when keyboard dismiss shrinks bottom padding', () => {
  const plan = computeKeyboardHideScrollPlan({
    currentLift: 280,
    currentPaddingBottom: 468,
    nextPaddingBottom: 188,
    contentHeight: 1452,
    listHeight: 852,
    currentOffset: 600,
    hasMessages: true,
    reduceMotion: false,
  });
  assert.deepEqual(plan, {
    shouldAnimate: true,
    fromOffset: 600,
    toOffset: 320,
    holdPaddingBottom: 468,
  });

  // When scrolled far above the new max offset, no movement is needed.
  const scrolledUp = computeKeyboardHideScrollPlan({
    currentLift: 280,
    currentPaddingBottom: 468,
    nextPaddingBottom: 188,
    contentHeight: 1452,
    listHeight: 852,
    currentOffset: 120,
    hasMessages: true,
    reduceMotion: false,
  });
  assert.equal(scrolledUp.shouldAnimate, false);
  assert.equal(scrolledUp.holdPaddingBottom, 0);

  // Respects reduced motion.
  const reduced = computeKeyboardHideScrollPlan({
    currentLift: 280,
    currentPaddingBottom: 468,
    nextPaddingBottom: 188,
    contentHeight: 1452,
    listHeight: 852,
    currentOffset: 600,
    hasMessages: true,
    reduceMotion: true,
  });
  assert.equal(reduced.shouldAnimate, false);
});

test('bottom bounce, shrinking content and small height fluctuations need no scroll command', () => {
  const follow = new TutorScrollFollow();
  follow.beginDrag(position(450));
  follow.endDrag(position(515));
  assert.equal(follow.takePendingLayout(), false);
  follow.beginMomentum();
  follow.endMomentum(position(500));
  assert.equal(follow.takePendingLayout(), false);
  for (const offset of [498, 499.5, 500, 515, 850]) {
    assert.equal(tutorBottomTarget(position(offset)), null);
  }
  assert.equal(tutorBottomTarget(position(500, 525)), 525);
  assert.equal(tutorBottomTarget(position(-20, 0)), null);
});

test('layout bursts share one frame and pending requests yield to touch and momentum', (t) => {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  const oldRequest = globalThis.requestAnimationFrame;
  const oldCancel = globalThis.cancelAnimationFrame;
  t.after(() => {
    globalThis.requestAnimationFrame = oldRequest;
    globalThis.cancelAnimationFrame = oldCancel;
  });
  globalThis.requestAnimationFrame = (fn) => {
    frames.set(++id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (key) => {
    if (key != null) frames.delete(key);
  };
  const flush = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(fn => fn(0));
  };
  const follow = new TutorScrollFollow();
  const calls: [number, boolean][] = [];
  let bottom = 500;
  const schedule = (animate = false) => follow.schedule(animate, animated => {
    calls.push([bottom, animated]);
  });
  schedule();
  schedule(true);
  bottom = 550;
  schedule();
  assert.equal(frames.size, 1);
  flush();
  assert.deepEqual(calls, [[550, true]]);

  schedule();
  follow.beginDrag(position(550, 550));
  flush();
  follow.endDrag(position(550, 550));
  if (follow.takePendingLayout()) schedule();
  follow.beginMomentum();
  bottom = 600;
  schedule();
  flush();
  assert.equal(calls.length, 1);
  follow.endMomentum(position(550, 600));
  if (follow.takePendingLayout()) schedule();
  flush();
  assert.deepEqual(calls, [[550, true], [600, false]]);
  assert.equal(follow.takePendingLayout(), false);

  schedule();
  follow.reset();
  flush();
  pauseFollow(follow);
  schedule();
  flush();
  assert.equal(calls.length, 2);
});

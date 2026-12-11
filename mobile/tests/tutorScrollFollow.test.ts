import assert from 'node:assert/strict';
import test from 'node:test';
import { computeKeyboardHideScrollPlan, TutorScrollFollow } from '../src/components/tutorScrollFollow.ts';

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

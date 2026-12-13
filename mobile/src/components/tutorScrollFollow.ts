const SCROLL_INTENT_DISTANCE = 2;
const RETURN_TO_BOTTOM_DISTANCE = 16;

type ScrollPosition = { offset: number; bottomOffset: number };

export class TutorScrollFollow {
  private following = true;
  private frame: number | null = null;
  private animate = false;
  private pendingLayout = false;

  // Resolve the destination from the latest measurements once per frame.
  schedule(animated: boolean, run: (animated: boolean) => void) {
    if (!this.following) return;
    if (!this.shouldFollow) {
      this.pendingLayout = true;
      return;
    }
    this.animate ||= animated;
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const animate = this.animate;
      this.animate = false;
      if (this.shouldFollow) run(animate);
    });
  }

  cancelFrame() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.animate = false;
  }

  // Only catch up if a layout actually changed while touch scrolling.
  takePendingLayout() {
    if (this.following && !this.shouldFollow) return false;
    const pending = this.pendingLayout;
    this.pendingLayout = false;
    return pending && this.shouldFollow;
  }

  private gesture: { phase: 'drag' | 'released' | 'momentum'; anchor: number } | null = null;

  get shouldFollow() {
    return this.following && this.gesture?.phase !== 'drag' && this.gesture?.phase !== 'momentum';
  }

  get paused() {
    return !this.following;
  }

  reset() {
    this.cancelFrame();
    this.pendingLayout = false;
    this.following = true;
    this.gesture = null;
  }

  beginDrag(position: ScrollPosition) {
    this.pendingLayout = this.frame !== null;
    this.cancelFrame();
    this.gesture = { phase: 'drag', anchor: this.clampOffset(position) };
  }

  scroll(position: ScrollPosition) {
    const gesture = this.gesture;
    if (!gesture || gesture.phase === 'released') return;
    const offset = this.clampOffset(position);

    if (this.following) {
      gesture.anchor = Math.max(gesture.anchor, offset);
      if (gesture.anchor - offset < SCROLL_INTENT_DISTANCE) return;
      this.following = false;
      gesture.anchor = offset;
    } else {
      gesture.anchor = Math.min(gesture.anchor, offset);
    }
  }

  endDrag(position: ScrollPosition, expectsMomentum = false) {
    if (this.gesture?.phase !== 'drag') return;
    if (expectsMomentum) {
      this.scroll(position);
      this.gesture.phase = 'momentum';
      return;
    }
    this.finishMovement(position);
    this.gesture.phase = 'released';
  }

  beginMomentum() {
    if (this.gesture?.phase !== 'released') return;
    this.pendingLayout ||= this.frame !== null;
    this.cancelFrame();
    this.gesture.phase = 'momentum';
  }

  interruptMomentum() {
    if (this.gesture?.phase === 'momentum') this.gesture = null;
  }

  endMomentum(position: ScrollPosition) {
    if (this.gesture?.phase !== 'momentum') return;
    this.finishMovement(position);
    this.interruptMomentum();
  }

  private finishMovement(position: ScrollPosition) {
    this.scroll(position);
    const offset = this.clampOffset(position);
    if (
      !this.following &&
      this.gesture &&
      offset - this.gesture.anchor >= SCROLL_INTENT_DISTANCE &&
      position.bottomOffset - offset <= RETURN_TO_BOTTOM_DISTANCE
    ) {
      this.following = true;
      this.gesture.anchor = offset;
    }
  }

  private clampOffset({ offset, bottomOffset }: ScrollPosition) {
    return Math.min(Math.max(offset, 0), bottomOffset);
  }
}

// Native scrolling already clamps shrinking content and settles overscroll.
// Never fight that bounce or chase sub-pixel WebView measurement changes.
export function tutorBottomTarget({ offset, bottomOffset }: ScrollPosition) {
  return bottomOffset > 0 && bottomOffset - Math.max(0, offset) > 2 ? bottomOffset : null;
}

export interface KeyboardHideScrollInput {
  currentLift: number;
  currentPaddingBottom: number;
  nextPaddingBottom: number;
  contentHeight: number;
  listHeight: number;
  currentOffset: number;
  hasMessages: boolean;
  reduceMotion: boolean;
}

export interface KeyboardHideScrollPlan {
  shouldAnimate: boolean;
  fromOffset: number;
  toOffset: number;
  holdPaddingBottom: number;
}

export function computeKeyboardHideScrollPlan({
  currentLift,
  currentPaddingBottom,
  nextPaddingBottom,
  contentHeight,
  listHeight,
  currentOffset,
  hasMessages,
  reduceMotion,
}: KeyboardHideScrollInput): KeyboardHideScrollPlan {
  const paddingDrop = Math.max(0, currentPaddingBottom - nextPaddingBottom);
  const nextMaxOffset = Math.max(0, contentHeight - paddingDrop - listHeight);
  const shouldAnimate =
    !reduceMotion &&
    hasMessages &&
    currentLift > 1 &&
    paddingDrop > 0 &&
    currentOffset > nextMaxOffset + 0.5;

  if (!shouldAnimate) {
    return {
      shouldAnimate: false,
      fromOffset: currentOffset,
      toOffset: currentOffset,
      holdPaddingBottom: 0,
    };
  }

  return {
    shouldAnimate: true,
    fromOffset: currentOffset,
    toOffset: nextMaxOffset,
    holdPaddingBottom: currentPaddingBottom,
  };
}

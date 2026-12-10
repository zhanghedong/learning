const SCROLL_INTENT_DISTANCE = 2;
const RETURN_TO_BOTTOM_DISTANCE = 16;

type ScrollPosition = { offset: number; bottomOffset: number };

export class TutorScrollFollow {
  private following = true;
  private gesture: { phase: 'drag' | 'released' | 'momentum'; anchor: number } | null = null;

  get shouldFollow() {
    return this.following && this.gesture?.phase !== 'drag' && this.gesture?.phase !== 'momentum';
  }

  get paused() {
    return !this.following;
  }

  reset() {
    this.following = true;
    this.gesture = null;
  }

  beginDrag(position: ScrollPosition) {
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

  endDrag(position: ScrollPosition) {
    if (this.gesture?.phase !== 'drag') return;
    this.finishMovement(position);
    this.gesture.phase = 'released';
  }

  beginMomentum() {
    if (this.gesture?.phase === 'released') this.gesture.phase = 'momentum';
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

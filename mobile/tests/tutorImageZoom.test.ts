import assert from 'node:assert/strict';
import test from 'node:test';
import { boundImageOffset, pinchImageOffset } from '../src/components/tutorImageZoom.ts';

test('centers a fitting image and bounds dragging to the enlarged image edges', () => {
  assert.equal(boundImageOffset(100, 300, 400, 1), 0);
  assert.equal(boundImageOffset(100, 300, 400, 1.5), 25);
  assert.equal(boundImageOffset(-100, 300, 400, 1.5), -25);
  assert.equal(boundImageOffset(12, 300, 400, 1.5), 12);
});

test('keeps the same image point between the fingers as the pinch moves and scales', () => {
  assert.equal(pinchImageOffset(0, 400, 250, 260, 2), -40);
  assert.equal(pinchImageOffset(-40, 400, 260, 250, 0.5), 0);
});

test('reclamps an enlarged image when the preview resizes', () => {
  assert.equal(boundImageOffset(30, 300, 400, 2), 30);
  assert.equal(boundImageOffset(30, 260, 500, 2), 10);
});

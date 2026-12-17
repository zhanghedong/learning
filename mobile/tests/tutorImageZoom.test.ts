import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boundImageOffset,
  isDownloadableImageUri,
  isSvgDataUri,
  parseSvgIntrinsicSize,
  pinchImageOffset,
} from '../src/components/tutorImageZoom.ts';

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

test('identifies SVG data URIs vs downloadable remote image URLs and parses SVG dimensions', () => {
  const viewBoxSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><rect width="320" height="240"/></svg>')}`;
  const whSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="500px" height="250px"></svg>')}`;
  const pctSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"></svg>')}`;

  assert.equal(isSvgDataUri(viewBoxSvg), true);
  assert.equal(isDownloadableImageUri(viewBoxSvg), false);
  assert.equal(isSvgDataUri('https://cdn.example.com/a.jpg'), false);
  assert.equal(isDownloadableImageUri('https://cdn.example.com/a.jpg'), true);

  assert.deepEqual(parseSvgIntrinsicSize(viewBoxSvg), { width: 320, height: 240 });
  assert.deepEqual(parseSvgIntrinsicSize(whSvg), { width: 500, height: 250 });
  assert.equal(parseSvgIntrinsicSize(pctSvg), null);
  assert.equal(parseSvgIntrinsicSize('https://cdn.example.com/a.jpg'), null);
});

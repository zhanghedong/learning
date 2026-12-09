export function boundImageOffset(offset: number, imageSize: number, viewportSize: number, zoom: number) {
  'worklet';
  const limit = Math.max(0, (imageSize * zoom - viewportSize) / 2);
  return Math.max(-limit, Math.min(limit, offset));
}

export function pinchImageOffset(
  offset: number,
  viewportSize: number,
  startFocal: number,
  currentFocal: number,
  zoomRatio: number,
) {
  'worklet';
  const center = viewportSize / 2;
  return currentFocal - center - (startFocal - center - offset) * zoomRatio;
}

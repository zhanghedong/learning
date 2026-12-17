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

export function isSvgDataUri(uri: string): boolean {
  return /^data:image\/svg\+xml,/i.test(uri);
}

export function isDownloadableImageUri(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}

export function parseSvgIntrinsicSize(uri: string): { width: number; height: number } | null {
  if (!isSvgDataUri(uri)) return null;
  let source: string;
  try {
    source = decodeURIComponent(uri.slice(uri.indexOf(',') + 1));
  } catch {
    return null;
  }
  const tagMatch = source.match(/<svg\b([^>]*)>/i);
  if (!tagMatch) return null;
  const attrs = tagMatch[1];

  const viewBoxMatch = attrs.match(/\bviewBox\s*=\s*["']\s*[-+]?(?:\d+\.?\d*|\.\d+)\s+[-+]?(?:\d+\.?\d*|\.\d+)\s+([-+]?(?:\d+\.?\d*|\.\d+))\s+([-+]?(?:\d+\.?\d*|\.\d+))\s*["']/i);
  if (viewBoxMatch) {
    const width = Number(viewBoxMatch[1]);
    const height = Number(viewBoxMatch[2]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }

  const widthMatch = attrs.match(/\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i);
  if (widthMatch && heightMatch) {
    const width = Number(widthMatch[1]);
    const height = Number(heightMatch[1]);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }

  return null;
}

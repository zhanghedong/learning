const updateBase = 'https://review.studynote.me/downloads/android';

export type AndroidRelease = {
  versionCode: number;
  versionName: string;
  notes: string;
  downloadUrl: string;
};

export function describeAndroidUpdate(notes: string) {
  const characters = Array.from(notes);
  const summary = characters.length > 180 ? `${characters.slice(0, 180).join('')}…` : notes;
  const instructions = '下载完成后，打开 APK 并按 Android 系统提示确认安装。';
  return summary ? `${summary}\n\n${instructions}` : instructions;
}

export function findAndroidUpdate(data: unknown, installedBuild: number): AndroidRelease | null {
  if (!Number.isSafeInteger(installedBuild) || installedBuild < 1) {
    throw new Error('无法读取当前构建号。');
  }
  if (typeof data !== 'object' || data === null) {
    throw new Error('更新信息格式不正确。');
  }
  const { versionCode, versionName, notes } = data as Record<string, unknown>;
  if (
    typeof versionCode !== 'number' || !Number.isSafeInteger(versionCode)
    || versionCode < 1 || versionCode > 2_100_000_000
    || typeof versionName !== 'string' || !versionName.trim() || versionName.length > 64
    || typeof notes !== 'string' || notes.length > 2000
  ) {
    throw new Error('更新信息格式不正确。');
  }
  if (versionCode <= installedBuild) return null;
  return {
    versionCode,
    versionName: versionName.trim(),
    notes: notes.trim(),
    downloadUrl: `${updateBase}/review-${versionCode}.apk`,
  };
}

export async function checkAndroidUpdate(installedBuild: number, signal: AbortSignal) {
  const response = await fetch(`${updateBase}/latest.json`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('暂时无法检查更新，请稍后重试。');
  return findAndroidUpdate(await response.json(), installedBuild);
}

import { Directory, File, Paths } from 'expo-file-system';
import { hashScope } from '../crypto/keys';

function mediaScopeDir(scope: string): Directory {
  return new Directory(Paths.cache, 'private-chat-media', hashScope(scope));
}

function mediaRoomDir(scope: string, roomId: string): Directory {
  const safeRoom = roomId.replace(/[^A-Za-z0-9_-]/g, '_');
  return new Directory(mediaScopeDir(scope), safeRoom);
}

function tempPlaybackDir(scope: string): Directory {
  return new Directory(Paths.cache, 'private-chat-tmp', hashScope(scope));
}

export function getCachedEncFile(scope: string, roomId: string, mediaId: string): File {
  const safeId = mediaId.replace(/[^A-Za-z0-9_-]/g, '_');
  const dir = mediaRoomDir(scope, roomId);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return new File(dir, `${safeId}.enc`);
}

export async function readCachedEncBytes(
  scope: string,
  roomId: string,
  mediaId: string,
): Promise<Uint8Array | null> {
  const file = getCachedEncFile(scope, roomId, mediaId);
  if (!file.exists) return null;
  return file.bytes();
}

export async function writeCachedEncBytes(
  scope: string,
  roomId: string,
  mediaId: string,
  bytes: Uint8Array,
): Promise<void> {
  const file = getCachedEncFile(scope, roomId, mediaId);
  file.write(bytes);
}

export async function writeTempPlaybackFile(
  scope: string,
  mediaId: string,
  ext: string,
  plainBytes: Uint8Array,
): Promise<string> {
  const dir = tempPlaybackDir(scope);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const safeId = mediaId.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeExt = ext.replace(/[^A-Za-z0-9]/g, '') || 'bin';
  const file = new File(dir, `${safeId}.${safeExt}`);
  file.write(plainBytes);
  return file.uri;
}

export async function cleanupTempPlaybackFiles(scope: string): Promise<void> {
  try {
    const dir = tempPlaybackDir(scope);
    if (dir.exists) dir.delete();
  } catch {
    // Ignore cleanup errors
  }
}

function sumDirectoryBytes(dir: Directory): number {
  if (!dir.exists) return 0;
  let total = 0;
  try {
    for (const entry of dir.list()) {
      if (entry instanceof Directory) {
        total += sumDirectoryBytes(entry);
      } else if (entry instanceof File) {
        total += entry.size ?? 0;
      }
    }
  } catch {
    // Ignore unreadable entries
  }
  return total;
}

/** Returns total local media cache size (.enc blobs + temporary playback files) in bytes. */
export async function getMediaCacheBytes(scope: string): Promise<number> {
  return sumDirectoryBytes(mediaScopeDir(scope)) + sumDirectoryBytes(tempPlaybackDir(scope));
}

/** 一键清空本地媒体缓存：删除本账号下所有已缓存 .enc 与临时播放文件，不影响云端密文。 */
export async function clearMediaCache(scope: string): Promise<void> {
  for (const dir of [mediaScopeDir(scope), tempPlaybackDir(scope)]) {
    try {
      if (dir.exists) dir.delete();
    } catch {
      // Ignore
    }
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

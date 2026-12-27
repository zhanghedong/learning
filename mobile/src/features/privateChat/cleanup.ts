import { clearLocalPrivateChatCredentials } from './crypto/keys';
import { closeAndDeletePrivateChatDb } from './storage/chatDb';
import { clearMediaCache } from './storage/mediaCache';

export async function cleanupPrivateChatForScope(scope: string): Promise<void> {
  await Promise.all([
    clearLocalPrivateChatCredentials(scope),
    closeAndDeletePrivateChatDb(scope),
    clearMediaCache(scope),
  ]);
}

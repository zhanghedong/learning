import { File } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { ApiError } from '../../../api/client';
import { accountScope } from '../../../storage/progressStore';
import {
  completeMediaUpload,
  createKeysApi,
  downloadEncryptedBlob,
  enterRoomApi,
  fetchEventsApi,
  fetchMediaDownloadUrl,
  fetchPortal,
  fetchRoomState,
  getReceiptApi,
  initKeysSilentApi,
  listDevicesApi,
  markRoomReadApi,
  recallMessageApi,
  requestReauth,
  reserveMediaUploadUrl,
  resetKeysApi,
  revokeDeviceApi,
  revokeRoomGrantApi,
  rewrapBackupApi,
  sendMessageApi,
  uploadEncryptedFile,
} from '../api/chatApi';
import { PrivateChatSocket } from '../api/chatSocket';
import { cleanupPrivateChatForScope } from '../cleanup';
import type { VaultModalMode } from '../components/KeyVaultModal';
import {
  decryptChunkedBytes,
  encryptChunkedBytes,
  expectedCiphertextSize,
  MAX_PLAIN_MEDIA_BYTES,
} from '../crypto/chunkedFile';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  computeSafetyNumber,
  decryptMessageEnvelope,
  deriveRoomKey,
  encryptMessageEnvelope,
  generateIdentityKeyPair,
} from '../crypto/cipher';
import {
  base64UrlToStandardBase64,
  encodeCanonical,
  fromBase64Url,
  generateUuidV4,
  toBase64Url,
  utf8ToBytes,
} from '../crypto/encoding';
import {
  clearStagedIdentity,
  isPeerVerified,
  loadLocalIdentity,
  loadStagedIdentity,
  loadVerifiedMap,
  markPeerVerified,
  saveLocalIdentity,
  saveStagedIdentity,
  type LocalIdentityRecord,
} from '../crypto/keys';
import { decryptVault, encryptVault } from '../crypto/vault';
import {
  applyEventPage,
  getLastAppliedSeq,
  getPeerReadSeq,
  listRoomMessages,
  loadCachedPublicKeys,
  saveLocalPendingMessage,
  updateLocalMessageStatus,
  updatePeerReadSeq,
  upsertPublicKeys,
} from '../storage/chatDb';
import {
  compareSeq,
  computeMaxPeerMessageSeq,
  maxSeq,
} from '../utils/readStatus';
import {
  cleanupTempPlaybackFiles,
  clearMediaCache,
  getCachedEncFile,
  getMediaCacheBytes,
  readCachedEncBytes,
  writeCachedEncBytes,
  writeTempPlaybackFile,
} from '../storage/mediaCache';
import type {
  DecryptedPayload,
  DeviceInfo,
  DisplayMessage,
  EggSurprise,
  Envelope,
  PortalResponse,
  RoomStateResponse,
  StoredMessageRow,
} from '../types';

export type ChatPhase = 'portal' | 'surprise' | 'chat';

async function readLocalUriBytes(uri: string): Promise<Uint8Array> {
  try {
    const bytes = await new File(uri).bytes();
    if (bytes.length > 0) return bytes;
  } catch {
    // Fallback below for content:// or platform-specific URIs
  }
  const resp = await fetch(uri);
  if (!resp.ok) {
    throw new Error(`无法读取本地文件（${resp.status}）`);
  }
  const buf = await resp.arrayBuffer();
  return new Uint8Array(buf);
}

function mapPayloadToDisplayMessage(baseMsg: DisplayMessage, payload: DecryptedPayload): DisplayMessage {
  if (payload.kind === 'text') {
    return { ...baseMsg, kind: 'text', text: payload.text, replyToId: payload.replyToId };
  }
  if (payload.kind === 'image') {
    return {
      ...baseMsg,
      kind: 'image',
      text: null,
      media: payload,
      width: payload.width,
      height: payload.height,
      thumbBase64: payload.thumbBase64,
    };
  }
  if (payload.kind === 'audio') {
    return {
      ...baseMsg,
      kind: 'audio',
      text: null,
      media: payload,
      durationMs: payload.durationMs,
      waveform: payload.waveform,
    };
  }
  return {
    ...baseMsg,
    kind: 'video',
    text: null,
    media: payload,
    width: payload.width,
    height: payload.height,
    durationMs: payload.durationMs,
    thumbBase64: payload.thumbBase64,
  };
}

export function usePrivateChat(base: string, token: string | undefined, userId: string | undefined) {
  const scope = useMemo(() => (base && userId ? accountScope(base, userId) : ''), [base, userId]);

  const [phase, setPhase] = useState<ChatPhase>('portal');
  const [portal, setPortal] = useState<PortalResponse | null>(null);
  const [activeEgg, setActiveEgg] = useState<EggSurprise | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState('');

  const [roomState, setRoomState] = useState<RoomStateResponse | null>(null);
  const [roomGrant, setRoomGrant] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [identity, setIdentity] = useState<LocalIdentityRecord | null>(null);
  const [peerVerified, setPeerVerified] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const [vaultModalMode, setVaultModalMode] = useState<VaultModalMode | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState('');
  const [verifyModalOpen, setVerifyModalOpen] = useState(false);

  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [peerReadSeq, setPeerReadSeq] = useState<string>('0');
  const [appActive, setAppActive] = useState<boolean>(AppState.currentState === 'active');
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [bannerError, setBannerError] = useState('');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [cacheBytes, setCacheBytes] = useState(0);

  const socketRef = useRef<PrivateChatSocket | null>(null);
  const syncingRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const generationRef = useRef(0);
  const myReadSeqRef = useRef<string>('0');
  const inFlightReadSeqRef = useRef<string>('0');
  const pickingMediaRef = useRef(false);

  const applyPeerReadSeq = useCallback(
    (roomId: string, nextSeq: string | undefined) => {
      if (!nextSeq) return;
      setPeerReadSeq((prev) => (compareSeq(nextSeq, prev) > 0 ? nextSeq : prev));
      if (scope) {
        void updatePeerReadSeq(scope, roomId, nextSeq).catch(() => {});
      }
    },
    [scope],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  const lockToPortal = useCallback((reason?: string) => {
    generationRef.current += 1;
    socketRef.current?.close();
    socketRef.current = null;
    myReadSeqRef.current = '0';
    inFlightReadSeqRef.current = '0';
    setRoomGrant(null);
    setRoomState(null);
    setIdentity(null);
    setPeerVerified(false);
    setMessages([]);
    setPeerReadSeq('0');
    setVaultModalMode(null);
    setVerifyModalOpen(false);
    setActiveEgg(null);
    setPhase('portal');
    if (reason) setGateError(reason);
  }, []);

  const handleApiFailure = useCallback(
    async (err: unknown): Promise<boolean> => {
      if (err instanceof ApiError) {
        if (err.status === 403 && err.code === 'device_revoked') {
          if (scope) await cleanupPrivateChatForScope(scope);
          lockToPortal('当前设备授权已失效，请重新登录。');
          return true;
        }
        if (err.status === 403 && err.code === 'room_locked') {
          lockToPortal('会话已超时，请重新输入口令。');
          return true;
        }
      }
      return false;
    },
    [lockToPortal, scope],
  );

  // Load portal metadata on mount
  useEffect(() => {
    if (!base || !token) return;
    const ctrl = new AbortController();
    void fetchPortal(base, token, ctrl.signal)
      .then((res) => setPortal(res))
      .catch(() => setPortal({ eligible: true, themeKey: 'default', title: '彩蛋', subtitle: '输入口令开启今日彩蛋' }));
    return () => ctrl.abort();
  }, [base, token]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      generationRef.current += 1;
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, []);

  const safetyNumber = useMemo(() => {
    if (!roomState?.currentKeys.A || !roomState.currentKeys.B) return '';
    return computeSafetyNumber(
      roomState.roomId,
      roomState.userAId,
      roomState.currentKeys.A.keyVersion,
      roomState.currentKeys.A.publicKey,
      roomState.userBId,
      roomState.currentKeys.B.keyVersion,
      roomState.currentKeys.B.publicKey,
    );
  }, [roomState]);

  const decryptStoredRows = useCallback(
    async (
      rows: StoredMessageRow[],
      state: RoomStateResponse,
      idRec: LocalIdentityRecord,
      currentScope: string,
    ): Promise<DisplayMessage[]> => {
      const pkMap = await loadCachedPublicKeys(currentScope);
      if (state.currentKeys.A) {
        pkMap.set(`${state.userAId}:${state.currentKeys.A.keyVersion}`, state.currentKeys.A.publicKey);
      }
      if (state.currentKeys.B) {
        pkMap.set(`${state.userBId}:${state.currentKeys.B.keyVersion}`, state.currentKeys.B.publicKey);
      }
      const mySkMap = new Map<number, string>();
      mySkMap.set(idRec.keyVersion, idRec.sk);
      for (const a of idRec.archivedKeys) {
        mySkMap.set(a.keyVersion, a.sk);
      }
      const iAmA = state.myUserId === state.userAId;
      const roomKeyCache = new Map<string, Uint8Array>();

      return rows.map((row): DisplayMessage => {
        const baseMsg: DisplayMessage = {
          messageId: row.messageId,
          roomId: row.roomId,
          senderId: row.senderId,
          isMine: row.senderId === state.myUserId,
          keyVersionA: row.keyVersionA,
          keyVersionB: row.keyVersionB,
          seq: row.seq,
          createdAt: row.createdAt,
          recalledAt: row.recalledAt,
          status: row.status,
          kind: 'text',
          text: null,
        };
        if (row.recalledAt !== null || row.status === 'recalled') {
          return { ...baseMsg, status: 'recalled', text: null };
        }
        if (!row.envelopeJson) {
          return { ...baseMsg, status: 'unrecoverable', text: null };
        }

        // Locally queued pre-join messages encrypted with sender's own key until peer joins.
        if (row.status === 'waiting_peer' && row.keyVersionA === 0 && row.keyVersionB === 0) {
          try {
            const selfKey = hkdf(
              sha256,
              fromBase64Url(idRec.sk),
              utf8ToBytes(state.roomId),
              encodeCanonical(['self-queue-v1', state.myUserId]),
              32,
            );
            const env = JSON.parse(row.envelopeJson) as Envelope;
            const payload = decryptMessageEnvelope(
              selfKey,
              {
                roomId: row.roomId,
                senderId: row.senderId,
                messageId: row.messageId,
                keyVersionA: 0,
                keyVersionB: 0,
                mediaId: row.mediaId,
              },
              env,
            );
            return mapPayloadToDisplayMessage(baseMsg, payload);
          } catch {
            return { ...baseMsg, status: 'decrypt_failed', text: null };
          }
        }

        const myVer = iAmA ? row.keyVersionA : row.keyVersionB;
        const peerVer = iAmA ? row.keyVersionB : row.keyVersionA;
        const mySk = mySkMap.get(myVer);
        const pkA = pkMap.get(`${state.userAId}:${row.keyVersionA}`);
        const pkB = pkMap.get(`${state.userBId}:${row.keyVersionB}`);
        if (!mySk || !pkA || !pkB) {
          return { ...baseMsg, status: 'unrecoverable', text: null };
        }

        try {
          const cacheKey = `${row.keyVersionA}:${row.keyVersionB}`;
          let rk = roomKeyCache.get(cacheKey);
          if (!rk) {
            const peerPk = iAmA ? pkB : pkA;
            rk = deriveRoomKey(
              mySk,
              peerPk,
              state.roomId,
              state.userAId,
              row.keyVersionA,
              pkA,
              state.userBId,
              row.keyVersionB,
              pkB,
            );
            roomKeyCache.set(cacheKey, rk);
          }
          const env = JSON.parse(row.envelopeJson) as Envelope;
          const payload = decryptMessageEnvelope(
            rk,
            {
              roomId: row.roomId,
              senderId: row.senderId,
              messageId: row.messageId,
              keyVersionA: row.keyVersionA,
              keyVersionB: row.keyVersionB,
              mediaId: row.mediaId,
            },
            env,
          );
          if (payload.kind === 'text') {
            return { ...baseMsg, kind: 'text', text: payload.text, replyToId: payload.replyToId };
          }
          if (payload.kind === 'image') {
            return {
              ...baseMsg,
              kind: 'image',
              text: null,
              media: payload,
              width: payload.width,
              height: payload.height,
              thumbBase64: payload.thumbBase64,
            };
          }
          if (payload.kind === 'audio') {
            return {
              ...baseMsg,
              kind: 'audio',
              text: null,
              media: payload,
              durationMs: payload.durationMs,
              waveform: payload.waveform,
            };
          }
          return {
            ...baseMsg,
            kind: 'video',
            text: null,
            media: payload,
            width: payload.width,
            height: payload.height,
            durationMs: payload.durationMs,
            thumbBase64: payload.thumbBase64,
          };
        } catch {
          return { ...baseMsg, status: 'decrypt_failed', text: null };
        }
      });
    },
    [],
  );

  const reloadMessages = useCallback(
    async (state: RoomStateResponse, idRec: LocalIdentityRecord) => {
      if (!scope) return;
      const rows = await listRoomMessages(scope, state.roomId, 2000);
      const decrypted = await decryptStoredRows(rows, state, idRec, scope);
      setMessages(decrypted);
    },
    [decryptStoredRows, scope],
  );

  const flushWaitingPeerMessages = useCallback(
    async (state: RoomStateResponse, grant: string, idRec: LocalIdentityRecord) => {
      if (!base || !token || !scope || !state.currentKeys.A || !state.currentKeys.B) return;
      const rows = await listRoomMessages(scope, state.roomId, 200);
      const waiting = rows.filter(
        (r) => r.status === 'waiting_peer' && r.keyVersionA === 0 && r.keyVersionB === 0 && r.envelopeJson,
      );
      if (waiting.length === 0) return;

      const selfKey = hkdf(
        sha256,
        fromBase64Url(idRec.sk),
        utf8ToBytes(state.roomId),
        encodeCanonical(['self-queue-v1', state.myUserId]),
        32,
      );
      const kvA = state.currentKeys.A.keyVersion;
      const kvB = state.currentKeys.B.keyVersion;
      const pkA = state.currentKeys.A.publicKey;
      const pkB = state.currentKeys.B.publicKey;
      const iAmA = state.myUserId === state.userAId;
      const rk = deriveRoomKey(
        idRec.sk,
        iAmA ? pkB : pkA,
        state.roomId,
        state.userAId,
        kvA,
        pkA,
        state.userBId,
        kvB,
        pkB,
      );

      for (const row of waiting) {
        try {
          const oldEnv = JSON.parse(row.envelopeJson!) as Envelope;
          let payload = decryptMessageEnvelope(
            selfKey,
            {
              roomId: row.roomId,
              senderId: row.senderId,
              messageId: row.messageId,
              keyVersionA: 0,
              keyVersionB: 0,
              mediaId: row.mediaId,
            },
            oldEnv,
          );
          let finalMediaId: string | null = null;
          if (payload.kind !== 'text') {
            const cachedEnc = await readCachedEncBytes(scope, state.roomId, payload.mediaId);
            if (!cachedEnc) {
              await updateLocalMessageStatus(scope, row.messageId, 'failed');
              continue;
            }
            const plainBytes = decryptChunkedBytes(
              cachedEnc,
              state.roomId,
              payload.mediaId,
              payload.fileKey,
              payload.baseNonce,
              payload.size,
              payload.sha256,
            );
            const expectedCtSize = expectedCiphertextSize(plainBytes.length);
            const reserved = await reserveMediaUploadUrl(base, token, grant, state.roomId, expectedCtSize);
            const encrypted = encryptChunkedBytes(plainBytes, state.roomId, reserved.mediaId);
            await writeCachedEncBytes(scope, state.roomId, reserved.mediaId, encrypted.ciphertext);
            const encFile = getCachedEncFile(scope, state.roomId, reserved.mediaId);
            await uploadEncryptedFile(reserved.putUrl, reserved.requiredHeaders, encFile);
            await completeMediaUpload(base, token, grant, state.roomId, reserved.mediaId);
            finalMediaId = reserved.mediaId;
            payload = {
              ...payload,
              mediaId: reserved.mediaId,
              fileKey: encrypted.fileKey,
              baseNonce: encrypted.baseNonce,
              sha256: encrypted.sha256,
              size: encrypted.size,
            };
          }
          const realEnv = encryptMessageEnvelope(
            rk,
            {
              roomId: row.roomId,
              senderId: state.myUserId,
              messageId: row.messageId,
              keyVersionA: kvA,
              keyVersionB: kvB,
              mediaId: finalMediaId,
            },
            payload,
          );
          await saveLocalPendingMessage(scope, {
            ...row,
            keyVersionA: kvA,
            keyVersionB: kvB,
            mediaId: finalMediaId,
            envelopeJson: JSON.stringify(realEnv),
            status: 'sending',
          });
          const receipt = await sendMessageApi(base, token, grant, state.roomId, {
            messageId: row.messageId,
            keyVersionA: kvA,
            keyVersionB: kvB,
            mediaId: finalMediaId,
            envelope: realEnv,
          });
          await updateLocalMessageStatus(
            scope,
            row.messageId,
            receipt.recalledAt ? 'recalled' : 'sent',
            receipt.seq,
            receipt.recalledAt,
          );
        } catch {
          await updateLocalMessageStatus(scope, row.messageId, 'failed');
        }
      }
      await reloadMessages(state, idRec);
    },
    [base, reloadMessages, scope, token],
  );

  const syncEvents = useCallback(
    async (state: RoomStateResponse, grant: string, idRec: LocalIdentityRecord) => {
      if (!base || !token || !scope) return;
      if (syncingRef.current) {
        pendingSyncRef.current = true;
        return;
      }
      syncingRef.current = true;
      const gen = generationRef.current;
      try {
        let afterSeq = await getLastAppliedSeq(scope, state.roomId);
        let untilSeq: string | undefined;
        let sawIdentityChanged = false;

        for (let guard = 0; guard < 20; guard++) {
          if (gen !== generationRef.current) return;
          const page = await fetchEventsApi(base, token, grant, state.roomId, afterSeq, untilSeq, 50);
          if (gen !== generationRef.current) return;
          if (page.peerReadSeq) {
            applyPeerReadSeq(state.roomId, page.peerReadSeq);
          }
          if (!untilSeq) untilSeq = page.untilSeq;
          if (page.events.length > 0 || page.nextAfterSeq !== afterSeq) {
            const { identityChanged } = await applyEventPage(
              scope,
              state.roomId,
              page.events,
              page.publicKeys,
              page.nextAfterSeq,
            );
            if (identityChanged) sawIdentityChanged = true;
          }
          if (!page.hasMore || page.nextAfterSeq === afterSeq) break;
          afterSeq = page.nextAfterSeq;
        }

        if (gen !== generationRef.current) return;
        let latestState = state;
        if (sawIdentityChanged) {
          latestState = await fetchRoomState(base, token, grant, state.roomId);
          setRoomState(latestState);
          applyPeerReadSeq(latestState.roomId, latestState.peerReadSeq);
          if (latestState.myReadSeq) {
            myReadSeqRef.current = maxSeq(myReadSeqRef.current, latestState.myReadSeq);
          }
          if (latestState.currentKeys.A && latestState.currentKeys.B) {
            const verifiedMap = await loadVerifiedMap(scope);
            if (!verifiedMap[latestState.roomId]) {
              await markPeerVerified(scope, {
                roomId: latestState.roomId,
                userAId: latestState.userAId,
                keyVersionA: latestState.currentKeys.A.keyVersion,
                pkA: latestState.currentKeys.A.publicKey,
                userBId: latestState.userBId,
                keyVersionB: latestState.currentKeys.B.keyVersion,
                pkB: latestState.currentKeys.B.publicKey,
                verifiedAt: Math.floor(Date.now() / 1000),
              });
              setPeerVerified(true);
              await flushWaitingPeerMessages(latestState, grant, idRec);
            } else {
              const ok = await isPeerVerified(
                scope,
                latestState.roomId,
                latestState.userAId,
                latestState.currentKeys.A.keyVersion,
                latestState.currentKeys.A.publicKey,
                latestState.userBId,
                latestState.currentKeys.B.keyVersion,
                latestState.currentKeys.B.publicKey,
              );
              setPeerVerified(ok);
              if (ok) await flushWaitingPeerMessages(latestState, grant, idRec);
            }
          }
        }
        await reloadMessages(latestState, idRec);
      } catch (err) {
        const handled = await handleApiFailure(err);
        if (!handled) {
          setBannerError(err instanceof Error ? err.message : '同步消息失败');
        }
      } finally {
        syncingRef.current = false;
        if (pendingSyncRef.current && gen === generationRef.current) {
          pendingSyncRef.current = false;
          void syncEvents(state, grant, idRec);
        }
      }
    },
    [applyPeerReadSeq, base, handleApiFailure, reloadMessages, scope, token],
  );

  const connectSocket = useCallback(
    (state: RoomStateResponse, grant: string, idRec: LocalIdentityRecord) => {
      if (!base || !token) return;
      socketRef.current?.close();
      const sock = new PrivateChatSocket(base, token, grant, {
        onChanged: () => {
          void syncEvents(state, grant, idRec);
        },
        onReadReceipt: (rid, uid, lastReadSeq) => {
          if (rid !== state.roomId) return;
          if (uid === state.myUserId) {
            myReadSeqRef.current = maxSeq(myReadSeqRef.current, lastReadSeq);
          } else {
            applyPeerReadSeq(rid, lastReadSeq);
          }
        },
        onGrantRejected: () => {
          lockToPortal('会话已超时，请重新输入口令。');
        },
        onStatusChange: (connected) => setWsConnected(connected),
      });
      socketRef.current = sock;
      sock.connect();
    },
    [applyPeerReadSeq, base, lockToPortal, syncEvents, token],
  );

  const finishUnlock = useCallback(
    async (state: RoomStateResponse, grant: string, idRec: LocalIdentityRecord) => {
      setIdentity(idRec);
      setVaultModalMode(null);
      setVaultError('');
      if (state.myReadSeq) {
        myReadSeqRef.current = maxSeq(myReadSeqRef.current, state.myReadSeq);
      }
      if (scope) {
        const cachedPeerRead = await getPeerReadSeq(scope, state.roomId).catch(() => '0');
        const initialPeerRead = maxSeq(cachedPeerRead, state.peerReadSeq);
        applyPeerReadSeq(state.roomId, initialPeerRead);
      } else if (state.peerReadSeq) {
        applyPeerReadSeq(state.roomId, state.peerReadSeq);
      }
      if (scope) {
        const keysToCache = [state.currentKeys.A, state.currentKeys.B].filter(Boolean) as Array<{
          userId: string;
          keyVersion: number;
          publicKey: string;
        }>;
        await upsertPublicKeys(scope, keysToCache).catch(() => {});
      }
      if (state.currentKeys.A && state.currentKeys.B && scope) {
        const verifiedMap = await loadVerifiedMap(scope);
        const existingRec = verifiedMap[state.roomId];
        if (!existingRec) {
          // WhatsApp/Signal TOFU: silently trust initial peer key on first encounter so user can chat immediately.
          await markPeerVerified(scope, {
            roomId: state.roomId,
            userAId: state.userAId,
            keyVersionA: state.currentKeys.A.keyVersion,
            pkA: state.currentKeys.A.publicKey,
            userBId: state.userBId,
            keyVersionB: state.currentKeys.B.keyVersion,
            pkB: state.currentKeys.B.publicKey,
            verifiedAt: Math.floor(Date.now() / 1000),
          });
          setPeerVerified(true);
        } else {
          const verified = await isPeerVerified(
            scope,
            state.roomId,
            state.userAId,
            state.currentKeys.A.keyVersion,
            state.currentKeys.A.publicKey,
            state.userBId,
            state.currentKeys.B.keyVersion,
            state.currentKeys.B.publicKey,
          );
          setPeerVerified(verified);
          if (!verified) setVerifyModalOpen(true);
        }
      } else {
        setPeerVerified(false);
      }
      connectSocket(state, grant, idRec);
      await syncEvents(state, grant, idRec);
      if (state.currentKeys.A && state.currentKeys.B) {
        await flushWaitingPeerMessages(state, grant, idRec);
      }
    },
    [applyPeerReadSeq, connectSocket, flushWaitingPeerMessages, scope, syncEvents],
  );

  const enterRoom = useCallback(
    async (code: string) => {
      if (!base || !token || !userId || !scope) return;
      setGateBusy(true);
      setGateError('');
      try {
        const label = Platform.OS === 'ios' ? 'iOS 设备' : 'Android 设备';
        const res = await enterRoomApi(base, token, code, label);
        setRoomState(res);
        setRoomGrant(res.roomGrant);
        setDeviceId(res.deviceId);
        if (res.egg) {
          setActiveEgg(res.egg);
          setPhase('surprise');
        } else {
          setActiveEgg(null);
          setPhase('chat');
        }

        // Check staged key promotion (per spec 3.2 timeout recovery)
        const staged = await loadStagedIdentity(scope);
        if (staged && res.myVault && staged.publicKey === res.myVault.publicKey) {
          const promoted = await saveLocalIdentity(scope, {
            userId,
            deviceId: res.deviceId,
            keyVersion: res.myVault.keyVersion,
            vaultRevision: res.myVault.vaultRevision,
            publicKey: res.myVault.publicKey,
            sk: staged.sk,
            archivedKeys: staged.archivedKeys,
          });
          await clearStagedIdentity(scope);
          await finishUnlock(res, res.roomGrant, promoted);
          return;
        }
        if (staged) {
          await clearStagedIdentity(scope);
        }

        const myServerKey = res.myUserId === res.userAId ? res.currentKeys.A : res.currentKeys.B;

        if (!myServerKey && !res.myVault) {
          // WhatsApp-style silent first-time identity setup: zero modal, straight into chat!
          const kp = generateIdentityKeyPair();
          await initKeysSilentApi(base, token, res.roomGrant, kp.pk);
          const saved = await saveLocalIdentity(scope, {
            userId,
            deviceId: res.deviceId,
            keyVersion: 1,
            vaultRevision: 0,
            publicKey: kp.pk,
            sk: kp.sk,
            archivedKeys: [],
          });
          const nextState = await fetchRoomState(base, token, res.roomGrant, res.roomId);
          setRoomState(nextState);
          await finishUnlock(nextState, res.roomGrant, saved);
          return;
        }

        const expectedKV = res.myVault?.keyVersion ?? myServerKey?.keyVersion ?? 1;
        const expectedPK = res.myVault?.publicKey ?? myServerKey?.publicKey ?? '';
        const expectedVR = res.myVault?.vaultRevision ?? 0;

        const local = await loadLocalIdentity(scope);
        if (
          local &&
          local.userId === userId &&
          local.deviceId === res.deviceId &&
          local.keyVersion === expectedKV &&
          local.publicKey === expectedPK
        ) {
          if (local.vaultRevision !== expectedVR) {
            const updated = await saveLocalIdentity(scope, {
              ...local,
              vaultRevision: expectedVR,
            });
            await finishUnlock(res, res.roomGrant, updated);
          } else {
            await finishUnlock(res, res.roomGrant, local);
          }
          return;
        }

        // Different/new device: unlock from cloud vault if enabled, otherwise prompt reset.
        if (res.myVault) {
          setVaultModalMode('unlock');
        } else {
          setVaultError('原设备未开启云端备份，新设备需重置密钥后继续（或先在原设备「设置 → 开启云端备份」）。');
          setVaultModalMode('reset');
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'device_revoked') {
          await cleanupPrivateChatForScope(scope);
          setGateError('当前设备授权已失效，请重新登录。');
        } else {
          setGateError(err instanceof Error ? err.message : '口令不正确，请重试');
        }
      } finally {
        setGateBusy(false);
      }
    },
    [base, finishUnlock, scope, token, userId],
  );

  const handleCreateVault = useCallback(
    async (passphrase: string, accountPassword: string) => {
      if (!base || !token || !userId || !scope || !roomGrant || !roomState || !deviceId) return;
      setVaultBusy(true);
      setVaultError('');
      try {
        const reauth = await requestReauth(base, token, roomGrant, 'create', userId, accountPassword);
        const kp = generateIdentityKeyPair();
        const plaintext = {
          userId,
          keyVersion: 1,
          vaultRevision: 1,
          sk: kp.sk,
          archivedKeys: [],
        };
        const vault = await encryptVault(plaintext, kp.pk, passphrase);
        await saveStagedIdentity(scope, {
          userId,
          deviceId,
          keyVersion: 1,
          vaultRevision: 1,
          publicKey: kp.pk,
          sk: kp.sk,
          archivedKeys: [],
        });
        await createKeysApi(base, token, roomGrant, reauth.proof, vault);
        const saved = await saveLocalIdentity(scope, {
          userId,
          deviceId,
          keyVersion: 1,
          vaultRevision: 1,
          publicKey: kp.pk,
          sk: kp.sk,
          archivedKeys: [],
        });
        await clearStagedIdentity(scope);
        const nextState = await fetchRoomState(base, token, roomGrant, roomState.roomId);
        setRoomState(nextState);
        await finishUnlock(nextState, roomGrant, saved);
      } catch (err) {
        await clearStagedIdentity(scope);
        if (err instanceof ApiError && err.code === 'vault_conflict') {
          const nextState = await fetchRoomState(base, token, roomGrant, roomState.roomId).catch(() => null);
          if (nextState?.myVault) {
            setRoomState(nextState);
            setVaultModalMode('unlock');
            setVaultError('另一台设备已创建保险箱，请输入恢复口令解锁。');
            return;
          }
        }
        if (!(await handleApiFailure(err))) {
          setVaultError(err instanceof Error ? err.message : '创建身份失败');
        }
      } finally {
        setVaultBusy(false);
      }
    },
    [base, deviceId, finishUnlock, handleApiFailure, roomGrant, roomState, scope, token, userId],
  );

  const handleUnlockVault = useCallback(
    async (passphrase: string) => {
      if (!userId || !scope || !roomState?.myVault || !roomGrant || !deviceId) return;
      setVaultBusy(true);
      setVaultError('');
      try {
        const plain = await decryptVault(roomState.myVault, userId, passphrase);
        const saved = await saveLocalIdentity(scope, {
          userId,
          deviceId,
          keyVersion: plain.keyVersion,
          vaultRevision: plain.vaultRevision,
          publicKey: roomState.myVault.publicKey,
          sk: plain.sk,
          archivedKeys: plain.archivedKeys,
        });
        await finishUnlock(roomState, roomGrant, saved);
      } catch (err) {
        setVaultError(err instanceof Error ? err.message : '恢复口令不正确');
      } finally {
        setVaultBusy(false);
      }
    },
    [deviceId, finishUnlock, roomGrant, roomState, scope, userId],
  );

  const handleRewrapVault = useCallback(
    async (newPassphrase: string, accountPassword: string) => {
      if (!base || !token || !userId || !scope || !roomGrant || !roomState || !identity) return;
      setVaultBusy(true);
      setVaultError('');
      try {
        const reauth = await requestReauth(base, token, roomGrant, 'rewrap', userId, accountPassword);
        const expectedVR = roomState.myVault ? roomState.myVault.vaultRevision : 0;
        const nextVR = roomState.myVault ? roomState.myVault.vaultRevision + 1 : identity.keyVersion;
        const plaintext = {
          userId,
          keyVersion: identity.keyVersion,
          vaultRevision: nextVR,
          sk: identity.sk,
          archivedKeys: identity.archivedKeys,
        };
        const vault = await encryptVault(plaintext, identity.publicKey, newPassphrase);
        await rewrapBackupApi(
          base,
          token,
          roomGrant,
          reauth.proof,
          identity.keyVersion,
          expectedVR,
          vault,
        );
        const updated = await saveLocalIdentity(scope, { ...identity, vaultRevision: nextVR });
        const nextState = await fetchRoomState(base, token, roomGrant, roomState.roomId);
        setIdentity(updated);
        setRoomState(nextState);
        setVaultModalMode(null);
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          setVaultError(err instanceof Error ? err.message : '保存云端备份失败');
        }
      } finally {
        setVaultBusy(false);
      }
    },
    [base, handleApiFailure, identity, roomGrant, roomState, scope, token, userId],
  );

  const handleResetVault = useCallback(
    async (newPassphrase: string, accountPassword: string) => {
      if (!base || !token || !userId || !scope || !roomGrant || !roomState || !deviceId) return;
      const myServerKey =
        roomState.myUserId === roomState.userAId ? roomState.currentKeys.A : roomState.currentKeys.B;
      const curKV = roomState.myVault?.keyVersion ?? myServerKey?.keyVersion ?? 0;
      const curVR = roomState.myVault?.vaultRevision ?? curKV;
      if (curKV < 1) return;
      setVaultBusy(true);
      setVaultError('');
      try {
        const reauth = await requestReauth(base, token, roomGrant, 'reset', userId, accountPassword);
        const nextKV = curKV + 1;
        const nextVR = roomState.myVault ? curVR + 1 : nextKV;
        const kp = generateIdentityKeyPair();
        const plaintext = {
          userId,
          keyVersion: nextKV,
          vaultRevision: nextVR,
          sk: kp.sk,
          archivedKeys: [],
        };
        const vault = await encryptVault(plaintext, kp.pk, newPassphrase);
        await saveStagedIdentity(scope, {
          userId,
          deviceId,
          keyVersion: nextKV,
          vaultRevision: nextVR,
          publicKey: kp.pk,
          sk: kp.sk,
          archivedKeys: [],
        });
        await resetKeysApi(
          base,
          token,
          roomGrant,
          reauth.proof,
          'reset',
          curKV,
          curVR,
          vault,
        );
        await saveLocalIdentity(scope, {
          userId,
          deviceId,
          keyVersion: nextKV,
          vaultRevision: nextVR,
          publicKey: kp.pk,
          sk: kp.sk,
          archivedKeys: [],
        });
        await clearStagedIdentity(scope);
        // Server invalidates grants after identity reset -> return to portal to re-enter.
        lockToPortal('密钥已重置，请重新输入口令进入。');
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          setVaultError(err instanceof Error ? err.message : '重置身份失败');
        }
      } finally {
        setVaultBusy(false);
      }
    },
    [base, deviceId, handleApiFailure, lockToPortal, roomGrant, roomState, scope, token, userId],
  );

  const confirmSafetyNumber = useCallback(async () => {
    if (!scope || !roomState?.currentKeys.A || !roomState.currentKeys.B) return;
    await markPeerVerified(scope, {
      roomId: roomState.roomId,
      userAId: roomState.userAId,
      keyVersionA: roomState.currentKeys.A.keyVersion,
      pkA: roomState.currentKeys.A.publicKey,
      userBId: roomState.userBId,
      keyVersionB: roomState.currentKeys.B.keyVersion,
      pkB: roomState.currentKeys.B.publicKey,
      verifiedAt: Math.floor(Date.now() / 1000),
    });
    setPeerVerified(true);
    setVerifyModalOpen(false);
  }, [roomState, scope]);

  const sendText = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !base || !token || !scope || !roomGrant || !roomState || !identity) return;
      setBannerError('');
      const messageId = generateUuidV4();
      const nowSec = Math.floor(Date.now() / 1000);

      // Allow writing & queueing messages locally before the peer has ever opened the room!
      if (!roomState.currentKeys.A || !roomState.currentKeys.B) {
        const selfKey = hkdf(
          sha256,
          fromBase64Url(identity.sk),
          utf8ToBytes(roomState.roomId),
          encodeCanonical(['self-queue-v1', roomState.myUserId]),
          32,
        );
        const queuedEnv = encryptMessageEnvelope(
          selfKey,
          {
            roomId: roomState.roomId,
            senderId: roomState.myUserId,
            messageId,
            keyVersionA: 0,
            keyVersionB: 0,
            mediaId: null,
          },
          { kind: 'text', text: trimmed },
        );
        await saveLocalPendingMessage(scope, {
          messageId,
          roomId: roomState.roomId,
          senderId: roomState.myUserId,
          keyVersionA: 0,
          keyVersionB: 0,
          mediaId: null,
          envelopeJson: JSON.stringify(queuedEnv),
          seq: null,
          createdAt: nowSec,
          recalledAt: null,
          status: 'waiting_peer',
        });
        await reloadMessages(roomState, identity);
        return;
      }

      if (!peerVerified) {
        setVerifyModalOpen(true);
        return;
      }
      const kvA = roomState.currentKeys.A.keyVersion;
      const kvB = roomState.currentKeys.B.keyVersion;
      const pkA = roomState.currentKeys.A.publicKey;
      const pkB = roomState.currentKeys.B.publicKey;
      const iAmA = roomState.myUserId === roomState.userAId;
      const rk = deriveRoomKey(
        identity.sk,
        iAmA ? pkB : pkA,
        roomState.roomId,
        roomState.userAId,
        kvA,
        pkA,
        roomState.userBId,
        kvB,
        pkB,
      );
      const envelope = encryptMessageEnvelope(
        rk,
        {
          roomId: roomState.roomId,
          senderId: roomState.myUserId,
          messageId,
          keyVersionA: kvA,
          keyVersionB: kvB,
          mediaId: null,
        },
        { kind: 'text', text: trimmed },
      );

      await saveLocalPendingMessage(scope, {
        messageId,
        roomId: roomState.roomId,
        senderId: roomState.myUserId,
        keyVersionA: kvA,
        keyVersionB: kvB,
        mediaId: null,
        envelopeJson: JSON.stringify(envelope),
        seq: null,
        createdAt: nowSec,
        recalledAt: null,
        status: 'sending',
      });
      await reloadMessages(roomState, identity);

      try {
        const receipt = await sendMessageApi(base, token, roomGrant, roomState.roomId, {
          messageId,
          keyVersionA: kvA,
          keyVersionB: kvB,
          mediaId: null,
          envelope,
        });
        await updateLocalMessageStatus(
          scope,
          messageId,
          receipt.recalledAt ? 'recalled' : 'sent',
          receipt.seq,
          receipt.recalledAt,
        );
        await reloadMessages(roomState, identity);
        void syncEvents(roomState, roomGrant, identity);
      } catch (err) {
        await updateLocalMessageStatus(scope, messageId, 'failed');
        await reloadMessages(roomState, identity);
        if (err instanceof ApiError && err.code === 'identity_changed') {
          const nextState = await fetchRoomState(base, token, roomGrant, roomState.roomId).catch(() => null);
          if (nextState) {
            setRoomState(nextState);
            setPeerVerified(false);
            setVerifyModalOpen(true);
          }
          return;
        }
        if (!(await handleApiFailure(err))) {
          setBannerError(err instanceof Error ? err.message : '发送失败，可点击重发');
        }
      }
    },
    [base, handleApiFailure, identity, peerVerified, reloadMessages, roomGrant, roomState, scope, syncEvents, token],
  );

  const retryFailedMessage = useCallback(
    async (messageId: string) => {
      if (!base || !token || !scope || !roomGrant || !roomState || !identity) return;
      const rows = await listRoomMessages(scope, roomState.roomId, 200);
      const row = rows.find((r) => r.messageId === messageId);
      if (!row || !row.envelopeJson) return;

      // Check receipt first per spec 8.3
      try {
        const rec = await getReceiptApi(base, token, roomGrant, roomState.roomId, messageId);
        await updateLocalMessageStatus(
          scope,
          messageId,
          rec.recalledAt ? 'recalled' : 'sent',
          rec.seq,
          rec.recalledAt,
        );
        await reloadMessages(roomState, identity);
        return;
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) {
          await handleApiFailure(err);
          return;
        }
      }

      try {
        const envelope = JSON.parse(row.envelopeJson) as Envelope;
        const receipt = await sendMessageApi(base, token, roomGrant, roomState.roomId, {
          messageId: row.messageId,
          keyVersionA: row.keyVersionA,
          keyVersionB: row.keyVersionB,
          mediaId: null,
          envelope,
        });
        await updateLocalMessageStatus(
          scope,
          messageId,
          receipt.recalledAt ? 'recalled' : 'sent',
          receipt.seq,
          receipt.recalledAt,
        );
        await reloadMessages(roomState, identity);
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          setBannerError(err instanceof Error ? err.message : '重发失败');
        }
      }
    },
    [base, handleApiFailure, identity, reloadMessages, roomGrant, roomState, scope, token],
  );

  const recallMessage = useCallback(
    async (messageId: string) => {
      if (!base || !token || !scope || !roomGrant || !roomState || !identity) return;
      try {
        const res = await recallMessageApi(base, token, roomGrant, roomState.roomId, messageId);
        await updateLocalMessageStatus(scope, messageId, 'recalled', null, res.recalledAt);
        await reloadMessages(roomState, identity);
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          setBannerError(err instanceof Error ? err.message : '撤回失败');
        }
      }
    },
    [base, handleApiFailure, identity, reloadMessages, roomGrant, roomState, scope, token],
  );

  const refreshState = useCallback(async () => {
    if (!base || !token || !roomGrant || !roomState) return false;
    try {
      const next = await fetchRoomState(base, token, roomGrant, roomState.roomId);
      setRoomState(next);
      applyPeerReadSeq(next.roomId, next.peerReadSeq);
      if (next.myReadSeq) {
        myReadSeqRef.current = maxSeq(myReadSeqRef.current, next.myReadSeq);
      }
      if (identity) {
        if (next.myVault && next.myVault.keyVersion !== identity.keyVersion) {
          setIdentity(null);
          setVaultModalMode('unlock');
          return true;
        }
        if (next.currentKeys.A && next.currentKeys.B && scope) {
          const ok = await isPeerVerified(
            scope,
            next.roomId,
            next.userAId,
            next.currentKeys.A.keyVersion,
            next.currentKeys.A.publicKey,
            next.userBId,
            next.currentKeys.B.keyVersion,
            next.currentKeys.B.publicKey,
          );
          setPeerVerified(ok);
        }
        void syncEvents(next, roomGrant, identity);
      }
      return true;
    } catch (err) {
      await handleApiFailure(err);
      return false;
    }
  }, [applyPeerReadSeq, base, handleApiFailure, identity, roomGrant, roomState, scope, syncEvents, token]);

  const loadDevices = useCallback(async () => {
    if (!base || !token || !roomGrant) return;
    try {
      const res = await listDevicesApi(base, token, roomGrant);
      setDevices(res.devices);
    } catch (err) {
      await handleApiFailure(err);
    }
  }, [base, handleApiFailure, roomGrant, token]);

  const revokeOtherDevice = useCallback(
    async (targetDeviceId: string, accountPassword: string) => {
      if (!base || !token || !roomGrant) return;
      const reauth = await requestReauth(base, token, roomGrant, 'revoke', targetDeviceId, accountPassword);
      await revokeDeviceApi(base, token, roomGrant, reauth.proof, targetDeviceId);
      await loadDevices();
    },
    [base, loadDevices, roomGrant, token],
  );

  const refreshCacheSize = useCallback(async () => {
    if (!scope) return;
    const bytes = await getMediaCacheBytes(scope);
    setCacheBytes(bytes);
  }, [scope]);

  const clearLocalMediaCache = useCallback(async () => {
    if (!scope) return;
    await clearMediaCache(scope);
    setCacheBytes(0);
  }, [scope]);

  const sendEncryptedMedia = useCallback(
    async (
      plainBytes: Uint8Array,
      buildPayload: (info: {
        mediaId: string;
        fileKey: string;
        baseNonce: string;
        sha256: string;
        size: number;
      }) => DecryptedPayload,
    ) => {
      if (!base || !token || !scope || !roomGrant || !roomState || !identity) return;
      if (plainBytes.length <= 0 || plainBytes.length > MAX_PLAIN_MEDIA_BYTES) {
        const msg = '媒体文件为空或超过 50 MiB 上限';
        setBannerError(msg);
        Alert.alert('无法发送', msg);
        return;
      }

      const peerReadyNow = Boolean(roomState.currentKeys.A && roomState.currentKeys.B);
      if (peerReadyNow && !peerVerified) {
        setVerifyModalOpen(true);
        return;
      }

      setUploadingMedia(true);
      setUploadProgress(0);
      setBannerError('');
      try {
        // Pre-join local queue: encrypt & cache locally, auto-upload when peer joins.
        if (!peerReadyNow) {
          const localMediaId = `local_${generateUuidV4()}`;
          const encrypted = encryptChunkedBytes(plainBytes, roomState.roomId, localMediaId);
          await writeCachedEncBytes(scope, roomState.roomId, localMediaId, encrypted.ciphertext);
          const payload = buildPayload({
            mediaId: localMediaId,
            fileKey: encrypted.fileKey,
            baseNonce: encrypted.baseNonce,
            sha256: encrypted.sha256,
            size: encrypted.size,
          });
          const messageId = generateUuidV4();
          const selfKey = hkdf(
            sha256,
            fromBase64Url(identity.sk),
            utf8ToBytes(roomState.roomId),
            encodeCanonical(['self-queue-v1', roomState.myUserId]),
            32,
          );
          const queuedEnv = encryptMessageEnvelope(
            selfKey,
            {
              roomId: roomState.roomId,
              senderId: roomState.myUserId,
              messageId,
              keyVersionA: 0,
              keyVersionB: 0,
              mediaId: localMediaId,
            },
            payload,
          );
          await saveLocalPendingMessage(scope, {
            messageId,
            roomId: roomState.roomId,
            senderId: roomState.myUserId,
            keyVersionA: 0,
            keyVersionB: 0,
            mediaId: localMediaId,
            envelopeJson: JSON.stringify(queuedEnv),
            seq: null,
            createdAt: Math.floor(Date.now() / 1000),
            recalledAt: null,
            status: 'waiting_peer',
          });
          await reloadMessages(roomState, identity);
          void refreshCacheSize();
          return;
        }

        const expectedCtSize = expectedCiphertextSize(plainBytes.length);
        const reserved = await reserveMediaUploadUrl(base, token, roomGrant, roomState.roomId, expectedCtSize);
        const encrypted = encryptChunkedBytes(plainBytes, roomState.roomId, reserved.mediaId);
        await writeCachedEncBytes(scope, roomState.roomId, reserved.mediaId, encrypted.ciphertext);
        const encFile = getCachedEncFile(scope, roomState.roomId, reserved.mediaId);
        await uploadEncryptedFile(reserved.putUrl, reserved.requiredHeaders, encFile, (pct) => {
          setUploadProgress(pct);
        });
        await completeMediaUpload(base, token, roomGrant, roomState.roomId, reserved.mediaId);

        const messageId = generateUuidV4();
        const kvA = roomState.currentKeys.A!.keyVersion;
        const kvB = roomState.currentKeys.B!.keyVersion;
        const pkA = roomState.currentKeys.A!.publicKey;
        const pkB = roomState.currentKeys.B!.publicKey;
        const iAmA = roomState.myUserId === roomState.userAId;
        const rk = deriveRoomKey(
          identity.sk,
          iAmA ? pkB : pkA,
          roomState.roomId,
          roomState.userAId,
          kvA,
          pkA,
          roomState.userBId,
          kvB,
          pkB,
        );
        const payload = buildPayload({
          mediaId: reserved.mediaId,
          fileKey: encrypted.fileKey,
          baseNonce: encrypted.baseNonce,
          sha256: encrypted.sha256,
          size: encrypted.size,
        });
        const envelope = encryptMessageEnvelope(
          rk,
          {
            roomId: roomState.roomId,
            senderId: roomState.myUserId,
            messageId,
            keyVersionA: kvA,
            keyVersionB: kvB,
            mediaId: reserved.mediaId,
          },
          payload,
        );

        const nowSec = Math.floor(Date.now() / 1000);
        await saveLocalPendingMessage(scope, {
          messageId,
          roomId: roomState.roomId,
          senderId: roomState.myUserId,
          keyVersionA: kvA,
          keyVersionB: kvB,
          mediaId: reserved.mediaId,
          envelopeJson: JSON.stringify(envelope),
          seq: null,
          createdAt: nowSec,
          recalledAt: null,
          status: 'sending',
        });
        await reloadMessages(roomState, identity);

        const receipt = await sendMessageApi(base, token, roomGrant, roomState.roomId, {
          messageId,
          keyVersionA: kvA,
          keyVersionB: kvB,
          mediaId: reserved.mediaId,
          envelope,
        });
        await updateLocalMessageStatus(
          scope,
          messageId,
          receipt.recalledAt ? 'recalled' : 'sent',
          receipt.seq,
          receipt.recalledAt,
        );
        await reloadMessages(roomState, identity);
        void refreshCacheSize();
        void syncEvents(roomState, roomGrant, identity);
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          const msg = err instanceof Error ? err.message : '媒体发送失败，请稍后重试';
          setBannerError(msg);
          Alert.alert('发送失败', msg);
        }
      } finally {
        setUploadingMedia(false);
        setUploadProgress(null);
      }
    },
    [base, handleApiFailure, identity, peerVerified, refreshCacheSize, reloadMessages, roomGrant, roomState, scope, syncEvents, token],
  );

  const processAndSendImageAsset = useCallback(
    async (asset: ImagePicker.ImagePickerAsset) => {
      const maxEdge = 1920;
      const actions: ImageManipulator.Action[] = [];
      if (asset.width > maxEdge || asset.height > maxEdge) {
        if (asset.width >= asset.height) actions.push({ resize: { width: maxEdge } });
        else actions.push({ resize: { height: maxEdge } });
      }
      const resized = await ImageManipulator.manipulateAsync(asset.uri, actions, {
        compress: 0.82,
        format: ImageManipulator.SaveFormat.JPEG,
      });
      const thumb = await ImageManipulator.manipulateAsync(
        resized.uri,
        [{ resize: { width: 220 } }],
        { compress: 0.5, format: ImageManipulator.SaveFormat.JPEG, base64: true },
      );
      const plainBytes = await readLocalUriBytes(resized.uri);
      const thumbB64Url = thumb.base64
        ? thumb.base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
        : undefined;

      await sendEncryptedMedia(plainBytes, (info) => ({
        kind: 'image',
        ...info,
        mimeType: 'image/jpeg',
        width: resized.width,
        height: resized.height,
        thumbBase64: thumbB64Url && thumbB64Url.length <= 22_000 ? thumbB64Url : undefined,
      }));
    },
    [sendEncryptedMedia],
  );

  const processAndSendVideoAsset = useCallback(
    async (asset: ImagePicker.ImagePickerAsset) => {
      const plainBytes = await readLocalUriBytes(asset.uri);
      await sendEncryptedMedia(plainBytes, (info) => ({
        kind: 'video',
        ...info,
        mimeType: asset.mimeType || 'video/mp4',
        width: asset.width || 720,
        height: asset.height || 1280,
        durationMs: Math.round(asset.duration ?? 0),
      }));
    },
    [sendEncryptedMedia],
  );

  const sendImage = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相册权限', '请在系统设置中允许竹简访问相册以选择图片。');
        return;
      }
      pickingMediaRef.current = true;
      let picked: ImagePicker.ImagePickerResult;
      try {
        picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 1,
        });
      } finally {
        pickingMediaRef.current = false;
      }
      if (picked.canceled || !picked.assets[0]) return;
      await processAndSendImageAsset(picked.assets[0]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '选择或发送图片失败';
      setBannerError(msg);
      Alert.alert('图片发送失败', msg);
    }
  }, [processAndSendImageAsset]);

  const takePhoto = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相机权限', '请在系统设置中允许竹简使用相机拍照。');
        return;
      }
      pickingMediaRef.current = true;
      let picked: ImagePicker.ImagePickerResult;
      try {
        picked = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          quality: 1,
        });
      } finally {
        pickingMediaRef.current = false;
      }
      if (picked.canceled || !picked.assets[0]) return;
      await processAndSendImageAsset(picked.assets[0]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拍照或发送图片失败';
      setBannerError(msg);
      Alert.alert('拍照发送失败', msg);
    }
  }, [processAndSendImageAsset]);

  const sendVideo = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相册权限', '请在系统设置中允许竹简访问相册以选择视频。');
        return;
      }
      pickingMediaRef.current = true;
      let picked: ImagePicker.ImagePickerResult;
      try {
        picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['videos'],
          videoExportPreset: ImagePicker.VideoExportPreset.MediumQuality,
        });
      } finally {
        pickingMediaRef.current = false;
      }
      if (picked.canceled || !picked.assets[0]) return;
      await processAndSendVideoAsset(picked.assets[0]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '选择或发送视频失败';
      setBannerError(msg);
      Alert.alert('视频发送失败', msg);
    }
  }, [processAndSendVideoAsset]);

  const recordVideo = useCallback(async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相机权限', '请在系统设置中允许竹简使用相机拍摄视频。');
        return;
      }
      pickingMediaRef.current = true;
      let picked: ImagePicker.ImagePickerResult;
      try {
        picked = await ImagePicker.launchCameraAsync({
          mediaTypes: ['videos'],
          videoMaxDuration: 60,
          videoExportPreset: ImagePicker.VideoExportPreset.MediumQuality,
        });
      } finally {
        pickingMediaRef.current = false;
      }
      if (picked.canceled || !picked.assets[0]) return;
      await processAndSendVideoAsset(picked.assets[0]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拍摄或发送视频失败';
      setBannerError(msg);
      Alert.alert('拍视频失败', msg);
    }
  }, [processAndSendVideoAsset]);

  const sendAudio = useCallback(
    async (fileUri: string, durationMs: number) => {
      try {
        const plainBytes = await readLocalUriBytes(fileUri);
        await sendEncryptedMedia(plainBytes, (info) => ({
          kind: 'audio',
          ...info,
          mimeType: 'audio/mp4',
          durationMs,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '语音发送失败';
        setBannerError(msg);
        Alert.alert('语音发送失败', msg);
      }
    },
    [sendEncryptedMedia],
  );

  const loadMediaForMessage = useCallback(
    async (msg: DisplayMessage): Promise<string | null> => {
      if (!base || !token || !scope || !roomGrant || !roomState || !msg.media) return null;
      try {
        let encBytes = await readCachedEncBytes(scope, roomState.roomId, msg.media.mediaId);
        if (!encBytes) {
          const { getUrl } = await fetchMediaDownloadUrl(
            base,
            token,
            roomGrant,
            roomState.roomId,
            msg.media.mediaId,
          );
          encBytes = await downloadEncryptedBlob(getUrl);
          await writeCachedEncBytes(scope, roomState.roomId, msg.media.mediaId, encBytes);
          void refreshCacheSize();
        }
        const plain = decryptChunkedBytes(
          encBytes,
          roomState.roomId,
          msg.media.mediaId,
          msg.media.fileKey,
          msg.media.baseNonce,
          msg.media.size,
          msg.media.sha256,
        );
        if (msg.kind === 'image') {
          // Render image directly from memory via padded standard base64 data URI (no plaintext image on disk).
          const b64 = base64UrlToStandardBase64(toBase64Url(plain));
          return `data:${msg.media.mimeType};base64,${b64}`;
        }
        const ext = msg.kind === 'audio' ? 'm4a' : 'mp4';
        return await writeTempPlaybackFile(scope, msg.media.mediaId, ext, plain);
      } catch (err) {
        if (!(await handleApiFailure(err))) {
          setBannerError(err instanceof Error ? err.message : '加载媒体失败');
        }
        return null;
      }
    },
    [base, handleApiFailure, refreshCacheSize, roomGrant, roomState, scope, token],
  );

  const leaveRoom = useCallback(async (reason?: string) => {
    const grant = roomGrant;
    const rid = roomState?.roomId;
    lockToPortal(reason);
    if (scope) {
      await cleanupTempPlaybackFiles(scope);
    }
    if (base && token && grant && rid) {
      await revokeRoomGrantApi(base, token, grant, rid).catch(() => {});
    }
  }, [base, lockToPortal, roomGrant, roomState?.roomId, scope, token]);

  const lockOnBackground = useCallback(() => {
    if (Platform.OS === 'android' && pickingMediaRef.current) return;
    if (phase === 'portal') return;
    void leaveRoom('已退出后台，请重新输入口令。');
  }, [leaveRoom, phase]);

  const enterChatFromSurprise = useCallback(() => {
    setPhase('chat');
  }, []);

  // Automatically report read receipt when user is actively viewing chat and sees newer peer messages.
  useEffect(() => {
    if (phase !== 'chat' || !appActive || !base || !token || !roomGrant || !roomState || !identity) {
      return;
    }
    const targetSeq = computeMaxPeerMessageSeq(messages);
    if (compareSeq(targetSeq, myReadSeqRef.current) <= 0) return;
    if (compareSeq(targetSeq, inFlightReadSeqRef.current) <= 0) return;

    const gen = generationRef.current;
    inFlightReadSeqRef.current = targetSeq;
    void markRoomReadApi(base, token, roomGrant, roomState.roomId, targetSeq)
      .then((res) => {
        if (gen !== generationRef.current) return;
        myReadSeqRef.current = maxSeq(myReadSeqRef.current, res.lastReadSeq);
      })
      .catch(() => {
        if (gen === generationRef.current && inFlightReadSeqRef.current === targetSeq) {
          inFlightReadSeqRef.current = myReadSeqRef.current;
        }
      });
  }, [appActive, base, identity, messages, phase, roomGrant, roomState, token]);

  return {
    phase,
    portal,
    activeEgg,
    enterChatFromSurprise,
    gateBusy,
    gateError,
    roomState,
    identity,
    peerVerified,
    wsConnected,
    safetyNumber,
    vaultModalMode,
    setVaultModalMode,
    vaultBusy,
    vaultError,
    verifyModalOpen,
    setVerifyModalOpen,
    messages,
    peerReadSeq,
    devices,
    bannerError,
    uploadingMedia,
    uploadProgress,
    cacheBytes,
    enterRoom,
    handleCreateVault,
    handleUnlockVault,
    handleRewrapVault,
    handleResetVault,
    confirmSafetyNumber,
    sendText,
    sendImage,
    takePhoto,
    sendVideo,
    recordVideo,
    sendAudio,
    loadMediaForMessage,
    retryFailedMessage,
    recallMessage,
    refreshState,
    loadDevices,
    revokeOtherDevice,
    refreshCacheSize,
    clearLocalMediaCache,
    leaveRoom,
    lockOnBackground,
    lockToPortal,
  };
}

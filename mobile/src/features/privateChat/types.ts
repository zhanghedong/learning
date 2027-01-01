export type PublicKeyInfo = {
  userId: string;
  keyVersion: number;
  publicKey: string;
};

export type CurrentKeys = {
  A: PublicKeyInfo | null;
  B: PublicKeyInfo | null;
};

export type KDFParams = {
  alg: 'pbkdf2-sha256';
  iter: number;
};

export type VaultPayload = {
  keyVersion: number;
  vaultRevision: number;
  publicKey: string;
  kdfSalt: string;
  kdfParams: KDFParams;
  vaultNonce: string;
  encryptedPrivateKey: string;
};

export type ArchivedKey = {
  keyVersion: number;
  sk: string; // Base64URL 32B private key
};

export type VaultPlaintext = {
  userId: string;
  keyVersion: number;
  vaultRevision: number;
  sk: string; // Base64URL 32B current private key
  archivedKeys: ArchivedKey[];
};

export type PortalResponse = {
  eligible: boolean;
  themeKey?: 'default' | 'christmas' | 'valentine' | 'birthday' | 'custom';
  title?: string;
  subtitle?: string;
  customUrl?: string;
};

export type RoomStateResponse = {
  roomId: string;
  userAId: string;
  userBId: string;
  myUserId: string;
  currentKeys: CurrentKeys;
  myVault: VaultPayload | null;
  latestSeq: string;
  myReadSeq?: string;
  peerReadSeq?: string;
};

export type EggSurprise = {
  themeKey: 'default' | 'christmas' | 'valentine' | 'birthday' | 'custom';
  title?: string;
  subtitle?: string;
  customUrl?: string;
};

export type EnterResponse = RoomStateResponse & {
  deviceId: string;
  roomGrant: string;
  grantExpiresAt: number;
  egg?: EggSurprise | null;
};

export type Envelope = {
  v: 1;
  msgSalt: string;
  nonce: string;
  ct: string;
};

export type EventMessage = {
  messageId: string;
  senderId: string;
  keyVersionA: number;
  keyVersionB: number;
  mediaId: string | null;
  createdAt: number;
  recalledAt: number | null;
  envelope: Envelope | null;
};

export type EventItem = {
  seq: string;
  kind: 'message' | 'recalled' | 'identity_changed';
  roomId: string;
  createdAt: number;
  message?: EventMessage;
  messageId?: string;
  userId?: string;
  keyVersion?: number;
};

export type EventsResponse = {
  untilSeq: string;
  nextAfterSeq: string;
  hasMore: boolean;
  peerReadSeq?: string;
  events: EventItem[];
  publicKeys: PublicKeyInfo[];
};

export type DeviceInfo = {
  deviceId: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  isCurrent: boolean;
  revokedAt: number | null;
};

export type MediaPayload = {
  mediaId: string;
  fileKey: string; // Base64URL 32B
  baseNonce: string; // Base64URL 24B
  mimeType: string;
  size: number;
  sha256: string; // Base64URL 32B
};

export type DecryptedPayload =
  | { kind: 'text'; text: string; replyToId?: string }
  | (MediaPayload & { kind: 'image'; width: number; height: number; thumbBase64?: string })
  | (MediaPayload & { kind: 'audio'; durationMs: number; waveform?: number[] })
  | (MediaPayload & { kind: 'video'; width: number; height: number; durationMs: number; thumbBase64?: string });

export type MessageStatus =
  | 'waiting_peer'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'recalled'
  | 'unrecoverable'
  | 'decrypt_failed';

export type StoredMessageRow = {
  messageId: string;
  roomId: string;
  senderId: string;
  keyVersionA: number;
  keyVersionB: number;
  mediaId: string | null;
  envelopeJson: string | null;
  seq: string | null;
  createdAt: number;
  recalledAt: number | null;
  status: MessageStatus;
};

export type DisplayMessage = {
  messageId: string;
  roomId: string;
  senderId: string;
  isMine: boolean;
  keyVersionA: number;
  keyVersionB: number;
  seq: string | null;
  createdAt: number;
  recalledAt: number | null;
  status: MessageStatus;
  kind: 'text' | 'image' | 'audio' | 'video';
  text: string | null;
  replyToId?: string;
  media?: MediaPayload;
  thumbBase64?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
};

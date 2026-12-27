CREATE TABLE private_chat_operators (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at INTEGER NOT NULL
);

CREATE TABLE private_chat_rooms (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_code_hash TEXT NOT NULL,
  gate_version INTEGER NOT NULL DEFAULT 1 CHECK (gate_version > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (user_a_id < user_b_id),
  UNIQUE (user_a_id, user_b_id)
);
CREATE INDEX pc_rooms_b ON private_chat_rooms(user_b_id, status);

CREATE TABLE private_chat_portals (
  id TEXT PRIMARY KEY NOT NULL,
  theme_key TEXT NOT NULL CHECK (theme_key IN ('default','christmas','valentine','birthday','custom')),
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  custom_url TEXT NOT NULL DEFAULT '',
  start_mmdd TEXT NOT NULL DEFAULT '',
  end_mmdd TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE private_chat_devices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX pc_devices_user ON private_chat_devices(user_id, revoked_at);

CREATE TABLE private_chat_grants (
  grant_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES private_chat_devices(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  gate_version INTEGER NOT NULL CHECK (gate_version > 0),
  expires_at INTEGER NOT NULL,
  UNIQUE (device_id, room_id)
);
CREATE INDEX pc_grants_room ON private_chat_grants(room_id);

CREATE TABLE private_chat_reauth (
  proof_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES private_chat_devices(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('create','rewrap','rotate','reset','revoke')),
  target_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE private_chat_public_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  public_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key_version),
  UNIQUE (user_id, public_key)
);

CREATE TABLE private_chat_vaults (
  user_id TEXT PRIMARY KEY NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  vault_revision INTEGER NOT NULL CHECK (vault_revision >= key_version),
  encrypted_private_key TEXT NOT NULL,
  kdf_salt TEXT NOT NULL,
  kdf_params TEXT NOT NULL,
  vault_nonce TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id, key_version)
    REFERENCES private_chat_public_keys(user_id, key_version) ON DELETE CASCADE
);

CREATE TABLE private_chat_media (
  id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oss_key TEXT NOT NULL UNIQUE,
  ciphertext_size INTEGER NOT NULL CHECK (ciphertext_size > 0),
  state TEXT NOT NULL CHECK (state IN ('reserved','ready','attached','delete_pending','deleted')),
  put_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (room_id, uploader_id, id)
);
CREATE INDEX pc_media_gc ON private_chat_media(state, updated_at);

CREATE TABLE private_chat_messages (
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version_a INTEGER NOT NULL CHECK (key_version_a > 0),
  key_version_b INTEGER NOT NULL CHECK (key_version_b > 0),
  media_id TEXT UNIQUE,
  request_digest TEXT NOT NULL,
  envelope TEXT,
  created_at INTEGER NOT NULL,
  recalled_at INTEGER,
  PRIMARY KEY (room_id, message_id),
  FOREIGN KEY (room_id, sender_id, media_id)
    REFERENCES private_chat_media(room_id, uploader_id, id),
  CHECK ((recalled_at IS NULL AND envelope IS NOT NULL AND length(envelope) > 0)
      OR (recalled_at IS NOT NULL AND envelope IS NULL))
);

CREATE TABLE private_chat_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('message','recalled','identity_changed')),
  message_id TEXT,
  key_user_id TEXT,
  key_version INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (room_id, message_id)
    REFERENCES private_chat_messages(room_id, message_id) ON DELETE CASCADE,
  FOREIGN KEY (key_user_id, key_version)
    REFERENCES private_chat_public_keys(user_id, key_version) ON DELETE CASCADE,
  CHECK ((kind IN ('message','recalled') AND message_id IS NOT NULL
          AND key_user_id IS NULL AND key_version IS NULL)
      OR (kind = 'identity_changed' AND message_id IS NULL
          AND key_user_id IS NOT NULL AND key_version IS NOT NULL))
);
CREATE INDEX pc_events_room_seq ON private_chat_events(room_id, seq);
CREATE UNIQUE INDEX pc_events_message_once
  ON private_chat_events(room_id, message_id, kind) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX pc_events_identity_once
  ON private_chat_events(room_id, key_user_id, key_version) WHERE kind = 'identity_changed';

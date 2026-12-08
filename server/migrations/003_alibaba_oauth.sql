CREATE TABLE alibaba_oauth_states (
 state_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_hash TEXT NOT NULL,
 browser_hash TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE TABLE alibaba_oauth_tokens (
 app_key TEXT NOT NULL,
 seller_id TEXT NOT NULL,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 encrypted_token BLOB NOT NULL,
 expires_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(app_key,seller_id)
);

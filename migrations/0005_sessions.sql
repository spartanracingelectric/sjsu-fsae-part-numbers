-- Server-side sessions for Google Sign-In.
--
-- Opaque random tokens, not stateless JWTs, so that removing someone from the
-- roster can kill their live sessions immediately instead of waiting for a
-- token to expire.
--
-- Only the SHA-256 of the token is stored. A leaked database snapshot therefore
-- does not hand out working sessions.

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  name       TEXT,
  picture    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);

CREATE INDEX idx_sessions_email   ON sessions (email);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

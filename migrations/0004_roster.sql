-- Explicit roster.
--
-- Cloudflare Access decides who may reach the Worker at all. This table decides
-- who the application will actually serve. Two independent gates: if an Access
-- policy is ever loosened by mistake, an unlisted @sjsu.edu address still gets
-- nothing but a "not on the roster" message.
--
--   invited  -- an admin added the address; they have not signed in yet
--   active   -- has signed in and may use the app
--   disabled -- graduated / left the team; blocked, but their audit trail stays

ALTER TABLE members ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('invited','active','disabled'));

ALTER TABLE members ADD COLUMN invited_by TEXT;
ALTER TABLE members ADD COLUMN invited_at TEXT;

CREATE INDEX idx_members_status ON members (status);

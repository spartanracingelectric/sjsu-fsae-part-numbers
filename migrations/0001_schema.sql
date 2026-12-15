-- ===========================================================================
-- SJSU Formula SAE -- Part Number Registry
-- ===========================================================================
-- The uniqueness guarantee lives in this file, not in application code.
--
--   records.base is UNIQUE. `base` is the revision-less identity of a part
--   ("18-EV-010301"). Every issue path is a single INSERT that either wins the
--   UNIQUE index or is rejected by it. Two people clicking Generate at the same
--   instant cannot both receive the same number: one INSERT succeeds, the other
--   raises a constraint error and the API retries with the next free slot.
--
-- Do not add an application-side "check if it exists, then insert". That is a
-- race. The constraint is the check.
-- ===========================================================================

-- --------------------------------------------------------------------------
-- Reference data: the numbering convention, stored as editable data rather
-- than hardcoded, because the block map changes every year.
-- --------------------------------------------------------------------------

CREATE TABLE cars (
  code       TEXT PRIMARY KEY,               -- '18'
  name       TEXT NOT NULL,                  -- 'SR-18'
  is_active  INTEGER NOT NULL DEFAULT 0,     -- exactly one active car issues numbers
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE systems (
  code            TEXT PRIMARY KEY,          -- 'EV'
  name            TEXT NOT NULL,             -- 'EV Powertrain'
  assembly_prefix TEXT NOT NULL,             -- 'AE'  -> 18-EV-AE0103-1A
  master_prefix   TEXT NOT NULL,             -- 'MAE' -> 18-EV-MAE18-1A
  sort_order      INTEGER NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1
);

-- A block is the 2-digit high half of an assembly number: 18-EV-[01]03.
-- 99 blocks per system, 100 assemblies per block, 100 parts per assembly.
CREATE TABLE blocks (
  car        TEXT NOT NULL REFERENCES cars(code) ON DELETE CASCADE,
  system     TEXT NOT NULL REFERENCES systems(code),
  block      TEXT NOT NULL,                  -- '01'..'99'
  name       TEXT NOT NULL,                  -- 'Tractive Battery Pack'
  notes      TEXT,
  PRIMARY KEY (car, system, block),
  CHECK (length(block) = 2 AND block GLOB '[0-9][0-9]' AND block <> '00')
);

-- --------------------------------------------------------------------------
-- The registry. Append-only in spirit: rows are never deleted, only voided.
-- --------------------------------------------------------------------------

CREATE TABLE records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,

  -- Identity. `base` carries no revision, so revising a part never mints a new
  -- identity and never frees the old one.
  base        TEXT NOT NULL UNIQUE,          -- '18-EV-010301'
  number      TEXT NOT NULL,                 -- '18-EV-010301-1A'  (base + rev)

  -- Decomposed slots. '' means "not applicable at this level" -- never NULL,
  -- because SQLite treats NULLs as distinct and would defeat the UNIQUE below.
  car         TEXT NOT NULL REFERENCES cars(code),
  system      TEXT NOT NULL REFERENCES systems(code),
  block       TEXT NOT NULL DEFAULT '',      -- '01'..'99'
  assy        TEXT NOT NULL DEFAULT '',      -- '00'..'99'  ('00' = block master)
  part        TEXT NOT NULL DEFAULT '',      -- '00'..'99'  ('00' = assy master)

  kind        TEXT NOT NULL
              CHECK (kind IN ('part','assembly','subsystem_master','car_master')),


  description TEXT NOT NULL,

  -- Revision. Numbered = design changes BEFORE release to manufacturing.
  -- Lettered = design changes AFTER release. Releasing freezes rev_num.
  rev_num     INTEGER NOT NULL DEFAULT 1 CHECK (rev_num >= 1),
  rev_letter  TEXT    NOT NULL DEFAULT 'A' CHECK (rev_letter GLOB '[A-Z]'),
  released    INTEGER NOT NULL DEFAULT 0,

  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('active','superseded','void')),

  -- Engineering metadata (mirrors the columns SR-17 tracked by hand)
  material       TEXT,
  process        TEXT,     -- CNC / Sheet Metal / Lathe / 3DP / Composite / Weldment / Purchased
  vendor         TEXT,     -- who makes it: 'Bergman', 'Inhouse Lathe', 'Sheet Metal Order'
  qty_per_car    INTEGER,
  in_cad         INTEGER NOT NULL DEFAULT 0,
  drawing_done   INTEGER NOT NULL DEFAULT 0,
  in_cost_report INTEGER NOT NULL DEFAULT 0,
  notes          TEXT,

  -- Provenance
  supersedes    TEXT,      -- base of the record this replaces
  superseded_by TEXT,
  legacy_ref    TEXT,      -- e.g. '17-SU-10000-1A' if this is an SR-17 redesign

  owner_email TEXT NOT NULL,
  owner_name  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),

  -- Belt and braces: `base` is derived from these, so this is redundant with
  -- UNIQUE(base). Kept so that a bug in base-formatting still cannot double-issue.
  UNIQUE (car, system, block, assy, part, kind),
  -- Slots are either absent ('') or exactly two digits. Without this a bug that
  -- produced '100' would silently corrupt the fixed-width format.
  CHECK (block = '' OR (length(block) = 2 AND block GLOB '[0-9][0-9]' AND block <> '00')),
  CHECK (assy  = '' OR (length(assy)  = 2 AND assy  GLOB '[0-9][0-9]')),
  CHECK (part  = '' OR (length(part)  = 2 AND part  GLOB '[0-9][0-9]')),

  -- Slot presence must match the kind.
  CHECK (
    (kind = 'part'             AND block <> '' AND assy <> '' AND part <> '') OR
    (kind = 'assembly'         AND block <> '' AND assy <> '' AND part =  '') OR
    (kind = 'subsystem_master' AND block =  '' AND assy =  '' AND part =  '') OR
    (kind = 'car_master'       AND block =  '' AND assy =  '' AND part =  '')
  )
);

CREATE INDEX idx_records_group  ON records (car, system, block, assy);
CREATE INDEX idx_records_system ON records (car, system);
CREATE INDEX idx_records_owner  ON records (owner_email);
CREATE INDEX idx_records_status ON records (status);

-- Full revision history. The current revision also lives on records for speed.
CREATE TABLE revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  base       TEXT NOT NULL REFERENCES records(base) ON DELETE CASCADE,
  rev        TEXT NOT NULL,                  -- '1A'
  rev_num    INTEGER NOT NULL,
  rev_letter TEXT NOT NULL,
  released   INTEGER NOT NULL DEFAULT 0,
  reason     TEXT,
  actor      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (base, rev)
);

-- --------------------------------------------------------------------------
-- Vendor / off-the-shelf parts. These are NOT generated -- a McMaster bolt
-- keeps McMaster's number -- but they belong in the BOM and cost report.
--   Off the shelf : MMC-94900A029
--   Modified      : SR-MMC-94900A029
-- --------------------------------------------------------------------------

CREATE TABLE vendors (
  acronym TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  notes   TEXT
);

CREATE TABLE vendor_parts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  number      TEXT NOT NULL UNIQUE,
  acronym     TEXT NOT NULL REFERENCES vendors(acronym),
  vendor_pn   TEXT NOT NULL,
  modified    INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  car         TEXT,
  system      TEXT,
  used_in     TEXT,                          -- base of the assembly it belongs to
  qty_per_car INTEGER,
  in_cost_report INTEGER NOT NULL DEFAULT 0,
  notes       TEXT,
  owner_email TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- --------------------------------------------------------------------------
-- Historical numbers (SR-17 and the SR-13/14/16 parts it carried over).
-- Search-only. The generator never issues from here; SR-18 numbers all start
-- with '18-', so collision with these is impossible by construction.
-- --------------------------------------------------------------------------

CREATE TABLE legacy_parts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  number         TEXT NOT NULL,
  as_written     TEXT,           -- exactly as typed in the old sheet, warts and all
  kind           TEXT,
  car            TEXT,
  system         TEXT,
  description    TEXT,
  source         TEXT,           -- 'Suspension!A119'
  collision_note TEXT            -- set where SR-17 reused one number for two parts
);

CREATE INDEX idx_legacy_number ON legacy_parts (number);
CREATE INDEX idx_legacy_desc   ON legacy_parts (description);

-- --------------------------------------------------------------------------
-- People and audit
-- --------------------------------------------------------------------------

CREATE TABLE members (
  email      TEXT PRIMARY KEY,
  name       TEXT,
  role       TEXT NOT NULL DEFAULT 'member'
             CHECK (role IN ('member','lead','admin')),
  subsystems TEXT,                            -- CSV of system codes they lead
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen  TEXT
);

-- Every mutation lands here. This is how you answer "who issued this and when".
CREATE TABLE audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL DEFAULT (datetime('now')),
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,   -- issue | update | revise | release | void | admin
  target TEXT,
  detail TEXT             -- JSON
);

CREATE INDEX idx_audit_at    ON audit_log (at DESC);
CREATE INDEX idx_audit_actor ON audit_log (actor);

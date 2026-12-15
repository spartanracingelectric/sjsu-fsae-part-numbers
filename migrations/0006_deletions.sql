-- ===========================================================================
-- Deletion, without ever handing a number back.
-- ===========================================================================
-- Two different things can go wrong with a record, and they need two different
-- answers:
--
--   VOID   -- the part is cancelled but its number already escaped. It is on a
--             drawing, a PO, a CAD filename. The row stays, marked void, so
--             anyone who finds that number in the wild can still look it up.
--
--   DELETE -- the record should never have existed. Wrong subsystem, typo'd
--             into the wrong block, generated twice by a double click. Nobody
--             has used it and nobody ever will.
--
-- Deleting removes the row from `records` -- it leaves the registry, the tree,
-- the search index and the CSV export. What it does NOT do is free the number.
--
-- The allocator picks the next slot with MAX(slot) + 1. If a deleted row simply
-- vanished, deleting the highest part in a group would hand that exact number
-- to the next person who pressed Generate -- and the whole point of this
-- registry is that a number means one thing forever. So every delete leaves a
-- tombstone here, and the allocator takes its MAX across both tables. The gap
-- stays a gap.
--
-- The snapshot column keeps the whole row as JSON. It is not queried; it is
-- there so "what exactly did we delete" has an answer that outlives the audit
-- log's 160-character detail field.
-- ===========================================================================

CREATE TABLE deleted_records (
  base        TEXT PRIMARY KEY,   -- burned forever; never issued again
  number      TEXT NOT NULL,

  -- The slot columns are duplicated out of the snapshot on purpose: the
  -- allocator reads them on every issue, and digging them out of JSON would
  -- put a function call in the hot path of the one query that must stay fast.
  car         TEXT NOT NULL,
  system      TEXT NOT NULL,
  block       TEXT NOT NULL DEFAULT '',
  assy        TEXT NOT NULL DEFAULT '',
  part        TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,

  description TEXT NOT NULL,
  owner_email TEXT,
  created_at  TEXT,               -- when the number was originally issued

  deleted_by  TEXT NOT NULL,
  deleted_at  TEXT NOT NULL DEFAULT (datetime('now')),
  reason      TEXT,

  snapshot    TEXT                -- the full row as JSON, for forensics
);

-- Matches the allocator's scope predicate exactly, so the UNION arm it adds to
-- the issue path is an index seek rather than a scan of every deletion ever.
CREATE INDEX idx_deleted_group ON deleted_records (car, system, block, assy);

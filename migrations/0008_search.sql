-- ===========================================================================
-- Full-text search.
-- ===========================================================================
-- "Search before you design" is the rule that the first-run training now
-- teaches and that 13 SR-17 collisions came from breaking. It was being
-- enforced by `description LIKE '%q%'`, which only matches a CONTIGUOUS
-- substring -- so "front bell" found nothing, because the part is called
-- "Front Bellcrank Pivot Support Plate". Somebody who searches, gets nothing,
-- and designs the part anyway has followed the rule and still lost.
--
-- FTS5 tokenises, so words match in any order and a prefix is enough:
-- "bell front" and "front bellcr" both find that part.
--
-- External-content tables: the index stores no copy of the text, only the
-- terms, and reads columns back out of the base table by rowid. That keeps
-- the database small and, more importantly, keeps `records` the single
-- source of truth -- the index cannot drift into disagreeing with it.
--
-- prefix='2 3 4' precomputes 2, 3 and 4 character prefixes so `bel*` is an
-- index seek rather than a scan. It costs a little space and buys the
-- as-you-type behaviour the similar-parts warning depends on.
-- ===========================================================================

CREATE VIRTUAL TABLE records_fts USING fts5(
  description, notes, vendor, material,
  content='records',
  content_rowid='id',
  tokenize="unicode61 remove_diacritics 2",
  prefix='2 3 4'
);

-- The triggers ARE the sync. Application code never writes to the index, so
-- no future endpoint can forget to.
CREATE TRIGGER records_fts_ai AFTER INSERT ON records BEGIN
  INSERT INTO records_fts(rowid, description, notes, vendor, material)
  VALUES (new.id, new.description, new.notes, new.vendor, new.material);
END;
CREATE TRIGGER records_fts_ad AFTER DELETE ON records BEGIN
  INSERT INTO records_fts(records_fts, rowid, description, notes, vendor, material)
  VALUES ('delete', old.id, old.description, old.notes, old.vendor, old.material);
END;
CREATE TRIGGER records_fts_au AFTER UPDATE ON records BEGIN
  INSERT INTO records_fts(records_fts, rowid, description, notes, vendor, material)
  VALUES ('delete', old.id, old.description, old.notes, old.vendor, old.material);
  INSERT INTO records_fts(rowid, description, notes, vendor, material)
  VALUES (new.id, new.description, new.notes, new.vendor, new.material);
END;

CREATE VIRTUAL TABLE legacy_fts USING fts5(
  description, number,
  content='legacy_parts',
  content_rowid='id',
  tokenize="unicode61 remove_diacritics 2",
  prefix='2 3 4'
);
CREATE TRIGGER legacy_fts_ai AFTER INSERT ON legacy_parts BEGIN
  INSERT INTO legacy_fts(rowid, description, number) VALUES (new.id, new.description, new.number);
END;
CREATE TRIGGER legacy_fts_ad AFTER DELETE ON legacy_parts BEGIN
  INSERT INTO legacy_fts(legacy_fts, rowid, description, number)
  VALUES ('delete', old.id, old.description, old.number);
END;
CREATE TRIGGER legacy_fts_au AFTER UPDATE ON legacy_parts BEGIN
  INSERT INTO legacy_fts(legacy_fts, rowid, description, number)
  VALUES ('delete', old.id, old.description, old.number);
  INSERT INTO legacy_fts(rowid, description, number) VALUES (new.id, new.description, new.number);
END;

CREATE VIRTUAL TABLE vendor_fts USING fts5(
  description, number, notes,
  content='vendor_parts',
  content_rowid='id',
  tokenize="unicode61 remove_diacritics 2",
  prefix='2 3 4'
);
CREATE TRIGGER vendor_fts_ai AFTER INSERT ON vendor_parts BEGIN
  INSERT INTO vendor_fts(rowid, description, number, notes)
  VALUES (new.id, new.description, new.number, new.notes);
END;
CREATE TRIGGER vendor_fts_ad AFTER DELETE ON vendor_parts BEGIN
  INSERT INTO vendor_fts(vendor_fts, rowid, description, number, notes)
  VALUES ('delete', old.id, old.description, old.number, old.notes);
END;
CREATE TRIGGER vendor_fts_au AFTER UPDATE ON vendor_parts BEGIN
  INSERT INTO vendor_fts(vendor_fts, rowid, description, number, notes)
  VALUES ('delete', old.id, old.description, old.number, old.notes);
  INSERT INTO vendor_fts(rowid, description, number, notes)
  VALUES (new.id, new.description, new.number, new.notes);
END;

-- Index what is already there. 'rebuild' reads the base tables, so this stays
-- correct however much data exists when the migration runs.
INSERT INTO records_fts(records_fts) VALUES ('rebuild');
INSERT INTO legacy_fts(legacy_fts)   VALUES ('rebuild');
INSERT INTO vendor_fts(vendor_fts)   VALUES ('rebuild');

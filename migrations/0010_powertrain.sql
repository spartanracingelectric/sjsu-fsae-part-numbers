-- ===========================================================================
-- One powertrain subsystem.
-- ===========================================================================
-- October 2026:
--
--   * M Powertrain (MP) comes off the subsystem list. Its only block was
--     Drivetrain, which is an E Powertrain block again, so anyone who picked
--     MP as their subteam is on EV now.
--
--   * E Powertrain's SR-18 blocks follow the powertrain team's scheme:
--
--       01 Tractive Battery Pack     05 Cooling
--       02 Modules                   06 Charger
--       03 Inverter Box              07 Hand Cart
--       04 Drivetrain
--
-- Blocks 02-04 change meaning (they were Powerpack, Charger and Cooling). A
-- number's block is part of what the number says, so that is only safe while
-- nothing has been numbered in them. When this was written nothing had --
-- SR-18 held the automatic masters and no parts -- and step 1 makes that a
-- precondition rather than an assumption.
-- ===========================================================================

-- --- 1. Refuse to run if a live number would change meaning ------------------
-- A failed CHECK aborts the migration, and SQLite puts the constraint's name
-- in the error, so whoever hits this is told why. Tombstones do not count:
-- they stay burned whatever their block ends up being called.
CREATE TABLE IF NOT EXISTS migration_0010_guard (
  numbers INTEGER NOT NULL,
  CONSTRAINT "0010 stopped: there are numbers under MP or in EV blocks 02-04 of SR-18; decide where they go first"
    CHECK (numbers = 0)
);
INSERT INTO migration_0010_guard
SELECT COUNT(*) FROM records
 WHERE (system = 'MP' AND kind <> 'subsystem_master')
    OR (car = '18' AND system = 'EV' AND block IN ('02', '03', '04'));
DROP TABLE migration_0010_guard;

-- --- 2. MP comes off the list ------------------------------------------------
-- Retired rather than deleted, like BR, ST and WT in 0009: the audit trail
-- still names it, and an inactive row keeps that explainable while every
-- list in the app stops offering it.
UPDATE systems SET is_active = 0 WHERE code = 'MP';

-- Its automatic master goes with it, or the registry would carry a master
-- for a subsystem that does not exist. Nothing was numbered under it and it
-- was never edited, revised or released. No tombstone: as with SR-18's demo
-- numbers in 0009, there is nothing to keep burned, and one would stop
-- ensureMasters() from ever making it again if MP came back.
DELETE FROM revisions WHERE base IN (SELECT base FROM records WHERE system = 'MP' AND kind = 'subsystem_master');
DELETE FROM records   WHERE system = 'MP' AND kind = 'subsystem_master';

-- Anyone on MP is on EV, where the drivetrain went. Left alone they could
-- generate only in the shared subsystems, and could not even pick again:
-- after the first pick only an admin can change a subteam. "EV,MP" becomes
-- "EV,EV", which parseSubsystems() in src/auth.js folds on read.
UPDATE members
   SET subsystems = trim(replace(',' || upper(replace(subsystems, ' ', '')) || ',', ',MP,', ',EV,'), ',')
 WHERE ',' || upper(replace(subsystems, ' ', '')) || ',' LIKE '%,MP,%';
UPDATE vendor_parts SET system = 'EV' WHERE system = 'MP';

-- --- 3. E Powertrain's SR-18 block map ---------------------------------------
-- Rebuilt rather than patched, as in 0009, so this reads as the whole map.
DELETE FROM blocks WHERE system = 'MP';
DELETE FROM blocks WHERE car = '18' AND system = 'EV';
INSERT INTO blocks (car, system, block, name) VALUES
  ('18', 'EV', '01', 'Tractive Battery Pack'),
  ('18', 'EV', '02', 'Modules'),
  ('18', 'EV', '03', 'Inverter Box'),
  ('18', 'EV', '04', 'Drivetrain'),
  ('18', 'EV', '05', 'Cooling'),
  ('18', 'EV', '06', 'Charger'),
  ('18', 'EV', '07', 'Hand Cart');

-- --- 4. Say so in the audit trail --------------------------------------------
INSERT INTO audit_log (actor, action, target, detail) VALUES
  ('migration 0010', 'admin', 'SR-18',
   '{"event":"powertrain_restructure","note":"MP retired and its master removed; MP members moved to EV; EV blocks are now Tractive Battery Pack, Modules, Inverter Box, Drivetrain, Cooling, Charger, Hand Cart"}');

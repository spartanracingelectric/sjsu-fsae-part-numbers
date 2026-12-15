-- ===========================================================================
-- Subsystems are the subteams.
-- ===========================================================================
-- Decided at the part-number meeting in late September 2026:
--
--   * A subsystem is a subteam. Business and software make no parts, so they
--     get no numbers. Brakes, Steering and Wheels & Tires had their own codes
--     on SR-17's sheet but are all one subteam, Suspension, so they become
--     blocks inside SU. Powertrain is two subteams, so it is two subsystems:
--     EV (E Powertrain) and the new MP (M Powertrain). R&D is new, and is one
--     subsystem with no split.
--
--   * Jigs & Tooling and Miscellaneous stay, and every subteam may number into
--     them. Miscellaneous is now only for non-standard hardware: standard NAS,
--     AN, MS and McMaster hardware is a vendor part and keeps the vendor's
--     number.
--
--   * Car and subsystem masters are not something a person generates. A car
--     has exactly one of each, so the registry makes them itself -- here for
--     SR-18, and in src/index.js#ensureMasters for any car or subsystem added
--     later.
--
--   * Everything numbered under SR-18 so far was a demo or a test. It is
--     wiped, tombstones included, so every block starts again at 01. SR-17 and
--     earlier (legacy_parts) is not touched: the team still needs it.
--
-- Backward compatibility with the old SR-18 codes was explicitly not wanted.
-- ===========================================================================

-- --- 1. Wipe SR-18's demo numbers and reset the generator ---------------------
-- Tombstones too. They exist so a number that escaped onto a drawing is never
-- reissued; none of these did, and leaving them would start SR-18 with gaps
-- in it for parts that were never real.
DELETE FROM revisions       WHERE base IN (SELECT base FROM records WHERE car = '18');
DELETE FROM records         WHERE car = '18';
DELETE FROM deleted_records WHERE car = '18';

-- --- 2. Subsystems -----------------------------------------------------------
-- open_to_all: every member may number here, whatever their subteam. The rest
--              are locked to their own subteam's members (leads and admins
--              can issue anywhere -- see canIssueIn() in src/auth.js).
-- has_master:  the subsystem gets an automatic master assembly. Only parts of
--              the car do; jigs, loose hardware and R&D projects do not.
ALTER TABLE systems ADD COLUMN open_to_all INTEGER NOT NULL DEFAULT 0;
ALTER TABLE systems ADD COLUMN has_master  INTEGER NOT NULL DEFAULT 1;

UPDATE systems SET name = 'Chassis'      WHERE code = 'FR';
UPDATE systems SET name = 'E Powertrain' WHERE code = 'EV';
-- AM goes to M Powertrain, mirroring EV's AE. Nothing was ever numbered under
-- MS, so its prefixes are free to move; H is for hardware.
UPDATE systems SET name = 'Miscellaneous', assembly_prefix = 'AH', master_prefix = 'MAH'
  WHERE code = 'MS';
UPDATE systems SET open_to_all = 1, has_master = 0 WHERE code IN ('JT', 'MS');

-- Retired rather than deleted: vendor parts and old roster entries may still
-- carry the codes, and an inactive row keeps them explainable while every
-- list in the app stops offering them.
UPDATE systems SET is_active = 0 WHERE code IN ('BR', 'ST', 'WT');

INSERT INTO systems (code, name, assembly_prefix, master_prefix, sort_order, is_active, open_to_all, has_master) VALUES
  ('MP', 'M Powertrain', 'AM', 'MAM', 3, 1, 0, 1),
  ('RD', 'R&D',          'AR', 'MAR', 6, 1, 0, 0);

-- The car master is 18-00-MASR18: 00 sits where a subsystem code goes, and
-- records.system is a foreign key into this table. Without a row for '00' the
-- car master could never be written -- D1 enforces foreign keys, so every
-- attempt failed. Inactive, so nothing ever offers it as a subsystem.
INSERT INTO systems (code, name, assembly_prefix, master_prefix, sort_order, is_active, open_to_all, has_master)
  VALUES ('00', 'Whole car', '', 'MASR', -1, 0, 0, 0);

UPDATE systems SET sort_order = CASE code
  WHEN 'AA' THEN 0  WHEN 'FR' THEN 1  WHEN 'EV' THEN 2  WHEN 'MP' THEN 3
  WHEN 'EE' THEN 4  WHEN 'SU' THEN 5  WHEN 'RD' THEN 6  WHEN 'JT' THEN 7
  WHEN 'MS' THEN 8  ELSE sort_order END;

-- --- 3. The SR-18 block map --------------------------------------------------
-- Rebuilt rather than patched: blocks were renumbered, split, merged in from
-- BR/ST/WT, and dropped (Accumulator Modules, Accumulator Cart, Motor and
-- Mounting, Pedal Interface, Wheel Hardware, and the paint/driver-gear/spares
-- blocks that never needed part numbers). Leads add more on the Admin page.
DELETE FROM blocks WHERE car = '18';
INSERT INTO blocks (car, system, block, name) VALUES
  ('18', 'AA', '01', 'Front Wing'),
  ('18', 'AA', '02', 'Rear Wing'),
  ('18', 'AA', '03', 'Undertray and Sidepods'),
  ('18', 'AA', '04', 'Body'),
  ('18', 'AA', '05', 'Powertrain Cover'),
  ('18', 'AA', '06', 'Drag Reduction System'),
  ('18', 'FR', '01', 'Frame'),
  ('18', 'FR', '02', 'Pedal Box'),
  ('18', 'FR', '03', 'Firewall'),
  ('18', 'FR', '04', 'Impact Attenuator'),
  ('18', 'FR', '05', 'Seat'),
  ('18', 'FR', '06', 'Headrest and Restraints'),
  ('18', 'FR', '07', 'Brackets'),
  ('18', 'FR', '08', 'Floor and Panels'),
  ('18', 'EV', '01', 'Tractive Battery Pack'),
  ('18', 'EV', '02', 'Powerpack'),
  ('18', 'EV', '03', 'Charger'),
  ('18', 'EV', '04', 'Cooling'),
  ('18', 'MP', '01', 'Drivetrain'),
  ('18', 'EE', '01', 'Harness'),
  ('18', 'EE', '02', 'PCBs'),
  ('18', 'EE', '03', 'Sensors'),
  ('18', 'EE', '04', 'Enclosures'),
  ('18', 'EE', '05', 'LV Battery'),
  ('18', 'EE', '06', 'Dash and Driver Interface'),
  ('18', 'SU', '01', 'Inboard'),
  ('18', 'SU', '02', 'Outboard'),
  ('18', 'SU', '03', 'Rod Ends'),
  ('18', 'SU', '04', 'Shocks and Springs'),
  ('18', 'SU', '05', 'Brake Rotors and Tophats'),
  ('18', 'SU', '06', 'Brake Calipers and Pads'),
  ('18', 'SU', '07', 'Brake Hydraulics'),
  ('18', 'SU', '08', 'Steering Rack and Mounts'),
  ('18', 'SU', '09', 'Steering Column'),
  ('18', 'SU', '10', 'Steering Wheel'),
  ('18', 'SU', '11', 'Steering Quick Release'),
  ('18', 'SU', '12', 'Wheels'),
  ('18', 'SU', '13', 'Tires'),
  ('18', 'RD', '01', 'General'),
  ('18', 'JT', '01', 'Aero Tooling'),
  ('18', 'JT', '02', 'Chassis Jigs'),
  ('18', 'JT', '03', 'Powertrain Jigs'),
  ('18', 'JT', '04', 'Suspension Jigs'),
  ('18', 'JT', '05', 'Electronics Fixtures'),
  ('18', 'JT', '06', 'Test Benches'),
  ('18', 'JT', '07', 'Machining Fixtures and Workholding'),
  ('18', 'MS', '01', 'Non-Standard Hardware');

-- --- 4. Anything else that still says BR, ST or WT ---------------------------
-- A lead of "SU,BR" leads SU now. Duplicates this leaves ("SU,SU") are folded
-- on read by parseSubsystems() in src/auth.js.
UPDATE members
   SET subsystems = trim(replace(replace(replace(
         ',' || upper(replace(subsystems, ' ', '')) || ',',
         ',BR,', ',SU,'), ',ST,', ',SU,'), ',WT,', ',SU,'), ',')
 WHERE ',' || upper(replace(subsystems, ' ', '')) || ',' GLOB '*,[BSW][RT],*';
UPDATE vendor_parts SET system = 'SU' WHERE system IN ('BR', 'ST', 'WT');

-- --- 5. Masters --------------------------------------------------------------
-- The same rows ensureMasters() in src/index.js makes for a car or subsystem
-- added later, made here for SR-18. The tombstone check means a master
-- somebody deleted by hand is not silently resurrected; the app itself
-- refuses to delete one.
INSERT OR IGNORE INTO records
  (base, number, car, system, block, assy, part, kind, description, owner_email, owner_name)
SELECT c.code || '-00-MASR' || c.code, c.code || '-00-MASR' || c.code || '-1A',
       c.code, '00', '', '', '', 'car_master', c.name || ' Master Assembly',
       'registry', 'Created automatically'
  FROM cars c
 WHERE c.is_active = 1
   AND NOT EXISTS (SELECT 1 FROM deleted_records d WHERE d.base = c.code || '-00-MASR' || c.code);

INSERT OR IGNORE INTO records
  (base, number, car, system, block, assy, part, kind, description, owner_email, owner_name)
SELECT c.code || '-' || s.code || '-' || s.master_prefix || c.code,
       c.code || '-' || s.code || '-' || s.master_prefix || c.code || '-1A',
       c.code, s.code, '', '', '', 'subsystem_master', s.name || ' Master Assembly',
       'registry', 'Created automatically'
  FROM cars c, systems s
 WHERE c.is_active = 1 AND s.is_active = 1 AND s.has_master = 1
   AND NOT EXISTS (SELECT 1 FROM deleted_records d
                    WHERE d.base = c.code || '-' || s.code || '-' || s.master_prefix || c.code);

INSERT OR IGNORE INTO revisions (base, rev, rev_num, rev_letter, reason, actor)
SELECT base, '1A', 1, 'A', 'Created automatically', 'registry'
  FROM records
 WHERE kind IN ('car_master', 'subsystem_master') AND owner_email = 'registry';

-- --- 6. Say so in the audit trail --------------------------------------------
INSERT INTO audit_log (actor, action, target, detail) VALUES
  ('migration 0009', 'admin', 'SR-18',
   '{"event":"subteam_restructure","note":"SR-18 demo numbers wiped and numbering reset; subsystems now match subteams; car and subsystem masters created automatically"}');

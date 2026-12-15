-- ===========================================================================
-- EV Powertrain.
-- ===========================================================================
-- "E Powertrain" (0009) was only ever the name that paired with "M
-- Powertrain". MP was retired in 0010, so EV goes back to the name it had
-- from the start (0002). The code, and every number, stay EV.
-- ===========================================================================

UPDATE systems SET name = 'EV Powertrain' WHERE code = 'EV';

-- The automatic master was named after the subsystem when it was made. Only
-- rename it if it still carries that name, so a description somebody wrote
-- is never overwritten. Like an edit made in the app, this is not a revision.
UPDATE records
   SET description = 'EV Powertrain Master Assembly', updated_at = datetime('now')
 WHERE system = 'EV' AND kind = 'subsystem_master'
   AND description = 'E Powertrain Master Assembly';

INSERT INTO audit_log (actor, action, target, detail) VALUES
  ('migration 0011', 'admin', 'EV',
   '{"event":"subsystem_renamed","from":"E Powertrain","to":"EV Powertrain","note":"its automatic master renamed to match"}');

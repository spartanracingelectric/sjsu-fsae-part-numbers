-- ===========================================================================
-- First-run training.
-- ===========================================================================
-- The registry's failure mode is not the software; it is a new member issuing
-- a number they did not need, into a block that was not theirs, described as
-- "plate v2". SR-17 died of exactly that. Nobody reads a convention sheet, so
-- the convention is taught once, on the way in, before the first number.
--
-- One nullable timestamp is the whole feature. NULL means "has not finished
-- the training"; a date means they have, and when. A column rather than a
-- browser flag on purpose: it must survive a new laptop, a cleared cache and
-- an incognito window, because the point is that every person has been
-- through it once -- not every browser.
--
-- Existing members are back-filled as already trained. They were using the
-- registry before the training existed, and locking the team out of a live
-- tool to make them watch a slideshow is not a migration, it is an outage.
-- ===========================================================================

ALTER TABLE members ADD COLUMN onboarded_at TEXT;

UPDATE members SET onboarded_at = datetime('now') WHERE last_seen IS NOT NULL;

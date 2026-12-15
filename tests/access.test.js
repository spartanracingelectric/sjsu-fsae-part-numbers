/** Who may mint numbers where. Run: npm test */
import assert from "node:assert/strict";
import test from "node:test";
import { canIssueIn, requireIssueAccess, parseSubsystems, AuthError } from "../src/auth.js";

// The shape loadSystems() returns, trimmed to what the rule reads.
const SYSTEMS = {
  AA: { code: "AA", name: "Aerodynamics", open_to_all: 0 },
  SU: { code: "SU", name: "Suspension",   open_to_all: 0 },
  EV: { code: "EV", name: "EV Powertrain", open_to_all: 0 },
  JT: { code: "JT", name: "Jigs and Tooling", open_to_all: 1 },
  MS: { code: "MS", name: "Miscellaneous",    open_to_all: 1 },
};
const member = (...subs) => ({ role: "member", email: "m@sjsu.edu", subsystems: subs });

test("a member numbers in their own subteam and nowhere else", () => {
  const aero = member("AA");
  assert.equal(canIssueIn(aero, SYSTEMS.AA), true);
  assert.equal(canIssueIn(aero, SYSTEMS.EV), false, "the aero member cannot make a powertrain number");
  assert.equal(canIssueIn(aero, SYSTEMS.SU), false);
});

test("the shared subsystems are open to every member, with or without a subteam", () => {
  for (const who of [member("AA"), member()]) {
    assert.equal(canIssueIn(who, SYSTEMS.JT), true);
    assert.equal(canIssueIn(who, SYSTEMS.MS), true);
  }
  assert.equal(canIssueIn(member(), SYSTEMS.SU), false, "no subteam yet means no subteam's subsystem");
});

test("leads and admins can issue anywhere, so 'ask a lead' works", () => {
  for (const role of ["lead", "admin"]) {
    const u = { role, email: "l@sjsu.edu", subsystems: ["AA"] };
    for (const sys of Object.values(SYSTEMS)) assert.equal(canIssueIn(u, sys), true, `${role} in ${sys.code}`);
  }
});

test("an unknown subsystem is never issuable", () => {
  assert.equal(canIssueIn({ role: "admin", subsystems: [] }, undefined), false);
});

test("a refusal says why, and what to do about it", () => {
  assert.throws(() => requireIssueAccess(member("AA"), SYSTEMS.EV, SYSTEMS),
    (e) => e instanceof AuthError && e.status === 403 && /Aerodynamics/.test(e.message) && /lead/.test(e.message));
  assert.throws(() => requireIssueAccess(member(), SYSTEMS.SU, SYSTEMS),
    (e) => /Pick your subteam/.test(e.message) && /Jigs and Tooling and Miscellaneous/.test(e.message));
  assert.doesNotThrow(() => requireIssueAccess(member("SU"), SYSTEMS.SU, SYSTEMS));
});

test("subteam lists are cleaned and de-duplicated", () => {
  assert.deepEqual(parseSubsystems("su, SU,aa"), ["SU", "AA"], "migration 0009 can leave SU,SU behind");
  assert.deepEqual(parseSubsystems(""), []);
  assert.deepEqual(parseSubsystems(null), []);
});

/** Unit tests for the number format. Run: npm test */
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBase, formatNumber, formatRev, parseNumber, parseLegacyNumber,
  nextRevision, nextSlotAfterHighest, splitCarQuery, NumberingError,
} from "../src/numbering.js";

const SYSTEMS = {
  EV: { assembly_prefix: "AE", master_prefix: "MAE" },
  SU: { assembly_prefix: "AS", master_prefix: "MAS" },
};

test("formats each kind of number", () => {
  assert.equal(formatBase({ car: "18", system: "EV", block: "01", assy: "03", part: "01", kind: "part" }),
               "18-EV-010301");
  assert.equal(formatBase({ car: "18", system: "EV", block: "01", assy: "03", kind: "assembly", assemblyPrefix: "AE" }),
               "18-EV-AE0103");
  assert.equal(formatBase({ car: "18", system: "EV", kind: "subsystem_master", masterPrefix: "MAE" }),
               "18-EV-MAE18");
  assert.equal(formatBase({ car: "18", system: "00", kind: "car_master" }), "18-00-MASR18");
  assert.equal(formatNumber("18-EV-010301", 2, "B"), "18-EV-010301-2B");
  assert.equal(formatRev(3, "A"), "3A");
});

test("rejects malformed slots", () => {
  assert.throws(() => formatBase({ car: "18", system: "EV", block: "00", assy: "03", part: "01", kind: "part" }),
                NumberingError, "block 00 is reserved");
  assert.throws(() => formatBase({ car: "18", system: "EV", block: "1", assy: "03", part: "01", kind: "part" }),
                NumberingError, "one-digit block");
  assert.throws(() => formatBase({ car: "18", system: "EV", block: "01", assy: "03", part: "100", kind: "part" }),
                NumberingError, "three-digit part");
  assert.throws(() => formatBase({ car: "8", system: "EV", kind: "car_master" }), NumberingError);
});

test("round-trips through the parser", () => {
  for (const [n, want] of [
    ["18-EV-010301-1A", { kind: "part", car: "18", system: "EV", block: "01", assy: "03", part: "01", revNum: 1, revLetter: "A" }],
    ["18-EV-AE0103-2B", { kind: "assembly", car: "18", system: "EV", block: "01", assy: "03", part: "", revNum: 2, revLetter: "B" }],
    ["18-EV-MAE18-1A", { kind: "subsystem_master", car: "18", system: "EV", revNum: 1, revLetter: "A" }],
    ["18-00-MASR18-1A", { kind: "car_master", car: "18", system: "00", revNum: 1, revLetter: "A" }],
  ]) assert.deepEqual(parseNumber(n, SYSTEMS), want, n);
});

test("parser rejects near-misses instead of guessing", () => {
  for (const n of [
    "18-EV-01030-1A",    // five digits: the SR-17 width, not ours
    "18-XX-010301-1A",   // unknown subsystem
    "18-BR-010301-1A",   // brakes are blocks inside SU now, not a subsystem
    "18-MP-010301-1A",   // MP was retired; the drivetrain is an EV block
    "18-EV-AS0103-1A",   // wrong assembly prefix for EV
    "18-SU-AE0103-1A",   // EV's prefix on a Suspension number
    "18-EV-AE010301-1A", // six digits after an assembly prefix
    "hello",
  ]) assert.equal(parseNumber(n, SYSTEMS), null, n);
});

test("tolerates the whitespace and case the old sheet was full of", () => {
  assert.deepEqual(parseNumber("  18-ev-010301-1a  ", SYSTEMS), parseNumber("18-EV-010301-1A", SYSTEMS));
  assert.deepEqual(parseNumber("18 - EV - 010301 - 1A", SYSTEMS), parseNumber("18-EV-010301-1A", SYSTEMS));
});

test("reads SR-17-era numbers for the historical registry", () => {
  assert.deepEqual(parseLegacyNumber("17- BR-30211 - 1A"),
    { kind: "part", car: "17", system: "BR", block: "3", assy: "02", part: "11", revNum: 1, revLetter: "A" });
  assert.equal(parseLegacyNumber("17-EV-AE103-1A").kind, "assembly");
  assert.equal(parseLegacyNumber("17-EV-20112-1B.").part, "12", "trailing period tolerated");
});

test("revisions: numbered before release, lettered after", () => {
  assert.deepEqual(nextRevision({ rev_num: 1, rev_letter: "A", released: 0 }), { rev_num: 2, rev_letter: "A" });
  assert.deepEqual(nextRevision({ rev_num: 5, rev_letter: "A", released: 0 }), { rev_num: 6, rev_letter: "A" });
  assert.deepEqual(nextRevision({ rev_num: 3, rev_letter: "A", released: 1 }), { rev_num: 3, rev_letter: "B" });
  assert.deepEqual(nextRevision({ rev_num: 3, rev_letter: "B", released: 1 }), { rev_num: 3, rev_letter: "C" });
  assert.throws(() => nextRevision({ rev_num: 3, rev_letter: "Z", released: 1 }), NumberingError);
});

test("a car typed into a search becomes a filter", () => {
  assert.deepEqual(splitCarQuery("SR17"), { car: "17", text: "" });
  assert.deepEqual(splitCarQuery("SR-17 bellcrank"), { car: "17", text: "bellcrank" });
  assert.deepEqual(splitCarQuery("sr 14"), { car: "14", text: "" });
  assert.deepEqual(splitCarQuery("front sr-16 wing"), { car: "16", text: "front wing" });
  assert.deepEqual(splitCarQuery("SR17-SU"), { car: "17", text: "-SU" }, "the rest still LIKE-matches 17-SU-...");
  // Only a whole token: these are something else that happens to contain it.
  assert.deepEqual(splitCarQuery("sr171"), { car: null, text: "sr171" });
  assert.deepEqual(splitCarQuery("usr17"), { car: null, text: "usr17" });
  assert.deepEqual(splitCarQuery("17-SU"), { car: null, text: "17-SU" });
  assert.deepEqual(splitCarQuery(null), { car: null, text: "" });
});

test("slots advance past the highest and never fill a gap", () => {
  assert.equal(nextSlotAfterHighest([]), "01");
  assert.equal(nextSlotAfterHighest(["01", "02", "03"]), "04");
  assert.equal(nextSlotAfterHighest(["01", "03"]), "04", "a voided 02 stays burned");
  assert.equal(nextSlotAfterHighest(["00"]), "01", "master does not block the first part");
  assert.equal(nextSlotAfterHighest([], { from: 0 }), "00");
  assert.throws(() => nextSlotAfterHighest(["99"]), NumberingError, "full group is an error, not a wrap");
});

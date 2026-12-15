/**
 * SR-18 part number format. Pure functions, no I/O -- everything here is
 * unit-testable and is the single place the format is defined.
 *
 *   Part              18-EV-010301-1A     car · system · block(2) assy(2) part(2) · rev
 *   Assembly          18-EV-AE0103-1A     car · system · prefix + block(2) assy(2) · rev
 *   Subsystem master  18-EV-MAE18-1A      car · system · masterPrefix + car
 *   Car master        18-00-MASR18-1A
 *
 * assy '00' is the master of its block. part '00' is the master of its assembly.
 * Block '00' is reserved and never issued.
 */

export const SLOT = /^[0-9]{2}$/;
export const CAR = /^[0-9]{2}$/;
export const SYSTEM = /^[A-Z]{2}$/;

export class NumberingError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "NumberingError";
    this.field = field;
  }
}

/** '1A' from (1, 'A'). */
export function formatRev(revNum, revLetter) {
  return `${revNum}${revLetter}`;
}

/**
 * Revision-less identity. This string is what the UNIQUE index protects, so it
 * must be a pure function of the slots -- never of the description or the clock.
 */
export function formatBase(r) {
  const { car, system, kind } = r;
  if (!CAR.test(car)) throw new NumberingError(`Bad car code: ${car}`, "car");

  switch (kind) {
    case "car_master":
      return `${car}-00-MASR${car}`;

    case "subsystem_master":
      if (!r.masterPrefix) throw new NumberingError("Missing master prefix", "system");
      return `${car}-${system}-${r.masterPrefix}${car}`;

    case "assembly":
      requireSlot(r.block, "block");
      requireSlot(r.assy, "assy");
      if (!r.assemblyPrefix) throw new NumberingError("Missing assembly prefix", "system");
      return `${car}-${system}-${r.assemblyPrefix}${r.block}${r.assy}`;

    case "part":
      requireSlot(r.block, "block");
      requireSlot(r.assy, "assy");
      requireSlot(r.part, "part");
      return `${car}-${system}-${r.block}${r.assy}${r.part}`;

    default:
      throw new NumberingError(`Unknown record kind: ${kind}`, "kind");
  }
}

function requireSlot(v, field) {
  if (!SLOT.test(v ?? "")) {
    throw new NumberingError(`${field} must be exactly two digits, got ${JSON.stringify(v)}`, field);
  }
  if (field === "block" && v === "00") {
    throw new NumberingError("Block 00 is reserved and cannot be issued", "block");
  }
}

export function formatNumber(base, revNum, revLetter) {
  return `${base}-${formatRev(revNum, revLetter)}`;
}

/**
 * Parse a full SR-18-era number back into slots.
 * `systems` maps code -> {assembly_prefix, master_prefix}; needed because the
 * assembly prefix is data, not a constant.
 * Returns null if the string is not a valid current-format number.
 */
export function parseNumber(input, systems) {
  const s = String(input ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const m = /^(\d{2})-([A-Z0-9]{2})-([A-Z]*)(\d+)(?:-(\d+)([A-Z]))?$/.exec(s);
  if (!m) return null;

  const [, car, system, alpha, digits, revNum, revLetter] = m;
  const rev = revNum ? { revNum: parseInt(revNum, 10), revLetter } : null;

  // Car master: 18-00-MASR18
  if (system === "00" && alpha === "MASR") {
    return { kind: "car_master", car, system, ...rev };
  }

  const sys = systems?.[system];
  if (!sys) return null;

  if (alpha === "") {
    // Part: six digits, block+assy+part
    if (digits.length !== 6) return null;
    return {
      kind: "part", car, system,
      block: digits.slice(0, 2), assy: digits.slice(2, 4), part: digits.slice(4, 6),
      ...rev,
    };
  }
  if (alpha === sys.assembly_prefix) {
    if (digits.length !== 4) return null;
    return {
      kind: "assembly", car, system,
      block: digits.slice(0, 2), assy: digits.slice(2, 4), part: "",
      ...rev,
    };
  }
  if (alpha === sys.master_prefix) {
    return { kind: "subsystem_master", car, system, ...rev };
  }
  return null;
}

/**
 * Parse an SR-17-or-earlier number (3-digit assembly / 5-digit part).
 * Used only to interpret the historical registry, never to issue.
 */
export function parseLegacyNumber(input) {
  const s = String(input ?? "").trim().toUpperCase().replace(/\s+/g, "").replace(/\.$/, "");
  let m = /^(\d{2})-([A-Z]{2})-(\d{5})-(\d+)([A-Z])$/.exec(s);
  if (m) {
    return {
      kind: "part", car: m[1], system: m[2],
      block: m[3].slice(0, 1), assy: m[3].slice(1, 3), part: m[3].slice(3, 5),
      revNum: parseInt(m[4], 10), revLetter: m[5],
    };
  }
  m = /^(\d{2})-([A-Z]{2})-([A-Z]{2})(\d{3})(?:-(\d+)([A-Z]))?$/.exec(s);
  if (m) {
    return {
      kind: "assembly", car: m[1], system: m[2], prefix: m[3],
      block: m[4].slice(0, 1), assy: m[4].slice(1, 3),
      revNum: m[5] ? parseInt(m[5], 10) : null, revLetter: m[6] ?? null,
    };
  }
  return null;
}

/**
 * Next revision.
 *   Before release to manufacturing -> bump the number, reset letter:  1A -> 2A
 *   After  release to manufacturing -> bump the letter:                3A -> 3B
 * This is the SR-17 rule, written down so it stops being folklore.
 */
export function nextRevision({ rev_num, rev_letter, released }) {
  if (!released) return { rev_num: rev_num + 1, rev_letter: "A" };
  if (rev_letter === "Z") {
    throw new NumberingError(
      "Revision Z reached. 26 post-release changes means this part needs a new " +
      "number, not another revision -- talk to your subsystem lead.",
      "rev_letter"
    );
  }
  return {
    rev_num,
    rev_letter: String.fromCharCode(rev_letter.charCodeAt(0) + 1),
  };
}

/**
 * Pull a car out of a search: "SR17", "SR-17", "sr 17".
 *
 * Numbers are stored as `17-SU-...`, so typing the car the way people actually
 * say it matched nothing at all -- not in the text index, and not in a LIKE on
 * the number. This turns it into a filter and hands back whatever else was
 * typed, so "SR17 bellcrank" searches SR-17 for bellcrank.
 *
 * Only a whole token counts: "sr171" and "usr17" are left alone.
 */
export function splitCarQuery(input) {
  const s = String(input ?? "");
  const m = /(?<![a-z0-9])sr[\s-]?(\d{2})(?!\d)/i.exec(s);
  if (!m) return { car: null, text: s.trim() };
  const text = (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
  return { car: m[1], text };
}

/** Two-digit slot string from an integer. */
export const pad2 = (n) => String(n).padStart(2, "0");

/**
 * The next slot to issue: one past the highest ever used.
 *
 * Deliberately does NOT fill gaps. A number that was issued and later voided
 * may already be on a drawing, a CAD filename, or a purchase order, so it stays
 * burned forever. Gaps in the sequence are correct and expected.
 */
export function nextSlotAfterHighest(taken, { from = 1, to = 99, label = "slot" } = {}) {
  let highest = from - 1;
  for (const t of taken) {
    if (!SLOT.test(t)) continue;
    const n = parseInt(t, 10);
    if (n > highest) highest = n;
  }
  const next = highest + 1;
  if (next > to) {
    throw new NumberingError(
      `This group is full -- ${label} ${pad2(to)} has been issued. ` +
      `Numbers are never reused, so this needs a new ` +
      `${label === "part" ? "assembly" : "block"}. Talk to your subsystem lead.`,
      label
    );
  }
  return pad2(next);
}

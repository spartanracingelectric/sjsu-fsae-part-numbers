#!/usr/bin/env python3
"""
Extract every part number ever used on SR-17 (and the SR-13/14/16 carryovers it
references) from the SR-17 Part Number Reference Sheet, and emit a D1 seed file.

These rows are REFERENCE ONLY. They are never issued by the generator -- SR-18
numbers all start with "18-", so collision with them is impossible by
construction. They exist so a member can search "bellcrank pivot plate" and find
that SR-17 already made one, instead of redesigning it.

Usage:
    python3 tools/extract_legacy.py \
        "../SR-17 Part Number Reference Sheet.xlsx" \
        migrations/0003_seed_legacy.sql
"""
import sys, re, unicodedata

try:
    import openpyxl
except ImportError:
    sys.exit("pip install openpyxl")

SHEETS = ["Powertrain", "Chassis", "Suspension", "Aerodynamics", "Electronics"]

# Column A holds part numbers on every sheet. Suspension has a second table in
# column F (the brake rotor/tophat block) that would otherwise be lost.
EXTRA_COLS = {"Suspension": [5]}

PART_RE = re.compile(r"^(\d{2})-([A-Z]{2})-(\d{5})-(\d+[A-Z])$")
ASSY_RE = re.compile(r"^(\d{2})-([A-Z]{2})-([A-Z]{2})(\d+)(?:-(\d+[A-Z]))?$")
MSTR_RE = re.compile(r"^(\d{2})-([A-Z0-9]{2})-(MA[A-Z]+)(\d+)(?:-(\d+[A-Z]))?$")
# Vendor part: an acronym then a vendor's own number. "SR-" prefix = modified.
VEND_RE = re.compile(r"^(SR-)?([A-Z][A-Z0-9]{1,5})-([A-Z0-9][A-Z0-9_\-./]*)$")

# Rows that are section headers or notes, not parts.
NOISE = {
    "PART NUMBER", "DESCRIPTION", "MASTER", "MISC VVV", "FRAME", "BRACKETS",
    "PEDAL BOX", "IMPACT ATTENUATOR", "SEAT", "FIREWALL", "HEADREST", "JIGS",
    "MISCELLANEOUS", "INBOARD", "OUTBOARD", "BRAKES", "STEERING", "WHEELS",
    "AERO MASTER", "FRONT WING", "REAR WING", "SIDEPODS", "DRIVETRAIN",
    "BODY AND POWERTRAIN COVER", "DRAG REDUCTION SYSTEM", "POWERPACK",
    "CHARGER", "MODULES", "ACCUMULATOR CART", "COOLING", "TEST BENCH",
    "TESTING AND VALIDATION", "TBC MACHINING PROCCESS", "BRAKE BIAS BRACKET",
    "BRAKE LINES", "17-EV", "17-EE",
}


def clean(v):
    """Normalize a cell: strip, collapse whitespace, fix unicode dashes/quotes."""
    if v is None:
        return ""
    s = unicodedata.normalize("NFKC", str(v))
    s = s.replace("–", "-").replace("—", "-")  # en/em dash -> hyphen
    s = s.replace("’", "'").replace("“", '"').replace("”", '"')
    return re.sub(r"\s+", " ", s).strip()


def canonical(raw):
    """Strip all whitespace and uppercase, so '17- BR-30211 - 1A' matches."""
    return re.sub(r"\s+", "", raw).upper().rstrip(".")


def classify(canon):
    """Return (kind, car, system) for a canonicalized number."""
    m = PART_RE.match(canon)
    if m:
        return "part", m.group(1), m.group(2)
    m = MSTR_RE.match(canon)
    if m:
        return "master", m.group(1), m.group(2)
    m = ASSY_RE.match(canon)
    if m:
        return "assembly", m.group(1), m.group(2)
    m = VEND_RE.match(canon)
    if m:
        return ("vendor_modified" if m.group(1) else "vendor"), None, None
    return "unparsed", None, None


def sql_str(s):
    return "NULL" if s is None or s == "" else "'" + s.replace("'", "''") + "'"


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "SR-17 Part Number Reference Sheet.xlsx"
    out = sys.argv[2] if len(sys.argv) > 2 else "migrations/0003_seed_legacy.sql"

    wb = openpyxl.load_workbook(src, data_only=True)
    seen, rows = {}, []

    for sheet in SHEETS:
        ws = wb[sheet]
        cols = [0] + EXTRA_COLS.get(sheet, [])
        for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=8):
            for c in cols:
                if c >= len(row):
                    continue
                raw = clean(row[c].value)
                if not raw or raw.upper() in NOISE:
                    continue
                # A number must contain a digit and look like an identifier.
                if not re.search(r"\d", raw) or " " in raw and len(raw.split()) > 3:
                    continue
                canon = canonical(raw)
                kind, car, system = classify(canon)
                if kind == "unparsed":
                    continue
                desc = clean(row[c + 1].value) if c + 1 < len(row) else ""
                # Keep the first sighting; record later ones as collisions.
                if canon in seen:
                    prev = seen[canon]
                    if desc and desc.lower() != (prev["description"] or "").lower():
                        prev["collision"] = (prev.get("collision") or "") + \
                            f"[also used for: {desc} ({sheet} row {row[0].row})] "
                    continue
                rec = {
                    "number": canon, "as_written": raw, "kind": kind,
                    "car": car, "system": system, "description": desc,
                    "source": f"{sheet}!A{row[0].row}" if c == 0 else f"{sheet}!F{row[0].row}",
                    "collision": None,
                }
                seen[canon] = rec
                rows.append(rec)

    with open(out, "w") as f:
        f.write("-- Generated by tools/extract_legacy.py -- DO NOT EDIT BY HAND.\n")
        f.write("-- Historical part numbers from the SR-17 reference sheet.\n")
        f.write("-- Reference only: the generator never issues these.\n\n")
        f.write("DELETE FROM legacy_parts;\n\n")
        for r in rows:
            f.write(
                "INSERT INTO legacy_parts "
                "(number, as_written, kind, car, system, description, source, collision_note) VALUES ("
                + ", ".join([
                    sql_str(r["number"]), sql_str(r["as_written"]), sql_str(r["kind"]),
                    sql_str(r["car"]), sql_str(r["system"]), sql_str(r["description"]),
                    sql_str(r["source"]),
                    sql_str(r["collision"].strip() if r["collision"] else None),
                ]) + ");\n"
            )

    kinds = {}
    for r in rows:
        kinds[r["kind"]] = kinds.get(r["kind"], 0) + 1
    dups = sum(1 for r in rows if r["collision"])
    print(f"wrote {len(rows)} legacy records -> {out}")
    print(f"  by kind: {kinds}")
    print(f"  numbers reused for >1 part in SR-17: {dups}")


if __name__ == "__main__":
    main()

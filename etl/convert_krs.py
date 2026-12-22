"""
Convert the KRS entrepreneurs dataset into the compact frontend format.

Source: data/KRS/kobiety_przedsiębiorcy_krs.dta -- one Stata file, 380 rows
(one per powiat), 2023 only, compiled from the Krajowy Rejestr Sądowy by
Paweł Charasz (Chinese University of Hong Kong, Shenzhen). KRS covers
registered companies, so sole proprietorships (CEIDG) are out of scope.

Two populations, owners and management board members, each with a headcount
split by sex and a firm-level average:

  owners_powiat / owners_female_powiat   headcount in the powiat
  execs_powiat  / execs_female_powiat
  mean_share_owners_female               mean over FIRMS of each firm's
  mean_share_execs_female                female share -- every firm weighs
                                         the same regardless of its size

The file's own share_owners_female_powiat / share_execs_female_powiat are
deliberately NOT emitted: they are exactly female/total (verified to 1.5e-08
across all 380 rows), which the frontend's "% kobiet" view already computes
from the headcounts. Storing them again would be a second copy of the same
number under a different name.

The firm-average is stored as a two-sex measure, k and m rather than k
alone. Each firm's female and male shares sum to 1, so the means over firms
do too, which makes "average male share of a firm's owners" a real quantity
and lets Kobiety/Mężczyźni/Różnica/Proporcja all read normally. "Ogółem"
there would be a constant 100, so the measure carries hasTotal: false in
variables.js and t stays null here.

The measure key "sredni_udzial" ends in "_udzial" on purpose: isRateMeasure()
(app.js, audit_data.py, export_unit_csv.py) keys off that suffix to drop
%kobiet/%mężczyzn, which for this measure would only restate the Kobiety
view. The headcount measure keeps them, and that is where the pooled share
comes from.

Men are derived as total minus women. That holds only if the headcounts
count natural persons alone; a management board member must be one by law
(art. 18 KSH), and the owner and board female shares differ by a median of
0.25 pp, which is what you would expect if owners are natural persons too.
"""

import json
import os

import pandas as pd

SRC = "../data/KRS/kobiety_przedsiębiorcy_krs.dta"
OUT_DIR = "../data"
OUT_PATH = os.path.join(OUT_DIR, "krs.json")
YEAR = "2023"

# ageGroup key -> (headcount total column, headcount female column,
#                  firm-average column)
POPULATIONS = {
    "wlasciciele": ("owners_powiat", "owners_female_powiat", "mean_share_owners_female"),
    "zarzady": ("execs_powiat", "execs_female_powiat", "mean_share_execs_female"),
}


def load_official_teryt():
    """The 380 powiat codes the map actually draws, so a source row that
    doesn't correspond to one fails here rather than becoming a row nothing
    on the map can ever show."""
    powiaty = json.load(open(os.path.join(OUT_DIR, "powiaty.json"), encoding="utf-8"))
    return {f["properties"]["JPT_KOD_JE"] for f in powiaty["features"]}


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    src = os.path.join(here, SRC)
    if not os.path.exists(src):
        raise SystemExit(f"missing {src}")

    frame = pd.read_stata(src)
    expected = {"teryt_powiat", *(c for cols in POPULATIONS.values() for c in cols)}
    missing = expected - set(frame.columns)
    if missing:
        raise SystemExit(f"{os.path.basename(src)}: missing columns {sorted(missing)}")

    official = load_official_teryt()
    seen = set()
    out = {}

    for _, row in frame.iterrows():
        teryt = str(row["teryt_powiat"]).zfill(4)
        if teryt not in official:
            raise SystemExit(f"{teryt!r} is not one of the map's 380 powiat codes")
        if teryt in seen:
            raise SystemExit(f"{teryt!r} appears twice in the source")
        seen.add(teryt)

        year_slot = out.setdefault(teryt, {}).setdefault(YEAR, {})
        for age_group, (total_col, female_col, mean_col) in POPULATIONS.items():
            total, female = row[total_col], row[female_col]
            if pd.isna(total) or pd.isna(female):
                raise SystemExit(f"{teryt}: missing headcount in {total_col}/{female_col}")
            if female > total:
                raise SystemExit(f"{teryt}: {female_col} ({female}) exceeds {total_col} ({total})")
            women = int(round(female))
            year_slot[f"{age_group}__liczba"] = {
                "t": int(round(total)),
                "m": int(round(total)) - women,
                "k": women,
            }

            share = row[mean_col]
            if pd.isna(share):
                raise SystemExit(f"{teryt}: missing {mean_col}")
            # Stored as percentages to match the unit shown in the UI; the
            # male side is the complement, see module docstring.
            k = round(float(share) * 100, 2)
            year_slot[f"{age_group}__sredni_udzial"] = {
                "t": None,
                "m": round(100.0 - k, 2),
                "k": k,
            }

    if len(seen) != len(official):
        raise SystemExit(f"{len(seen)} powiaty in source, expected {len(official)}")

    with open(os.path.join(here, OUT_PATH), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    path = os.path.normpath(os.path.join(here, OUT_PATH))
    print(f"krs: {len(out)} powiatów x 1 rok -> {path} ({os.path.getsize(path) / 1000:.0f} kB)")


if __name__ == "__main__":
    main()

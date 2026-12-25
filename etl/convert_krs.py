"""
Convert the KRS entrepreneurs dataset into the compact frontend format.

Source: data/KRS/kobiety_przedsiębiorcy_krs.dta -- one Stata file, 380 rows
(one per powiat), 2023 only, compiled from the Krajowy Rejestr Sądowy by
Paweł Charasz (Chinese University of Hong Kong, Shenzhen). KRS covers
registered companies, so sole proprietorships (CEIDG) are out of scope.

Two populations, owners and management board members, each with a headcount
split by sex, a company-level average, and two single-sex-company shares:

  owners_powiat / owners_female_powiat   headcount in the powiat
  execs_powiat  / execs_female_powiat
  mean_share_owners_female               mean over COMPANIES of each one's
  mean_share_execs_female                female share -- every company weighs
                                         the same regardless of its size
  share_firms_no_women_owners            share of the powiat's companies with
  share_firms_no_men_owners              nobody of that sex in the role at
  share_firms_no_women_execs             all
  share_firms_no_men_execs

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

The two single-sex-company shares are stored under t alone, with k and m
null: "share of companies with no women on the board" is one number about
companies, not a quantity any one sex has a value for, so Kobiety/Różnica/
Proporcja/%kobiet would all be meaningless rather than merely empty. The
measures carry totalOnly: true in variables.js, which leaves "Ogółem" as
the only view. Note they do NOT complement each other -- a powiat's
no-women and no-men shares sum to roughly 0.63 for owners, the rest being
companies with both sexes in the role.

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

# ageGroup key -> source column for each measure this population emits.
POPULATIONS = {
    "wlasciciele": {
        "total": "owners_powiat",
        "female": "owners_female_powiat",
        "mean_share": "mean_share_owners_female",
        "no_women": "share_firms_no_women_owners",
        "no_men": "share_firms_no_men_owners",
    },
    "zarzady": {
        "total": "execs_powiat",
        "female": "execs_female_powiat",
        "mean_share": "mean_share_execs_female",
        "no_women": "share_firms_no_women_execs",
        "no_men": "share_firms_no_men_execs",
    },
}

# measure key in the output <- role in POPULATIONS above.
SINGLE_SEX_MEASURES = {"spolki_bez_kobiet": "no_women", "spolki_bez_mezczyzn": "no_men"}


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
    expected = {"teryt_powiat", *(c for cols in POPULATIONS.values() for c in cols.values())}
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
        for age_group, cols in POPULATIONS.items():
            total_col, female_col, mean_col = cols["total"], cols["female"], cols["mean_share"]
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

            for measure, role in SINGLE_SEX_MEASURES.items():
                col = cols[role]
                value = row[col]
                if pd.isna(value):
                    raise SystemExit(f"{teryt}: missing {col}")
                if not 0.0 <= float(value) <= 1.0:
                    raise SystemExit(f"{teryt}: {col} ({value}) is not a proportion in [0, 1]")
                year_slot[f"{age_group}__{measure}"] = {
                    "t": round(float(value) * 100, 2),
                    "m": None,
                    "k": None,
                }
            # Every company is in at most one of the two groups (a company
            # with no women and no men in the role would have nobody in it),
            # so overlapping shares mean the source changed shape.
            both = float(row[cols["no_women"]]) + float(row[cols["no_men"]])
            if both > 1.0 + 1e-9:
                raise SystemExit(
                    f"{teryt}: {cols['no_women']} + {cols['no_men']} = {both:.4f} exceeds 1"
                )

    if len(seen) != len(official):
        raise SystemExit(f"{len(seen)} powiaty in source, expected {len(official)}")

    with open(os.path.join(here, OUT_PATH), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    path = os.path.normpath(os.path.join(here, OUT_PATH))
    print(f"krs: {len(out)} powiatów x 1 rok -> {path} ({os.path.getsize(path) / 1000:.0f} kB)")


if __name__ == "__main__":
    main()

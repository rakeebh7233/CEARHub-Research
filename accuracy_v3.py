"""
Score a map (v2, v3, v3b, ...) against the EXISTING stratified accuracy sample.

Usage:
    python3 accuracy_v3.py labels_west.csv key_west.csv stats_west_2013_2023.csv eval_v3_west.csv [--bare] [--name v3b]

labels_west.csv  : your labels (id, label, notes)
key_west.csv     : id -> stratum (the ORIGINAL v2 strata)
stats_west_...   : the ORIGINAL v2 stratum areas (s1_m2 .. s4_m2) - these are the
                   sampling weights, so they must be the v2 file, not the v3 stats
eval_..._west.csv: map values at each point (id, new, newBare, ...) from MODE 'EVAL'
                   (for v2, build it with make_eval_v2.py)

--bare : definition "impervious OR bare ground". Map: new OR newBare counts as mapped.
         Truth: if labels_west.csv has a 'bare' column (from the blind pass), a 0 with
         bare = new counts as 1, and bare = U is excluded. Without that column it falls
         back to the old rule: a 0 with "bare" in notes (and not "both") counts as 1.
--name : label used in the printout (default v3).

Numbers with thousands separators (e.g. 26,969,866.60 after Excel) are accepted.

Why this works: the points were drawn using v2's strata, but your labels describe
the ground, not any map. Each point still stands for its v2 stratum's share of the
area (the weights), so any map can be scored with the same points:
    precision = sum_h W_h * mean(map & truth)   /  sum_h W_h * mean(map)
    recall    = sum_h W_h * mean(map & truth)   /  sum_h W_h * mean(truth)
(Stehman 2014, stratified sample with strata different from the map classes.)
Precision is less exact than for v2 when the new map's red falls in strata other
than 1, because those strata have few points per km2.
"""
import csv
import random
import sys

STRATUM_NAMES = {1: "v2 mapped new", 2: "v2 impervious, not new",
                 3: "v2 near new", 4: "v2 everything else"}


def read_csv(path):
    # Column names are matched ignoring case and extra spaces ("Bare " == "bare").
    with open(path, newline="", encoding="utf-8-sig") as f:
        return [{(k or "").strip().lower(): v for k, v in r.items()}
                for r in csv.DictReader(f)]


def num(x):
    return float(str(x).replace(",", "").strip())


def estimates(data, w):
    a_my = a_m = a_y = 0.0
    for h, pts in data.items():
        if not pts:
            continue
        n = float(len(pts))
        a_my += w[h] * sum(m * y for m, y in pts) / n
        a_m += w[h] * sum(m for m, _ in pts) / n
        a_y += w[h] * sum(y for _, y in pts) / n
    prec = a_my / a_m if a_m > 0 else float("nan")
    rec = a_my / a_y if a_y > 0 else float("nan")
    return prec, rec, a_m, a_y


def pct(values, q):
    v = sorted(x for x in values if x == x)  # drop NaN
    if not v:
        return float("nan")
    k = max(0, min(len(v) - 1, int(round(q * (len(v) - 1)))))
    return v[k]


def main(labels_path, key_path, stats_path, eval_path, bare_mode=False,
         name="v3", n_boot=2000, seed=2026):
    labels, notes, bare_col = {}, {}, {}
    label_rows = read_csv(labels_path)
    has_bare_col = bool(label_rows) and "bare" in label_rows[0]
    for r in label_rows:
        pid = int(num(r["id"]))
        labels[pid] = (r.get("label") or "").strip().upper()
        notes[pid] = (r.get("notes") or "").strip().lower()
        bare_col[pid] = (r.get("bare") or "").strip().lower()
    key = {int(num(r["id"])): int(num(r["stratum"])) for r in read_csv(key_path)}
    evals = {int(num(r["id"])): r for r in read_csv(eval_path)}
    stats = read_csv(stats_path)[0]

    area = {h: num(stats["s%d_m2" % h]) for h in range(1, 5)}
    total = sum(area.values())
    w = {h: area[h] / total for h in area}

    data = {h: [] for h in range(1, 5)}
    false_ids, missed_ids = [], []
    unsure = missing = blank_bare = 0
    for pid, h in sorted(key.items()):
        lab = labels.get(pid, "")
        note = notes.get(pid, "")
        if bare_mode and lab == "0":
            if has_bare_col:
                b = bare_col.get(pid, "")
                if b == "new":
                    lab = "1"
                elif b == "u":
                    lab = "U"
                elif b not in ("both", "no"):
                    blank_bare += 1
            elif "bare" in note and "both" not in note:
                lab = "1"
        if lab not in ("0", "1"):
            unsure += 1
            continue
        ev = evals.get(pid)
        if ev is None:
            missing += 1
            continue
        m = int(num(ev["new"]))
        if bare_mode:
            # column names are lower-cased by read_csv, so 'newBare' -> 'newbare'
            m = max(m, int(num(ev["newbare"])))
        y = int(lab)
        data[h].append((m, y))
        if m == 1 and y == 0:
            false_ids.append(pid)
        if m == 0 and y == 1:
            missed_ids.append(pid)

    print("Map: %s" % name)
    print("Definition: %s" % ("impervious OR bare ground (--bare)" if bare_mode
                              else "impervious = constructed surfaces only"))
    if bare_mode:
        print("Bare truth from: %s" % ("'bare' column (blind pass)" if has_bare_col
                                       else "notes (old rule)"))
        if blank_bare:
            print("WARNING: %d label-0 points have a blank or unknown 'bare' value "
                  "(counted as not bare). Fill them with new / both / no / U." % blank_bare)
    if missing:
        print("WARNING: %d labeled points have no map value (masked?)." % missing)

    prec, rec, a_m, a_y = estimates(data, w)

    rng = random.Random(seed)
    bp, br, bm, ba = [], [], [], []
    for _ in range(n_boot):
        res = {h: [rng.choice(p) for _ in p] if p else [] for h, p in data.items()}
        p_, r_, m_, y_ = estimates(res, w)
        bp.append(p_); br.append(r_); bm.append(m_ * total); ba.append(y_ * total)

    print("\nPer v2 stratum")
    print("%-26s %8s %5s %8s %6s %6s %7s" % ("stratum", "weight", "n", "red",
                                             "hits", "false", "missed"))
    for h in range(1, 5):
        pts = data[h]
        print("%-26s %8.4f %5d %8d %6d %6d %7d" % (
            "%d %s" % (h, STRATUM_NAMES[h]), w[h], len(pts),
            sum(m for m, _ in pts), sum(m * y for m, y in pts),
            sum(m * (1 - y) for m, y in pts), sum((1 - m) * y for m, y in pts)))

    ac = 4046.86
    print("\nPrecision %s: %.3f  [95%% CI %.3f-%.3f]" % (name, prec, pct(bp, .025), pct(bp, .975)))
    print("Recall %s:    %.3f  [95%% CI %.3f-%.3f]" % (name, rec, pct(br, .025), pct(br, .975)))
    print("%s mapped area (estimated from sample): %.0f acres  [%.0f-%.0f]" % (
        name, a_m * total / ac, pct(bm, .025) / ac, pct(bm, .975) / ac))
    print("   (exact pixel area is in the map's stats file; the two should be similar)")
    print("Adjusted true area: %.0f acres  [%.0f-%.0f]  (same for every map: truth didn't change)" % (
        a_y * total / ac, pct(ba, .025) / ac, pct(ba, .975) / ac))
    print("\nPoints excluded (U or unlabeled): %d" % unsure)
    print("False red ids (map 1, truth 0): %s" % false_ids)
    print("Missed ids (map 0, truth 1):    %s" % missed_ids)


if __name__ == "__main__":
    args = sys.argv[1:]
    bare_flag = "--bare" in args
    args = [a for a in args if a != "--bare"]
    name = "v3"
    if "--name" in args:
        i = args.index("--name")
        if i + 1 >= len(args):
            print(__doc__)
            sys.exit(1)
        name = args[i + 1]
        del args[i:i + 2]
    if len(args) != 4:
        print(__doc__)
        sys.exit(1)
    main(args[0], args[1], args[2], args[3], bare_mode=bare_flag, name=name)
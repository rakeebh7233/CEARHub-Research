"""
Build eval_v2_west.csv: the v2 map's values at the 325 accuracy points.

The sample strata were made FROM v2, so v2's value at each point is known:
    stratum 1 (v2 mapped new)            -> new = 1
    strata 2-4 (v2 did not map new)      -> new = 0
v2 had no separate bare layer, so newBare = 0.

Usage:
    python3 make_eval_v2.py key_west.csv eval_v2_west.csv
Then score v2 with the same script as v3:
    python3 accuracy_v3.py labels_west.csv key_west.csv stats_west_2013_2023.csv eval_v2_west.csv --name v2
    python3 accuracy_v3.py labels_west.csv key_west.csv stats_west_2013_2023.csv eval_v2_west.csv --name v2 --bare
"""
import csv
import sys


def main(key_path, out_path):
    with open(key_path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    n_new = 0
    with open(out_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "new", "newBare"])
        for r in rows:
            pid = int(float(r["id"]))
            new = 1 if int(float(r["stratum"])) == 1 else 0
            n_new += new
            w.writerow([pid, new, 0])
    print("Wrote %s: %d points, %d mapped new by v2 (should be 100)." % (out_path, len(rows), n_new))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(1)
    main(sys.argv[1], sys.argv[2])

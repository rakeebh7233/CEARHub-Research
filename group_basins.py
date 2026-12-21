"""
group_basins.py - merge NHDPlus HR catchments into canal-scale drainage basins.

Each catchment is assigned to the tributary network it belongs to at the point where
that network enters a "trunk" river (Savannah, Ogeechee, Little Ogeechee by default,
or anything draining more than --trunk-km2). Everything that ends up in Pipemakers
Canal becomes one basin, everything that ends up in Hardin Canal another, and so on.
Groups smaller than --min-acres are folded into a "<trunk> - direct & minor" basin.

Usage (Windows example):
  pip install geopandas pyogrio
  python group_basins.py "C:/Users/you/Downloads/NHDPLUS_H_0306_HU4_GDB/NHDPLUS_H_0306_HU4_GDB.gdb" ^
         "C:/path/studyArea_west.shp" basins_canal_west.shp

Outputs (EPSG:26917):
  <out>.shp                 LEVEL 1: one polygon per basin
                            fields: grp_id, name, drains_to, n_catch, acres, acres_in, pct_in
  <out>_sub.shp             LEVEL 2: big basins (>= --split-acres inside the study area) split
                            into their major tributaries; small basins kept whole
                            fields: sub_id, name, basin, n_catch, acres, acres_in, pct_in
  <out>_catchments.csv      catchment -> basin / sub-basin lookup (for checking)
"""
import argparse
import collections
import os
import sys

import geopandas as gpd
import pandas as pd
import pyogrio
from shapely.geometry import MultiPolygon, Polygon, GeometryCollection
from shapely.ops import unary_union

DEFAULT_TRUNKS = [
    "Savannah River", "Front River", "Middle River", "Back River",
    "Ogeechee River", "Little Ogeechee River",
]
TARGET_CRS = "EPSG:26917"
SQM_PER_ACRE = 4046.8564


def find_cols(path, layer, wanted):
    """Map wanted column names to the real ones in the layer, ignoring case."""
    fields = list(pyogrio.read_info(path, layer=layer)["fields"])
    lower = {f.lower(): f for f in fields}
    out, missing = {}, []
    for w in wanted:
        if w.lower() in lower:
            out[w] = lower[w.lower()]
        else:
            missing.append(w)
    if missing:
        sys.exit(f"Layer {layer} is missing fields {missing}. Fields present: {fields}")
    return out


def read_table(path, layer, wanted):
    cols = find_cols(path, layer, wanted)
    df = pyogrio.read_dataframe(path, layer=layer, columns=list(cols.values()),
                                read_geometry=False)
    return df.rename(columns={v: k for k, v in cols.items()})


def as_id(series):
    return pd.to_numeric(series, errors="coerce").round().astype("Int64")


def polygonal(geom):
    """Keep only polygon parts (make_valid can return mixed collections)."""
    if geom is None or geom.is_empty:
        return None
    if isinstance(geom, (Polygon, MultiPolygon)):
        return geom
    if isinstance(geom, GeometryCollection):
        parts = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon))]
        return unary_union(parts) if parts else None
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("gdb", help="NHDPlus HR .gdb folder (or any OGR source with the same layers)")
    ap.add_argument("study", help="study area polygon file (e.g. studyArea_west.shp)")
    ap.add_argument("out", help="output shapefile, e.g. basins_canal_west.shp")
    ap.add_argument("--min-acres", type=float, default=500,
                    help="basins smaller than this (whole-basin acres) are folded into "
                         "'<trunk> - direct & minor' (default 500)")
    ap.add_argument("--split-acres", type=float, default=3000,
                    help="level-2 output: basins with at least this many acres inside the study "
                         "area are split into their major tributaries (default 3000)")
    ap.add_argument("--trunk-km2", type=float, default=1000,
                    help="any path draining more than this many km2 counts as a trunk river "
                         "(default 1000)")
    ap.add_argument("--trunk-names", default=";".join(DEFAULT_TRUNKS),
                    help="semicolon-separated river names that count as trunks")
    args = ap.parse_args()
    trunk_names = {n.strip().lower() for n in args.trunk_names.split(";") if n.strip()}

    # ---- network tables (no geometry, whole HU4) ----
    print("Reading NHDPlusFlowlineVAA ...")
    vaa = read_table(args.gdb, "NHDPlusFlowlineVAA",
                     ["NHDPlusID", "LevelPathI", "DnLevelPat", "HydroSeq", "TotDASqKm"])
    for c in ["NHDPlusID", "LevelPathI", "DnLevelPat"]:
        vaa[c] = as_id(vaa[c])
    vaa["HydroSeq"] = pd.to_numeric(vaa["HydroSeq"], errors="coerce")
    vaa["TotDASqKm"] = pd.to_numeric(vaa["TotDASqKm"], errors="coerce")

    print("Reading NHDFlowline names ...")
    fl = read_table(args.gdb, "NHDFlowline", ["NHDPlusID", "GNIS_Name"])
    fl["NHDPlusID"] = as_id(fl["NHDPlusID"])
    vaa = vaa.merge(fl, on="NHDPlusID", how="left")
    vaa["GNIS_Name"] = vaa["GNIS_Name"].where(vaa["GNIS_Name"].notna() & (vaa["GNIS_Name"].astype(str).str.strip() != ""))

    # One row per level path: its outlet = flowline with the smallest HydroSeq
    vaa = vaa.dropna(subset=["LevelPathI"])
    outlets = vaa.sort_values("HydroSeq").groupby("LevelPathI", as_index=False).first()
    dn_of = {}
    for lp, dn in zip(outlets["LevelPathI"], outlets["DnLevelPat"]):
        # downstream path; None = path ends at the coast / network edge
        dn_of[int(lp)] = None if (pd.isna(dn) or int(dn) == 0 or int(dn) == int(lp)) else int(dn)

    # Name of each path: outlet name, else most common name along it
    common = (vaa.dropna(subset=["GNIS_Name"]).groupby("LevelPathI")["GNIS_Name"]
              .agg(lambda s: s.value_counts().index[0]))
    name_of = {}
    for lp, nm in zip(outlets["LevelPathI"], outlets["GNIS_Name"]):
        lp = int(lp)
        name_of[lp] = nm if isinstance(nm, str) else common.get(lp, None)

    trunks = set()
    for lp, da in zip(outlets["LevelPathI"], outlets["TotDASqKm"]):
        lp = int(lp)
        nm = name_of.get(lp)
        if (isinstance(nm, str) and nm.lower() in trunk_names) or (pd.notna(da) and da >= args.trunk_km2):
            trunks.add(lp)
    print(f"Trunk paths: {len(trunks)} -> " +
          ", ".join(sorted({name_of.get(t) or f'unnamed {t}' for t in trunks})))

    group_cache, drains_to = {}, {}

    def group_for(lp):
        """Walk downstream until the next path is a trunk (or the coast)."""
        if lp in group_cache:
            return group_cache[lp]
        if lp in trunks:
            group_cache[lp], drains_to[lp] = lp, lp
            return lp
        path, cur = [], lp
        for _ in range(10000):
            path.append(cur)
            dn = dn_of.get(cur)
            if dn is None:                     # reaches coast/marsh on its own
                grp, to = cur, None
                break
            if dn in trunks:
                grp, to = cur, dn
                break
            if dn in group_cache:
                grp, to = group_cache[dn], drains_to.get(group_cache[dn])
                break
            cur = dn
        else:
            sys.exit(f"Network walk did not terminate from level path {lp}")
        for p in path:
            group_cache[p] = grp
        drains_to[grp] = to
        return grp

    # ---- catchments in the study area ----
    print("Reading study area and catchments ...")
    study = gpd.read_file(args.study)
    catch = gpd.read_file(args.gdb, layer="NHDPlusCatchment", mask=study)
    idcol = find_cols(args.gdb, "NHDPlusCatchment", ["NHDPlusID"])["NHDPlusID"]
    catch = catch.rename(columns={idcol: "NHDPlusID"})[["NHDPlusID", "geometry"]]
    catch["NHDPlusID"] = as_id(catch["NHDPlusID"])
    catch = catch.to_crs(TARGET_CRS)
    catch["geometry"] = catch.geometry.make_valid().apply(polygonal)
    catch = catch[catch.geometry.notna()]
    study_geom = unary_union(study.to_crs(TARGET_CRS).geometry.make_valid())
    catch = catch[catch.intersects(study_geom)].copy()
    print(f"Catchments intersecting study area: {len(catch)}")

    lp_by_id = dict(zip(vaa["NHDPlusID"].astype("int64"), vaa["LevelPathI"].astype("int64")))
    catch["LevelPathI"] = catch["NHDPlusID"].map(lambda i: lp_by_id.get(int(i)) if pd.notna(i) else None)
    n_nonet = catch["LevelPathI"].isna().sum()
    if n_nonet:
        print(f"Note: {n_nonet} catchments have no network path; grouped as 'No mapped stream'")

    def grp_key(lp):
        return "nonet" if lp is None or pd.isna(lp) else group_for(int(lp))

    catch["grp"] = catch["LevelPathI"].apply(grp_key)
    catch["acres_c"] = catch.geometry.area / SQM_PER_ACRE

    # ---- level 1: fold small groups into "<trunk> - direct & minor" ----
    grp_acres = catch.groupby("grp")["acres_c"].sum()

    def label(grp):
        if grp == "nonet":
            return ("No mapped stream", "")
        to = drains_to.get(grp)
        to_name = (name_of.get(to) or f"unnamed {to}") if to is not None else "coast/marsh"
        if grp in trunks:
            return (f"{name_of.get(grp) or 'Trunk'} - direct & minor", name_of.get(grp) or "")
        if grp_acres[grp] < args.min_acres:
            return (f"{to_name} - direct & minor", to_name)
        return (name_of.get(grp) or f"Unnamed tributary of {to_name}", to_name)

    labels = {g: label(g) for g in grp_acres.index}
    catch["name"] = catch["grp"].map(lambda g: labels[g][0])
    catch["drains_to"] = catch["grp"].map(lambda g: labels[g][1])
    merged = catch["name"].str.endswith("direct & minor") | (catch["grp"] == "nonet")
    catch["bname"] = unique_names(catch["name"], catch["grp"], merged)

    basins = summarize(catch, "bname", study_geom, ["drains_to"], "grp_id")
    basins = basins[["grp_id", "name", "drains_to", "n_catch", "acres", "acres_in", "pct_in", "geometry"]]

    # ---- level 2: split big basins into their major tributaries ----
    big_rows = (basins["acres_in"] >= args.split_acres) & ~basins["name"].str.contains("direct & minor") \
        & (basins["name"] != "No mapped stream")
    big = set(basins.loc[big_rows, "name"])

    def sub_for(lp, grp):
        """Path that joins the basin's main path (the main path itself = mainstem)."""
        if pd.isna(lp) or grp == "nonet":
            return None
        cur = int(lp)
        for _ in range(10000):
            if cur == grp:
                return grp
            dn = dn_of.get(cur)
            if dn is None or dn == grp:
                return cur
            cur = dn
        return cur

    is_big = catch["bname"].isin(big)
    catch["sub"] = None
    catch.loc[is_big, "sub"] = [sub_for(lp, g) for lp, g in
                                zip(catch.loc[is_big, "LevelPathI"], catch.loc[is_big, "grp"])]
    sub_acres = catch[is_big].groupby(["bname", "sub"])["acres_c"].sum()

    def sublabel(bname, grp, sub):
        if bname not in big:
            return bname
        if sub is None or sub == grp or sub_acres[(bname, sub)] < args.min_acres:
            return f"{bname} - mainstem & minor"
        return name_of.get(sub) or f"Unnamed tributary of {bname}"

    catch["sname"] = [sublabel(b, g, s) for b, g, s in zip(catch["bname"], catch["grp"], catch["sub"])]
    sub_merged = ~is_big | catch["sname"].str.endswith("mainstem & minor")
    catch["sname"] = unique_names(catch["sname"], catch["sub"].astype(str), sub_merged)
    catch["basin"] = catch["bname"]

    subs = summarize(catch, "sname", study_geom, ["basin"], "sub_id")
    subs = subs[["sub_id", "name", "basin", "n_catch", "acres", "acres_in", "pct_in", "geometry"]]

    # ---- write ----
    base = os.path.splitext(args.out)[0]
    basins.to_file(args.out)
    subs.to_file(base + "_sub.shp")
    look = pd.DataFrame(catch[["NHDPlusID", "LevelPathI", "bname", "sname"]])
    look = look.merge(pd.DataFrame(basins[["grp_id", "name"]]).rename(columns={"name": "bname"}), on="bname")
    look = look.merge(pd.DataFrame(subs[["sub_id", "name"]]).rename(columns={"name": "sname"}), on="sname")
    look.rename(columns={"bname": "basin", "sname": "subbasin"})[
        ["NHDPlusID", "LevelPathI", "grp_id", "basin", "sub_id", "subbasin"]].to_csv(
        base + "_catchments.csv", index=False)

    pd.set_option("display.width", 170, "display.max_rows", 300)
    print(f"\nLEVEL 1: {len(basins)} basins written to {args.out}  (from {len(catch)} catchments)")
    print(basins.drop(columns="geometry").to_string(index=False))
    print(f"\nLEVEL 2: {len(subs)} sub-basins written to {base}_sub.shp "
          f"(basins with >= {args.split_acres:g} acres in the study area split into major tributaries)")
    print(subs.drop(columns="geometry").to_string(index=False))


def unique_names(names, ids, merged):
    """Give separate units that share a name a (1), (2) suffix. Rows flagged `merged`
    already name a single unit and are left as is."""
    key = names + "|" + ids.astype(str)
    key = key.where(~merged, names)
    seen = collections.defaultdict(list)
    for k in key.unique():
        seen[k.split("|")[0]].append(k)
    rename = {}
    for nm, ks in seen.items():
        for i, k in enumerate(sorted(ks)):
            rename[k] = nm if len(ks) == 1 else f"{nm} ({i + 1})"
    return key.map(rename)


def summarize(catch, by, study_geom, first_cols, id_col):
    agg = {"NHDPlusID": "count", **{c: "first" for c in first_cols}}
    out = catch.dissolve(by=by, aggfunc=agg).rename(columns={"NHDPlusID": "n_catch"}).reset_index()
    out = out.rename(columns={by: "name"})
    out["geometry"] = out.geometry.apply(polygonal)
    out["acres"] = out.geometry.area / SQM_PER_ACRE
    out["acres_in"] = out.geometry.intersection(study_geom).area / SQM_PER_ACRE
    out["pct_in"] = 100 * out["acres_in"] / out["acres"]
    out = out.sort_values("acres_in", ascending=False).reset_index(drop=True)
    out[id_col] = range(1, len(out) + 1)
    for c in ["acres", "acres_in", "pct_in"]:
        out[c] = out[c].round(1)
    return out


if __name__ == "__main__":
    main()
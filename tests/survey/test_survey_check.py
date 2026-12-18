"""Synthetic regression cases for the p1.09 survey cross-check.

Run from the repository root (Python 3.10+ with numpy, scipy and shapely):

  python3 -m unittest discover -s tests/survey -t tests/survey

No survey files are needed: every scene here is invented.
"""

from __future__ import annotations

import hashlib
import json
import math
import pathlib
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

import numpy as np

sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import survey_check as sc  # noqa: E402

E0, N0 = 264000.0, 1491750.0


def terrain(e, n):
    """Rolling ground so horizontal offsets are measurable."""
    e = np.asarray(e, float)
    n = np.asarray(n, float)
    return 100 + 0.02 * (e - E0) + 0.01 * (n - N0) + 3 * np.sin((e - E0) / 9.5) * np.cos((n - N0) / 11.0)


def make_ground() -> sc.Ground:
    e0, n0 = sc.EXTENT[0] - 10.5, sc.EXTENT[1] - 10.5
    cols = int(sc.EXTENT[2] - sc.EXTENT[0]) + 22
    rows = int(sc.EXTENT[3] - sc.EXTENT[1]) + 22
    ee, nn = np.meshgrid(e0 + np.arange(cols), n0 + np.arange(rows))
    return sc.Ground(e0, n0, terrain(ee, nn))


ROUTE = [(264250.0, 1492400.0), (264250.0, 1492100.0), (264230.0, 1491850.0)]


def route_x(n):
    return 264250.0 if n >= 1492100 else 264250.0 - 20.0 * (1492100.0 - n) / 250.0


def rect(cx, cy, w=12.0, h=10.0):
    return sc.canonical_ring([(cx - w / 2, cy - h / 2), (cx + w / 2, cy - h / 2),
                              (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2)])


# (along-route northing, side, roof kind). Two flat or pitched roofs per third, plus a
# canopy-covered roof and an empty lot (a structure absent from the 2020 scan).
LAYOUT = [
    (1492350, +16, "flat"), (1492300, -16, "gable"), (1492240, +16, "flat"),
    (1492160, -16, "flat"), (1492060, +16, "gable"), (1492020, -16, "canopy"),
    (1491960, +16, "flat"), (1491900, -16, "gable"), (1491880, +16, "empty"),
]


def scene(seed=7, roof_shift=(0.0, 0.0), offset=(0.0, 0.0, 0.0), density=4.0):
    """Points for the synthetic corridor. Roofs are drawn at outline + roof_shift; every
    return is finally moved by `offset` (a tile-to-DEM frame offset)."""
    rng = np.random.default_rng(seed)
    rings, kinds = [], []
    for n, side, kind in LAYOUT:
        rings.append(rect(route_x(n) + side, n))
        kinds.append(kind)
    minx, maxx = 264175.0, 264325.0
    miny, maxy = 1491835.0, 1492415.0
    count = int((maxx - minx) * (maxy - miny) * density)
    x = rng.uniform(minx, maxx, count)
    y = rng.uniform(miny, maxy, count)
    z = terrain(x, y) + rng.normal(0, 0.02, count)
    ret = np.ones(count, np.uint8)
    nret = np.ones(count, np.uint8)
    cls = np.full(count, 2, np.uint8)
    import shapely

    for ring, kind in zip(rings, kinds):
        poly = shapely.Polygon([(e + roof_shift[0], n + roof_shift[1]) for e, n in ring])
        inside = shapely.contains_xy(poly, x, y)
        xs = [p[0] + roof_shift[0] for p in ring]
        ys = [p[1] + roof_shift[1] for p in ring]
        gx, gy = np.meshgrid(np.linspace(min(xs), max(xs), 13), np.linspace(min(ys), max(ys), 11))
        eave = float(terrain(gx, gy).max()) + 3.2
        cy = (min(ys) + max(ys)) / 2
        if kind == "flat":
            z[inside] = eave + 0.3 + rng.normal(0, 0.02, inside.sum())
        elif kind == "gable":
            rise = math.tan(math.radians(22)) * (5.0 - np.abs(y[inside] - cy))
            z[inside] = eave + rise + rng.normal(0, 0.02, inside.sum())
        elif kind == "canopy":
            # A roof completely under a crown: partial, rough returns only.
            z[inside] = eave + rng.uniform(1.0, 5.0, inside.sum())
            ret[inside] = rng.integers(1, 3, inside.sum())
            nret[inside] = 3
        if kind != "empty":
            cls[inside] = 1
    # Free-standing trees beside the road.
    for te, tn in ((264262.0, 1492330.0), (264236.0, 1492200.0), (264228.0, 1491990.0)):
        crown = np.hypot(x - te, y - tn) < 4.0
        z[crown] = terrain(x[crown], y[crown]) + 6 + rng.uniform(-1.5, 1.5, crown.sum())
        ret[crown] = 1
        nret[crown] = 2
        cls[crown] = 1
    tile = (y >= 1492000).astype(np.uint8)
    points = {"x": x + offset[0], "y": y + offset[1], "z": z + offset[2], "ret": ret, "nret": nret,
              "cls": cls, "tile": tile}
    return points, rings, kinds


def route():
    return sc.Route.build(ROUTE)


class RenderedScores(unittest.TestCase):
    def setUp(self):
        self.roofs = [{"key": str(i), "third": i // 2, "pitched": False,
                       "positions": [[j, i, 100.0] for j in range(30)],
                       "pitchedSection": [j < 10 for j in range(30)]} for i in range(6)]
        self.heights = {r["key"]: [100.0] * 30 for r in self.roofs}

    def summary(self):
        rows = sc.score_roofs({"roofs": self.roofs}, self.heights)
        return sc.evaluation_summary(rows, sc.holdout_digest(self.roofs))

    def test_smaller_pitched_section_cannot_hide_behind_flat_majority(self):
        self.heights["0"][:10] = [100.5] * 10
        self.assertTrue(self.summary()["pass"])
        self.heights["0"][:10] = [104.0] * 10
        result = self.summary()
        self.assertEqual(result["pitchedSections"]["passing"], 5)
        self.assertEqual(result["byThird"][0]["passing"], 1)
        self.assertFalse(result["pass"])

    def test_requires_one_finite_number_per_sample(self):
        for value in ([100.0], "100.0", None, float("nan"), True):
            with self.subTest(value=value):
                self.heights["0"] = [value] * 30
                self.assertFalse(self.summary()["pass"])


    def test_digest_binds_scoring_classification(self):
        digest = sc.holdout_digest(self.roofs)
        for edit in ({"third": 1}, {"pitched": True}, {"pitchedSection": [False] * 30}):
            with self.subTest(edit=edit):
                self.assertNotEqual(sc.holdout_digest([{**self.roofs[0], **edit}, *self.roofs[1:]]), digest)

    def test_malformed_holdouts_are_rejected_before_scoring(self):
        roof = self.roofs[0]
        missing = dict(roof)
        del missing["pitchedSection"]
        for bad in (missing, {**roof, "pitchedSection": []}, {**roof, "pitchedSection": [1] * 30},
                    {**roof, "pitchedSection": [True]}, {**roof, "pitched": 0}, {**roof, "third": 3},
                    {**roof, "positions": []}, {**roof, "positions": [[0, 0, float("nan")]] * 30},
                    {**roof, "positions": [[0, 0]] * 30}, self.roofs[1]):
            with self.subTest(bad=bad), self.assertRaises(sc.SurveyError):
                sc.score_roofs({"roofs": [bad, *self.roofs[1:]]}, self.heights)

    def test_missing_roof_stays_in_pitched_totals(self):
        del self.heights["0"]
        result = self.summary()
        self.assertFalse(result["pass"])
        self.assertEqual(result["pitchedSections"], {"roofs": 6, "heldOut": 60, "passing": 5})

    def test_invalid_rendered_document_is_an_input_error(self):
        with tempfile.TemporaryDirectory() as directory:
            hold, rendered = (pathlib.Path(directory) / f for f in ("hold.json", "rendered.json"))
            digest = sc.holdout_digest(self.roofs)
            hold.write_text(json.dumps({"splitVersion": sc.SPLIT_VERSION, "digest": digest, "roofs": self.roofs}))
            args = ["score", "--holdout", str(hold), "--rendered", str(rendered)]
            for doc in ([], {"holdoutDigest": digest}, {"holdoutDigest": digest, "heights": []}):
                with self.subTest(doc=doc):
                    rendered.write_text(json.dumps(doc))
                    self.assertEqual(sc.main(args), 2)
            rendered.write_text("{")
            self.assertEqual(sc.main(args), 2)

    def test_bad_surface_rows_are_input_errors(self):
        hold = {"roofs": self.roofs}
        for rows in ([None], [{"key": "0"}] * 2, [{"key": "0", "status": "measured"}]):
            with self.subTest(rows=rows), self.assertRaises(sc.SurveyError):
                sc.surface_heights(hold, {"roofs": rows})

    def test_rounded_position_selects_the_scored_facet(self):
        model = {"origin": [0, 0], "facets": [[0, 0, 100], [0.2, 0, 100]], "pitched": False,
                 "grid": {"e0": 0, "n0": 0, "cell": 0.5, "cols": 2, "rows": 1, "labels": np.array([[0, 1]])}}
        held = {"x": [0.4999] * 30, "y": [0] * 30, "z": [100] * 30}
        roof = sc.RoofResult("x", (), 0, 0, "measured", "eligible", {}, model, held)
        row = sc.holdout_document([roof])["roofs"][0]
        self.assertEqual(row["positions"][0][0], 0.5)
        self.assertTrue(all(row["pitchedSection"]))


class SurveyBounds(unittest.TestCase):
    def test_crop_retains_end_margin_without_changing_final_caps(self):
        e, n = sc.EXTENT[0] + 100, sc.EXTENT[1] + 100
        route = sc.Route.build([(e, n + 100), (e, n)])
        mask = sc.build_crop_mask(route, [])
        self.assertEqual(route.corridor.bounds, (e - 30, n, e + 30, n + 100))
        self.assertTrue(mask([e, e], [n - 4, n + 104]).all())

    def test_ground_cache_is_specific_to_extent(self):
        self.assertNotEqual(sc.ground_cache_key("abc", sc.EXTENT),
                            sc.ground_cache_key("abc", [0, 0, 500, 500]))

    def test_legend_and_credits_fit_a_narrow_route(self):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "overview.svg"
            sc.write_svg(path, [], {"groups": [], "gaps": []}, sc.Route.build([(0, 500), (0, 0)]))
            root = ET.parse(path).getroot()
            for label in root.findall("{*}text"):
                self.assertLess(float(label.get("x")) + 6 * len(label.text), float(root.get("width")))
                self.assertLess(float(label.get("y")), float(root.get("height")))


class RingRules(unittest.TestCase):
    def test_vectors(self):
        vectors = json.loads((HERE / "ring-vectors.json").read_text())
        for case in vectors["valid"]:
            ring = sc.canonical_ring(case["input"])
            self.assertEqual([list(p) for p in ring], case["canonical"], case["note"])
            text = ";".join(f"{e:.1f},{n:.1f}" for e, n in case["canonical"])
            self.assertEqual(sc.ring_key(ring), hashlib.sha256(text.encode()).hexdigest())
        for case in vectors["invalid"]:
            with self.assertRaises(sc.SurveyError, msg=case["note"]):
                sc.canonical_ring(case["input"])

    def test_invalid_coordinates_are_refused_before_rounding(self):
        for value in (math.nan, math.inf, -math.inf, sys.float_info.max):
            for point in ((value, 0), (0, value)):
                with self.subTest(point=point), self.assertRaises(sc.SurveyError):
                    sc.canonical_ring([point, (10, 0), (10, 10), (0, 10)])

    def test_same_outline_in_any_form_has_one_key(self):
        base = [(264100.04, 1492000.06), (264110.0, 1492000.0), (264110.0, 1492008.0), (264100.0, 1492008.0)]
        forms = [base, base[::-1], base[2:] + base[:2], base + [base[0]], [base[0], base[0]] + base[1:]]
        keys = {sc.ring_key(sc.canonical_ring(f)) for f in forms}
        self.assertEqual(len(keys), 1)

    def test_ambiguous_and_missing_matches_fail(self):
        a = rect(264100, 1492000)
        b = rect(264150, 1492000)
        self.assertEqual(sc.match_rings([b, a], [a, b]), {0: 1, 1: 0})
        with self.assertRaises(sc.SurveyError):
            sc.match_rings([a], [a, list(reversed(a))])  # same geometry twice
        with self.assertRaises(sc.SurveyError):
            sc.match_rings([a, rect(264200, 1492000)], [a, b])


class RouteRules(unittest.TestCase):
    def roads(self, lirio_paths):
        def feature(name, paths):
            return {"attributes": {"NAME": name}, "geometry": {"paths": paths}}

        return {"spatialReference": {"wkid": 102449, "latestWkid": 8693}, "features": [
            feature("N Sabana Barrigada Dr", [[[264200.0, 1492400.0], [264300.0, 1492400.0]]]),
            feature("S Sabana Barrigada Dr", [[[264180.0, 1491850.0], [264280.0, 1491850.0]]]),
            feature("Lirio Ave", lirio_paths),
        ]}

    def test_line_runs_north_to_south_from_reversed_pieces(self):
        # Two pieces, both drawn south to north and listed out of order.
        pieces = [[[264250.0, 1492100.0], [264250.0, 1492400.0]], [[264230.0, 1491850.0], [264250.0, 1492100.0]]]
        path = sc.route_from_roads(self.roads(pieces))
        self.assertEqual(path, ROUTE)

    def test_line_must_end_on_both_sabana_roads(self):
        with self.assertRaises(sc.SurveyError):
            sc.route_from_roads(self.roads([[[264250.0, 1492380.0], [264250.0, 1491850.0]]]))

    def test_thirds_follow_distance_along_the_line(self):
        r = route()
        self.assertAlmostEqual(r.length, 300 + math.hypot(20, 250), places=6)
        along = r.along([264250.0, 264250.0, 264240.0], [1492400.0, 1492100.0, 1491975.0])
        self.assertEqual(r.third(along).tolist(), [0, 1, 2])
        self.assertEqual(r.third([r.length / 3 - 0.01, r.length / 3 + 0.01, r.length]).tolist(), [0, 1, 2])
        self.assertGreater(r.side([264260.0], [1492300.0])[0], 0)  # east is positive
        self.assertLess(r.side([264240.0], [1492300.0])[0], 0)


class SplitRules(unittest.TestCase):
    def test_split_is_deterministic_cell_based_and_order_free(self):
        rng = np.random.default_rng(1)
        x = rng.uniform(264100, 264112, 600)
        y = rng.uniform(1492000, 1492010, 600)
        held = sc.split_holdout(x, y)
        self.assertGreaterEqual(held.sum(), 25)
        self.assertGreaterEqual(held.sum(), 0.2 * x.size)
        perm = rng.permutation(x.size)
        self.assertTrue(np.array_equal(sc.split_holdout(x[perm], y[perm]), held[perm]))
        cells = np.floor(x / sc.SPLIT_CELL_M) * 1e6 + np.floor(y / sc.SPLIT_CELL_M)
        for c in np.unique(cells):
            in_cell = held[cells == c]
            self.assertTrue(in_cell.all() or not in_cell.any(), "a 2 m cell is split between test and training")

    def test_withheld_returns_never_reach_the_fit(self):
        rng = np.random.default_rng(2)
        x = rng.uniform(264100, 264112, 800)
        y = rng.uniform(1492000, 1492010, 800)
        z = 120 + 0.3 * (y - 1492000)
        held = sc.split_holdout(x, y)
        ring = rect(264106, 1492005)
        models = []
        for bump in (0.0, 9.0):  # corrupt the withheld heights
            zz = z.copy()
            zz[held] += bump
            m = sc.fit_roof(x[~held], y[~held], zz[~held], ring[0], seed=5)
            sc.label_grid(m, ring, x[~held], y[~held], zz[~held])
            models.append(json.dumps(sc.compact_model(m)))
        self.assertEqual(models[0], models[1])


class SyntheticCorridor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ground = make_ground()
        cls.route = route()
        cls.points, cls.rings, cls.kinds = scene()
        cls.analysis = sc.analyse(cls.points, cls.ground, cls.route, cls.rings)
        cls.by_kind = {}
        for r in cls.analysis["roofs"]:
            kind = cls.kinds[[sc.ring_key(x) for x in cls.rings].index(r.key)]
            cls.by_kind.setdefault(kind, []).append(r)
        cls.holdout = sc.holdout_document(cls.analysis["roofs"])
        inputs = {"tiles": [], "roads8": {"matchesPin": True}, "structures": {"matchesPin": True}}
        totals = {"emptyCells10m": 0, "cells10m": 1, "outlines": len(cls.rings), "multiRing": 0}
        cls.record = sc.build_record(cls.analysis, cls.route, inputs, totals, cls.holdout)
        cls.surface = sc.surface_document(cls.analysis["roofs"], cls.analysis["canopy"], cls.route,
                                          cls.analysis["frame"], cls.analysis["alignment"])

    def test_roofs_measured_and_pass_in_every_third(self):
        for kind in ("flat", "gable"):
            for r in self.by_kind[kind]:
                self.assertEqual(r.status, "measured", kind)
                self.assertGreaterEqual(r.counts["heldOut"], 25)
                self.assertLess(r.mae, 0.1)
        ev = self.record["evaluation"]
        self.assertTrue(ev["pass"])
        self.assertTrue(all(b["tested"] >= 2 and b["passing"] == b["tested"] for b in ev["byThird"]))
        self.assertTrue(self.record["evaluation"]["surveyChecksPass"])

    def test_pitched_roofs_are_detected_and_scored(self):
        self.assertTrue(all(r.model["pitched"] for r in self.by_kind["gable"]))
        self.assertFalse(any(r.model["pitched"] for r in self.by_kind["flat"]))
        sections = self.record["evaluation"]["pitchedSections"]
        self.assertEqual(sections["roofs"], 3)
        self.assertEqual(sections["passing"], 3)

    def test_foliage_is_never_fitted_as_a_roof(self):
        (r,) = self.by_kind["canopy"]
        self.assertEqual((r.status, r.reason), ("estimate", "roof hidden by canopy"))
        self.assertIsNone(r.model)
        self.assertGreater(r.estimated_top, 100)

    def test_empty_lot_keeps_an_estimate(self):
        (r,) = self.by_kind["empty"]
        self.assertEqual(r.status, "estimate")
        self.assertIn("newer", r.reason)

    def test_canopy_groups_and_gaps(self):
        canopy = self.analysis["canopy"]
        self.assertGreaterEqual(len(canopy["groups"]), 3)
        self.assertTrue(canopy["gaps"])
        sides = {g["side"] for g in canopy["groups"]}
        self.assertTrue({"east", "west"} <= sides)

    def test_record_is_anonymous(self):
        text = json.dumps(self.record)
        for ring in self.rings:
            self.assertNotIn(sc.ring_key(ring), text)
        for roof in self.holdout["roofs"]:
            for e, n, _ in roof["positions"][:5]:
                self.assertNotIn(f"{e}", text)
                self.assertNotIn(f"{n}", text)
        maes = [r["medianAbsError"] for r in self.record["evaluation"]["roofs"]]
        self.assertEqual(maes, sorted(maes))
        for roof in self.record["evaluation"]["roofs"]:
            self.assertEqual(set(roof), {"medianAbsError", "heldOut", "pitched", "pitchedSectionError",
                                         "pitchedSectionHeldOut"})

    def test_surface_data_reproduces_the_scores(self):
        stored = json.loads(json.dumps(self.surface))
        scored = sc.score_roofs(self.holdout, sc.surface_heights(self.holdout, stored))
        summary = sc.evaluation_summary(scored, self.holdout["digest"])
        self.assertEqual(summary["roofs"], self.record["evaluation"]["roofs"])

    def test_rendered_heights_are_scored_at_the_same_positions(self):
        stored = json.loads(json.dumps(self.surface))
        heights = sc.surface_heights(self.holdout, stored)
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            (tmp / "holdout.json").write_text(json.dumps(self.holdout))
            (tmp / "record.json").write_text(json.dumps(self.record))
            good = {"holdoutDigest": self.holdout["digest"], "heights": heights}
            (tmp / "good.json").write_text(json.dumps(good))
            args = ["score", "--holdout", str(tmp / "holdout.json"), "--expect", str(tmp / "record.json"),
                    "--out", str(tmp / "summary.json")]
            self.assertEqual(sc.main(args + ["--rendered", str(tmp / "good.json")]), 0)
            raised = {k: [h + 0.6 for h in v] for k, v in heights.items()}  # a roof 0.6 m too high
            (tmp / "high.json").write_text(json.dumps({**good, "heights": raised}))
            self.assertEqual(sc.main(args + ["--rendered", str(tmp / "high.json")]), 1)
            missing = dict(heights)
            missing.pop(next(iter(missing)))
            (tmp / "missing.json").write_text(json.dumps({**good, "heights": missing}))
            self.assertEqual(sc.main(args + ["--rendered", str(tmp / "missing.json")]), 1)
            (tmp / "other.json").write_text(json.dumps({**good, "holdoutDigest": "0" * 64}))
            self.assertEqual(sc.main(args + ["--rendered", str(tmp / "other.json")]), 2)

    def test_repeat_runs_are_identical(self):
        again = sc.analyse(self.points, self.ground, self.route, list(reversed(self.rings)))
        holdout = sc.holdout_document(again["roofs"])
        self.assertEqual(holdout["digest"], self.holdout["digest"])
        surface = sc.surface_document(again["roofs"], again["canopy"], self.route, again["frame"], again["alignment"])
        self.assertEqual(json.dumps(surface), json.dumps(self.surface))


class SurveyFaults(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ground = make_ground()
        cls.route = route()

    def test_misaligned_outlines_are_detected_and_registered(self):
        points, rings, kinds = scene(roof_shift=(2.0, 0.0))
        analysis = sc.analyse(points, self.ground, self.route, rings)
        align = analysis["alignment"]
        self.assertEqual(align["outlineShift"], [2.0, 0.0])
        self.assertTrue(align["misaligned"])
        self.assertTrue(align["pass"])
        estimates = [r for r in analysis["roofs"] if r.status == "estimate"]
        self.assertTrue(estimates)
        for roof in estimates:
            self.assertEqual(roof.estimated_top, round(sc.estimated_top(roof.ring, self.ground), 2))
        for shift in ((sc.ALIGN_RANGE_M, 0), (0, -sc.ALIGN_RANGE_M)):
            with self.subTest(shift=shift):
                self.assertFalse(sc.alignment_check(analysis["roofs"], shift)["pass"])
        measured = [r for r, k in zip(analysis["roofs"], kinds) if k in ("flat", "gable")]
        self.assertTrue(all(r.status == "measured" and r.mae < 0.1 for r in measured))

    def test_frame_offset_is_measured_and_removed(self):
        points, rings, _ = scene(offset=(0.4, 0.2, 0.3))
        analysis = sc.analyse(points, self.ground, self.route, rings)
        dx, dy, dz = analysis["frame"]["offset"]
        self.assertAlmostEqual(dx, 0.4, delta=0.05)
        self.assertAlmostEqual(dy, 0.2, delta=0.05)
        self.assertAlmostEqual(dz, 0.3, delta=0.03)
        self.assertTrue(analysis["frame"]["pass"])
        self.assertTrue(analysis["datum"]["pass"])

    def test_datum_mismatch_is_rejected(self):
        points, rings, _ = scene(offset=(0.0, 0.0, 30.0))
        frame = sc.frame_offset(points, self.ground)
        self.assertFalse(frame["pass"])

    def test_tile_boundaries(self):
        nominal = (264000.0, 1492000.0, 264500.0, 1492500.0)
        ok = sc.check_tile_bounds(nominal, (264000.44, 1492000.16), (264500.45, 1492500.18),
                                  (264000.44, 1492000.16, 264500.45, 1492500.18), offset=(0.45, 0.17))
        self.assertEqual(ok, [])
        shifted = sc.check_tile_bounds(nominal, (264005.0, 1492000.0), (264505.0, 1492500.0),
                                       (264005.0, 1492000.0, 264505.0, 1492500.0))
        self.assertTrue(any("beyond" in p for p in shifted) and any("short" in p for p in shifted))
        truncated = sc.check_tile_bounds(nominal, (264000.0, 1492000.0), (264500.0, 1492500.0),
                                         (264000.0, 1492000.0, 264500.0, 1492300.0))
        self.assertTrue(any("returns short" in p for p in truncated))

    def test_seam_detects_swapped_or_stepped_tiles(self):
        points, _, _ = scene()
        self.assertTrue(sc.seam_check(points, self.ground)["pass"])
        swapped = dict(points, tile=1 - points["tile"])
        self.assertFalse(sc.seam_check(swapped, self.ground)["pass"])
        stepped = dict(points, z=points["z"] + np.where(points["tile"] == 1, 0.5, 0.0))
        self.assertFalse(sc.seam_check(stepped, self.ground)["pass"])

    def test_working_files_stay_outside_the_repository(self):
        with self.assertRaises(sc.SurveyError):
            sc._outside_repo(sc.REPO_ROOT / "evidence" / "holdout")


if __name__ == "__main__":
    unittest.main()

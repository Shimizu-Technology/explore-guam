"""Offline roof checks. Run with python3 -B tests/survey/test_roof_bounds.py."""

from pathlib import Path
import runpy
import unittest


PREP = Path(__file__).resolve().parents[2] / "scripts" / "prepare-barrigada-detail.py"
bounds = runpy.run_path(str(PREP))["_measured_roof_bounds"]


class RoofBoundsTest(unittest.TestCase):
    # Only the central cell intersects the outline. Its raw plane differs
    # from the plane drawn after the eight surrounding cells vote.
    ring = [[1.1, 1.1], [1.9, 1.1], [1.9, 1.9], [1.1, 1.9]]
    grid = dict(e0=0, n0=0, cols=3, rows=3, cell=1, labels=[0, 4, 1, 1, 0, 4])

    def test_accounts_for_both_raw_and_smoothed_heights(self):
        for planes in ([[0, 0, 102], [0, 0, 105]], [[0, 0, 105], [0, 0, 102]]):
            self.assertEqual(bounds(self.ring, [0, 0], planes, self.grid), (102, 105))

    def test_rejects_planes_outside_the_viewer_limits(self):
        for planes in ([[0, 0, 105]] * 17, [[1.5, 1.5, 105], [0, 0, 105]],
                       [[0, 0, 105], [0, 0, float("nan")]]):
            with self.subTest(planes=planes), self.assertRaises(ValueError):
                bounds(self.ring, [0, 0], planes, self.grid)

    def test_rejects_invalid_runs_before_expansion(self):
        for labels in ([2, 9], [0, 10], [0, 8], [0, 0], [False, 9]):
            with self.subTest(labels=labels), self.assertRaises(ValueError):
                bounds(self.ring, [0, 0], [[0, 0, 105]], dict(self.grid, labels=labels))


if __name__ == "__main__":
    unittest.main()

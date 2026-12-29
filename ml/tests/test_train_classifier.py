"""Unit tests for the dual-engine badminton footwork ML training pipeline."""

from __future__ import annotations

import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest

ML_DIR = Path(__file__).resolve().parent.parent
if str(ML_DIR) not in sys.path:
    sys.path.insert(0, str(ML_DIR))

import train_classifier as tc  # noqa: E402

EXPECTED_CLASSES = [
    "split_step",
    "lunge",
    "chasse",
    "crossover",
    "jump_scissor",
]

EXPECTED_FEATURES = [
    "left_peak_g",
    "right_peak_g",
    "dom_peak_g",
    "non_dom_peak_g",
    "peak_g_ratio",
    "dom_pitch_max_deg",
    "dom_pitch_min_deg",
    "non_dom_pitch_max_deg",
    "non_dom_pitch_min_deg",
    "dom_roll_abs_max_deg",
    "non_dom_roll_abs_max_deg",
    "dom_yaw_rate_abs_max_dps",
    "non_dom_yaw_rate_abs_max_dps",
    "bilateral_delta_t_ms",
    "bilateral_air_time_ms",
    "dom_air_time_ms",
    "non_dom_air_time_ms",
    "dom_contact_ms",
    "non_dom_contact_ms",
    "step_interval_ms",
    "mid_air_yaw_deg",
    "dom_swing_gyro_rms_dps",
    "non_dom_swing_gyro_rms_dps",
    "dom_is_leading",
]


def _build_synthetic_dataset(samples_per_class: int = 30, seed: int = 123) -> dict:
    """Generate a realistic 5-class synthetic badminton footwork dataset."""
    rng = random.Random(seed)
    # Class centers aligned with the 24 biomechanics features.
    profiles: dict[str, tuple[list[float], list[float]]] = {
        "split_step": (
            [
                2.8, 2.7, 2.8, 2.7, 1.04,
                22.0, -18.0, 21.0, -17.0, 12.0, 11.0,
                95.0, 90.0, 18.0, 145.0, 150.0, 142.0,
                160.0, 158.0, 420.0, 12.0, 180.0, 175.0, 0.5,
            ],
            [
                0.35, 0.35, 0.35, 0.35, 0.12,
                5.0, 5.0, 5.0, 5.0, 3.0, 3.0,
                20.0, 20.0, 8.0, 22.0, 22.0, 22.0,
                25.0, 25.0, 45.0, 6.0, 25.0, 25.0, 0.5,
            ],
        ),
        "lunge": (
            [
                1.8, 4.9, 4.9, 1.8, 2.72,
                48.0, -12.0, 16.0, -28.0, 15.0, 19.0,
                110.0, 120.0, 130.0, 35.0, 210.0, 45.0,
                340.0, 260.0, 580.0, 18.0, 320.0, 140.0, 1.0,
            ],
            [
                0.35, 0.55, 0.55, 0.35, 0.35,
                6.0, 4.0, 5.0, 5.0, 4.0, 4.0,
                25.0, 25.0, 25.0, 18.0, 30.0, 18.0,
                35.0, 30.0, 60.0, 8.0, 40.0, 25.0, 0.0,
            ],
        ),
        "chasse": (
            [
                2.5, 2.6, 2.6, 2.5, 1.08,
                18.0, -14.0, 19.0, -15.0, 38.0, 36.0,
                135.0, 130.0, 52.0, 90.0, 120.0, 115.0,
                140.0, 145.0, 290.0, 22.0, 240.0, 235.0, 0.6,
            ],
            [
                0.35, 0.35, 0.35, 0.35, 0.14,
                4.0, 4.0, 4.0, 4.0, 6.0, 6.0,
                25.0, 25.0, 15.0, 20.0, 20.0, 20.0,
                20.0, 20.0, 35.0, 8.0, 30.0, 30.0, 0.45,
            ],
        ),
        "crossover": (
            [
                3.4, 2.2, 2.2, 3.4, 0.66,
                30.0, -25.0, 34.0, -29.0, 26.0, 28.0,
                245.0, 235.0, 95.0, 55.0, 165.0, 185.0,
                195.0, 190.0, 360.0, 72.0, 310.0, 340.0, 0.0,
            ],
            [
                0.4, 0.35, 0.35, 0.4, 0.14,
                6.0, 5.0, 6.0, 5.0, 5.0, 5.0,
                35.0, 35.0, 20.0, 18.0, 25.0, 25.0,
                25.0, 25.0, 40.0, 15.0, 40.0, 40.0, 0.0,
            ],
        ),
        "jump_scissor": (
            [
                5.4, 5.8, 5.8, 5.4, 1.07,
                42.0, -38.0, 40.0, -36.0, 22.0, 21.0,
                360.0, 345.0, 28.0, 310.0, 325.0, 318.0,
                220.0, 230.0, 690.0, 148.0, 510.0, 495.0, 0.5,
            ],
            [
                0.6, 0.6, 0.6, 0.6, 0.15,
                7.0, 7.0, 7.0, 7.0, 5.0, 5.0,
                45.0, 45.0, 12.0, 35.0, 35.0, 35.0,
                30.0, 30.0, 70.0, 22.0, 55.0, 55.0, 0.5,
            ],
        ),
    }

    samples = []
    idx = 0
    for label in EXPECTED_CLASSES:
        means, stds = profiles[label]
        for _ in range(samples_per_class):
            feats = []
            for f_idx, (m, s) in enumerate(zip(means, stds)):
                if f_idx == 23:
                    val = 1.0 if rng.random() < m else 0.0
                else:
                    val = round(rng.gauss(m, s), 4)
                feats.append(val)
            samples.append(
                {
                    "id": f"sample_{idx}",
                    "participantId": f"sim-person-{idx % 10}",
                    "sessionId": f"sim-session-{idx % samples_per_class}",
                    "source": "simulator",
                    "tMs": idx * 1100,
                    "recordedAt": "2026-12-19T12:00:00Z",
                    "label": label,
                    "features": feats,
                }
            )
            idx += 1

    return {
        "schemaVersion": 1,
        "exportedAt": "2026-12-19T12:00:00Z",
        "samples": samples,
    }


class TestTrainClassifier(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmpdir = Path(self._tmpdir.name)
        self.dataset = _build_synthetic_dataset(samples_per_class=30, seed=123)
        self.dataset_path = self.tmpdir / "labeled_dataset.json"
        self.dataset_path.write_text(json.dumps(self.dataset), encoding="utf-8")

    def tearDown(self) -> None:
        self._tmpdir.cleanup()

    def _assert_valid_model_schema(self, model: dict) -> None:
        self.assertEqual(model["schemaVersion"], 1)
        self.assertIn(model["backend"], ("sklearn_rf", "pure_python_rf"))
        self.assertEqual(model["classes"], EXPECTED_CLASSES)
        self.assertEqual(model["featureNames"], EXPECTED_FEATURES)
        self.assertIsInstance(model["trainedAt"], str)
        self.assertTrue(model["trainedAt"].endswith("Z"))

        scaler = model["scaler"]
        self.assertEqual(len(scaler["mean"]), 24)
        self.assertEqual(len(scaler["std"]), 24)
        for s in scaler["std"]:
            self.assertGreaterEqual(s, 1e-6)

        trees = model["trees"]
        self.assertEqual(len(trees), 25)
        for tree in trees:
            self.assertGreaterEqual(len(tree), 1)
            for node in tree:
                if node["f"] == -1:
                    self.assertEqual(node["l"], -1)
                    self.assertEqual(node["r"], -1)
                    probs = node["v"]
                    self.assertEqual(len(probs), 5)
                    self.assertAlmostEqual(sum(probs), 1.0, places=5)
                else:
                    self.assertGreaterEqual(node["f"], 0)
                    self.assertLess(node["f"], 24)
                    self.assertGreaterEqual(node["l"], 0)
                    self.assertLess(node["l"], len(tree))
                    self.assertGreaterEqual(node["r"], 0)
                    self.assertLess(node["r"], len(tree))

        metrics = model["metrics"]
        self.assertEqual(metrics["sampleCount"], 150)
        self.assertEqual(metrics["cvStrategy"], "grouped")
        self.assertEqual(metrics["simulationSamples"], 150)
        self.assertEqual(metrics["cvFolds"], 5)
        self.assertGreaterEqual(metrics["cvAccuracy"], 0.85)
        self.assertEqual(
            metrics["perClassCounts"],
            {cls: 30 for cls in EXPECTED_CLASSES},
        )
        cm = metrics["confusionMatrix"]
        self.assertEqual(len(cm), 5)
        for row in cm:
            self.assertEqual(len(row), 5)
        self.assertEqual(sum(sum(row) for row in cm), 150)

    def test_function_api_and_predict_proba(self) -> None:
        X, y, samples = tc.load_dataset_with_metadata(self.dataset_path)
        self.assertEqual(len(X), 150)
        self.assertEqual(len(y), 150)

        model = tc.train_model(X, y, sample_metadata=samples, n_trees=25, max_depth=6, seed=42)
        self._assert_valid_model_schema(model)

        # Spot-check predict_proba on one sample per class.
        for cls_idx, cls_name in enumerate(EXPECTED_CLASSES):
            sample = next(s for s in self.dataset["samples"] if s["label"] == cls_name)
            probs = tc.predict_proba(model, sample["features"])
            self.assertEqual(len(probs), 5)
            self.assertAlmostEqual(sum(probs), 1.0, places=5)
            pred_idx = max(range(5), key=lambda i: probs[i])
            self.assertEqual(pred_idx, cls_idx, f"Expected {cls_name}, got {EXPECTED_CLASSES[pred_idx]}")

    def test_feature_version_is_only_claimed_for_uniform_current_rows(self) -> None:
        X, y, samples = tc.load_dataset_with_metadata(self.dataset_path)
        for sample in samples:
            sample["featureVersion"] = tc.FEATURE_VERSION
        current = tc.train_model(X, y, sample_metadata=samples, n_trees=2)
        self.assertEqual(current["featureVersion"], tc.FEATURE_VERSION)
        samples[0].pop("featureVersion")
        mixed = tc.train_model(X, y, sample_metadata=samples, n_trees=2)
        self.assertNotIn("featureVersion", mixed)
        self.assertNotIn("featureVersion", tc.train_model(X, y, n_trees=2))

    def test_deterministic_reproducibility(self) -> None:
        X, y, samples = tc.load_dataset_with_metadata(self.dataset_path)
        m1 = tc.train_model(X, y, sample_metadata=samples, n_trees=25, max_depth=6, seed=77)
        m2 = tc.train_model(X, y, sample_metadata=samples, n_trees=25, max_depth=6, seed=77)
        self.assertEqual(m1["backend"], m2["backend"])
        self.assertEqual(m1["scaler"], m2["scaler"])
        self.assertEqual(m1["trees"], m2["trees"])
        self.assertEqual(m1["metrics"], m2["metrics"])

    def test_shared_participants_and_sessions_stay_together(self) -> None:
        pairs = [
            ("A", "first"), ("A", "shared"), ("B", "shared"), ("B", "last"),
            ("C", "single"), ("C", "single"), ("D", "other"), ("D", "other"),
        ]
        samples = [{"participantId": p, "sessionId": s} for p, s in pairs]
        folds = tc._make_grouped_folds([0, 1] * 4, samples, seed=42)
        self.assertEqual(len(folds), 3)
        self.assertCountEqual([i for fold in folds for i in fold], range(len(pairs)))
        self.assertIn({0, 1, 2, 3}, [set(fold) for fold in folds])

    def test_legacy_cli_trains_without_reporting_a_score(self) -> None:
        legacy = [
            {"label": s["label"], "features": s["features"]}
            for s in self.dataset["samples"]
        ]
        self.dataset_path.write_text(json.dumps({"samples": legacy}), encoding="utf-8")
        X, y = tc.load_dataset(self.dataset_path)
        self.assertIsNone(tc.train_model(X, y, n_trees=2)["metrics"]["cvAccuracy"])
        output_path = self.tmpdir / "legacy.json"
        proc = subprocess.run(
            [sys.executable, str(ML_DIR / "train_classifier.py"), "--input",
             str(self.dataset_path), "--output", str(output_path), "--trees", "2"],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertIn("CV unavailable", proc.stdout)
        model = json.loads(output_path.read_text(encoding="utf-8"))
        self.assertIsNone(model["metrics"]["cvAccuracy"])
        self.assertIsNone(model["metrics"]["confusionMatrix"])
        self.assertEqual(model["metrics"]["cvFolds"], 0)
        self.assertEqual(model["metrics"]["cvStrategy"], "unavailable")
        self.assertAlmostEqual(sum(tc.predict_proba(model, X[0])), 1.0)

    def test_partial_or_insufficient_groups_disable_cv(self) -> None:
        X, y, samples = tc.load_dataset_with_metadata(self.dataset_path)
        with self.assertRaises(ValueError):
            tc.train_model(X, y, sample_metadata=samples[:-1])
        for field in ("participantId", "sessionId"):
            incomplete = [*samples[:-1], {**samples[-1], field: "  "}]
            self.assertEqual(tc._make_grouped_folds(y, incomplete, 42), [])
            only_one = [{**s, field: "same"} for s in samples]
            self.assertEqual(tc._make_grouped_folds(y, only_one, 42), [])

        # An isolated class has no training examples when that group is held out.
        isolated = [
            {"participantId": s["label"], "sessionId": s["id"]} for s in samples
        ]
        self.assertEqual(tc._make_grouped_folds(y, isolated, 42), [])

    def test_cli_subprocess_execution(self) -> None:
        output_path = self.tmpdir / "custom_model.json"
        script_path = ML_DIR / "train_classifier.py"
        proc = subprocess.run(
            [
                sys.executable,
                str(script_path),
                "--input",
                str(self.dataset_path),
                "--output",
                str(output_path),
                "--trees",
                "25",
                "--max-depth",
                "6",
                "--seed",
                "42",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        self.assertTrue(output_path.exists())
        model = json.loads(output_path.read_text(encoding="utf-8"))
        self._assert_valid_model_schema(model)

    def test_feature_names_must_match_exactly_when_present(self) -> None:
        names = EXPECTED_FEATURES
        legacy = tc.validate_dataset(self.dataset)
        self.assertEqual(tc.validate_dataset({**self.dataset, "featureNames": names}), legacy)
        for invalid in (
            None, "left_peak_g", [], names[:-1], names + ["extra"],
            ["left_peak", *names[1:]], [names[1], names[0], *names[2:]],
        ):
            with self.subTest(names=invalid), self.assertRaisesRegex(ValueError, "featureNames"):
                tc.validate_dataset({**self.dataset, "featureNames": invalid})

    def test_invalid_datasets_rejected(self) -> None:
        script_path = ML_DIR / "train_classifier.py"
        output_path = self.tmpdir / "should_not_exist.json"

        # 1. Wrong feature dimension
        bad_dim = {
            "samples": [
                {"label": "split_step" if i < 5 else "lunge", "features": [1.0] * 10}
                for i in range(12)
            ]
        }
        with self.assertRaises(ValueError):
            tc.validate_dataset(bad_dim)

        # 2. Fewer than 2 classes
        one_class = {
            "samples": [
                {"label": "split_step", "features": [1.0] * 24}
                for _ in range(12)
            ]
        }
        with self.assertRaises(ValueError):
            tc.validate_dataset(one_class)

        # 3. Fewer than 10 samples
        too_few = {
            "samples": [
                {"label": "split_step" if i < 4 else "lunge", "features": [1.0] * 24}
                for i in range(8)
            ]
        }
        with self.assertRaises(ValueError):
            tc.validate_dataset(too_few)

        # 4. Bad JSON via CLI
        bad_json_path = self.tmpdir / "bad.json"
        bad_json_path.write_text("{not valid json", encoding="utf-8")
        proc = subprocess.run(
            [
                sys.executable,
                str(script_path),
                "--input",
                str(bad_json_path),
                "--output",
                str(output_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("Error:", proc.stderr)
        self.assertFalse(output_path.exists())

        # 5. Wrong feature dim via CLI
        bad_dim_path = self.tmpdir / "bad_dim.json"
        bad_dim_path.write_text(json.dumps(bad_dim), encoding="utf-8")
        proc = subprocess.run(
            [
                sys.executable,
                str(script_path),
                "--input",
                str(bad_dim_path),
                "--output",
                str(output_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("Error:", proc.stderr)
        self.assertFalse(output_path.exists())


if __name__ == "__main__":
    unittest.main()

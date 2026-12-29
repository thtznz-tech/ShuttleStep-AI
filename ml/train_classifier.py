#!/usr/bin/env python3
"""Dual-engine custom ML trainer for badminton footwork classification.

Attempts to train a RandomForestClassifier via scikit-learn when available
(``backend: "sklearn_rf"``), and automatically falls back to a deterministic,
zero-dependency pure-Python CART Random Forest (``backend: "pure_python_rf"``)
otherwise.

The exported JSON artifact strictly matches the TypeScript runtime contract in
``web/src/lib/biomechanics/features.ts`` and ``mlClassifier.ts``.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import random
import sys
from typing import Any, Sequence

FOOTWORK_CLASSES: list[str] = [
    "split_step",
    "lunge",
    "chasse",
    "crossover",
    "jump_scissor",
]

FEATURE_NAMES: list[str] = [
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

NUM_CLASSES = len(FOOTWORK_CLASSES)
NUM_FEATURES = len(FEATURE_NAMES)
FEATURE_VERSION = 2  # Extended bilateral window and roll measured under load.
CLASS_TO_INDEX: dict[str, int] = {name: idx for idx, name in enumerate(FOOTWORK_CLASSES)}
MIN_STD = 1e-6


def load_dataset(input_path: str | Path) -> tuple[list[list[float]], list[int]]:
    """Keep the original (X, y) API for callers that only need features and labels."""
    X, y, _ = load_dataset_with_metadata(input_path)
    return X, y


def load_dataset_with_metadata(
    input_path: str | Path,
) -> tuple[list[list[float]], list[int], list[dict[str, Any]]]:
    """Retain sample provenance alongside the validated feature matrix."""
    path = Path(input_path)
    try:
        raw_text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ValueError(f"Failed to read input dataset '{path}': {exc}") from exc

    try:
        payload = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in input dataset '{path}': {exc}") from exc

    X, y = validate_dataset(payload)
    return X, y, payload["samples"]


def validate_dataset(payload: Any) -> tuple[list[list[float]], list[int]]:
    """Validate an already-parsed dataset object and return ``(X, y)``."""
    if not isinstance(payload, dict):
        raise ValueError("Dataset root must be a JSON object.")

    if "featureNames" in payload and payload["featureNames"] != FEATURE_NAMES:
        raise ValueError(
            f"featureNames must match all {NUM_FEATURES} expected feature names in order."
        )

    samples = payload.get("samples")
    if not isinstance(samples, list):
        raise ValueError("Dataset must contain a 'samples' list.")

    X: list[list[float]] = []
    y: list[int] = []

    for idx, sample in enumerate(samples):
        if not isinstance(sample, dict):
            raise ValueError(f"Sample at index {idx} must be a JSON object.")

        label = sample.get("label")
        if not isinstance(label, str) or label not in CLASS_TO_INDEX:
            raise ValueError(
                f"Sample at index {idx} has invalid label {label!r}. "
                f"Expected one of {FOOTWORK_CLASSES}."
            )

        features = sample.get("features")
        if not isinstance(features, list) or len(features) != NUM_FEATURES:
            got_len = len(features) if isinstance(features, list) else type(features).__name__
            raise ValueError(
                f"Sample at index {idx} must have exactly {NUM_FEATURES} features "
                f"(got {got_len})."
            )

        parsed_row: list[float] = []
        for f_idx, val in enumerate(features):
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError(
                    f"Sample at index {idx}, feature {f_idx} ({FEATURE_NAMES[f_idx]}) "
                    f"must be a number (got {val!r})."
                )
            fval = float(val)
            if not math.isfinite(fval):
                raise ValueError(
                    f"Sample at index {idx}, feature {f_idx} ({FEATURE_NAMES[f_idx]}) "
                    f"must be finite (got {val!r})."
                )
            parsed_row.append(fval)

        X.append(parsed_row)
        y.append(CLASS_TO_INDEX[label])

    if len(X) < 10:
        raise ValueError(
            f"Dataset must contain at least 10 valid samples (got {len(X)})."
        )

    distinct_classes = set(y)
    if len(distinct_classes) < 2:
        raise ValueError(
            f"Dataset must contain at least 2 distinct valid classes "
            f"(got {len(distinct_classes)})."
        )

    return X, y


def fit_scaler(X: Sequence[Sequence[float]]) -> tuple[list[float], list[float]]:
    """Compute per-feature mean and population std clamped to >= 1e-6."""
    n = len(X)
    if n == 0:
        raise ValueError("Cannot fit scaler on empty dataset.")

    means = [0.0] * NUM_FEATURES
    for row in X:
        for f in range(NUM_FEATURES):
            means[f] += row[f]
    means = [m / n for m in means]

    variances = [0.0] * NUM_FEATURES
    for row in X:
        for f in range(NUM_FEATURES):
            diff = row[f] - means[f]
            variances[f] += diff * diff

    stds = [max(math.sqrt(v / n), MIN_STD) for v in variances]
    return means, stds


def transform_row(
    row: Sequence[float],
    mean: Sequence[float],
    std: Sequence[float],
) -> list[float]:
    return [(row[f] - mean[f]) / std[f] for f in range(NUM_FEATURES)]


def transform_matrix(
    X: Sequence[Sequence[float]],
    mean: Sequence[float],
    std: Sequence[float],
) -> list[list[float]]:
    return [transform_row(row, mean, std) for row in X]


def _gini_from_counts(counts: Sequence[int], total: int) -> float:
    if total <= 0:
        return 0.0
    inv_total = 1.0 / total
    sq_sum = 0.0
    for c in counts:
        if c:
            p = c * inv_total
            sq_sum += p * p
    return 1.0 - sq_sum


def _make_leaf(counts: Sequence[int]) -> dict[str, Any]:
    total = sum(counts)
    if total <= 0:
        probs = [1.0 / NUM_CLASSES] * NUM_CLASSES
    else:
        probs = [c / total for c in counts]
    return {
        "f": -1,
        "t": 0,
        "l": -1,
        "r": -1,
        "v": probs,
    }


def _class_counts(y: Sequence[int], indices: Sequence[int]) -> list[int]:
    counts = [0] * NUM_CLASSES
    for i in indices:
        counts[y[i]] += 1
    return counts


def _build_pure_python_tree(
    X: Sequence[Sequence[float]],
    y: Sequence[int],
    sample_indices: list[int],
    max_depth: int,
    min_samples_leaf: int,
    max_features: int,
    rng: random.Random,
) -> list[dict[str, Any]]:
    """Build a single CART decision tree in flat array format."""
    nodes: list[dict[str, Any]] = []

    def build_node(indices: list[int], depth: int) -> int:
        node_idx = len(nodes)
        counts = _class_counts(y, indices)
        n_total = len(indices)

        # Pure node or stopping criteria reached.
        nonzero_classes = sum(1 for c in counts if c > 0)
        if (
            nonzero_classes <= 1
            or depth >= max_depth
            or n_total < 2 * min_samples_leaf
        ):
            nodes.append(_make_leaf(counts))
            return node_idx

        parent_gini = _gini_from_counts(counts, n_total)
        feature_candidates = rng.sample(range(NUM_FEATURES), max_features)

        best_gain = 0.0
        best_feature = -1
        best_threshold = 0.0

        for f_idx in feature_candidates:
            pairs = [(X[i][f_idx], y[i]) for i in indices]
            pairs.sort(key=lambda item: item[0])

            left_counts = [0] * NUM_CLASSES
            right_counts = counts[:]
            left_n = 0
            right_n = n_total

            for pos in range(n_total - 1):
                val, cls = pairs[pos]
                left_counts[cls] += 1
                right_counts[cls] -= 1
                left_n += 1
                right_n -= 1

                next_val = pairs[pos + 1][0]
                if val == next_val:
                    continue
                if left_n < min_samples_leaf:
                    continue
                if right_n < min_samples_leaf:
                    break

                left_gini = _gini_from_counts(left_counts, left_n)
                right_gini = _gini_from_counts(right_counts, right_n)
                weighted_gini = (left_n * left_gini + right_n * right_gini) / n_total
                gain = parent_gini - weighted_gini

                if gain > best_gain + 1e-12:
                    best_gain = gain
                    best_feature = f_idx
                    best_threshold = 0.5 * (val + next_val)

        if best_feature < 0:
            nodes.append(_make_leaf(counts))
            return node_idx

        left_indices = [i for i in indices if X[i][best_feature] <= best_threshold]
        right_indices = [i for i in indices if X[i][best_feature] > best_threshold]

        if len(left_indices) < min_samples_leaf or len(right_indices) < min_samples_leaf:
            nodes.append(_make_leaf(counts))
            return node_idx

        # Reserve slot before recursing so child indices are contiguous.
        nodes.append({"f": best_feature, "t": best_threshold, "l": -1, "r": -1})
        left_child = build_node(left_indices, depth + 1)
        right_child = build_node(right_indices, depth + 1)
        nodes[node_idx]["l"] = left_child
        nodes[node_idx]["r"] = right_child
        return node_idx

    build_node(sample_indices, 0)
    return nodes


def _train_pure_python_rf(
    X_scaled: Sequence[Sequence[float]],
    y: Sequence[int],
    n_trees: int,
    max_depth: int,
    seed: int,
    min_samples_leaf: int = 2,
) -> list[list[dict[str, Any]]]:
    rng = random.Random(seed)
    n_samples = len(X_scaled)
    max_features = max(1, int(math.sqrt(NUM_FEATURES)))
    trees: list[list[dict[str, Any]]] = []

    for _ in range(n_trees):
        bootstrap = [rng.randrange(n_samples) for _ in range(n_samples)]
        tree = _build_pure_python_tree(
            X_scaled,
            y,
            bootstrap,
            max_depth=max_depth,
            min_samples_leaf=min_samples_leaf,
            max_features=max_features,
            rng=rng,
        )
        trees.append(tree)

    return trees


def _export_sklearn_tree(estimator: Any, classes_array: Sequence[int]) -> list[dict[str, Any]]:
    tree_ = estimator.tree_
    node_count = int(tree_.node_count)
    nodes: list[dict[str, Any]] = []

    for i in range(node_count):
        left = int(tree_.children_left[i])
        right = int(tree_.children_right[i])
        if left == right:
            raw_counts = tree_.value[i][0]
            counts = [0.0] * NUM_CLASSES
            for cls_pos, cls_idx in enumerate(classes_array):
                counts[int(cls_idx)] = float(raw_counts[cls_pos])
            total = sum(counts)
            if total <= 0.0:
                probs = [1.0 / NUM_CLASSES] * NUM_CLASSES
            else:
                probs = [c / total for c in counts]
            nodes.append({"f": -1, "t": 0, "l": -1, "r": -1, "v": probs})
        else:
            nodes.append(
                {
                    "f": int(tree_.feature[i]),
                    "t": float(tree_.threshold[i]),
                    "l": left,
                    "r": right,
                }
            )

    return nodes


def _try_import_sklearn() -> tuple[Any, Any] | None:
    try:
        import numpy as np  # type: ignore[import-not-found]
        from sklearn.ensemble import RandomForestClassifier  # type: ignore[import-not-found]
    except ImportError:
        return None
    return np, RandomForestClassifier


def _train_sklearn_rf(
    X_scaled: Sequence[Sequence[float]],
    y: Sequence[int],
    n_trees: int,
    max_depth: int,
    seed: int,
    sklearn_bundle: tuple[Any, Any],
    min_samples_leaf: int = 2,
) -> list[list[dict[str, Any]]]:
    np, RandomForestClassifier = sklearn_bundle
    X_arr = np.asarray(X_scaled, dtype=float)
    y_arr = np.asarray(y, dtype=int)
    clf = RandomForestClassifier(
        n_estimators=n_trees,
        max_depth=max_depth,
        min_samples_leaf=min_samples_leaf,
        max_features="sqrt",
        random_state=seed,
    )
    clf.fit(X_arr, y_arr)
    classes_list = [int(c) for c in clf.classes_]
    return [_export_sklearn_tree(est, classes_list) for est in clf.estimators_]


def _predict_tree_proba(tree: Sequence[dict[str, Any]], scaled_x: Sequence[float]) -> list[float]:
    idx = 0
    while True:
        node = tree[idx]
        f_idx = node["f"]
        if f_idx == -1:
            return list(node["v"])
        idx = node["l"] if scaled_x[f_idx] <= node["t"] else node["r"]


def predict_proba(model: dict[str, Any], features: Sequence[float]) -> list[float]:
    """Run exported JSON model inference on a single raw 24-feature vector."""
    if len(features) != NUM_FEATURES:
        raise ValueError(f"Expected {NUM_FEATURES} features, got {len(features)}.")

    scaler = model["scaler"]
    scaled_x = transform_row(features, scaler["mean"], scaler["std"])
    trees = model["trees"]
    if not trees:
        raise ValueError("Model contains no trees.")

    totals = [0.0] * NUM_CLASSES
    for tree in trees:
        probs = _predict_tree_proba(tree, scaled_x)
        for c in range(NUM_CLASSES):
            totals[c] += probs[c]

    inv_t = 1.0 / len(trees)
    return [t * inv_t for t in totals]


def _make_grouped_folds(
    y: Sequence[int],
    samples: Sequence[dict[str, Any]],
    seed: int,
) -> list[list[int]]:
    """Hold out entire connected groups of participants and recording sessions."""
    # A session may contain several participants, and a participant can return
    # across sessions. Merge both links transitively before assigning any rows.
    parents = list(range(len(y)))

    def root(i: int) -> int:
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    owners: dict[tuple[str, str], int] = {}
    for i, sample in enumerate(samples):
        for field in ("participantId", "sessionId"):
            value = sample.get(field)
            if not isinstance(value, str) or not value.strip():
                return []  # Legacy or partial provenance cannot rule out leakage.
            owner = owners.setdefault((field, value.strip()), i)
            parents[root(i)] = root(owner)

    by_group: dict[int, list[int]] = {}
    for i in range(len(y)):
        by_group.setdefault(root(i), []).append(i)
    groups = list(by_group.values())
    if len(groups) < 2:
        return []

    # Place diverse groups first, then prefer folds with fewer samples of
    # the group's classes. Seeded tie-breaking keeps runs reproducible.
    random.Random(seed).shuffle(groups)
    groups.sort(key=lambda g: (len({y[i] for i in g}), len(g)), reverse=True)
    folds: list[list[int]] = [[] for _ in range(min(5, len(groups)))]
    fold_counts = [[0] * NUM_CLASSES for _ in folds]
    totals = _class_counts(y, range(len(y)))
    for indices in groups:
        counts = _class_counts(y, indices)
        labels = [c for c, count in enumerate(counts) if count]

        def score(k: int) -> tuple[int, float, int]:
            overlap = sum(fold_counts[k][c] > 0 for c in labels)
            load = sum(fold_counts[k][c] * counts[c] / totals[c] for c in labels)
            return overlap, load, len(folds[k])

        destination = min(range(len(folds)), key=score)
        folds[destination].extend(indices)
        for c in labels:
            fold_counts[destination][c] += counts[c]

    # A held-out class must also occur in the corresponding training split.
    if any(count == totals[c] for row in fold_counts for c, count in enumerate(row) if count):
        return []
    return folds


def _argmax(values: Sequence[float]) -> int:
    best_i = 0
    best_v = values[0]
    for i in range(1, len(values)):
        if values[i] > best_v:
            best_v = values[i]
            best_i = i
    return best_i


def train_model(
    X: Sequence[Sequence[float]],
    y: Sequence[int],
    *,
    sample_metadata: Sequence[dict[str, Any]] | None = None,
    n_trees: int = 25,
    max_depth: int = 6,
    seed: int = 42,
    min_samples_leaf: int = 2,
) -> dict[str, Any]:
    """Train a dual-engine Random Forest and return the exported model dict."""
    if len(X) != len(y) or (sample_metadata is not None and len(sample_metadata) != len(y)):
        raise ValueError("Feature, label and metadata row counts must match.")
    if len(X) < 10:
        raise ValueError(f"Need at least 10 samples to train (got {len(X)}).")
    if len(set(y)) < 2:
        raise ValueError("Need at least 2 distinct classes to train.")
    if n_trees < 1:
        raise ValueError(f"n_trees must be >= 1 (got {n_trees}).")
    if max_depth < 1:
        raise ValueError(f"max_depth must be >= 1 (got {max_depth}).")

    sklearn_bundle = _try_import_sklearn()
    backend = "sklearn_rf" if sklearn_bundle is not None else "pure_python_rf"

    def fit_trees(
        X_train_scaled: Sequence[Sequence[float]],
        y_train: Sequence[int],
        fold_seed: int,
    ) -> list[list[dict[str, Any]]]:
        if sklearn_bundle is not None:
            return _train_sklearn_rf(
                X_train_scaled,
                y_train,
                n_trees=n_trees,
                max_depth=max_depth,
                seed=fold_seed,
                sklearn_bundle=sklearn_bundle,
                min_samples_leaf=min_samples_leaf,
            )
        return _train_pure_python_rf(
            X_train_scaled,
            y_train,
            n_trees=n_trees,
            max_depth=max_depth,
            seed=fold_seed,
            min_samples_leaf=min_samples_leaf,
        )

    per_class_counts_list = _class_counts(y, range(len(y)))
    # Do not claim a new extraction pipeline just because the column names match.
    current_features = sample_metadata is not None and all(
        row.get("featureVersion") == FEATURE_VERSION for row in sample_metadata
    )
    folds = _make_grouped_folds(y, sample_metadata, seed) if sample_metadata else []
    simulation_samples = sum(
        sample.get("source") == "simulator" for sample in (sample_metadata or [])
    )
    confusion_matrix = [[0] * NUM_CLASSES for _ in range(NUM_CLASSES)]
    correct = 0

    for fold_idx, val_indices in enumerate(folds):
        val_set = set(val_indices)
        train_indices = [i for i in range(len(y)) if i not in val_set]

        X_train_raw = [X[i] for i in train_indices]
        y_train = [y[i] for i in train_indices]

        fold_mean, fold_std = fit_scaler(X_train_raw)
        X_train_scaled = transform_matrix(X_train_raw, fold_mean, fold_std)
        fold_trees = fit_trees(X_train_scaled, y_train, seed + fold_idx * 1009)
        fold_model = {
            "scaler": {"mean": fold_mean, "std": fold_std},
            "trees": fold_trees,
        }

        for i in val_indices:
            probs = predict_proba(fold_model, X[i])
            pred = _argmax(probs)
            true = y[i]
            confusion_matrix[true][pred] += 1
            if pred == true:
                correct += 1

    # Fit final scaler and forest on the full dataset.
    full_mean, full_std = fit_scaler(X)
    X_full_scaled = transform_matrix(X, full_mean, full_std)
    final_trees = fit_trees(X_full_scaled, y, seed)

    per_class_counts = {
        FOOTWORK_CLASSES[idx]: per_class_counts_list[idx]
        for idx in range(NUM_CLASSES)
    }

    trained_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    return {
        "schemaVersion": 1,
        **({"featureVersion": FEATURE_VERSION} if current_features else {}),
        "trainedAt": trained_at,
        "backend": backend,
        "classes": list(FOOTWORK_CLASSES),
        "featureNames": list(FEATURE_NAMES),
        "scaler": {
            "mean": full_mean,
            "std": full_std,
        },
        "trees": final_trees,
        "metrics": {
            "sampleCount": len(y),
            "simulationSamples": simulation_samples,
            "cvStrategy": "grouped" if folds else "unavailable",
            "cvFolds": len(folds),
            "cvAccuracy": correct / len(y) if folds else None,
            "perClassCounts": per_class_counts,
            "confusionMatrix": confusion_matrix if folds else None,
        },
    }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Train a dual-engine Random Forest badminton footwork classifier."
    )
    parser.add_argument(
        "--input",
        required=True,
        help="Path to labeled_dataset.json",
    )
    parser.add_argument(
        "--output",
        required=True,
        help="Path to write exported CustomMLModel JSON",
    )
    parser.add_argument(
        "--trees",
        type=int,
        default=25,
        help="Number of trees in the Random Forest (default: 25)",
    )
    parser.add_argument(
        "--max-depth",
        type=int,
        default=6,
        help="Maximum depth per tree (default: 6)",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Deterministic random seed (default: 42)",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        X, y, samples = load_dataset_with_metadata(args.input)
        model = train_model(
            X,
            y,
            sample_metadata=samples,
            n_trees=args.trees,
            max_depth=args.max_depth,
            seed=args.seed,
        )
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(model, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    if "featureVersion" not in model:
        print("Warning: unversioned or mixed feature extraction. Retrain with current samples before comparing results.", file=sys.stderr)
    metrics = model["metrics"]
    evaluation = (
        f"{metrics['cvFolds']}-fold grouped CV accuracy: {metrics['cvAccuracy']:.4f}"
        if metrics["cvAccuracy"] is not None
        else "CV unavailable: missing IDs or insufficient independent groups per class"
    )
    print(
        f"Trained {model['backend']} on {metrics['sampleCount']} samples "
        f"({metrics['simulationSamples']} simulated, {evaluation}) -> {output_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

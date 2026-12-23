# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "arch==9.0.0",
#   "numpy==2.5.5",
#   "scipy==1.17.1",
# ]
# ///
"""
Generates and checks `fixtures/financial/oracles.json` from Python scientific libraries:

- Standard normal quantiles: `scipy.stats.norm.ppf` / `scipy.stats.norm.isf`
- Historical simulation VaR: `numpy.quantile(..., method="linear")`
- Gaussian EWMA VaR: `arch.univariate.EWMAVariance` + `scipy.stats.norm.{ppf,isf}`
  (seeded with Bloodstone's Policy v1 backcast = mean of first `backcast` squared valid returns;
   un-demeaned returns are passed to `EWMAVariance` when `mean != 0` to match Policy v1)
- Kupiec POF test: `scipy.special.rel_entr` + `scipy.stats.chi2.sf(..., df=1)`

Run `uv run fixtures/financial/oracles.py` to verify `oracles.json`, or pass `--write` to update it.
"""

from __future__ import annotations

import json
import math
import sys
from fractions import Fraction
from pathlib import Path
from typing import Any

import arch
import numpy as np
import scipy
from arch.univariate import EWMAVariance
from scipy import special, stats

HERE = Path(__file__).resolve().parent
ORACLE_PATH = HERE / "oracles.json"
SMALL_SAMPLE_BELOW = 250


def synthetic_series(seed: int, n: int, scale: float = 0.012, regime_shift: bool = False) -> list[float]:
    rng = np.random.default_rng(seed)
    vals = rng.normal(0.0, scale, size=n)
    if regime_shift:
        vals[n // 2 :] *= 2.2
    return [round(float(x), 6) for x in vals]


def oracle_normal_quantile(p: float) -> float:
    # For p > 0.5 near 1.0, norm.ppf(p) matches -norm.isf(p); for p <= 0.5, norm.ppf(p) is direct.
    return float(stats.norm.ppf(p))


def oracle_ewma_quantile(confidence: float) -> float:
    # Phi^-1(1 - confidence) = -Phi^-1(confidence), avoiding 1 - confidence rounding to 1 for tiny confidence.
    if confidence >= 0.5:
        return float(stats.norm.ppf(1.0 - confidence))
    return float(stats.norm.isf(confidence))


def oracle_historical(returns: list[float | None], confidence: float, window: int) -> list[float | None]:
    valid: list[float] = []
    quantiles: list[float | None] = []
    current: float | None = None
    alpha = 1.0 - confidence
    for r in returns:
        if r is not None:
            valid.append(r)
            if len(valid) >= window:
                current = float(np.quantile(valid[-window:], alpha, method="linear"))
        quantiles.append(current)
    return quantiles


def oracle_gaussian_ewma(
    returns: list[float | None],
    confidence: float,
    mean: float,
    decay: float,
    backcast: int,
) -> list[float | None]:
    valid = [r for r in returns if r is not None]
    variances: list[float | None] = []
    if len(valid) < backcast:
        variances = [None] * len(valid)
    else:
        arr = np.asarray(valid, dtype=np.float64)
        bc = float(np.mean(arr[:backcast] ** 2))
        # arch's EWMAVariance computes:
        #   sigma2[0] = backcast
        #   sigma2[t] = lam * sigma2[t - 1] + (1 - lam) * resids[t - 1]^2
        # Passing resids = [r[backcast], ..., r[-1], 0.0] yields sigma2[0] = var at count=backcast
        # through sigma2[-1] = var after the final valid return.
        resids = np.append(arr[backcast:], 0.0)
        sigma2 = np.empty_like(resids)
        var_bounds = np.column_stack([np.full_like(resids, -1.0), np.full_like(resids, 1.7e308)])
        EWMAVariance(lam=decay).compute_variance(np.array([], dtype=np.float64), resids, sigma2, bc, var_bounds)
        variances = [None] * (backcast - 1) + [float(v) for v in sigma2]

    z = oracle_ewma_quantile(confidence)
    quantiles: list[float | None] = []
    current: float | None = None
    valid_idx = 0
    for r in returns:
        if r is not None:
            v = variances[valid_idx]
            valid_idx += 1
            if v is None or v == 0.0:
                current = None
            else:
                current = float(mean + math.sqrt(v) * z)
        quantiles.append(current)
    return quantiles


def oracle_kupiec(comparisons: int, exceptions: int, confidence: float, exact_zero: bool = False) -> dict[str, Any]:
    expected_rate = 1.0 - confidence
    if comparisons == 0:
        return {
            "comparisons": 0,
            "exceptions": 0,
            "expectedRate": expected_rate,
            "observedRate": None,
            "likelihoodRatio": None,
            "pValue": None,
            "diagnostic": "no_comparisons",
        }
    if exact_zero:
        lr = 0.0
        p_value = 1.0
    else:
        n = float(comparisons)
        x = float(exceptions)
        # Use scipy.special.rel_entr for the KL divergence terms.
        # For x == 0 or x == n, rel_entr(0, e) == 0 and rel_entr(n, n*q) == -n*ln(q);
        # for confidence < 0.5 with tiny confidence, use log1p(-confidence) when x == n to avoid 1-c == 1.0 loss.
        if exceptions == 0:
            lr = float(-2.0 * n * (math.log1p(-expected_rate) if confidence >= 0.5 else math.log(confidence)))
        elif exceptions == comparisons:
            lr = float(-2.0 * n * (math.log(expected_rate) if confidence >= 0.5 else math.log1p(-confidence)))
        else:
            lr = float(
                max(
                    0.0,
                    2.0
                    * (
                        special.rel_entr(x, n * expected_rate)
                        + special.rel_entr(n - x, n * confidence)
                    ),
                )
            )
        p_value = float(stats.chi2.sf(lr, df=1))
    return {
        "comparisons": comparisons,
        "exceptions": exceptions,
        "expectedRate": expected_rate,
        "observedRate": exceptions / comparisons,
        "likelihoodRatio": lr,
        "pValue": p_value,
        "diagnostic": "small_sample" if comparisons < SMALL_SAMPLE_BELOW else None,
    }


def oracle_backtest(
    returns: list[float | None],
    quantiles: list[float | None],
    confidence: float,
) -> dict[str, Any]:
    comparisons = 0
    exceptions = 0
    for i, r in enumerate(returns):
        if r is None or i == 0:
            continue
        prior = quantiles[i - 1]
        if prior is None:
            continue
        comparisons += 1
        if r < prior:
            exceptions += 1
    exact_zero = comparisons > 0 and Fraction(exceptions, comparisons) == Fraction(1) - Fraction(str(confidence))
    return oracle_kupiec(comparisons, exceptions, confidence, exact_zero=exact_zero)


def build_oracles() -> dict[str, Any]:
    # 1. Normal quantile sweep vs scipy.stats.norm.ppf
    normal_probs = [
        # Deep lower tails (formerly broke at p <= 2.34e-14)
        1e-300,
        1e-200,
        1e-100,
        1e-50,
        1e-20,
        1e-15,
        1e-14,
        2e-14,
        1e-13,
        1e-10,
        1e-6,
        # Standard VaR probabilities
        0.001,
        0.005,
        0.01,
        0.025,
        0.05,
        0.1,
        0.25,
        # Near 0.5 (formerly lost precision via 1 - erf cancellation)
        0.5 - 1e-4,
        0.5 - 1e-6,
        0.5 - 1e-8,
        0.5 - 1e-12,
        0.5 - 1e-15,
        0.5,
        0.5 + 1e-15,
        0.5 + 1e-8,
        0.5 + 1e-4,
        # Upper probabilities
        0.75,
        0.9,
        0.95,
        0.975,
        0.99,
        0.999,
        1.0 - 1e-12,
        1.0 - 1e-14,
        1.0 - 1e-15,
    ]
    normal_quantiles = [
        {"probability": p, "value": oracle_normal_quantile(p)} for p in normal_probs
    ]

    # 2. Historical VaR vs numpy.quantile(method="linear")
    s_hist_1 = synthetic_series(101, 120, scale=0.012)
    s_hist_2 = synthetic_series(202, 40, scale=0.015)
    s_hist_3: list[float | None] = [
        0.0, -0.02, 0.01, -0.02, 0.0, 0.03, -0.01, 0.0, -0.04, 0.02, -0.01,
        -0.02, 0.0, 0.01, -0.05, 0.02, -0.02, 0.0, 0.01, -0.01,
    ]
    s_hist_4_raw = synthetic_series(303, 80, scale=0.01, regime_shift=True)
    s_hist_4: list[float | None] = [
        None if i in (5, 24, 25, 60) else v for i, v in enumerate(s_hist_4_raw)
    ]
    s_hist_5 = [round(-0.05 + 0.01 * i, 6) for i in range(15)]
    s_hist_6 = synthetic_series(404, 8, scale=0.02)
    s_hist_7 = synthetic_series(505, 30, scale=0.01)

    historical_specs: list[tuple[str, float, int, list[float | None]]] = [
        ("scipy-hist-99-w50", 0.99, 50, s_hist_1),
        ("scipy-hist-95-w21-integer-pos", 0.95, 21, s_hist_2),
        ("scipy-hist-90-w11-ties-zeros", 0.90, 11, s_hist_3),
        ("scipy-hist-975-w25-withheld-regime", 0.975, 25, s_hist_4),
        ("scipy-hist-tiny-tail-no-snap", 1.0 - 1e-10, 10, s_hist_5),
        ("scipy-hist-w1", 0.99, 1, s_hist_6),
        ("scipy-hist-low-conf-25", 0.25, 15, s_hist_7),
    ]
    historical_cases = []
    for case_id, conf, window, returns in historical_specs:
        quantiles = oracle_historical(returns, conf, window)
        historical_cases.append(
            {
                "id": case_id,
                "model": {
                    "type": "historical",
                    "confidence": conf,
                    "window": window,
                    "interpolation": "linear",
                },
                "returns": returns,
                "quantiles": quantiles,
                "kupiec": oracle_backtest(returns, quantiles, conf),
            }
        )

    # 3. Gaussian EWMA vs arch.univariate.EWMAVariance + scipy.stats.norm
    s_ewma_1 = synthetic_series(601, 120, scale=0.012, regime_shift=True)
    s_ewma_2 = synthetic_series(602, 80, scale=0.01)
    s_ewma_3 = synthetic_series(603, 60, scale=0.015)
    s_ewma_4 = synthetic_series(604, 40, scale=0.01)
    s_ewma_5: list[float | None] = [
        0.0, None, 0.0, 0.0, 0.0, None, 0.03, -0.02, 0.01, -0.05, None, 0.02, -0.01, -0.04, 0.015,
    ]
    s_ewma_6 = synthetic_series(606, 30, scale=0.01)
    s_ewma_7 = synthetic_series(607, 30, scale=0.01)

    ewma_specs: list[tuple[str, float, float, float, int, list[float | None]]] = [
        ("arch-ewma-riskmetrics-default", 0.99, 0.0, 0.94, 20, s_ewma_1),
        ("arch-ewma-slow-decay-95", 0.95, 0.0, 0.97, 10, s_ewma_2),
        ("arch-ewma-fast-decay-nonzero-mean", 0.975, -0.0005, 0.85, 5, s_ewma_3),
        ("arch-ewma-backcast-1-999", 0.999, 0.0, 0.94, 1, s_ewma_4),
        ("arch-ewma-withheld-zero-vol", 0.99, 0.0, 0.9, 3, s_ewma_5),
        ("arch-ewma-deep-tail-1e-15", 1.0 - 1e-15, 0.0, 0.94, 5, s_ewma_6),
        ("arch-ewma-tiny-conf-1e-17", 1e-17, 0.0, 0.94, 5, s_ewma_7),
    ]
    ewma_cases = []
    for case_id, conf, mean, decay, backcast, returns in ewma_specs:
        quantiles = oracle_gaussian_ewma(returns, conf, mean, decay, backcast)
        ewma_cases.append(
            {
                "id": case_id,
                "model": {
                    "type": "gaussian_ewma",
                    "confidence": conf,
                    "mean": mean,
                    "decay": decay,
                    "backcast": backcast,
                },
                "returns": returns,
                "quantiles": quantiles,
                "kupiec": oracle_backtest(returns, quantiles, conf),
            }
        )

    # 4. Kupiec POF vs scipy.special.rel_entr + scipy.stats.chi2.sf
    kupiec_specs: list[tuple[str, float, int, int, bool]] = [
        ("exact-99-n300", 0.99, 300, 3, True),
        ("exact-99-n10000", 0.99, 10_000, 100, True),
        ("exact-95-n200", 0.95, 200, 10, True),
        ("exact-90-n300", 0.90, 300, 30, True),
        ("exact-90-n10000", 0.90, 10_000, 1000, True),
        ("exact-90-n1000000", 0.90, 1_000_000, 100_000, True),
        ("exact-80-n500", 0.80, 500, 100, True),
        ("exact-999-n1000", 0.999, 1000, 1, True),
        ("exact-50-n100", 0.50, 100, 50, True),
        ("zero-exceptions-999", 0.999, 1000, 0, False),
        ("all-exceptions-95", 0.95, 50, 50, False),
        ("single-zero-99", 0.99, 1, 0, False),
        ("single-one-99", 0.99, 1, 1, False),
        ("moderate-lr-99", 0.99, 500, 10, False),
        ("large-lr-100", 0.99, 500, 34, False),
        ("deep-tail-lr-500", 0.99, 500, 105, False),
        ("extreme-tail-lr-1400", 0.99, 500, 224, False),
        ("underflow-p-lr-2300", 0.99, 250, 250, False),
        ("low-conf-10", 0.10, 100, 85, False),
        ("tiny-conf-1e-10", 1e-10, 100, 99, False),
        ("tiny-conf-1e-17-interior", 1e-17, 100, 99, False),
        ("tiny-conf-1e-17-all", 1e-17, 100, 100, False),
        ("tiny-conf-1e-17-zero", 1e-17, 100, 0, False),
        ("high-conf-1e-12-zero", 1.0 - 1e-12, 1000, 0, False),
        ("high-conf-1e-12-one", 1.0 - 1e-12, 1000, 1, False),
    ]
    kupiec_cases = [
        {"id": case_id, "confidence": conf, **oracle_kupiec(n, x, conf, exact_zero=exact_zero)}
        for case_id, conf, n, x, exact_zero in kupiec_specs
    ]

    return {
        "policyVersion": 1,
        "oracles": {
            "numpy": np.__version__,
            "scipy": scipy.__version__,
            "arch": arch.__version__,
        },
        "normalQuantiles": normal_quantiles,
        "historical": historical_cases,
        "gaussianEwma": ewma_cases,
        "kupiec": kupiec_cases,
    }


# The last digits depend on the machine. Observed differences reach 6.2e-15, in a p-value. The
# tightest relative tolerance in the engine's tests is 1e-13, so this stays below it.
RELATIVE_TOLERANCE = 5e-14


def differences(actual: Any, expected: Any, path: str = "") -> list[str]:
    """Where two documents differ. Only floats get a tolerance, and an expected zero is exact."""
    if isinstance(actual, dict) and isinstance(expected, dict) and actual.keys() == expected.keys():
        return [d for k in expected for d in differences(actual[k], expected[k], f"{path}/{k}")]
    if isinstance(actual, list) and isinstance(expected, list) and len(actual) == len(expected):
        pairs = enumerate(zip(actual, expected))
        return [d for i, (a, e) in pairs for d in differences(a, e, f"{path}/{i}")]
    if isinstance(actual, float) and isinstance(expected, float):
        same = math.isclose(actual, expected, rel_tol=RELATIVE_TOLERANCE)
    else:
        same = actual == expected
    return [] if same else [path]


def main() -> None:
    expected = build_oracles()
    rendered = json.dumps(expected, indent=2) + "\n"
    if "--write" in sys.argv[1:]:
        ORACLE_PATH.write_text(rendered, encoding="utf-8")
        print(f"Wrote {ORACLE_PATH}")
        return
    if not ORACLE_PATH.exists():
        sys.exit(f"{ORACLE_PATH} does not exist; run with --write to create it.")
    actual = json.loads(ORACLE_PATH.read_text(encoding="utf-8"))
    if different := differences(actual, expected):
        sys.exit(
            f"{ORACLE_PATH} is out of date with Python oracles at {different[0]} "
            f"({len(different)} in all); run with --write."
        )
    print(
        f"Verified {len(expected['normalQuantiles'])} normal quantiles, "
        f"{len(expected['historical'])} historical VaR, "
        f"{len(expected['gaussianEwma'])} Gaussian EWMA (arch) and "
        f"{len(expected['kupiec'])} Kupiec oracle cases."
    )


if __name__ == "__main__":
    main()

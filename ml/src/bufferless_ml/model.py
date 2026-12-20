"""Seeded quantile MLP for download-time prediction and pure-Python parity helper."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import torch
import torch.nn as nn
import torch.nn.functional as F

LOG_CLAMP_MIN = -10.0
LOG_CLAMP_MAX = 12.0


class DownloadTimeMLP(nn.Module):
    """Small MLP predicting [p50_ms, p90_ms] download time in milliseconds.

    The output head works in log-milliseconds and uses softplus for the spread
    between p50 and p90, guaranteeing positive durations and non-crossing
    quantiles (p90_ms >= p50_ms) for every input.
    """

    def __init__(
        self,
        input_dim: int,
        hidden_dims: Sequence[int] = (64, 32),
        calibration_log_offset: tuple[float, float] = (0.0, 0.0),
        log_clamp_min: float = LOG_CLAMP_MIN,
        log_clamp_max: float = LOG_CLAMP_MAX,
    ) -> None:
        super().__init__()
        if input_dim <= 0:
            raise ValueError("input_dim must be positive")
        if not hidden_dims or any(dim <= 0 for dim in hidden_dims):
            raise ValueError("hidden_dims must contain positive integers")
        if not (log_clamp_min < log_clamp_max):
            raise ValueError("log_clamp_min must be less than log_clamp_max")

        self.input_dim = input_dim
        self.hidden_dims = tuple(int(dim) for dim in hidden_dims)
        self.log_clamp_min = float(log_clamp_min)
        self.log_clamp_max = float(log_clamp_max)

        layers: list[nn.Linear] = []
        prev_dim = input_dim
        for dim in self.hidden_dims:
            layers.append(nn.Linear(prev_dim, dim))
            prev_dim = dim
        layers.append(nn.Linear(prev_dim, 2))
        self.layers = nn.ModuleList(layers)

        self.calibration_log_offset: torch.Tensor
        self.register_buffer(
            "calibration_log_offset",
            torch.tensor(calibration_log_offset, dtype=torch.float32),
        )

    def set_calibration_log_offset(self, p50_offset: float, p90_offset: float) -> None:
        """Sets log-space calibration offsets applied in forward()."""
        with torch.no_grad():
            self.calibration_log_offset.copy_(
                torch.tensor([p50_offset, p90_offset], dtype=torch.float32)
            )

    def forward_raw(self, x: torch.Tensor) -> torch.Tensor:
        h = x
        for layer in self.layers[:-1]:
            h = F.relu(layer(h))
        out: torch.Tensor = self.layers[-1](h)
        return out

    def forward_log_ms(
        self, x: torch.Tensor, *, apply_calibration: bool = False
    ) -> torch.Tensor:
        raw = self.forward_raw(x)
        log_p50 = torch.clamp(raw[:, 0], min=self.log_clamp_min, max=self.log_clamp_max)
        spread = F.softplus(
            torch.clamp(raw[:, 1], min=self.log_clamp_min, max=self.log_clamp_max)
        )
        log_p90 = torch.clamp(
            log_p50 + spread, min=self.log_clamp_min, max=self.log_clamp_max
        )
        if apply_calibration:
            log_p50 = torch.clamp(
                log_p50 + self.calibration_log_offset[0],
                min=self.log_clamp_min,
                max=self.log_clamp_max,
            )
            log_p90 = torch.clamp(
                torch.maximum(log_p50, log_p90 + self.calibration_log_offset[1]),
                min=self.log_clamp_min,
                max=self.log_clamp_max,
            )
        return torch.stack((log_p50, log_p90), dim=-1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """Returns calibrated [p50_ms, p90_ms] predictions in milliseconds."""
        return torch.exp(self.forward_log_ms(x, apply_calibration=True))


VOLATILITY_CALIBRATION_TYPE = "volatility_scaled_split_conformal"

# Indices into the schema-v1 feature vector (see features.FEATURE_NAMES).
_RECENT_THROUGHPUT_LOG_IDX = 11
_LAST_THROUGHPUT_LOG_IDX = 12
_THROUGHPUT_STD_LOG_IDX = 13
_HAS_THROUGHPUT_STD_IDX = 14


def _expm1_positive(log_value: float) -> float:
    return math.expm1(log_value) if log_value > 0.0 else 0.0


def volatility_sigma(
    raw_features: Sequence[float],
    log_p50: float,
    log_p90: float,
    params: Mapping[str, Any],
) -> float:
    """Local scale used by volatility-scaled split-conformal calibration.

    sigma(x) = clamp(spread_floor
                     + spread_weight * max(0, log_p90 - log_p50)
                     + volatility_weight * throughput_cv
                     + drop_weight * max(0, 1 - last_throughput / recent_throughput),
                     min_sigma, max_sigma)

    throughput_cv is recent_throughput_std / recent_throughput. Every input is a
    decision-time feature or a raw model output, so sigma is known at inference.
    """
    recent = _expm1_positive(float(raw_features[_RECENT_THROUGHPUT_LOG_IDX]))
    last = _expm1_positive(float(raw_features[_LAST_THROUGHPUT_LOG_IDX]))
    std = _expm1_positive(float(raw_features[_THROUGHPUT_STD_LOG_IDX]))
    has_std = float(raw_features[_HAS_THROUGHPUT_STD_IDX]) > 0.5

    cv = std / recent if has_std and recent > 0.0 else 0.0
    drop = max(0.0, 1.0 - last / recent) if recent > 0.0 and last > 0.0 else 0.0
    spread = max(0.0, log_p90 - log_p50)

    sigma = (
        float(params["spread_floor"])
        + float(params["spread_weight"]) * spread
        + float(params["volatility_weight"]) * cv
        + float(params["drop_weight"]) * drop
    )
    return _clamp(sigma, float(params["min_sigma"]), float(params["max_sigma"]))


def pinball_loss(
    prediction: torch.Tensor,
    target: torch.Tensor,
    quantile: float,
    sample_weights: torch.Tensor | None = None,
) -> torch.Tensor:
    """Mean (or weighted mean) pinball loss for a single quantile in (0, 1)."""
    if not 0.0 < quantile < 1.0:
        raise ValueError(f"quantile must be in (0, 1), got {quantile}")
    diff = target - prediction
    losses = torch.maximum(quantile * diff, (quantile - 1.0) * diff)
    if sample_weights is not None:
        return torch.sum(losses * sample_weights) / torch.clamp(
            torch.sum(sample_weights), min=1e-8
        )
    return torch.mean(losses)


def quantile_loss_log_ms(
    log_predictions: torch.Tensor,
    target_ms: torch.Tensor,
    quantiles: tuple[float, float] = (0.5, 0.9),
    sample_weights: torch.Tensor | None = None,
) -> torch.Tensor:
    """Combined pinball loss in log-millisecond space for (p50, p90)."""
    log_target = torch.log(torch.clamp(target_ms, min=1e-3))
    return pinball_loss(
        log_predictions[:, 0], log_target, quantiles[0], sample_weights=sample_weights
    ) + pinball_loss(
        log_predictions[:, 1], log_target, quantiles[1], sample_weights=sample_weights
    )


def _clamp(value: float, lo: float, hi: float) -> float:
    if value < lo:
        return lo
    if value > hi:
        return hi
    return value


def _softplus(value: float) -> float:
    # Numerically stable softplus matching torch.nn.functional.softplus
    if value > 20.0:
        return value
    return math.log1p(math.exp(value))


def forward_from_weights(
    weights: Mapping[str, Any], raw_features: Sequence[float]
) -> tuple[float, float]:
    """Pure-Python reference forward pass matching the TypeScript runtime.

    Takes an unnormalized feature vector and the exported weights JSON dict,
    returning (p50_ms, p90_ms).
    """
    norm = weights["normalization"]
    means: Sequence[float] = norm["mean"]
    stds: Sequence[float] = norm["std"]
    clip_min: Sequence[float] | None = norm.get("clip_min")
    clip_max: Sequence[float] | None = norm.get("clip_max")
    z_clamp_raw = norm.get("z_clamp")
    z_clamp = float(z_clamp_raw) if z_clamp_raw is not None else None
    if len(raw_features) != len(means):
        raise ValueError(f"expected {len(means)} features, got {len(raw_features)}")

    h: list[float] = []
    for idx, (x, m, s) in enumerate(zip(raw_features, means, stds, strict=True)):
        val = float(x)
        if clip_min is not None and val < float(clip_min[idx]):
            val = float(clip_min[idx])
        if clip_max is not None and val > float(clip_max[idx]):
            val = float(clip_max[idx])
        z = (val - float(m)) / float(s)
        if z_clamp is not None:
            z = _clamp(z, -z_clamp, z_clamp)
        h.append(z)

    for layer in weights["layers"]:
        w_rows: Sequence[Sequence[float]] = layer["weight"]
        bias: Sequence[float] = layer["bias"]
        activation = str(layer["activation"])
        next_h: list[float] = []
        for row_weights, b_val in zip(w_rows, bias, strict=True):
            acc = float(b_val)
            for weight_val, input_val in zip(row_weights, h, strict=True):
                acc += float(weight_val) * input_val
            if activation == "relu":
                if acc < 0.0:
                    acc = 0.0
            elif activation != "none":
                raise ValueError(f"unsupported activation: {activation!r}")
            next_h.append(acc)
        h = next_h

    if len(h) != 2:
        raise ValueError(f"expected 2 output logits, got {len(h)}")

    head = weights["output_head"]
    lo = float(head["log_clamp_min"])
    hi = float(head["log_clamp_max"])
    cal = head.get("calibration_log_offset", [0.0, 0.0])

    log_p50 = _clamp(h[0], lo, hi)
    spread = _softplus(_clamp(h[1], lo, hi))
    log_p90 = _clamp(log_p50 + spread, lo, hi)

    log_p50_cal = _clamp(log_p50 + float(cal[0]), lo, hi)
    log_p90_offset = log_p90 + float(cal[1])
    volatility = head.get("volatility_calibration")
    if volatility is not None:
        sigma = volatility_sigma(raw_features, log_p50, log_p90, volatility)
        log_p90_offset += float(volatility["quantile"]) * sigma
    log_p90_cal = _clamp(max(log_p50_cal, log_p90_offset), lo, hi)

    return math.exp(log_p50_cal), math.exp(log_p90_cal)

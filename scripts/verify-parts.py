#!/usr/bin/env python3
"""Deterministic asset verifier for KuonShinLive2D (PRD §2.2.3 & AC-01).

Checks:
  1. RigManifest schema, 20-26 part count, DAG/mask integrity, and 5 non-merge invariants.
  2. Tight alpha bounding box + >= 4px transparent padding on all 4 sides per part.
  3. Decoded RGBA8 total texture memory <= 128 MB (AC-05).
  4. White-halo check on #110e1b dark background via 3px inward neighbor luminance delta.
  5. Default-pose composite vs composite reference:
       - RGB max-channel diff <= 8 ratio >= 99.5% over non-background pixels.
       - Symmetric silhouette Hausdorff distance <= 2.0 logical pixels.

Run `python3 scripts/verify-parts.py --self-test` to execute synthetic PASS + 7 seeded FAIL controls.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import tempfile
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RIG_PATH = REPO_ROOT / "assets/rig/shin.rig.json"
DEFAULT_REF_PATH = REPO_ROOT / ".workflow/master-composite-ref.png"

DARK_BG_RGB = np.array([17.0, 14.0, 27.0], dtype=np.float32)  # #110e1b
DARK_BG_LUMA = float(0.299 * 17.0 + 0.587 * 14.0 + 0.114 * 27.0)
DIFF_PART_IDS = {"glasses", "mouth", "eye_left_closed", "eye_right_closed"}
MIN_PARTS = 20
MAX_PARTS = 26
MIN_PADDING_PX = 4
MAX_PADDING_PX = 32
MAX_TEXTURE_BYTES = 128 * 1024 * 1024
RGB_MAX_CH_DIFF_LIMIT = 8
RGB_MATCH_RATIO_MIN = 0.995
HAUSDORFF_MAX_LOGICAL_PX = 2.0
HALO_LUMA_DELTA_LIMIT = 28.0
HALO_BAD_RATIO_LIMIT = 0.03


ALLOWED_DEFORMER_TYPES = frozenset(
    {
        "translate",
        "rotate",
        "scale",
        "yawPitchParallax",
        "squashToCurve",
        "bendCurve",
        "physicsBend",
    }
)
REQUIRED_PHYSICS_TARGETS = frozenset(
    {"ahoge", "hair_bangs", "hair_side_left", "hair_side_right", "hair_back", "badge_star", "skirt"}
)
REQUIRED_HIT_AREA_IDS = frozenset({"ahoge", "face", "badge_torso"})
REQUIRED_EXPRESSION_IDS = frozenset({"calm_truth", "curious", "focused", "startled", "sleepy"})
EXPRESSION_TRANSITION_MIN_MS = 250
EXPRESSION_TRANSITION_MAX_MS = 350
MOUTH_CLOSE_DEVIATION_MAX_PX = 2.0
MOUTH_MAX_OPEN_HEIGHT_WIDTH_RATIO = 0.60
GHOST_LASH_MAX_PX = 20
GHOST_BROW_MEDIAN_MAX = 6.0
SEAM_BACKING_MISSING_RATIO_MAX = 0.02
TEMPLE_MAX_VERT_RUN_PX = 11
SIDE_INNER_MAX_STEP_PX = 8
WHITE_BG_REF_MIN_CH = 252.0
WHITE_BG_WINDOW_MIN_AREA = 16
WHITE_BG_LEAK_ALPHA_MIN = 0.5
WHITE_BG_LEAK_CORE_LUMA_MIN = 248.0
WHITE_BG_LEAK_RAW_LUMA_MIN = 245.0
WHITE_BG_LEAK_RAW_MAX_CC_PX = 7
EYE_PART_IDS = frozenset(
    {
        "eye_left_sclera",
        "eye_left_iris",
        "eye_left_lid",
        "eye_right_sclera",
        "eye_right_iris",
        "eye_right_lid",
    }
)
BROW_PART_IDS = frozenset({"brow_left", "brow_right"})


@dataclass
class CheckResult:
    name: str
    passed: bool
    summary: str
    details: dict[str, Any] = field(default_factory=dict)


def rgb_to_luma(rgb: np.ndarray) -> np.ndarray:
    return (
        0.299 * rgb[..., 0].astype(np.float32)
        + 0.587 * rgb[..., 1].astype(np.float32)
        + 0.114 * rgb[..., 2].astype(np.float32)
    )


def dilate_mask(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0 or not mask.any():
        return mask.copy()
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    return np.asarray(im.filter(ImageFilter.MaxFilter(radius * 2 + 1)), dtype=np.uint8) > 127


def dilate_mask_x(mask: np.ndarray, radius_x: int) -> np.ndarray:
    """Horizontal-only 1D dilation by radius_x (measures true lateral seam overlap per row without bleeding vertically across ears)."""
    if radius_x <= 0 or not mask.any():
        return mask.copy()
    c = np.cumsum(np.pad(mask.astype(np.int32), ((0, 0), (radius_x + 1, radius_x)), mode="constant"), axis=1)
    return (c[:, 2 * radius_x + 1 :] - c[:, : -2 * radius_x - 1]) > 0


def erode_mask(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0 or not mask.any():
        return mask.copy()
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    return np.asarray(im.filter(ImageFilter.MinFilter(radius * 2 + 1)), dtype=np.uint8) > 127


def keep_components_min_area(mask: np.ndarray, min_area: int = 4) -> np.ndarray:
    """Keep all 4-connected components with area >= min_area (used to catch 2px thin lash spikes without erosion)."""
    ys, xs = np.nonzero(mask)
    if ys.size == 0:
        return np.zeros_like(mask, dtype=bool)
    h, w = mask.shape
    x0, y0 = int(xs.min()), int(ys.min())
    x1, y1 = int(xs.max()) + 1, int(ys.max()) + 1
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    visited = np.zeros((sh, sw), dtype=bool)
    out_sub = np.zeros((sh, sw), dtype=bool)
    sy_nz, sx_nz = np.nonzero(sub)
    for r0, c0 in zip(sy_nz.tolist(), sx_nz.tolist()):
        if visited[r0, c0]:
            continue
        q: deque[tuple[int, int]] = deque([(r0, c0)])
        visited[r0, c0] = True
        pts: list[tuple[int, int]] = []
        while q:
            y, x = q.popleft()
            pts.append((y, x))
            if y > 0 and sub[y - 1, x] and not visited[y - 1, x]:
                visited[y - 1, x] = True
                q.append((y - 1, x))
            if y + 1 < sh and sub[y + 1, x] and not visited[y + 1, x]:
                visited[y + 1, x] = True
                q.append((y + 1, x))
            if x > 0 and sub[y, x - 1] and not visited[y, x - 1]:
                visited[y, x - 1] = True
                q.append((y, x - 1))
            if x + 1 < sw and sub[y, x + 1] and not visited[y, x + 1]:
                visited[y, x + 1] = True
                q.append((y, x + 1))
        if len(pts) >= min_area:
            for py, px in pts:
                out_sub[py, px] = True
    out = np.zeros_like(mask, dtype=bool)
    out[y0:y1, x0:x1] = out_sub
    return out


def fill_holes(mask: np.ndarray) -> np.ndarray:
    """Fill interior pure-white highlights (e.g. eye sclera, white shirt) to get true exterior silhouette."""
    ys, xs = np.nonzero(mask)
    if ys.size == 0:
        return mask.copy()
    h, w = mask.shape
    x0, y0 = max(0, int(xs.min()) - 1), max(0, int(ys.min()) - 1)
    x1, y1 = min(w, int(xs.max()) + 2), min(h, int(ys.max()) + 2)
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    inv = np.ones((sh + 2, sw + 2), dtype=bool)
    inv[1:-1, 1:-1] = ~sub
    visited = np.zeros_like(inv, dtype=bool)
    visited[0, 0] = True
    q: deque[tuple[int, int]] = deque([(0, 0)])
    ih, iw = inv.shape
    while q:
        y, x = q.popleft()
        if y > 0 and inv[y - 1, x] and not visited[y - 1, x]:
            visited[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < ih and inv[y + 1, x] and not visited[y + 1, x]:
            visited[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and inv[y, x - 1] and not visited[y, x - 1]:
            visited[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < iw and inv[y, x + 1] and not visited[y, x + 1]:
            visited[y, x + 1] = True
            q.append((y, x + 1))
    out = mask.copy()
    out[y0:y1, x0:x1] = ~visited[1:-1, 1:-1]
    return out


def silhouette_boundary_points(mask: np.ndarray) -> np.ndarray:
    """Return (N, 2) float32 array of (y, x) coordinates on filled exterior silhouette 4-boundary."""
    if not mask.any():
        return np.empty((0, 2), dtype=np.float32)
    solid = fill_holes(mask)
    p = np.pad(solid, 1, mode="constant", constant_values=False)
    interior = p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    boundary = solid & ~interior
    ys, xs = np.nonzero(boundary)
    return np.stack([ys.astype(np.float32), xs.astype(np.float32)], axis=-1)


def directed_hausdorff(pts_a: np.ndarray, pts_b: np.ndarray, chunk: int = 512) -> float:
    if pts_a.shape[0] == 0 and pts_b.shape[0] == 0:
        return 0.0
    if pts_a.shape[0] == 0 or pts_b.shape[0] == 0:
        return float("inf")
    max_min_d2 = 0.0
    b_sq = np.sum(pts_b * pts_b, axis=1)[None, :]  # (1, M)
    for start in range(0, pts_a.shape[0], chunk):
        a = pts_a[start : start + chunk]
        a_sq = np.sum(a * a, axis=1)[:, None]  # (C, 1)
        d2 = np.maximum(a_sq + b_sq - 2.0 * (a @ pts_b.T), 0.0)
        chunk_max = float(np.min(d2, axis=1).max())
        if chunk_max > max_min_d2:
            max_min_d2 = chunk_max
    return math.sqrt(max_min_d2)


def symmetric_hausdorff(mask_a: np.ndarray, mask_b: np.ndarray) -> float:
    pts_a = silhouette_boundary_points(mask_a)
    pts_b = silhouette_boundary_points(mask_b)
    return max(directed_hausdorff(pts_a, pts_b), directed_hausdorff(pts_b, pts_a))


def check_part_padding(rgba: np.ndarray, max_padding: int = MAX_PADDING_PX) -> dict[str, Any]:
    h, w = rgba.shape[:2]
    alpha = rgba[..., 3]
    ys, xs = np.nonzero(alpha > 0)
    if ys.size == 0:
        return {
            "ok": False,
            "reason": "empty alpha channel",
            "width": w,
            "height": h,
        }
    pad_left = int(xs.min())
    pad_right = int(w - 1 - xs.max())
    pad_top = int(ys.min())
    pad_bottom = int(h - 1 - ys.max())
    min_pad = min(pad_left, pad_right, pad_top, pad_bottom)
    max_pad = max(pad_left, pad_right, pad_top, pad_bottom)
    ok = (min_pad >= MIN_PADDING_PX) and (max_pad <= max_padding)
    reason = "ok"
    if min_pad < MIN_PADDING_PX:
        reason = f"padding below {MIN_PADDING_PX}px (min={min_pad}px)"
    elif max_pad > max_padding:
        reason = f"not tightly cropped (max padding={max_pad}px > {max_padding}px)"
    return {
        "ok": ok,
        "reason": reason,
        "width": w,
        "height": h,
        "pads": {"left": pad_left, "right": pad_right, "top": pad_top, "bottom": pad_bottom},
    }


def check_part_white_halo(
    rgba: np.ndarray,
    luma_delta_limit: float = HALO_LUMA_DELTA_LIMIT,
    bad_ratio_limit: float = HALO_BAD_RATIO_LIMIT,
) -> dict[str, Any]:
    """Inspect semi-transparent edges over #110e1b against ~3px inward opaque pixels.

    A clean straight-alpha edge blended over #110e1b has luminance:
      expected = alpha * L_inner + (1 - alpha) * L_dark_bg.
    White-background matte residue inflates edge RGB toward 255, making
    (L_comp - expected) strongly positive on dark/mid areas while staying ~0 on
    clean white shirts (#ece8f4) and cream hair tips (#f6ead0).
    """
    rgb = rgba[..., :3].astype(np.float32)
    alpha_u8 = rgba[..., 3]
    a = alpha_u8.astype(np.float32) / 255.0

    edge_mask = (alpha_u8 >= 12) & (alpha_u8 <= 235)
    opaque_mask = alpha_u8 >= 245
    edge_count = int(edge_mask.sum())
    if edge_count == 0 or not opaque_mask.any():
        return {"ok": True, "edgeCount": edge_count, "badRatio": 0.0, "p95Delta": 0.0, "maxDelta": 0.0}

    luma_raw = rgb_to_luma(rgb)
    comp_rgb = rgb * a[..., None] + DARK_BG_RGB * (1.0 - a[..., None])
    luma_comp = rgb_to_luma(comp_rgb)

    # Find nearest inward opaque pixel around radius 3px (ring offsets from r=2..4, fallback r=1).
    h, w = alpha_u8.shape
    offsets: list[tuple[int, int, float]] = []
    for dy in range(-4, 5):
        for dx in range(-4, 5):
            r = math.hypot(dx, dy)
            if 1.0 <= r <= 4.2:
                # Prioritize offsets closest to 3.0px inward.
                offsets.append((dy, dx, abs(r - 3.0)))
    offsets.sort(key=lambda t: t[2])

    p_luma = np.pad(luma_raw, 4, mode="edge")
    p_opaq = np.pad(opaque_mask, 4, mode="constant", constant_values=False)

    inner_luma = np.full((h, w), np.nan, dtype=np.float32)
    need = edge_mask.copy()
    for dy, dx, _ in offsets:
        if not need.any():
            break
        sy = slice(4 + dy, 4 + dy + h)
        sx = slice(4 + dx, 4 + dx + w)
        hit = need & p_opaq[sy, sx]
        if hit.any():
            inner_luma[hit] = p_luma[sy, sx][hit]
            need[hit] = False

    evaluated = edge_mask & ~np.isnan(inner_luma)
    eval_count = int(evaluated.sum())
    if eval_count == 0:
        return {"ok": True, "edgeCount": edge_count, "badRatio": 0.0, "p95Delta": 0.0, "maxDelta": 0.0}

    expected_comp_luma = a[evaluated] * inner_luma[evaluated] + (1.0 - a[evaluated]) * DARK_BG_LUMA
    halo_delta = luma_comp[evaluated] - expected_comp_luma

    bad_ratio = float(np.mean(halo_delta > luma_delta_limit))
    p95_delta = float(np.percentile(halo_delta, 95))
    max_delta = float(np.max(halo_delta))
    ok = (bad_ratio <= bad_ratio_limit) and (p95_delta <= luma_delta_limit)
    return {
        "ok": ok,
        "edgeCount": eval_count,
        "badRatio": round(bad_ratio, 5),
        "p95Delta": round(p95_delta, 2),
        "maxDelta": round(max_delta, 2),
    }


def composite_part_over(
    canvas_rgb: np.ndarray,
    canvas_alpha: np.ndarray,
    part_img: Image.Image,
    bounds: dict[str, float],
    clip_mask_logical: np.ndarray | None = None,
) -> None:
    """Blend an RGBA part image into logical canvas (RGB float32 + alpha float32) at bounds.

    Uses linear float32 per-channel premultiplied resampling to avoid Pillow's mode='RGBA'
    straight-alpha unpremultiply overshoot (>255 white pinholes). Optionally clips against
    clip_mask_logical (alpha in [0, 1] on the logical canvas) for clipMaskBy parts.
    """
    ch, cw = canvas_rgb.shape[:2]
    bx = float(bounds["x"])
    by = float(bounds["y"])
    bw = float(bounds["width"])
    bh = float(bounds["height"])
    if bw <= 0 or bh <= 0:
        return

    pw, ph = part_img.size
    arr = np.asarray(part_img, dtype=np.float32)
    a_src = arr[..., 3] / 255.0

    # Fast exact path when part is 1:1 pixel-aligned at integer coordinates (common for body parts).
    if abs(bw - pw) < 1e-3 and abs(bh - ph) < 1e-3 and abs(bx - round(bx)) < 1e-3 and abs(by - round(by)) < 1e-3:
        x0, y0 = int(round(bx)), int(round(by))
        sx0, sy0 = max(0, -x0), max(0, -y0)
        dx0, dy0 = max(0, x0), max(0, y0)
        copy_w = min(pw - sx0, cw - dx0)
        copy_h = min(ph - sy0, ch - dy0)
        if copy_w <= 0 or copy_h <= 0:
            return
        sub_rgb = arr[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w, :3]
        sub_a = a_src[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w]
        if clip_mask_logical is not None:
            sub_a = sub_a * clip_mask_logical[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        dst_rgb = canvas_rgb[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        dst_a = canvas_alpha[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        canvas_rgb[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = sub_rgb * sub_a[..., None] + dst_rgb * (1.0 - sub_a[..., None])
        canvas_alpha[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = sub_a + dst_a * (1.0 - sub_a)
        return

    sx = pw / bw
    sy = ph / bh
    coeffs = (sx, 0.0, -bx * sx, 0.0, sy, -by * sy)
    warped = [
        np.asarray(
            Image.fromarray(ch_arr, mode="F").transform(
                (cw, ch), Image.Transform.AFFINE, coeffs, resample=Image.Resampling.BICUBIC, fillcolor=0.0
            ),
            dtype=np.float32,
        )
        for ch_arr in (arr[..., 0] * a_src, arr[..., 1] * a_src, arr[..., 2] * a_src, a_src)
    ]
    src_pm = np.stack(warped[:3], axis=-1)
    src_a = warped[3]
    if clip_mask_logical is not None:
        src_pm = src_pm * clip_mask_logical[..., None]
        src_a = src_a * clip_mask_logical
    canvas_rgb[...] = np.clip(src_pm + canvas_rgb * (1.0 - src_a[..., None]), 0.0, 255.0)
    canvas_alpha[...] = np.clip(src_a + canvas_alpha * (1.0 - src_a), 0.0, 1.0)


def rasterize_part_alpha_logical(
    cw: int,
    ch: int,
    part_img: Image.Image,
    bounds: dict[str, float],
) -> np.ndarray:
    """Rasterize a part's alpha channel onto the logical canvas [0, 1] for logical-space clipMaskBy."""
    out = np.zeros((ch, cw), dtype=np.float32)
    bx, by, bw, bh = float(bounds["x"]), float(bounds["y"]), float(bounds["width"]), float(bounds["height"])
    if bw <= 0 or bh <= 0:
        return out
    pw, ph = part_img.size
    a_src = np.asarray(part_img, dtype=np.float32)[..., 3] / 255.0
    if abs(bw - pw) < 1e-3 and abs(bh - ph) < 1e-3 and abs(bx - round(bx)) < 1e-3 and abs(by - round(by)) < 1e-3:
        x0, y0 = int(round(bx)), int(round(by))
        sx0, sy0 = max(0, -x0), max(0, -y0)
        dx0, dy0 = max(0, x0), max(0, y0)
        copy_w = min(pw - sx0, cw - dx0)
        copy_h = min(ph - sy0, ch - dy0)
        if copy_w > 0 and copy_h > 0:
            out[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = a_src[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w]
        return out
    sx = pw / bw
    sy = ph / bh
    coeffs = (sx, 0.0, -bx * sx, 0.0, sy, -by * sy)
    return np.clip(
        np.asarray(
            Image.fromarray(a_src, mode="F").transform(
                (cw, ch), Image.Transform.AFFINE, coeffs, resample=Image.Resampling.BICUBIC, fillcolor=0.0
            ),
            dtype=np.float32,
        ),
        0.0,
        1.0,
    )


def squash_mouth_to_close_curve(
    mouth_img: Image.Image,
    mouth_part: dict[str, Any],
) -> Image.Image:
    """Evaluate default-pose squashToCurve (ParamMouthOpenY=0) on mouth RGBA in its local pixel grid."""
    arr = np.asarray(mouth_img.convert("RGBA"), dtype=np.float32)
    ph, pw = arr.shape[:2]
    curve = mouth_part.get("closeCurve")
    if not isinstance(curve, list) or len(curve) < 2:
        return mouth_img
    b = mouth_part["bounds"]
    bx, by, bw, bh = float(b["x"]), float(b["y"]), float(b["width"]), float(b["height"])
    if bw <= 0 or bh <= 0:
        return mouth_img
    min_th = 0.055
    for d in mouth_part.get("deformers", []):
        if isinstance(d, dict) and d.get("type") == "squashToCurve":
            min_th = float(d.get("minThickness", min_th))
            break
    c_xs = np.array([(float(pt[0]) - bx) * (pw / bw) for pt in curve], dtype=np.float32)
    c_ys = np.array([(float(pt[1]) - by) * (ph / bh) for pt in curve], dtype=np.float32)
    order = np.argsort(c_xs)
    c_xs, c_ys = c_xs[order], c_ys[order]
    xs_local = np.arange(pw, dtype=np.float32)
    y_curve_col = np.interp(xs_local, c_xs, c_ys)

    out_pm = np.zeros((ph, pw, 3), dtype=np.float32)
    out_a = np.zeros((ph, pw), dtype=np.float32)
    taps = (np.arange(8, dtype=np.float32) + 0.5) / 8.0 - 0.5
    ys_dst = np.arange(ph, dtype=np.float32)
    for col in range(pw):
        op_ys = np.nonzero(arr[:, col, 3] >= 20.0)[0]
        if op_ys.size < 2:
            continue
        y_mid = 0.5 * float(op_ys.min() + op_ys.max())
        yc = float(y_curve_col[col])
        acc_pm = np.zeros((ph, 3), dtype=np.float32)
        acc_a = np.zeros(ph, dtype=np.float32)
        for dt in taps:
            y_src = y_mid + ((ys_dst + dt) - yc) / max(min_th, 1e-3)
            in_b = (y_src >= 0.0) & (y_src <= ph - 1.001)
            if not in_b.any():
                continue
            y_i0 = np.clip(np.floor(y_src).astype(np.int32), 0, ph - 2)
            fy = (y_src - y_i0).astype(np.float32)
            a0 = arr[y_i0, col, 3] / 255.0
            a1 = arr[y_i0 + 1, col, 3] / 255.0
            pm0 = arr[y_i0, col, :3] * a0[:, None]
            pm1 = arr[y_i0 + 1, col, :3] * a1[:, None]
            a_s = (a0 * (1.0 - fy) + a1 * fy) * in_b
            pm_s = (pm0 * (1.0 - fy)[:, None] + pm1 * fy[:, None]) * in_b[:, None]
            acc_pm += pm_s
            acc_a += a_s
        out_pm[:, col] = acc_pm / float(len(taps))
        out_a[:, col] = acc_a / float(len(taps))
    out_rgba = np.zeros((ph, pw, 4), dtype=np.uint8)
    nz = out_a > 1e-4
    out_rgba[nz, :3] = np.clip(np.round(out_pm[nz] / out_a[nz, None]), 0, 255).astype(np.uint8)
    out_rgba[..., 3] = np.clip(np.round(out_a * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(out_rgba, mode="RGBA")


def check_mouth_close_alignment(
    mouth_part: dict[str, Any],
    mouth_img: Image.Image,
    squashed_img: Image.Image,
    ref_rgb: np.ndarray,
) -> CheckResult:
    """Verify PRD §2.3 mouth constraints: open height/width <= 0.60 and squashed line deviation <= 2.0 logical px."""
    rgba_open = np.asarray(mouth_img.convert("RGBA"), dtype=np.uint8)
    ys_o, xs_o = np.nonzero(rgba_open[..., 3] >= 200)
    if ys_o.size == 0:
        return CheckResult("mouth_close_curve", False, "mouth has empty opaque region")
    open_w = int(xs_o.max() - xs_o.min() + 1)
    open_h = int(ys_o.max() - ys_o.min() + 1)
    hw_ratio = open_h / max(open_w, 1)
    if hw_ratio > MOUTH_MAX_OPEN_HEIGHT_WIDTH_RATIO:
        return CheckResult(
            "mouth_close_curve",
            False,
            f"open mouth height/width ratio {hw_ratio:.3f} exceeds {MOUTH_MAX_OPEN_HEIGHT_WIDTH_RATIO:.2f}",
            {"openWidthPx": open_w, "openHeightPx": open_h, "ratio": round(hw_ratio, 4)},
        )

    curve = mouth_part.get("closeCurve")
    if not isinstance(curve, list) or len(curve) < 3:
        return CheckResult("mouth_close_curve", False, "mouth missing valid closeCurve (>= 3 points)")

    b = mouth_part["bounds"]
    bx, by, bw, bh = float(b["x"]), float(b["y"]), float(b["width"]), float(b["height"])
    ch_c, cw_c = ref_rgb.shape[:2]
    sq_alpha_log = rasterize_part_alpha_logical(cw_c, ch_c, squashed_img, b)

    c_xs = np.array([float(pt[0]) for pt in curve], dtype=np.float32)
    c_ys = np.array([float(pt[1]) for pt in curve], dtype=np.float32)
    x0 = max(0, int(math.floor(min(bx, float(c_xs.min())))))
    x1 = min(cw_c - 1, int(math.ceil(max(bx + bw, float(c_xs.max())))))
    y0 = max(0, int(math.floor(min(by, float(c_ys.min())) - 4.0)))
    y1 = min(ch_c - 1, int(math.ceil(max(by + bh, float(c_ys.max())) + 4.0)))

    # Reference closed-mouth dark stroke centerline vs local skin tone (sampled 5px above/below the mouth band).
    ref_patch = ref_rgb[y0 : y1 + 1, x0 : x1 + 1]
    skin_top = ref_rgb[max(0, y0 - 6) : max(1, y0 - 1), x0 : x1 + 1]
    skin_bot = ref_rgb[min(ch_c - 1, y1 + 1) : min(ch_c, y1 + 6), x0 : x1 + 1]
    skin_ref = np.median(np.concatenate([skin_top.reshape(-1, 3), skin_bot.reshape(-1, 3)], axis=0), axis=0)
    ref_darkness = np.max(np.maximum(skin_ref[None, None, :] - ref_patch, 0.0), axis=-1)

    sq_patch = sq_alpha_log[y0 : y1 + 1, x0 : x1 + 1]
    devs: list[float] = []
    for col in range(x1 - x0 + 1):
        r_col = ref_darkness[:, col]
        s_col = sq_patch[:, col]
        if float(r_col.max()) >= 22.0 and float(s_col.max()) >= 0.12:
            r_w = np.maximum(r_col - 14.0, 0.0)
            s_w = np.maximum(s_col - 0.05, 0.0)
            if float(r_w.sum()) > 1e-3 and float(s_w.sum()) > 1e-3:
                rows = np.arange(r_col.shape[0], dtype=np.float32)
                y_ref = float(np.sum(rows * r_w) / np.sum(r_w))
                y_sq = float(np.sum(rows * s_w) / np.sum(s_w))
                devs.append(abs(y_sq - y_ref))

    if len(devs) < 5:
        return CheckResult(
            "mouth_close_curve",
            False,
            f"insufficient overlapping closed-mouth columns ({len(devs)} < 5)",
            {"evaluatedCols": len(devs)},
        )

    mean_dev = float(np.mean(devs))
    max_dev = float(np.max(devs))
    ok = max_dev <= MOUTH_CLOSE_DEVIATION_MAX_PX
    return CheckResult(
        "mouth_close_curve",
        ok,
        f"squashed closed-mouth deviation max={max_dev:.3f}px, mean={mean_dev:.3f}px (limit <= {MOUTH_CLOSE_DEVIATION_MAX_PX:.1f}px); open H/W={hw_ratio:.3f}",
        {
            "evaluatedCols": len(devs),
            "meanDevLogicalPx": round(mean_dev, 4),
            "maxDevLogicalPx": round(max_dev, 4),
            "openHeightToWidthRatio": round(hw_ratio, 4),
        },
    )


def _flush_highres_batch(
    canvas_rgb: np.ndarray,
    canvas_alpha: np.ndarray,
    hr_pm: np.ndarray,
    hr_a: np.ndarray,
    scale: float,
    offset_x: float,
    offset_y: float,
) -> None:
    """Warp a native high-res premultiplied RGBA batch once via linear float32 BICUBIC onto logical canvas."""
    ch, cw = canvas_rgb.shape[:2]
    inv_s = 1.0 / scale
    coeffs = (inv_s, 0.0, -offset_x * inv_s, 0.0, inv_s, -offset_y * inv_s)
    warped = [
        np.asarray(
            Image.fromarray(ch_arr, mode="F").transform(
                (cw, ch), Image.Transform.AFFINE, coeffs, resample=Image.Resampling.BICUBIC, fillcolor=0.0
            ),
            dtype=np.float32,
        )
        for ch_arr in (hr_pm[..., 0], hr_pm[..., 1], hr_pm[..., 2], hr_a)
    ]
    src_pm = np.stack(warped[:3], axis=-1)
    src_a = warped[3]
    canvas_rgb[...] = np.clip(src_pm + canvas_rgb * (1.0 - src_a[..., None]), 0.0, 255.0)
    canvas_alpha[...] = np.clip(src_a + canvas_alpha * (1.0 - src_a), 0.0, 1.0)


def _composite_head_domain(
    sorted_parts: list[tuple[dict[str, Any], Image.Image, np.ndarray]],
    cw: int,
    ch: int,
    reg_cfg: dict[str, Any] | None,
    hide_ids: frozenset[str] | set[str] = frozenset(),
    collect_alpha_ids: frozenset[str] = frozenset(),
) -> tuple[np.ndarray, np.ndarray, dict[str, np.ndarray], tuple[float, float, float]]:
    """Composite head-domain parts in native 1254 space (when reg_cfg exists) or logical canvas with optional hide_ids.

    Returns (rgb_float32, alpha_float32, collected_part_alphas, (scale, ox, oy)) where domain coords = (logical - offset) / scale.
    """
    use_hr = reg_cfg is not None
    if use_hr:
        sc = float(reg_cfg["headToLogicalTransform"]["scale"])
        ox = float(reg_cfg["headToLogicalTransform"]["offsetX"])
        oy = float(reg_cfg["headToLogicalTransform"]["offsetY"])
        dom_w = int(reg_cfg["sources"]["headMaster"]["width"])
        dom_h = int(reg_cfg["sources"]["headMaster"]["height"])
    else:
        sc, ox, oy = 1.0, 0.0, 0.0
        dom_w, dom_h = cw, ch

    pm = np.zeros((dom_h, dom_w, 3), dtype=np.float32)
    acc_a = np.zeros((dom_h, dom_w), dtype=np.float32)
    clip_masks: dict[str, np.ndarray] = {}
    alpha_maps: dict[str, np.ndarray] = {}
    needed_masks = {p["clipMaskBy"] for p, _, _ in sorted_parts if p.get("clipMaskBy")}

    for p, im, _ in sorted_parts:
        pid = p["id"]
        if pid in hide_ids:
            continue
        if not p.get("defaultVisible", True):
            continue
        is_diff = bool(p.get("isDiffPart")) or (pid in DIFF_PART_IDS)
        if is_diff and pid != "mouth":
            continue
        tex_scale = float(p.get("textureScale", 1.0))
        if use_hr and tex_scale <= 1.01:
            continue

        render_im = squash_mouth_to_close_curve(im, p) if pid == "mouth" else im
        px0 = int(round((float(p["bounds"]["x"]) - ox) / sc))
        py0 = int(round((float(p["bounds"]["y"]) - oy) / sc))
        arr = np.asarray(render_im, dtype=np.float32)
        a = arr[..., 3] / 255.0
        sx0, sy0 = max(0, -px0), max(0, -py0)
        dx0, dy0 = max(0, px0), max(0, py0)
        copy_w = min(render_im.width - sx0, dom_w - dx0)
        copy_h = min(render_im.height - sy0, dom_h - dy0)
        if copy_w <= 0 or copy_h <= 0:
            continue

        s_rgb = arr[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w, :3]
        s_a = a[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w].copy()
        if pid in needed_masks or pid in collect_alpha_ids:
            m_full = np.zeros((dom_h, dom_w), dtype=np.float32)
            m_full[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_a
            if pid in needed_masks:
                clip_masks[pid] = m_full
            if pid in collect_alpha_ids:
                alpha_maps[pid] = m_full
        mask_id = p.get("clipMaskBy")
        if mask_id and mask_id in clip_masks:
            s_a = s_a * clip_masks[mask_id][dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        d_pm = pm[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        d_a = acc_a[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
        pm[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_rgb * s_a[..., None] + d_pm * (1.0 - s_a[..., None])
        acc_a[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_a + d_a * (1.0 - s_a)

    rgb = np.where(acc_a[..., None] > 1e-4, pm / np.maximum(acc_a[..., None], 1e-4), 255.0)
    return rgb, acc_a, alpha_maps, (sc, ox, oy)


def check_dynamic_boundary(
    sorted_parts: list[tuple[dict[str, Any], Image.Image, np.ndarray]],
    cw: int,
    ch: int,
    reg_cfg: dict[str, Any] | None,
) -> CheckResult:
    """Verify dynamic-motion boundary invariants on head domain (Advisor checkpoint b §5):

      1. ghost_lash <= 20: hide all 6 eye parts; count eroded thick-ink (B-R<=2 & luma<70) pixels in eye ROIs.
      2. ghost_brow median <= 6.0 (both brows): hide both brows; per-column dark-ridge contrast along brow bounds.
      3. seam_backing <= 2.0%: within 40 head px inward of hair_bangs opaque edge bordering visible side hair
         (y in [440, 780] in 1254 space), fraction lacking opaque hair_side_* backing.
    """
    collect_ids = frozenset(
        {
            "hair_bangs",
            "hair_side_left",
            "hair_side_right",
            "brow_left",
            "brow_right",
            "eye_left_lid",
            "eye_right_lid",
            "eye_left_sclera",
            "eye_right_sclera",
        }
    )
    _, _, alpha_maps, (sc, ox, oy) = _composite_head_domain(
        sorted_parts, cw, ch, reg_cfg, hide_ids=frozenset(), collect_alpha_ids=collect_ids
    )
    by_id = {p["id"]: p for p, _, _ in sorted_parts}
    use_hr = reg_cfg is not None
    dom_h, dom_w = next(iter(alpha_maps.values())).shape if alpha_maps else (ch, cw)
    scale_ratio = (dom_w / 1254.0) if not use_hr else 1.0

    # 1) ghost_lash: hide all 6 eye parts and count BOTH eroded thick dark ink AND un-eroded thin black
    #    lash-spike components (area >= 4) near the eye lid footprint so 2px upturned V-spikes are NEVER missed!
    rgb_noeye, a_noeye, _, _ = _composite_head_domain(sorted_parts, cw, ch, reg_cfg, hide_ids=EYE_PART_IDS)
    eye_roi = np.zeros((dom_h, dom_w), dtype=bool)
    pad_roi = 4 if use_hr else 2
    for side in ("left", "right"):
        xs_lo, ys_lo, xs_hi, ys_hi = [], [], [], []
        for pid in (f"eye_{side}_lid", f"eye_{side}_sclera"):
            if pid in by_id:
                b = by_id[pid]["bounds"]
                x0 = int(math.floor((float(b["x"]) - ox) / sc))
                y0 = int(math.floor((float(b["y"]) - oy) / sc))
                x1 = int(math.ceil((float(b["x"]) + float(b["width"]) - ox) / sc))
                y1 = int(math.ceil((float(b["y"]) + float(b["height"]) - oy) / sc))
                xs_lo.append(x0)
                ys_lo.append(y0)
                xs_hi.append(x1)
                ys_hi.append(y1)
        if xs_lo:
            rx0 = max(0, min(xs_lo) - pad_roi)
            ry0 = max(0, min(ys_lo) - pad_roi)
            rx1 = min(dom_w, max(xs_hi) + pad_roi)
            ry1 = min(dom_h, max(ys_hi) + pad_roi)
            eye_roi[ry0:ry1, rx0:rx1] = True

    luma_noeye = rgb_to_luma(rgb_noeye)
    purple_chroma_noeye = np.minimum(rgb_noeye[..., 0], rgb_noeye[..., 2]) - rgb_noeye[..., 1]
    raw_ink_noeye = ((rgb_noeye[..., 2] - rgb_noeye[..., 0]) <= 2.0) & (luma_noeye < 70.0) & (a_noeye > 0.5)
    eroded_ink_noeye = erode_mask(raw_ink_noeye, 1)
    lid_union = (
        (alpha_maps.get("eye_left_lid", np.zeros((dom_h, dom_w), dtype=np.float32)) >= 0.35)
        | (alpha_maps.get("eye_right_lid", np.zeros((dom_h, dom_w), dtype=np.float32)) >= 0.35)
    )
    lid_near_r = 6 if use_hr else 3
    lid_near = dilate_mask(lid_union, lid_near_r)
    yy_full = np.arange(dom_h)[:, None]
    thin_zone = eye_roi & lid_near & ((yy_full >= 644) if use_hr else True)
    # Exclude normal saturated magenta-purple hair strands (e.g. RGB(90,50,90), luma>=50 & min(R,B)-G>=28) outside lids
    # while keeping 100% of dark neutral/warm-black lash V-spikes (luma 8..49 or low purple chroma).
    not_saturated_purple_hair = ~((luma_noeye >= 50.0) & (purple_chroma_noeye >= 28.0))
    thin_ink_spikes = keep_components_min_area(raw_ink_noeye & not_saturated_purple_hair & thin_zone, min_area=4)
    ghost_lash_px = int(((eroded_ink_noeye | thin_ink_spikes) & eye_roi).sum())

    # 2) ghost_brow: hide brow_left & brow_right; compute per-column dark-ridge contrast along each brow.
    rgb_nobrow, _, _, _ = _composite_head_domain(sorted_parts, cw, ch, reg_cfg, hide_ids=BROW_PART_IDS)
    luma_nobrow = rgb_to_luma(rgb_nobrow)
    corr_half = 4 if use_hr else max(2, int(round(4 * scale_ratio)))
    ref_lo = 6 if use_hr else max(3, int(round(6 * scale_ratio)))
    ref_hi = 10 if use_hr else max(6, int(round(10 * scale_ratio)))

    brow_medians: dict[str, float] = {}
    for bid in ("brow_left", "brow_right"):
        bm = alpha_maps.get(bid)
        if bm is None or not (bm >= 0.15).any():
            brow_medians[bid] = 999.0
            continue
        ys_b, xs_b = np.nonzero(bm >= 0.15)
        gx0, gx1 = int(xs_b.min()), int(xs_b.max())
        contrasts: list[float] = []
        for gx in range(gx0, gx1 + 1):
            cys = np.nonzero(bm[:, gx] >= 0.15)[0]
            if cys.size == 0:
                continue
            yc = int(round(float(cys.mean())))
            corr = luma_nobrow[max(0, yc - corr_half) : min(dom_h, yc + corr_half + 1), gx]
            ref_top = luma_nobrow[max(0, yc - ref_hi) : max(0, yc - ref_lo + 1), gx]
            ref_bot = luma_nobrow[min(dom_h, yc + ref_lo) : min(dom_h, yc + ref_hi + 1), gx]
            ref = np.concatenate([ref_top, ref_bot])
            if corr.size > 0 and ref.size > 0:
                contrasts.append(float(np.median(ref) - float(corr.min())))
        brow_medians[bid] = float(np.median(contrasts)) if contrasts else 999.0

    # 3) seam_backing: 40 head px band inward from hair_bangs opaque edge bordering visible side hair.
    a_bangs = alpha_maps.get("hair_bangs", np.zeros((dom_h, dom_w), dtype=np.float32)) >= (245.0 / 255.0)
    a_side = (
        (alpha_maps.get("hair_side_left", np.zeros((dom_h, dom_w), dtype=np.float32)) >= (245.0 / 255.0))
        | (alpha_maps.get("hair_side_right", np.zeros((dom_h, dom_w), dtype=np.float32)) >= (245.0 / 255.0))
    )
    side_vis = a_side & ~a_bangs
    bangs_edge = a_bangs & ~erode_mask(a_bangs, 1)
    band_r = 40 if use_hr else max(6, int(round(40 * scale_ratio)))
    yy_d = np.arange(dom_h)[:, None]
    if use_hr:
        y_band_ok = (yy_d >= 440) & (yy_d <= 780)
    else:
        ys_ov = np.nonzero(a_bangs & dilate_mask(side_vis, 3))[0]
        if ys_ov.size > 0:
            y_band_ok = (yy_d >= int(ys_ov.min())) & (yy_d <= int(ys_ov.max()))
        else:
            y_band_ok = np.ones((dom_h, 1), dtype=bool)
    seam_edge = bangs_edge & dilate_mask(side_vis, 3)
    # Measure 40 head px horizontal seam overlap per row on rows where bangs & visible side hair actually meet
    # (prevents vertical dilation from bleeding 40px down across exposed ears into free cheek-hook bangs tips!).
    band = a_bangs & dilate_mask_x(seam_edge, band_r) & y_band_ok
    band_px = int(band.sum())
    missing_px = int((band & ~a_side).sum()) if band_px > 0 else 0
    seam_missing_ratio = (missing_px / band_px) if band_px > 0 else 1.0

    # 4) temple_vert_cliff: verify combined hair inner edge behind outer eye lids has NO >= 12px pure vertical cliff!
    hair_comb = a_bangs | a_side
    max_temple_vert_run = 0
    if use_hr:
        for is_left_img, x_scan_lo, x_scan_hi in ((True, 400, 500), (False, 754, 854)):
            edges_y: list[int] = []
            for ty in range(656, 707):
                row_h = hair_comb[ty, x_scan_lo:x_scan_hi]
                if is_left_img:
                    idx_f = np.nonzero(~row_h)[0]
                    ex = (x_scan_lo + int(idx_f[0]) - 1) if (idx_f.size and idx_f[0] > 0) else -1
                else:
                    idx_f = np.nonzero(~row_h)[0]
                    ex = (x_scan_lo + int(idx_f[-1]) + 1) if (idx_f.size and idx_f[-1] < row_h.size - 1) else -1
                edges_y.append(ex)
            cur_run = 1
            for i in range(1, len(edges_y)):
                if edges_y[i] >= 0 and edges_y[i] == edges_y[i - 1]:
                    cur_run += 1
                    if cur_run > max_temple_vert_run:
                        max_temple_vert_run = cur_run
                else:
                    cur_run = 1
    else:
        # Synthetic small-canvas check: inspect hair_bangs lateral boundary runs across its opaque height.
        ys_b_nz = np.nonzero(a_bangs)[0]
        if ys_b_nz.size >= 4:
            ty0, ty1 = int(ys_b_nz.min()), int(ys_b_nz.max()) + 1
            for side_sign in (-1, +1):
                edges_y = []
                for ty in range(ty0, ty1):
                    xs_h = np.nonzero(a_bangs[ty])[0]
                    if xs_h.size:
                        edges_y.append(int(xs_h.min()) if side_sign < 0 else int(xs_h.max()))
                    else:
                        edges_y.append(-1)
                cur_run = 1
                for i in range(1, len(edges_y)):
                    if edges_y[i] >= 0 and edges_y[i] == edges_y[i - 1]:
                        cur_run += 1
                        if cur_run > max_temple_vert_run:
                            max_temple_vert_run = cur_run
                    else:
                        cur_run = 1

    # 5) side_inner_step: verify hair_side_left & hair_side_right inner edges in y=660..850 have NO hard horizontal
    #    wrench-notch cliff (adjacent-row inner-edge jump <= 8 head px)!
    a_side_l = alpha_maps.get("hair_side_left", np.zeros((dom_h, dom_w), dtype=np.float32)) >= 0.5
    a_side_r = alpha_maps.get("hair_side_right", np.zeros((dom_h, dom_w), dtype=np.float32)) >= 0.5
    cx_dom = dom_w // 2
    max_side_inner_step = 0
    for side_m, is_left_side in ((a_side_l, True), (a_side_r, False)):
        if use_hr:
            y_s0, y_s1 = 660, 851
        else:
            ys_s = np.nonzero(side_m)[0]
            if ys_s.size < 8:
                continue
            y_s0, y_s1 = int(ys_s.min()) + 4, int(ys_s.max()) - 3
        prev_x: int | None = None
        for ty in range(y_s0, y_s1):
            if is_left_side:
                xs_row = np.nonzero(side_m[ty, cx_dom:])[0]
                cur_x = (cx_dom + int(xs_row.min())) if xs_row.size else None
            else:
                xs_row = np.nonzero(side_m[ty, :cx_dom])[0]
                cur_x = int(xs_row.max()) if xs_row.size else None
            if cur_x is not None and prev_x is not None:
                step = abs(cur_x - prev_x)
                if step > max_side_inner_step:
                    max_side_inner_step = step
            prev_x = cur_x

    lash_ok = ghost_lash_px <= GHOST_LASH_MAX_PX
    brow_ok = (brow_medians["brow_left"] <= GHOST_BROW_MEDIAN_MAX) and (
        brow_medians["brow_right"] <= GHOST_BROW_MEDIAN_MAX
    )
    seam_ok = (band_px > 0) and (seam_missing_ratio <= SEAM_BACKING_MISSING_RATIO_MAX)
    temple_ok = max_temple_vert_run <= TEMPLE_MAX_VERT_RUN_PX
    side_step_ok = max_side_inner_step <= SIDE_INNER_MAX_STEP_PX
    passed = lash_ok and brow_ok and seam_ok and temple_ok and side_step_ok
    summary = (
        f"ghost_lash={ghost_lash_px}px (<= {GHOST_LASH_MAX_PX}), "
        f"ghost_brow L/R={brow_medians['brow_left']:.2f}/{brow_medians['brow_right']:.2f} (<= {GHOST_BROW_MEDIAN_MAX:.1f}), "
        f"seam_backing_missing={seam_missing_ratio * 100:.2f}% (<= {SEAM_BACKING_MISSING_RATIO_MAX * 100:.1f}%), "
        f"temple_vert_run={max_temple_vert_run}px (<= {TEMPLE_MAX_VERT_RUN_PX}), "
        f"side_inner_step={max_side_inner_step}px (<= {SIDE_INNER_MAX_STEP_PX})"
    )
    return CheckResult(
        "dynamic_boundary",
        passed,
        summary,
        {
            "ghostLashPx": ghost_lash_px,
            "ghostBrowLeftMedian": round(brow_medians["brow_left"], 3),
            "ghostBrowRightMedian": round(brow_medians["brow_right"], 3),
            "seamBandPx": band_px,
            "seamMissingPx": missing_px,
            "seamMissingRatio": round(seam_missing_ratio, 5),
            "templeMaxVertRunPx": max_temple_vert_run,
            "sideInnerMaxStepPx": max_side_inner_step,
        },
    )


def check_white_bg_leak(
    ref_rgb: np.ndarray,
    comp_rgb: np.ndarray,
    comp_alpha: np.ndarray,
) -> CheckResult:
    """Catch opaque pure-white background bricks baked into hair/silhouette pockets (invisible on white ref, glowing brick on #110e1b!)."""
    ref_white = np.all(ref_rgb >= WHITE_BG_REF_MIN_CH, axis=-1)
    if not ref_white.any():
        return CheckResult("white_bg_leak", True, "no reference pure-white background windows")

    # Separate exterior pure-white background and enclosed pure-white gaps (e.g. hair-strand windows >= 16 logical px).
    ref_solid = fill_holes(~ref_white)
    exterior_white = ~ref_solid
    enclosed_white = ref_white & ref_solid
    inner_windows = keep_components_min_area(enclosed_white, min_area=WHITE_BG_WINDOW_MIN_AREA)
    win_mask = exterior_white | inner_windows

    # 1px 4-neighborhood inward erosion ignores 1px AA perimeter jitter while preserving narrow hair-gap window interiors.
    win_core = win_mask.copy()
    win_core[1:-1, 1:-1] = (
        win_mask[1:-1, 1:-1]
        & win_mask[:-2, 1:-1]
        & win_mask[2:, 1:-1]
        & win_mask[1:-1, :-2]
        & win_mask[1:-1, 2:]
    )

    comp_luma = rgb_to_luma(comp_rgb)
    core_leak = win_core & (comp_alpha >= WHITE_BG_LEAK_ALPHA_MIN) & (comp_luma >= WHITE_BG_LEAK_CORE_LUMA_MIN)
    core_leak_px = int(core_leak.sum())

    raw_leak = win_mask & (comp_alpha >= WHITE_BG_LEAK_ALPHA_MIN) & (comp_luma >= WHITE_BG_LEAK_RAW_LUMA_MIN)
    raw_large_blocks = keep_components_min_area(raw_leak, min_area=WHITE_BG_LEAK_RAW_MAX_CC_PX + 1)
    raw_large_px = int(raw_large_blocks.sum())

    passed = (core_leak_px == 0) and (raw_large_px == 0)
    bbox_info: dict[str, int] | None = None
    hit_mask = core_leak | raw_large_blocks
    if hit_mask.any():
        ys, xs = np.nonzero(hit_mask)
        bbox_info = {"x0": int(xs.min()), "x1": int(xs.max()), "y0": int(ys.min()), "y1": int(ys.max())}

    summary = (
        f"core_white_leak={core_leak_px}px (== 0), "
        f"raw_block_leak(>={WHITE_BG_LEAK_RAW_MAX_CC_PX + 1}px cc)={raw_large_px}px (== 0)"
    )
    if bbox_info is not None:
        summary += f" at x=[{bbox_info['x0']}..{bbox_info['x1']}] y=[{bbox_info['y0']}..{bbox_info['y1']}]"

    return CheckResult(
        "white_bg_leak",
        passed,
        summary,
        {
            "coreLeakPx": core_leak_px,
            "rawLargeBlockPx": raw_large_px,
            "leakBBox": bbox_info,
        },
    )


def validate_manifest_structure(rig: dict[str, Any]) -> tuple[CheckResult, list[dict[str, Any]]]:
    errors: list[str] = []
    meta = rig.get("meta")
    if not isinstance(meta, dict):
        errors.append("missing meta object")
    else:
        for req_m in ("id", "version", "canvasWidth", "canvasHeight", "maxYawDeg", "maxPitchDeg", "bodyMaxYawDeg", "bodyMaxPitchDeg"):
            if req_m not in meta:
                errors.append(f"meta missing {req_m}")
        if not isinstance(meta.get("canvasWidth"), (int, float)) or meta["canvasWidth"] <= 0:
            errors.append("invalid meta.canvasWidth")
        if not isinstance(meta.get("canvasHeight"), (int, float)) or meta["canvasHeight"] <= 0:
            errors.append("invalid meta.canvasHeight")

    cameras = rig.get("cameras")
    if not isinstance(cameras, dict):
        errors.append("missing cameras object")
    else:
        for cam_id in ("bust", "full"):
            cam = cameras.get(cam_id)
            if not isinstance(cam, dict):
                errors.append(f"cameras missing {cam_id}")
            else:
                if not isinstance(cam.get("visibleHeight"), (int, float)) or cam["visibleHeight"] <= 0:
                    errors.append(f"cameras.{cam_id} invalid visibleHeight")
                for ck in ("centerX", "centerY"):
                    if not isinstance(cam.get(ck), (int, float)):
                        errors.append(f"cameras.{cam_id} missing {ck}")

    parts = rig.get("parts")
    if not isinstance(parts, list):
        return (
            CheckResult("manifest_and_part_count", False, "parts must be a list", {"errors": ["missing parts"]}),
            [],
        )

    part_count = len(parts)
    if not (MIN_PARTS <= part_count <= MAX_PARTS):
        errors.append(f"part count {part_count} outside [{MIN_PARTS}, {MAX_PARTS}]")

    by_id: dict[str, dict[str, Any]] = {}
    for p in parts:
        pid = p.get("id")
        if not isinstance(pid, str) or not pid:
            errors.append("part missing string id")
            continue
        if pid in by_id:
            errors.append(f"duplicate part id: {pid}")
        by_id[pid] = p
        for req_key in ("texture", "zIndex", "bounds", "pivot", "meshGrid", "deformers"):
            if req_key not in p:
                errors.append(f"part {pid} missing {req_key}")
        deformers = p.get("deformers")
        if isinstance(deformers, list):
            for df in deformers:
                dtype = df.get("type") if isinstance(df, dict) else None
                if dtype not in ALLOWED_DEFORMER_TYPES:
                    errors.append(f"part {pid} uses unsupported deformer type: {dtype}")
        else:
            errors.append(f"part {pid} deformers must be a list")

    # Parent DAG & clipMaskBy integrity.
    for pid, p in by_id.items():
        mask_id = p.get("clipMaskBy")
        if mask_id is not None and mask_id not in by_id:
            errors.append(f"part {pid} clipMaskBy references unknown part {mask_id}")
        parent_id = p.get("parentId")
        seen = {pid}
        cur = parent_id
        while cur is not None:
            if cur in seen:
                errors.append(f"parentId cycle detected at {pid} -> {cur}")
                break
            if cur not in by_id:
                if cur not in {"root", "head_root", "body_root"}:
                    errors.append(f"part {pid} parentId references unknown node {cur}")
                break
            seen.add(cur)
            cur = by_id[cur].get("parentId")

    # 5 PRD §2.3 non-merge invariants + eyeCloseCurve / mouth closeCurve / rigid hairclip_moon checks.
    for side in ("left", "right"):
        sclera_id = f"eye_{side}_sclera"
        iris_id = f"eye_{side}_iris"
        lid_id = f"eye_{side}_lid"
        if sclera_id not in by_id or iris_id not in by_id:
            errors.append(f"invariant violated: {sclera_id} and {iris_id} must be separate parts")
        elif by_id[iris_id].get("clipMaskBy") != sclera_id:
            errors.append(f"invariant violated: {iris_id}.clipMaskBy must be {sclera_id}")
        if sclera_id in by_id and lid_id in by_id:
            sc_curve = by_id[sclera_id].get("eyeCloseCurve")
            ld_curve = by_id[lid_id].get("eyeCloseCurve")
            if not isinstance(sc_curve, list) or len(sc_curve) < 3 or sc_curve != ld_curve:
                errors.append(f"invariant violated: {sclera_id} and {lid_id} must share identical eyeCloseCurve")

    if "glasses" not in by_id:
        errors.append("invariant violated: glasses must be an independent top layer")
    elif by_id["glasses"].get("defaultVisible", True) is not False:
        errors.append("invariant violated: glasses.defaultVisible must be false")

    if "mouth" in by_id:
        mp = by_id["mouth"]
        m_curve = mp.get("closeCurve")
        if not isinstance(m_curve, list) or len(m_curve) < 3:
            errors.append("mouth missing valid closeCurve (>= 3 points)")
        has_squash = any(isinstance(d, dict) and d.get("type") == "squashToCurve" for d in mp.get("deformers", []))
        if not has_squash:
            errors.append("mouth missing squashToCurve deformer")

    if "hairclip_moon" in by_id:
        hp = by_id["hairclip_moon"]
        if hp.get("parentId") != "hair_bangs":
            errors.append("hairclip_moon.parentId must be hair_bangs")
        if any(isinstance(d, dict) and d.get("type") == "physicsBend" for d in hp.get("deformers", [])):
            errors.append("hairclip_moon must rigidly follow hair_bangs without physicsBend mesh distortion")

    for req_sep in ("neck", "face_base", "torso", "arm_left", "arm_right", "ahoge", "skirt", "badge_star"):
        if req_sep not in by_id:
            errors.append(f"invariant violated: required independent part missing: {req_sep}")

    # PRD §2.4 & §3.3 physicsChains validation (5..7 chains covering all 7 required targets).
    chains = rig.get("physicsChains")
    if not isinstance(chains, list) or not (5 <= len(chains) <= 7):
        errors.append("physicsChains must contain 5 to 7 chains")
    else:
        covered_targets: set[str] = set()
        for ch_item in chains:
            if not isinstance(ch_item, dict):
                errors.append("physicsChain entry must be an object")
                continue
            tid = ch_item.get("targetPartId")
            if isinstance(tid, str):
                covered_targets.add(tid)
                if tid not in by_id:
                    errors.append(f"physicsChain references unknown targetPartId: {tid}")
            for pk in ("stiffness", "damping", "maxAngleDeg"):
                if not isinstance(ch_item.get(pk), (int, float)) or ch_item[pk] <= 0:
                    errors.append(f"physicsChain {ch_item.get('id')} invalid {pk}")
        missing_phys = sorted(REQUIRED_PHYSICS_TARGETS - covered_targets)
        if missing_phys:
            errors.append(f"physicsChains missing required targets: {', '.join(missing_phys)}")

    # PRD §2.4 & §4.3 hitAreas validation.
    hit_areas = rig.get("hitAreas")
    if not isinstance(hit_areas, list):
        errors.append("missing hitAreas list")
    else:
        ha_ids: set[str] = set()
        for ha in hit_areas:
            if not isinstance(ha, dict) or not isinstance(ha.get("id"), str):
                errors.append("invalid hitArea entry")
                continue
            ha_ids.add(ha["id"])
            pids = ha.get("partIds")
            if not isinstance(pids, list) or not pids:
                errors.append(f"hitArea {ha['id']} missing partIds")
            else:
                for ref_pid in pids:
                    if ref_pid not in by_id:
                        errors.append(f"hitArea {ha['id']} references unknown part {ref_pid}")
        missing_ha = sorted(REQUIRED_HIT_AREA_IDS - ha_ids)
        if missing_ha:
            errors.append(f"hitAreas missing required areas: {', '.join(missing_ha)}")

    # PRD §2.4 & §4.2 expressions validation (5 presets, transitionMs in [250, 350], calm_truth zero-delta).
    expressions = rig.get("expressions")
    if not isinstance(expressions, list):
        errors.append("missing expressions list")
    else:
        exp_by_id: dict[str, dict[str, Any]] = {}
        for exp in expressions:
            if not isinstance(exp, dict) or not isinstance(exp.get("id"), str):
                errors.append("invalid expression entry")
                continue
            eid = exp["id"]
            exp_by_id[eid] = exp
            tms = exp.get("transitionMs")
            if not isinstance(tms, (int, float)) or not (EXPRESSION_TRANSITION_MIN_MS <= tms <= EXPRESSION_TRANSITION_MAX_MS):
                errors.append(
                    f"expression {eid} transitionMs={tms} outside [{EXPRESSION_TRANSITION_MIN_MS}, {EXPRESSION_TRANSITION_MAX_MS}]"
                )
            bs = exp.get("blinkIntervalScale")
            if not isinstance(bs, (int, float)) or bs <= 0:
                errors.append(f"expression {eid} invalid blinkIntervalScale")
        missing_exp = sorted(REQUIRED_EXPRESSION_IDS - set(exp_by_id.keys()))
        if missing_exp:
            errors.append(f"expressions missing required presets: {', '.join(missing_exp)}")
        if "calm_truth" in exp_by_id:
            ct = exp_by_id["calm_truth"]
            deltas = ct.get("paramDeltas", {})
            if isinstance(deltas, dict) and any(abs(float(v)) > 1e-6 for v in deltas.values()):
                errors.append("expression calm_truth must have zero paramDeltas")

    passed = len(errors) == 0
    summary = (
        f"{part_count} parts valid; PRD §2.4 schema & 5 non-merge invariants satisfied"
        if passed
        else f"{len(errors)} manifest error(s): {'; '.join(errors[:3])}"
    )
    return (
        CheckResult(
            "manifest_and_part_count",
            passed,
            summary,
            {"partCount": part_count, "errors": errors},
        ),
        parts,
    )


def verify_assets(
    rig_path: Path,
    ref_path: Path,
    asset_root: Path | None = None,
    max_texture_bytes: int = MAX_TEXTURE_BYTES,
    max_padding_px: int = MAX_PADDING_PX,
) -> tuple[bool, list[CheckResult]]:
    results: list[CheckResult] = []
    if not rig_path.is_file():
        results.append(CheckResult("inputs", False, f"rig manifest not found: {rig_path}"))
        return False, results
    if not ref_path.is_file():
        results.append(CheckResult("inputs", False, f"composite reference not found: {ref_path}"))
        return False, results

    rig = json.loads(rig_path.read_text(encoding="utf-8"))
    struct_res, parts = validate_manifest_structure(rig)
    results.append(struct_res)
    if not parts:
        return False, results

    root_dir = asset_root if asset_root is not None else REPO_ROOT
    ref_img = Image.open(ref_path).convert("RGB")
    cw = int(round(rig["meta"]["canvasWidth"]))
    ch = int(round(rig["meta"]["canvasHeight"]))
    if ref_img.size != (cw, ch):
        results.append(
            CheckResult(
                "reference_size",
                False,
                f"reference size {ref_img.size} != logical canvas {(cw, ch)}",
            )
        )
        return False, results

    loaded_parts: list[tuple[dict[str, Any], Image.Image, np.ndarray]] = []
    missing_textures: list[str] = []
    padding_failures: list[dict[str, Any]] = []
    halo_failures: list[dict[str, Any]] = []
    total_texture_bytes = 0

    for p in parts:
        tex_rel = Path(p["texture"])
        tex_path = tex_rel if tex_rel.is_absolute() else (root_dir / tex_rel)
        if not tex_path.is_file():
            missing_textures.append(f"{p['id']}: {tex_path}")
            continue
        im = Image.open(tex_path).convert("RGBA")
        rgba = np.asarray(im, dtype=np.uint8)
        total_texture_bytes += im.width * im.height * 4
        loaded_parts.append((p, im, rgba))

        pad_info = check_part_padding(rgba, max_padding=max_padding_px)
        if not pad_info["ok"]:
            padding_failures.append({"id": p["id"], **pad_info})

        halo_info = check_part_white_halo(rgba)
        if not halo_info["ok"]:
            halo_failures.append({"id": p["id"], **halo_info})

    if missing_textures:
        results.append(
            CheckResult(
                "textures_present",
                False,
                f"{len(missing_textures)} texture(s) missing",
                {"missing": missing_textures},
            )
        )
        return False, results

    results.append(
        CheckResult(
            "padding_and_tight_crop",
            len(padding_failures) == 0,
            (
                f"all {len(loaded_parts)} parts tightly cropped with >= {MIN_PADDING_PX}px padding"
                if not padding_failures
                else f"{len(padding_failures)} part(s) failed padding/crop check"
            ),
            {"failures": padding_failures},
        )
    )

    tex_mb = total_texture_bytes / (1024 * 1024)
    limit_mb = max_texture_bytes / (1024 * 1024)
    results.append(
        CheckResult(
            "texture_memory",
            total_texture_bytes <= max_texture_bytes,
            f"decoded RGBA8 total {tex_mb:.2f} MB (limit {limit_mb:.2f} MB)",
            {"totalBytes": total_texture_bytes, "limitBytes": max_texture_bytes},
        )
    )

    results.append(
        CheckResult(
            "white_halo_dark_bg",
            len(halo_failures) == 0,
            (
                f"all {len(loaded_parts)} parts passed #110e1b 3px-neighbor halo check"
                if not halo_failures
                else f"{len(halo_failures)} part(s) failed white-halo check"
            ),
            {"failures": halo_failures},
        )
    )

    # Composite visible parts by zIndex onto pure white logical canvas with:
    #   1) clipMaskBy eye-sclera alpha clipping applied (matching WebGL2 stencil/alpha mask behavior);
    #   2) default-pose mouth rendered via squashToCurve onto closeCurve (no blind box exemption!);
    #   3) optional native high-res batch resampling when registrationRef is present.
    reg_cfg: dict[str, Any] | None = None
    reg_ref = rig.get("meta", {}).get("registrationRef")
    if isinstance(reg_ref, str):
        reg_file = Path(reg_ref) if Path(reg_ref).is_absolute() else (root_dir / reg_ref)
        if reg_file.is_file():
            reg_cfg = json.loads(reg_file.read_text(encoding="utf-8"))

    comp_rgb = np.full((ch, cw, 3), 255.0, dtype=np.float32)
    comp_alpha = np.zeros((ch, cw), dtype=np.float32)
    exempt_mask = np.zeros((ch, cw), dtype=bool)

    sorted_parts = sorted(loaded_parts, key=lambda item: float(item[0]["zIndex"]))
    needed_clip_masks = {p["clipMaskBy"] for p, _, _ in sorted_parts if p.get("clipMaskBy")}
    hr_clip_masks: dict[str, np.ndarray] = {}
    logical_clip_masks: dict[str, np.ndarray] = {}

    hr_pm: np.ndarray | None = None
    hr_a: np.ndarray | None = None
    hr_scale = float(reg_cfg["headToLogicalTransform"]["scale"]) if reg_cfg else 1.0
    hr_ox = float(reg_cfg["headToLogicalTransform"]["offsetX"]) if reg_cfg else 0.0
    hr_oy = float(reg_cfg["headToLogicalTransform"]["offsetY"]) if reg_cfg else 0.0
    hr_w = int(reg_cfg["sources"]["headMaster"]["width"]) if reg_cfg else 0
    hr_h = int(reg_cfg["sources"]["headMaster"]["height"]) if reg_cfg else 0

    mouth_entry: tuple[dict[str, Any], Image.Image, Image.Image] | None = None

    for p, im, _ in sorted_parts:
        pid = p["id"]
        is_diff = bool(p.get("isDiffPart")) or (pid in DIFF_PART_IDS)
        if not p.get("defaultVisible", True):
            continue
        if is_diff and pid != "mouth":
            b = p["bounds"]
            x0 = max(0, int(math.floor(b["x"])))
            y0 = max(0, int(math.floor(b["y"])))
            x1 = min(cw, int(math.ceil(b["x"] + b["width"])))
            y1 = min(ch, int(math.ceil(b["y"] + b["height"])))
            exempt_mask[y0:y1, x0:x1] = True
            continue

        render_im = im
        if pid == "mouth":
            render_im = squash_mouth_to_close_curve(im, p)
            mouth_entry = (p, im, render_im)

        tex_scale = float(p.get("textureScale", 1.0))
        mask_id = p.get("clipMaskBy")

        if reg_cfg is not None and tex_scale > 1.01 and hr_w > 0 and hr_h > 0:
            if hr_pm is None:
                hr_pm = np.zeros((hr_h, hr_w, 3), dtype=np.float32)
                hr_a = np.zeros((hr_h, hr_w), dtype=np.float32)
            px0 = int(round((float(p["bounds"]["x"]) - hr_ox) / hr_scale))
            py0 = int(round((float(p["bounds"]["y"]) - hr_oy) / hr_scale))
            arr = np.asarray(render_im, dtype=np.float32)
            a = arr[..., 3] / 255.0
            sx0, sy0 = max(0, -px0), max(0, -py0)
            dx0, dy0 = max(0, px0), max(0, py0)
            copy_w = min(render_im.width - sx0, hr_w - dx0)
            copy_h = min(render_im.height - sy0, hr_h - dy0)
            if copy_w > 0 and copy_h > 0:
                s_rgb = arr[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w, :3]
                s_a = a[sy0 : sy0 + copy_h, sx0 : sx0 + copy_w].copy()
                if pid in needed_clip_masks:
                    m_hr = np.zeros((hr_h, hr_w), dtype=np.float32)
                    m_hr[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_a
                    hr_clip_masks[pid] = m_hr
                if mask_id and mask_id in hr_clip_masks:
                    s_a = s_a * hr_clip_masks[mask_id][dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
                d_pm = hr_pm[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
                d_a = hr_a[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w]
                hr_pm[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_rgb * s_a[..., None] + d_pm * (1.0 - s_a[..., None])
                hr_a[dy0 : dy0 + copy_h, dx0 : dx0 + copy_w] = s_a + d_a * (1.0 - s_a)
        else:
            if hr_pm is not None and hr_a is not None:
                _flush_highres_batch(comp_rgb, comp_alpha, hr_pm, hr_a, hr_scale, hr_ox, hr_oy)
                hr_pm = None
                hr_a = None
            if pid in needed_clip_masks:
                logical_clip_masks[pid] = rasterize_part_alpha_logical(cw, ch, render_im, p["bounds"])
            clip_m = logical_clip_masks.get(mask_id) if mask_id else None
            composite_part_over(comp_rgb, comp_alpha, render_im, p["bounds"], clip_mask_logical=clip_m)

    if hr_pm is not None and hr_a is not None:
        _flush_highres_batch(comp_rgb, comp_alpha, hr_pm, hr_a, hr_scale, hr_ox, hr_oy)

    ref_rgb = np.asarray(ref_img, dtype=np.float32)
    if mouth_entry is not None:
        results.append(check_mouth_close_alignment(mouth_entry[0], mouth_entry[1], mouth_entry[2], ref_rgb))
    comp_rgb_u8 = np.clip(np.round(comp_rgb), 0, 255)
    # RGB check evaluates all non-background foreground pixels (< 248).
    ref_fg = np.any(ref_rgb < 248.0, axis=-1)
    comp_fg = np.any(comp_rgb_u8 < 248.0, axis=-1)
    eval_fg = (ref_fg | comp_fg) & ~exempt_mask

    if not eval_fg.any():
        results.append(CheckResult("rgb_match", False, "no foreground pixels to evaluate"))
        results.append(CheckResult("hausdorff", False, "empty silhouette"))
        return False, results

    max_ch_diff = np.abs(comp_rgb_u8 - ref_rgb).max(axis=-1)
    within_8_ratio = float(np.mean(max_ch_diff[eval_fg] <= RGB_MAX_CH_DIFF_LIMIT))
    p99_diff = float(np.percentile(max_ch_diff[eval_fg], 99))
    results.append(
        CheckResult(
            "rgb_match",
            within_8_ratio >= RGB_MATCH_RATIO_MIN,
            f"RGB max-ch diff <= {RGB_MAX_CH_DIFF_LIMIT} ratio = {within_8_ratio * 100:.3f}% (min {RGB_MATCH_RATIO_MIN * 100:.1f}%, p99={p99_diff:.1f})",
            {"within8Ratio": round(within_8_ratio, 6), "p99MaxChDiff": round(p99_diff, 2)},
        )
    )

    # Exterior silhouette Hausdorff uses symmetric < 240 threshold + fill_holes inside silhouette_boundary_points
    # so 1% white-matte dust (e.g. [250, 247, 247]) and interior white sclera/shirt highlights do not form false holes.
    ref_sil = np.any(ref_rgb < 240.0, axis=-1)
    comp_sil = np.any(comp_rgb_u8 < 240.0, axis=-1)
    h_dist = symmetric_hausdorff(comp_sil, ref_sil)
    results.append(
        CheckResult(
            "hausdorff",
            h_dist <= HAUSDORFF_MAX_LOGICAL_PX,
            f"symmetric silhouette Hausdorff = {h_dist:.3f} logical px (limit <= {HAUSDORFF_MAX_LOGICAL_PX})",
            {"hausdorffLogicalPx": round(h_dist, 4)},
        )
    )

    results.append(check_dynamic_boundary(sorted_parts, cw, ch, reg_cfg))
    results.append(check_white_bg_leak(ref_rgb, comp_rgb, comp_alpha))

    all_ok = all(r.passed for r in results)
    return all_ok, results


def _make_synthetic_part(
    w: int,
    h: int,
    color: tuple[int, int, int],
    pad: int = 6,
    add_white_halo: bool = False,
) -> Image.Image:
    """Create a synthetic rounded-rect RGBA part with clean anti-aliased edges (or injected halo)."""
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    rx = max(4.0, w / 2.0 - pad)
    ry = max(4.0, h / 2.0 - pad)
    dist = np.hypot((xs - cx) / rx, (ys - cy) / ry)
    # Soft 2px AA rim around dist=1.0
    edge_width = 2.0 / min(rx, ry)
    alpha = np.clip((1.0 - dist) / edge_width + 0.5, 0.0, 1.0)
    alpha[xs < pad] = 0.0
    alpha[xs >= w - pad] = 0.0
    alpha[ys < pad] = 0.0
    alpha[ys >= h - pad] = 0.0

    rgb = np.zeros((h, w, 3), dtype=np.float32)
    rgb[..., 0] = color[0]
    rgb[..., 1] = color[1]
    rgb[..., 2] = color[2]

    if add_white_halo:
        rim = (alpha > 0.05) & (alpha < 0.92)
        # Simulate un-decontaminated white background matte baked into straight RGB.
        rgb[rim] = rgb[rim] * alpha[rim, None] + 255.0 * (1.0 - alpha[rim, None])

    arr[..., :3] = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
    arr[..., 3] = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGBA")


def run_self_test() -> int:
    """Prove verify-parts passes a clean PRD §2.4 fixture and catches every seeded failure mode."""
    print("Running verify-parts.py synthetic PASS + 21 seeded FAIL control tests...")
    # Translucent-hair zIndex order (PRD §2.3 errata):
    # 11-14 eye sclera/iris, 15 mouth, 16-17 hair_side (extended under hair_bangs for seam backing!),
    # 18 hair_bangs (spanning brows & upper eye edge), 19-20 eye_lid, 21-22 brow, 23-25 hairclip/ahoge/glasses.
    required_ids = [
        ("hair_back", "head_root", (21, 14, 41), (90, 40, 120, 110)),
        ("legs_shoes", "root", (30, 24, 45), (105, 250, 90, 120)),
        ("skirt", "torso", (26, 21, 38), (95, 210, 110, 60)),
        ("arm_left", "torso", (59, 47, 92), (185, 152, 48, 95)),
        ("arm_right", "torso", (59, 47, 92), (67, 152, 48, 95)),
        ("neck", "torso", (247, 230, 220), (132, 127, 36, 32)),
        ("torso", "root", (236, 232, 244), (100, 142, 100, 95)),  # White shirt #ece8f4 (must NOT false-positive halo!)
        ("badge_star", "torso", (246, 234, 208), (136, 177, 28, 34)),
        ("neck_headphones", "torso", (59, 47, 92), (112, 136, 76, 34)),
        ("face_base", "head_root", (247, 230, 220), (112, 62, 76, 82)),
        ("eye_left_sclera", "face_base", (250, 250, 252), (154, 84, 24, 22)),
        ("eye_left_iris", "face_base", (224, 166, 232), (156, 77, 20, 28)),
        ("eye_right_sclera", "face_base", (250, 250, 252), (122, 84, 24, 22)),
        ("eye_right_iris", "face_base", (224, 166, 232), (124, 77, 20, 28)),
        ("mouth", "face_base", (110, 48, 62), (132, 110, 36, 20)),
        ("hair_side_left", "head_root", (246, 234, 208), (130, 32, 82, 74)),  # Full seam backing under bangs right half, above mouth
        ("hair_side_right", "head_root", (246, 234, 208), (88, 32, 82, 74)),  # Full seam backing under bangs left half, above mouth
        ("hair_bangs", "head_root", (82, 58, 122), (108, 48, 84, 48)),         # Covers brow row + upper eye seam
        ("eye_left_lid", "face_base", (21, 14, 41), (153, 83, 26, 24)),
        ("eye_right_lid", "face_base", (21, 14, 41), (121, 83, 26, 24)),
        ("brow_left", "face_base", (21, 14, 41), (152, 68, 28, 18)),
        ("brow_right", "face_base", (21, 14, 41), (120, 68, 28, 18)),
        ("hairclip_moon", "hair_bangs", (246, 220, 150), (168, 54, 22, 24)),
        ("ahoge", "head_root", (74, 53, 112), (136, 18, 30, 38)),
        ("glasses", "face_base", (59, 47, 92), (118, 80, 64, 28)),
    ]
    cw, ch = 300, 400
    eye_l_curve = [[156.0, 95.0], [166.0, 96.0], [176.0, 95.0]]
    eye_r_curve = [[124.0, 95.0], [134.0, 96.0], [144.0, 95.0]]
    mouth_curve_base = [[138.0, 119.5], [144.0, 120.5], [150.0, 121.0], [156.0, 120.5], [162.0, 119.5]]

    def build_fixture(tmp: Path, overrides: dict[str, Any] | None = None) -> tuple[Path, Path]:
        overrides = overrides or {}
        parts_dir = tmp / "assets/parts"
        rig_dir = tmp / "assets/rig"
        parts_dir.mkdir(parents=True, exist_ok=True)
        rig_dir.mkdir(parents=True, exist_ok=True)

        rig_parts: list[dict[str, Any]] = []
        comp_rgb = np.full((ch, cw, 3), 255.0, dtype=np.float32)
        comp_a = np.zeros((ch, cw), dtype=np.float32)
        ref_clip_masks: dict[str, np.ndarray] = {}

        for idx, (pid, parent_id, color, (bx, by, bw, bh)) in enumerate(required_ids):
            if pid in overrides.get("drop_ids", set()):
                continue
            if overrides.get("cut_side_backing"):
                # Trim hair_side_left/right so they stop outside hair_bangs (zero seam backing under bangs!).
                if pid == "hair_side_left":
                    bx, bw = 186, 26
                elif pid == "hair_side_right":
                    bx, bw = 88, 26
            pad = overrides.get("pad_override", {}).get(pid, 6)
            extra_canvas = overrides.get("canvas_pad_override", {}).get(pid, 0)
            halo = pid in overrides.get("halo_ids", set())
            tex_color = overrides.get("color_override", {}).get(pid, color)
            im = _make_synthetic_part(bw + 2 * extra_canvas, bh + 2 * extra_canvas, tex_color, pad=pad + extra_canvas, add_white_halo=halo)
            if pid == "hair_bangs" and (
                overrides.get("inject_ghost_lash")
                or overrides.get("inject_thin_lash_spike")
                or overrides.get("inject_ghost_brow")
                or overrides.get("inject_temple_vert_cliff")
            ):
                arr_b = np.asarray(im, dtype=np.uint8).copy()
                if overrides.get("inject_ghost_lash"):
                    # Paint a thick dark-ink bar inside eye_left_lid's opaque footprint on hair_bangs.
                    arr_b[36:42, 48:66, :3] = (24, 20, 22)
                    arr_b[36:42, 48:66, 3] = 255
                if overrides.get("inject_thin_lash_spike"):
                    # Paint 2px-thin dark lash spikes under BOTH lids (1px erode yields 0px, caught solely by thin_ink_spikes!).
                    arr_b[37:39, 46:64, :3] = (22, 18, 20)
                    arr_b[37:39, 46:64, 3] = 255
                    arr_b[37:39, 18:36, :3] = (22, 18, 20)
                    arr_b[37:39, 18:36, 3] = 255
                if overrides.get("inject_ghost_brow"):
                    # Paint a dark brow ridge directly underneath brow_left on hair_bangs.
                    arr_b[27:31, 47:71, :3] = (28, 20, 34)
                    arr_b[27:31, 47:71, 3] = 255
                if overrides.get("inject_temple_vert_cliff"):
                    # Carve a pure 16px-tall vertical cliff on hair_bangs right edge (keeping >=6px padding!).
                    arr_b[16:32, 58:76, :3] = (82, 58, 122)
                    arr_b[16:32, 58:76, 3] = 255
                    arr_b[16:32, 76:, 3] = 0
                im = Image.fromarray(arr_b, mode="RGBA")
            if pid == "hair_side_left" and overrides.get("inject_side_notch"):
                # Carve a 16px-deep horizontal wrench-notch cliff along hair_side_left's inner edge under hair_bangs!
                arr_s = np.asarray(im, dtype=np.uint8).copy()
                arr_s[24:34, :38, 3] = 0
                im = Image.fromarray(arr_s, mode="RGBA")
            if pid == "hair_side_left" and overrides.get("inject_white_bg_leak"):
                # Paint opaque #FFFFFF ONLY into transparent pure-white background pocket outside hair_side_left's oval
                # (keeps pad >= 6px and identical white-bg composite so rgb_match/hausdorff/dark-halo ALL PASS, caught solely by white_bg_leak!).
                arr_s = np.asarray(im, dtype=np.uint8).copy()
                bg_patch = arr_s[6:20, 62:76, 3] == 0
                arr_s[6:20, 62:76, :3][bg_patch] = (255, 255, 255)
                arr_s[6:20, 62:76, 3][bg_patch] = 255
                im = Image.fromarray(arr_s, mode="RGBA")
            tex_rel = f"assets/parts/{pid}.png"
            im.save(tmp / tex_rel, format="PNG")

            is_diff = pid in DIFF_PART_IDS
            default_vis = False if pid == "glasses" else True
            dx, dy = overrides.get("shift_override", {}).get(pid, (0.0, 0.0))
            deformers: list[dict[str, Any]] = [{"type": "yawPitchParallax", "depth": 0.1, "cylinderSquash": 0.1}]
            if pid == "mouth":
                deformers.append({"type": "squashToCurve", "param": "ParamMouthOpenY", "invert": True, "curveRef": "closeCurve", "minThickness": 0.14})
            if pid in overrides.get("bad_deformer_ids", set()):
                deformers.append({"type": "unsupportedWarp"})
            if pid == "hairclip_moon" and overrides.get("hairclip_physics_bend"):
                deformers.append({"type": "physicsBend", "chainId": "hair_bangs", "uvAxis": "v", "maxShiftPx": 6.0})

            entry: dict[str, Any] = {
                "id": pid,
                "texture": tex_rel,
                "zIndex": idx + 1,
                "parentId": parent_id,
                "bounds": {
                    "x": bx - extra_canvas + dx,
                    "y": by - extra_canvas + dy,
                    "width": bw + 2 * extra_canvas,
                    "height": bh + 2 * extra_canvas,
                },
                "textureScale": 1.0,
                "pivot": {"x": bx + bw / 2.0, "y": by + bh / 2.0},
                "meshGrid": {"cols": 4, "rows": 4},
                "depth": 0.1,
                "defaultVisible": default_vis,
                "isDiffPart": is_diff,
                "deformers": deformers,
            }
            if pid == "eye_left_sclera" or pid == "eye_left_lid":
                entry["eyeCloseCurve"] = eye_l_curve
            if pid == "eye_right_sclera" or pid == "eye_right_lid":
                entry["eyeCloseCurve"] = eye_r_curve
            if pid == "eye_left_iris":
                entry["clipMaskBy"] = "eye_left_sclera"
            if pid == "eye_right_iris":
                entry["clipMaskBy"] = "eye_right_sclera"
            if pid == "mouth":
                m_shift = float(overrides.get("mouth_curve_shift_y", 0.0))
                entry["closeCurve"] = [[pt[0], pt[1] + m_shift] for pt in mouth_curve_base]
            rig_parts.append(entry)

            # Reference uses clean baseline unshifted parts + clipMaskBy + baseline squashed mouth!
            if default_vis and (not is_diff or pid == "mouth"):
                # Keep reference aligned to baseline un-trimmed geometry so dynamic-only failures keep rgb_match PASS!
                ref_bx, ref_bw = bx, bw
                if overrides.get("cut_side_backing"):
                    if pid == "hair_side_left":
                        ref_bx, ref_bw = 186, 26
                    elif pid == "hair_side_right":
                        ref_bx, ref_bw = 88, 26
                ref_part = _make_synthetic_part(ref_bw, bh, color, pad=6, add_white_halo=False)
                if pid == "hair_bangs" and overrides.get("inject_temple_vert_cliff"):
                    arr_rb = np.asarray(ref_part, dtype=np.uint8).copy()
                    arr_rb[16:32, 58:76, :3] = (82, 58, 122)
                    arr_rb[16:32, 58:76, 3] = 255
                    arr_rb[16:32, 76:, 3] = 0
                    ref_part = Image.fromarray(arr_rb, mode="RGBA")
                ref_bounds = {"x": ref_bx, "y": by, "width": ref_bw, "height": bh}
                if pid in ("eye_left_sclera", "eye_right_sclera"):
                    ref_clip_masks[pid] = rasterize_part_alpha_logical(cw, ch, ref_part, ref_bounds)
                if pid == "mouth":
                    ref_mouth_entry = {**entry, "bounds": ref_bounds, "closeCurve": mouth_curve_base}
                    ref_part = squash_mouth_to_close_curve(ref_part, ref_mouth_entry)
                clip_m = ref_clip_masks.get(entry.get("clipMaskBy", ""))
                composite_part_over(comp_rgb, comp_a, ref_part, ref_bounds, clip_mask_logical=clip_m)

        chains = [
            {"id": tid, "targetPartId": tid, "inputWeights": {"ParamAngleX": 0.5}, "stiffness": 30.0, "damping": 5.0, "gravity": 0.5, "maxAngleDeg": 20.0}
            for tid in sorted(REQUIRED_PHYSICS_TARGETS)
            if tid not in overrides.get("drop_chain_targets", set())
        ]
        hit_areas = [
            {"id": "ahoge", "priority": 3, "partIds": ["ahoge"]},
            {"id": "face", "priority": 2, "partIds": ["face_base"]},
            {"id": "badge_torso", "priority": 1, "partIds": ["badge_star", "torso"]},
        ]
        startled_ms = int(overrides.get("startled_transition_ms", 250))
        expressions = [
            {"id": "calm_truth", "label": "平静求真", "transitionMs": 280, "blinkIntervalScale": 1.0, "paramDeltas": {}, "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0}},
            {"id": "curious", "label": "好奇", "transitionMs": 280, "blinkIntervalScale": 0.95, "paramDeltas": {"ParamAngleZ": 8.0}},
            {"id": "focused", "label": "认真专注", "transitionMs": 300, "blinkIntervalScale": 1.2, "paramDeltas": {"ParamAngleY": -2.0}},
            {"id": "startled", "label": "微愣", "transitionMs": startled_ms, "blinkIntervalScale": 1.1, "paramDeltas": {"ParamAngleY": 3.0}},
            {"id": "sleepy", "label": "困倦疲惫", "transitionMs": 340, "blinkIntervalScale": 1.8, "paramDeltas": {"ParamAngleY": -6.0}},
        ]

        rig = {
            "meta": {
                "id": "test-shin",
                "version": 1,
                "canvasWidth": cw,
                "canvasHeight": ch,
                "maxYawDeg": 18,
                "maxPitchDeg": 12,
                "bodyMaxYawDeg": 8,
                "bodyMaxPitchDeg": 6,
            },
            "cameras": {
                "bust": {"centerX": 150.0, "centerY": 120.0, "visibleHeight": 200.0},
                "full": {"centerX": 150.0, "centerY": 200.0, "visibleHeight": 400.0},
            },
            "parts": rig_parts,
            "physicsChains": chains,
            "hitAreas": hit_areas,
            "expressions": expressions,
        }
        rig_path = rig_dir / "shin.rig.json"
        rig_path.write_text(json.dumps(rig, indent=2), encoding="utf-8")
        ref_path = tmp / "ref.png"
        Image.fromarray(np.clip(np.round(comp_rgb), 0, 255).astype(np.uint8), mode="RGB").save(ref_path)
        return rig_path, ref_path

    cases: list[tuple[str, dict[str, Any], bool, str | None]] = [
        ("PASS_baseline_with_white_shirt_cream_tips_clipMask_mouth_and_dynamic_boundary", {}, True, None),
        ("FAIL_part_count_below_20", {"drop_ids": {"brow_left", "brow_right", "eye_left_lid", "eye_right_lid", "hair_bangs", "hairclip_moon"}}, False, "manifest_and_part_count"),
        ("FAIL_missing_neck_invariant", {"drop_ids": {"neck"}}, False, "manifest_and_part_count"),
        ("FAIL_padding_too_small_2px", {"pad_override": {"hair_bangs": 2}}, False, "padding_and_tight_crop"),
        ("FAIL_not_tightly_cropped_50px", {"canvas_pad_override": {"hair_bangs": 50}}, False, "padding_and_tight_crop"),
        ("FAIL_rgb_color_drift", {"color_override": {"torso": (190, 190, 210)}}, False, "rgb_match"),
        ("FAIL_hausdorff_shift_6px", {"shift_override": {"arm_left": (6.0, 0.0)}}, False, "hausdorff"),
        ("FAIL_white_halo_on_dark_hair", {"halo_ids": {"hair_back"}}, False, "white_halo_dark_bg"),
        ("FAIL_texture_memory_budget", {"max_texture_bytes": 1024}, False, "texture_memory"),
        ("FAIL_mouth_close_curve_shifted", {"mouth_curve_shift_y": 5.0}, False, "mouth_close_curve"),
        ("FAIL_hairclip_physics_bend", {"hairclip_physics_bend": True}, False, "manifest_and_part_count"),
        ("FAIL_expression_transition_out_of_range", {"startled_transition_ms": 240}, False, "manifest_and_part_count"),
        ("FAIL_invalid_deformer_primitive", {"bad_deformer_ids": {"torso"}}, False, "manifest_and_part_count"),
        ("FAIL_missing_physics_chain_target", {"drop_chain_targets": {"skirt"}}, False, "manifest_and_part_count"),
        ("FAIL_dynamic_ghost_lash", {"inject_ghost_lash": True}, False, "dynamic_boundary"),
        ("FAIL_dynamic_thin_lash_spike", {"inject_thin_lash_spike": True}, False, "dynamic_boundary"),
        ("FAIL_dynamic_ghost_brow", {"inject_ghost_brow": True}, False, "dynamic_boundary"),
        ("FAIL_dynamic_seam_backing", {"cut_side_backing": True}, False, "dynamic_boundary"),
        ("FAIL_dynamic_temple_vertical_cliff", {"inject_temple_vert_cliff": True}, False, "dynamic_boundary"),
        ("FAIL_dynamic_side_horizontal_notch", {"inject_side_notch": True}, False, "dynamic_boundary"),
        ("FAIL_white_bg_leak", {"inject_white_bg_leak": True}, False, "white_bg_leak"),
    ]

    all_cases_passed = True
    for label, cfg, expect_pass, expect_fail_check in cases:
        with tempfile.TemporaryDirectory(prefix="verify-parts-test-") as td:
            tmp = Path(td)
            rig_p, ref_p = build_fixture(tmp, cfg)
            ok, checks = verify_assets(
                rig_p,
                ref_p,
                asset_root=tmp,
                max_texture_bytes=cfg.get("max_texture_bytes", MAX_TEXTURE_BYTES),
            )
            failed_names = [c.name for c in checks if not c.passed]
            matched = (ok == expect_pass) and (
                expect_fail_check is None or expect_fail_check in failed_names
            )
            status = "OK" if matched else "MISMATCH"
            if not matched:
                all_cases_passed = False
            detail = next((c.summary for c in checks if c.name == expect_fail_check), checks[-1].summary)
            print(f"  [{status}] {label}: passed={ok}, failed_checks={failed_names} -> {detail}")

    # Missing required input control (must refuse, never pass).
    with tempfile.TemporaryDirectory(prefix="verify-parts-missing-") as td:
        ok, checks = verify_assets(Path(td) / "missing.json", Path(td) / "missing.png", asset_root=Path(td))
        matched = (not ok) and (checks[0].name == "inputs")
        if not matched:
            all_cases_passed = False
        print(f"  [{'OK' if matched else 'MISMATCH'}] FAIL_missing_inputs: passed={ok} -> {checks[0].summary}")

    return 0 if all_cases_passed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify KuonShinLive2D parts against PRD AC-01.")
    parser.add_argument("--rig", type=Path, default=DEFAULT_RIG_PATH)
    parser.add_argument("--ref", type=Path, default=DEFAULT_REF_PATH)
    parser.add_argument("--asset-root", type=Path, default=REPO_ROOT)
    parser.add_argument("--max-texture-mb", type=float, default=128.0)
    parser.add_argument("--max-padding", type=int, default=MAX_PADDING_PX)
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON report")
    parser.add_argument("--self-test", action="store_true", help="Run synthetic PASS/FAIL self-test suite")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    ok, results = verify_assets(
        args.rig,
        args.ref,
        asset_root=args.asset_root,
        max_texture_bytes=int(args.max_texture_mb * 1024 * 1024),
        max_padding_px=args.max_padding,
    )

    if args.json:
        payload = {
            "passed": ok,
            "checks": [
                {"name": r.name, "passed": r.passed, "summary": r.summary, "details": r.details}
                for r in results
            ],
        }
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        for r in results:
            tag = "PASS" if r.passed else "FAIL"
            print(f"[{tag}] {r.name}: {r.summary}")
        print(f"OVERALL: {'PASS' if ok else 'FAIL'}")

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

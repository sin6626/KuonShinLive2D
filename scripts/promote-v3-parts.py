#!/usr/bin/env python3
"""Promote 42 approved native 2K transparent parts into assets/parts-v2/ and generate v2 shin.rig.json."""

from __future__ import annotations

import json
import math
import os
import shutil
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = REPO_ROOT / "assets" / "v3-native"
SRC_INDEX = SRC_DIR / "parts-index.json"
DST_PARTS_DIR = REPO_ROOT / "assets" / "parts-v2"
DST_RIG_PATH = REPO_ROOT / "assets" / "rig" / "shin.rig.json"

# Only the 5 oversized >900px head/hair sheets are downscaled so total mipmapped GPU texture memory stays <= 24 MB
# while preserving >= 2.1x-2.6x logical supersampling and keeping all 37 eye/brow/lash/mouth/glasses/body parts at 1:1 native resolution.
RESIZE_SCALES: dict[str, float] = {
    "hair_back": 0.46,
    "hair_bangs": 0.56,
    "face_base": 0.56,
    "hair_side_L": 0.50,
    "hair_side_R": 0.50,
}

# Ordered back-to-front zIndex 0..41
PART_ORDER: list[str] = [
    "hair_back",              # 0
    "legs_shoes",             # 1
    "skirt_pleated",          # 2
    "arm_L",                  # 3
    "arm_R",                  # 4
    "headphones_band_back",   # 5
    "torso",                  # 6
    "neck",                   # 7  (writes stencil ref=5 for jaw shadow)
    "ear_L",                  # 8
    "ear_R",                  # 9
    "face_base",              # 10 (writes stencil ref=4 for bang forehead shadow)
    "badge_star",             # 11
    "headphones_cups_front",  # 12
    "eye_L_sclera",           # 13 (writes stencil ref=1)
    "eye_R_sclera",           # 14 (writes stencil ref=2)
    "eye_L_iris",             # 15 (clipped by eye_L_sclera)
    "eye_R_iris",             # 16 (clipped by eye_R_sclera)
    "eye_L_highlights",       # 17 (clipped by eye_L_sclera)
    "eye_R_highlights",       # 18 (clipped by eye_R_sclera)
    "eye_L_lashes_lower",     # 19
    "eye_R_lashes_lower",     # 20
    "eye_L_lashes_upper",     # 21
    "eye_R_lashes_upper",     # 22
    "eye_L_crease",           # 23
    "eye_R_crease",           # 24
    "eye_L_closed",           # 25
    "eye_R_closed",           # 26
    "nose",                   # 27
    "mouth_closed",           # 28
    "mouth_cavity",           # 29 (writes stencil ref=3)
    "mouth_tongue",           # 30 (clipped by mouth_cavity)
    "mouth_teeth",            # 31 (clipped by mouth_cavity)
    "mouth_lip_open",         # 32
    "mouth_pout",             # 33
    "brow_L",                 # 34
    "brow_R",                 # 35
    "hair_side_L",            # 36
    "hair_side_R",            # 37
    "hair_bangs",             # 38 (casts forehead shadow onto ref=4; brow & lashes do over-bangs pass after)
    "hairclip_moon",          # 39
    "ahoge",                  # 40
    "glasses",                # 41
]

MESH_GRIDS: dict[str, tuple[int, int]] = {
    "torso": (16, 24),
    "neck": (12, 16),
    "face_base": (14, 14),
    "hair_back": (16, 14),
    "hair_bangs": (14, 12),
    "hair_side_L": (10, 14),
    "hair_side_R": (10, 14),
    "skirt_pleated": (16, 14),
    "arm_L": (10, 14),
    "arm_R": (10, 14),
    "badge_star": (6, 12),
    "legs_shoes": (8, 12),
    "eye_L_sclera": (8, 4),
    "eye_R_sclera": (8, 4),
    "eye_L_iris": (6, 6),
    "eye_R_iris": (6, 6),
    "eye_L_highlights": (4, 4),
    "eye_R_highlights": (4, 4),
    "eye_L_lashes_upper": (8, 4),
    "eye_R_lashes_upper": (8, 4),
    "eye_L_crease": (6, 2),
    "eye_R_crease": (6, 2),
    "eye_L_lashes_lower": (6, 2),
    "eye_R_lashes_lower": (6, 2),
    "eye_L_closed": (8, 4),
    "eye_R_closed": (8, 4),
    "brow_L": (8, 2),
    "brow_R": (8, 2),
    "mouth_cavity": (8, 6),
    "mouth_tongue": (6, 4),
    "mouth_teeth": (6, 2),
    "mouth_lip_open": (8, 6),
    "mouth_pout": (6, 6),
    "mouth_closed": (8, 4),
    "ear_L": (4, 4),
    "ear_R": (4, 4),
    "nose": (2, 2),
    "hairclip_moon": (4, 4),
    "ahoge": (6, 6),
    "glasses": (8, 4),
    "headphones_band_back": (8, 4),
    "headphones_cups_front": (8, 4),
}


def compute_mipmapped_bytes(w: int, h: int) -> int:
    total = 0
    cw, ch = max(1, w), max(1, h)
    while True:
        total += cw * ch * 4
        if cw == 1 and ch == 1:
            break
        cw = max(1, cw >> 1)
        ch = max(1, ch >> 1)
    return total


def dilate_rgb_edges(rgba: np.ndarray, iterations: int = 3) -> np.ndarray:
    """Bleed opaque RGB outward into fully transparent neighbors to prevent dark/white filtering fringes."""
    out = rgba.copy()
    rgb = out[:, :, :3].astype(np.float32)
    alpha = out[:, :, 3]
    valid = alpha > 4

    for _ in range(iterations):
        if valid.all():
            break
        acc_rgb = np.zeros_like(rgb)
        acc_cnt = np.zeros(alpha.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dx == 0 and dy == 0:
                    continue
                src_y0 = max(0, -dy)
                src_y1 = alpha.shape[0] - max(0, dy)
                src_x0 = max(0, -dx)
                src_x1 = alpha.shape[1] - max(0, dx)
                dst_y0 = max(0, dy)
                dst_y1 = alpha.shape[0] - max(0, -dy)
                dst_x0 = max(0, dx)
                dst_x1 = alpha.shape[1] - max(0, -dx)
                v_slice = valid[src_y0:src_y1, src_x0:src_x1]
                acc_rgb[dst_y0:dst_y1, dst_x0:dst_x1] += rgb[src_y0:src_y1, src_x0:src_x1] * v_slice[:, :, None]
                acc_cnt[dst_y0:dst_y1, dst_x0:dst_x1] += v_slice.astype(np.float32)
        fill_mask = (~valid) & (acc_cnt > 0)
        if not fill_mask.any():
            break
        rgb[fill_mask] = acc_rgb[fill_mask] / acc_cnt[fill_mask, None]
        valid[fill_mask] = True

    out[:, :, :3] = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
    return out


def _smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _sample_rgba_on_logical_grid(
    img: Image.Image,
    src_box: list[float],
    xx: np.ndarray,
    yy: np.ndarray,
) -> np.ndarray:
    """Bilinearly sample an RGBA image onto a target (xx, yy) logical-coordinate grid."""
    src = np.asarray(img.convert("RGBA"), dtype=np.float32)
    sh, sw = src.shape[:2]
    sx0, sy0, sx1, sy1 = [float(v) for v in src_box]
    u = (xx - sx0) / max(sx1 - sx0, 1e-6) * float(sw) - 0.5
    v = (yy - sy0) / max(sy1 - sy0, 1e-6) * float(sh) - 0.5
    in_bounds = (u >= 0.0) & (u <= float(sw - 1)) & (v >= 0.0) & (v <= float(sh - 1))
    u_c = np.clip(u, 0.0, float(sw - 1))
    v_c = np.clip(v, 0.0, float(sh - 1))
    x0 = np.floor(u_c).astype(np.int32)
    y0 = np.floor(v_c).astype(np.int32)
    x1 = np.minimum(x0 + 1, sw - 1)
    y1 = np.minimum(y0 + 1, sh - 1)
    fx = (u_c - x0)[:, :, None]
    fy = (v_c - y0)[:, :, None]

    # Premultiplied bilinear interpolation so transparent fringes stay clean
    p_src = src.copy()
    p_src[:, :, :3] *= p_src[:, :, 3:4] / 255.0
    c00 = p_src[y0, x0]
    c10 = p_src[y0, x1]
    c01 = p_src[y1, x0]
    c11 = p_src[y1, x1]
    interp = (
        c00 * (1.0 - fx) * (1.0 - fy)
        + c10 * fx * (1.0 - fy)
        + c01 * (1.0 - fx) * fy
        + c11 * fx * fy
    )
    out = np.zeros_like(interp)
    a = interp[:, :, 3:4]
    valid = in_bounds[:, :, None] & (a > 0.5)
    out[:, :, :3] = np.where(valid, np.clip(interp[:, :, :3] * (255.0 / np.maximum(a, 1.0)), 0.0, 255.0), 0.0)
    out[:, :, 3:4] = np.where(in_bounds[:, :, None], np.clip(a, 0.0, 255.0), 0.0)
    return out


def refine_hair_back_inner_volume(
    img: Image.Image,
    logical_box: list[float],
    bangs_nat_img: Image.Image,
    bangs_nat_box: list[float],
) -> tuple[Image.Image, list[float]]:
    """Slim hair_back into a pure inner-layer shadow volume with zero side-hair duplication.

    1) Removes the grey severed ahoge stump at top center (y~118..131) and insets the crown
       silhouette ~12.5 logical px inside hair_bangs so extreme yaw/pitch never reveals a double scalp.
    2) Strips the outer 98.2%-duplicated side wings, floating outer strands, and outer cream curled tips
       that belong exclusively to hair_side_L / hair_side_R, while retaining 20-26 logical px of solid
       dark-purple backing behind the inner cheek-facing edges of hair_side_L/R plus all inner nape strands.
    3) Smoothly fills the jagged center-bottom V-cutout behind neck/torso and slightly darkens the back
       volume for crisp depth separation, then tight-crops to save VRAM.
    """
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32).copy()
    h, w = arr.shape[:2]
    lx0, ly0, lx1, ly1 = [float(v) for v in logical_box]

    xs = lx0 + (np.arange(w, dtype=np.float32) + 0.5) / float(w) * (lx1 - lx0)
    ys = ly0 + (np.arange(h, dtype=np.float32) + 0.5) / float(h) * (ly1 - ly0)
    xx, yy = np.meshgrid(xs, ys)

    # 1) Measure smoothed top crown arc of native hair_bangs and inset hair_back crown ~12.5px inside it
    bn = np.asarray(bangs_nat_img.convert("RGBA"), dtype=np.float32)
    bh, bw = bn.shape[:2]
    bx0, by0, bx1, by1 = [float(v) for v in bangs_nat_box]
    bangs_xs = bx0 + (np.arange(bw, dtype=np.float32) + 0.5) / float(bw) * (bx1 - bx0)
    bangs_top_y = np.full(bw, 220.0, dtype=np.float32)
    for col in range(bw):
        ys_nz = np.where(bn[:, col, 3] >= 128.0)[0]
        if len(ys_nz) > 0:
            bangs_top_y[col] = by0 + (float(ys_nz[0]) + 0.5) / float(bh) * (by1 - by0)
    # Smooth bangs top arc across x
    k_rad = 18
    kx = np.arange(-k_rad, k_rad + 1, dtype=np.float32)
    kern = np.exp(-0.5 * (kx / 6.0) ** 2)
    kern /= kern.sum()
    bangs_top_smooth = np.convolve(np.pad(bangs_top_y, k_rad, mode="edge"), kern, mode="valid")
    top_y_at_x = np.interp(xs, bangs_xs, bangs_top_smooth, left=220.0, right=220.0)
    # Hard floor at y=135.0 completely shaves off the severed grey ahoge stump (y=118..131)
    y_crown_zero = np.maximum(134.5, top_y_at_x + 11.5)[None, :]
    y_crown_keep = y_crown_zero + 5.0
    m_top = _smoothstep(y_crown_zero, y_crown_keep, yy)

    # 2) Smooth left/right inner-volume boundaries:
    #    Keep 20-26px solid backing behind hair_side_L/R's cheek-facing inner edges while stripping
    #    100% of the outer stray strands and outer cream curled tips (x < 452 and x > 642).
    y_knots = np.array([135.0, 155.0, 175.0, 200.0, 240.0, 290.0, 345.0, 385.0, 410.0], dtype=np.float32)
    x_left_knots = np.array([498.0, 480.0, 469.0, 462.0, 458.0, 460.0, 464.0, 474.0, 482.0], dtype=np.float32)
    x_right_knots = np.array([588.0, 606.0, 617.0, 624.0, 634.0, 634.0, 630.0, 620.0, 612.0], dtype=np.float32)
    x_keep_l = np.interp(ys, y_knots, x_left_knots)[:, None]
    x_keep_r = np.interp(ys, y_knots, x_right_knots)[:, None]
    feather_side = 7.5
    m_left = _smoothstep(x_keep_l - feather_side, x_keep_l, xx)
    m_right = 1.0 - _smoothstep(x_keep_r, x_keep_r + feather_side, xx)

    # 3) Smoothly fill the jagged bottom-center V-cutout behind neck/torso (x~516..578, y~350..388)
    sample_mask = (xx >= 518.0) & (xx <= 576.0) & (yy >= 312.0) & (yy <= 346.0) & (arr[:, :, 3] >= 220.0)
    if np.any(sample_mask):
        deep_purple_rgb = np.median(arr[sample_mask, :3], axis=0)
    else:
        deep_purple_rgb = np.array([66.0, 39.0, 82.0], dtype=np.float32)

    center_u = (xx - 547.0) / 36.0
    v_fill_bot_y = 385.0 - 8.0 * np.clip(center_u * center_u, 0.0, 1.5)
    m_v_fill_x = _smoothstep(514.0, 524.0, xx) * (1.0 - _smoothstep(570.0, 580.0, xx))
    m_v_fill_y = _smoothstep(344.0, 356.0, yy) * (1.0 - _smoothstep(v_fill_bot_y - 6.0, v_fill_bot_y, yy))
    fill_alpha = 255.0 * m_v_fill_x * m_v_fill_y
    # Composite existing inner strands OVER the smooth deep-purple nape fill
    src_a = arr[:, :, 3:4] / 255.0
    dst_a = fill_alpha[:, :, None] / 255.0
    comp_a = src_a + dst_a * (1.0 - src_a)
    comp_rgb = np.where(
        comp_a > 1e-5,
        (arr[:, :, :3] * src_a + deep_purple_rgb[None, None, :] * dst_a * (1.0 - src_a))
        / np.maximum(comp_a, 1e-5),
        0.0,
    )
    arr[:, :, :3] = comp_rgb
    arr[:, :, 3] = comp_a[:, :, 0] * 255.0

    # Trim any stray low-hanging pixels past y=402 (inner nape strands naturally finish around y=394..400)
    m_bot = 1.0 - _smoothstep(396.0, 403.0, yy)

    mask = m_top * m_left * m_right * m_bot
    arr[:, :, 3] = np.clip(arr[:, :, 3] * mask, 0.0, 255.0)

    # Gently darken the inner back-hair volume (~10% backlit shadow depth) so inner nape tips sit behind side hair
    shade = 0.90 - 0.05 * _smoothstep(340.0, 395.0, yy)
    arr[:, :, :3] = np.clip(arr[:, :, :3] * shade[:, :, None], 0.0, 255.0)

    nz = np.where(arr[:, :, 3] > 2.0)
    cy0 = max(0, int(nz[0].min()) - 6)
    cy1 = min(h, int(nz[0].max()) + 7)
    cx0 = max(0, int(nz[1].min()) - 6)
    cx1 = min(w, int(nz[1].max()) + 7)

    new_box = [
        lx0 + cx0 / float(w) * (lx1 - lx0),
        ly0 + cy0 / float(h) * (ly1 - ly0),
        lx0 + cx1 / float(w) * (lx1 - lx0),
        ly0 + cy1 / float(h) * (ly1 - ly0),
    ]
    cropped = np.clip(np.round(arr[cy0:cy1, cx0:cx1]), 0, 255).astype(np.uint8)
    cropped = dilate_rgb_edges(cropped, iterations=2)
    return Image.fromarray(cropped, mode="RGBA"), new_box


def extend_hair_side_temple_lining(
    side_img: Image.Image,
    side_box: list[float],
    bangs_nat_img: Image.Image,
    bangs_nat_box: list[float],
    side: str,
) -> tuple[Image.Image, list[float]]:
    """Add authentic purple hair temple backing to hair_side_L / hair_side_R behind hair_bangs.

    Samples genuine hair_bangs texture strictly inside the solid upper-temple zone (y=152..274),
    stopping well outside the visible forehead V-gaps, brows, and upper eyelashes so rest appearance
    is 100% unchanged while eliminating the bald bright-forehead gap under strong bangs sway (t=3.30s).
    """
    orig = np.asarray(side_img.convert("RGBA"), dtype=np.float32)
    h, w = orig.shape[:2]
    lx0, ly0, lx1, ly1 = [float(v) for v in side_box]
    xs = lx0 + (np.arange(w, dtype=np.float32) + 0.5) / float(w) * (lx1 - lx0)
    ys = ly0 + (np.arange(h, dtype=np.float32) + 0.5) / float(h) * (ly1 - ly0)
    xx, yy = np.meshgrid(xs, ys)

    bg_sampled = _sample_rgba_on_logical_grid(bangs_nat_img, bangs_nat_box, xx, yy)
    # Only allow lining where native hair_bangs is solidly opaque (guarantees zero leak into forehead gaps)
    nat_solid = _smoothstep(190.0, 235.0, bg_sampled[:, :, 3])

    # Vertical envelope: fade cleanly below top canvas edge; bottom merges diagonally into original side hair
    # before reaching y=270.5 (upper eyelashes) so zero horizontal hazy edge ever appears above outer eye corners.
    m_y = _smoothstep(154.0, 166.0, yy) * (1.0 - _smoothstep(271.5, 276.0, yy))

    y_knots = np.array([150.0, 180.0, 215.0, 240.0, 252.0, 260.0, 265.0, 270.5, 275.0], dtype=np.float32)
    if side == "L":
        # Follow natural strand diagonal smoothly back into original hair_side_L edge (482.1 at y=270)
        x_in_knots = np.array([494.0, 502.0, 502.0, 499.5, 496.5, 492.5, 489.5, 481.5, 478.0], dtype=np.float32)
        x_inner = np.interp(ys, y_knots, x_in_knots)[:, None]
        m_x_inner = 1.0 - _smoothstep(x_inner - 2.2, x_inner, xx)
        # Keep lining strictly inside/behind original side_L crown outer boundary (never protruding left)
        m_x_outer = _smoothstep(442.0, 456.0, xx)
    else:
        # Follow natural strand diagonal smoothly back into original hair_side_R edge (614.8 at y=270)
        x_in_knots = np.array([596.0, 589.5, 589.5, 592.5, 595.5, 599.5, 602.5, 614.5, 618.0], dtype=np.float32)
        x_inner = np.interp(ys, y_knots, x_in_knots)[:, None]
        m_x_inner = _smoothstep(x_inner, x_inner + 2.2, xx)
        m_x_outer = 1.0 - _smoothstep(634.0, 648.0, xx)

    lining_a = np.clip(bg_sampled[:, :, 3] * nat_solid * m_y * m_x_inner * m_x_outer, 0.0, 255.0)
    # Slightly shaded (~7%) inner-layer hair tone so it sits naturally beneath the moving bangs layer
    lining_rgb = np.clip(bg_sampled[:, :, :3] * 0.93, 0.0, 255.0)

    # Composite original hair_side OVER the temple lining so 100% of original strands stay untouched
    src_a = orig[:, :, 3:4] / 255.0
    dst_a = lining_a[:, :, None] / 255.0
    out_a = src_a + dst_a * (1.0 - src_a)
    out_rgb = np.where(
        out_a > 1e-5,
        (orig[:, :, :3] * src_a + lining_rgb * dst_a * (1.0 - src_a)) / np.maximum(out_a, 1e-5),
        0.0,
    )
    merged = np.concatenate([out_rgb, out_a * 255.0], axis=2)
    u8 = np.clip(np.round(merged), 0, 255).astype(np.uint8)
    u8 = dilate_rgb_edges(u8, iterations=2)
    return Image.fromarray(u8, mode="RGBA"), list(side_box)


def trim_hair_bangs_side_wings(
    img: Image.Image,
    logical_box: list[float],
) -> tuple[Image.Image, list[float]]:
    """Crisp strand-aligned trim of redundant temple side wings & cheek tails on hair_bangs.

    Removes the overhanging outer temple wings and long cheek tails while keeping >=22px solid
    overlap with the lined hair_side_L/R upper temples and tightening the side edge transition
    from a blurry 22px feather to a crisp 6px blend so swaying bangs never drag a hazy fringe.
    """
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32).copy()
    h, w = arr.shape[:2]
    lx0, ly0, lx1, ly1 = [float(v) for v in logical_box]

    xs = lx0 + (np.arange(w, dtype=np.float32) + 0.5) / float(w) * (lx1 - lx0)
    ys = ly0 + (np.arange(h, dtype=np.float32) + 0.5) / float(h) * (ly1 - ly0)
    xx, yy = np.meshgrid(xs, ys)

    t_top = _smoothstep(145.0, 245.0, yy)
    t_low = _smoothstep(245.0, 298.0, yy)

    # Keep ample upper-temple solid width (left~463, right~628 at y=260..265) with crisp 6px edge
    x_left_keep = 459.0 + 3.5 * t_top + 6.5 * t_low
    x_left_zero = x_left_keep - 6.0
    m_left = _smoothstep(x_left_zero, x_left_keep, xx)

    x_right_keep = 631.0 - 3.5 * t_top - 6.5 * t_low
    x_right_zero = x_right_keep + 6.0
    m_right = 1.0 - _smoothstep(x_right_keep, x_right_zero, xx)

    # Keep all center brow/eye bangs tips down to y=306; fade outer cheek tails cleanly and symmetrically
    dist_mid = np.maximum(0.0, np.maximum(500.0 - xx, xx - 590.0))
    t_outer = _smoothstep(0.0, 24.0, dist_mid)
    y_bot_keep = 306.0 - 36.0 * t_outer
    y_bot_zero = y_bot_keep + 10.0
    m_bot = 1.0 - _smoothstep(y_bot_keep, y_bot_zero, yy)

    mask = m_left * m_right * m_bot
    arr[:, :, 3] = np.clip(arr[:, :, 3] * mask, 0.0, 255.0)

    nz = np.where(arr[:, :, 3] > 2.0)
    cy0 = max(0, int(nz[0].min()) - 6)
    cy1 = min(h, int(nz[0].max()) + 7)
    cx0 = max(0, int(nz[1].min()) - 6)
    cx1 = min(w, int(nz[1].max()) + 7)

    new_box = [
        lx0 + cx0 / float(w) * (lx1 - lx0),
        ly0 + cy0 / float(h) * (ly1 - ly0),
        lx0 + cx1 / float(w) * (lx1 - lx0),
        ly0 + cy1 / float(h) * (ly1 - ly0),
    ]
    cropped = np.clip(np.round(arr[cy0:cy1, cx0:cx1]), 0, 255).astype(np.uint8)
    cropped = dilate_rgb_edges(cropped, iterations=2)
    return Image.fromarray(cropped, mode="RGBA"), new_box


def extend_ear_root_tab(
    img: Image.Image,
    logical_box: list[float],
    side: str,
) -> tuple[Image.Image, list[float]]:
    """Extend a smooth skin-toned root overlap tab on the face-facing side of ear_L / ear_R.

    Keeps every original opaque ear pixel, outer contour line, and inner ear anatomy 100% intact
    while adding ~17 logical px of seamless skin backing that stays hidden behind face_base (zIndex 10)
    at rest and prevents any root tear or dark hair gap under extreme yaw/pitch/roll.
    """
    orig = np.asarray(img.convert("RGBA"), dtype=np.float32)
    h, w = orig.shape[:2]
    lx0, ly0, lx1, ly1 = [float(v) for v in logical_box]
    logical_w = lx1 - lx0
    scale = w / max(logical_w, 1e-6)

    is_left = side == "L"
    pad_logical = 18.5
    pad_px = int(round(pad_logical * scale))
    new_w = w + pad_px
    x_offset = 0 if is_left else pad_px

    # Place original ear into expanded canvas
    canvas_orig = np.zeros((h, new_w, 4), dtype=np.float32)
    canvas_orig[:, x_offset : x_offset + w, :] = orig

    # Detect the clean skin-only face-facing cut rows (excluding dark top/bottom outer ink strokes)
    edge_xs = np.full(h, -1, dtype=np.int32)
    is_skin_cut_row = np.zeros(h, dtype=bool)
    raw_skin_rgb = np.zeros((h, 3), dtype=np.float32)
    has_skin_rgb = np.zeros(h, dtype=bool)

    for y in range(h):
        xs = np.where(canvas_orig[y, :, 3] >= 180.0)[0]
        if len(xs) < 6:
            continue
        ex = int(xs[-1]) if is_left else int(xs[0])
        edge_xs[y] = ex
        edge_rgb = canvas_orig[y, ex, :3]
        edge_luma = 0.299 * edge_rgb[0] + 0.587 * edge_rgb[1] + 0.114 * edge_rgb[2]

        # Sample bright cheek-side skin strictly near the cut (2..12 px inward), rejecting dark inner folds/shadows
        if is_left:
            s0 = max(int(xs[0]) + 4, ex - 12)
            s1 = max(s0 + 1, ex - 1)
        else:
            s0 = min(new_w - 1, ex + 2)
            s1 = min(int(xs[-1]) - 3, ex + 13)
        if s1 > s0:
            patch = canvas_orig[y, s0:s1, :]
            opaque = patch[:, 3] >= 220.0
            if np.any(opaque):
                p_rgb = patch[opaque, :3]
                luma = 0.299 * p_rgb[:, 0] + 0.587 * p_rgb[:, 1] + 0.114 * p_rgb[:, 2]
                warm_skin = (luma >= 168.0) & (p_rgb[:, 0] > p_rgb[:, 1] + 12.0)
                if int(np.count_nonzero(warm_skin)) >= 3:
                    # Take the 65th percentile warm skin tone so it matches the luminous cheek-ear transition seamlessly
                    raw_skin_rgb[y] = np.percentile(p_rgb[warm_skin], 65, axis=0)
                    has_skin_rgb[y] = True
                else:
                    k = max(1, int(math.ceil(len(luma) * 0.45)))
                    top_idx = np.argsort(luma)[-k:]
                    raw_skin_rgb[y] = np.median(p_rgb[top_idx], axis=0)
                    has_skin_rgb[y] = True

        if edge_luma >= 145.0 and edge_rgb[0] > edge_rgb[1] + 15.0:
            is_skin_cut_row[y] = True

    cut_rows = np.where(is_skin_cut_row)[0]
    if len(cut_rows) < 10:
        raise RuntimeError(f"Failed to locate face-facing cut rows on ear_{side}")
    y_skin_top = int(cut_rows[0])
    y_skin_bot = int(cut_rows[-1])

    # Interpolate and vertically Gaussian-smooth sampled skin tones across rows (zero horizontal streaks)
    valid_rows = np.where(has_skin_rgb)[0]
    interp_rgb = np.zeros((h, 3), dtype=np.float32)
    ys_all = np.arange(h, dtype=np.float32)
    for ch in range(3):
        interp_rgb[:, ch] = np.interp(ys_all, valid_rows.astype(np.float32), raw_skin_rgb[valid_rows, ch])

    sigma_y = 9.0
    k_rad = int(math.ceil(sigma_y * 3.0))
    ky = np.arange(-k_rad, k_rad + 1, dtype=np.float32)
    kern = np.exp(-0.5 * (ky / sigma_y) ** 2)
    kern /= kern.sum()
    smooth_rgb = np.zeros_like(interp_rgb)
    for ch in range(3):
        padded = np.pad(interp_rgb[:, ch], k_rad, mode="edge")
        smooth_rgb[:, ch] = np.convolve(padded, kern, mode="valid")

    # Build pure skin overlap backing layer strictly behind original ear pixels.
    # Match cheek skin tone seamlessly and continue a subtle soft lower jawline contour stroke
    # along the lower edge of the tab so near-ear cheek exposure at +-30 deg yaw has zero flat edge.
    tab_layer = np.zeros((h, new_w, 4), dtype=np.float32)
    y_start = max(0, y_skin_top - 1)
    y_end = min(h - 1, y_skin_bot + 1)
    tab_len_full = 20.8 * scale
    feather_end_px = max(6.0, 3.2 * scale)
    anchor_inset_px = 4
    cheek_skin_rgb = np.array([255.0, 215.0, 211.0], dtype=np.float32)
    jaw_line_rgb = np.array([108.0, 48.0, 62.0], dtype=np.float32)

    for y in range(y_start, y_end + 1):
        ex = int(edge_xs[y])
        if ex < 0:
            continue
        t_top = float(np.clip((y - y_start) / 6.0, 0.0, 1.0))
        t_bot = float(np.clip((y_end - y) / 7.0, 0.0, 1.0))
        env_top = t_top * t_top * (3.0 - 2.0 * t_top)
        env_bot = t_bot * t_bot * (3.0 - 2.0 * t_bot)
        env_y = min(env_top, env_bot)
        if env_y <= 1e-4:
            continue

        row_tab_len = tab_len_full * (0.62 + 0.38 * env_y)
        rgb_row = smooth_rgb[y]
        if is_left:
            x_begin = max(0, ex - anchor_inset_px)
            x_finish = min(new_w - 1, int(math.ceil(ex + row_tab_len)))
            xs_span = np.arange(x_begin, x_finish + 1, dtype=np.float32)
            dist = xs_span - float(ex)
        else:
            x_finish = min(new_w - 1, ex + anchor_inset_px)
            x_begin = max(0, int(math.floor(ex - row_tab_len)))
            xs_span = np.arange(x_begin, x_finish + 1, dtype=np.float32)
            dist = float(ex) - xs_span

        # Gently slope bottom edge upward along cheek-jaw curvature
        jaw_taper_y = float(y_end) - np.maximum(0.0, dist) * 0.16
        dist_from_jaw = jaw_taper_y - float(y)
        jaw_env = np.clip(dist_from_jaw / 3.5, 0.0, 1.0)
        jaw_env = jaw_env * jaw_env * (3.0 - 2.0 * jaw_env)

        tip_t = np.clip((row_tab_len - dist) / feather_end_px, 0.0, 1.0)
        tip_alpha = tip_t * tip_t * (3.0 - 2.0 * tip_t)
        inner_t = np.clip((dist + float(anchor_inset_px)) / float(anchor_inset_px), 0.0, 1.0)
        alpha_row = 255.0 * tip_alpha * inner_t * env_top * jaw_env

        # Blend smoothly from ear-cut skin into the exact face_base cheek skin luminance
        blend_cheek = np.clip(dist / max(tab_len_full * 0.45, 1.0), 0.0, 1.0)[:, None] * 0.78
        rgb_span = rgb_row[None, :] * (1.0 - blend_cheek) + cheek_skin_rgb[None, :] * blend_cheek

        # Subtle continued earlobe-to-jaw outline strictly on the bottom 4.5px rim of the tab
        rim_w = np.clip(1.0 - np.abs(dist_from_jaw - 2.2) / 2.6, 0.0, 1.0)
        rim_fade = np.clip(1.0 - np.maximum(0.0, dist) / max(tab_len_full * 0.75, 1.0), 0.0, 1.0)
        rim_strength = (rim_w * rim_w * rim_fade * 0.72)[:, None]
        rgb_span = rgb_span * (1.0 - rim_strength) + jaw_line_rgb[None, :] * rim_strength

        tab_layer[y, x_begin : x_finish + 1, :3] = rgb_span
        tab_layer[y, x_begin : x_finish + 1, 3] = alpha_row

    # Standard Source-Over composite: original ear OVER skin backing tab
    src_a = canvas_orig[:, :, 3:4] / 255.0
    dst_a = tab_layer[:, :, 3:4] / 255.0
    out_a = src_a + dst_a * (1.0 - src_a)
    out_rgb = np.where(
        out_a > 1e-5,
        (canvas_orig[:, :, :3] * src_a + tab_layer[:, :, :3] * dst_a * (1.0 - src_a)) / np.maximum(out_a, 1e-5),
        0.0,
    )
    merged = np.concatenate([out_rgb, out_a * 255.0], axis=2)
    u8 = np.clip(np.round(merged), 0, 255).astype(np.uint8)
    u8 = dilate_rgb_edges(u8, iterations=2)

    pad_logical_exact = pad_px / scale
    new_box = (
        [lx0, ly0, lx1 + pad_logical_exact, ly1]
        if is_left
        else [lx0 - pad_logical_exact, ly0, lx1, ly1]
    )
    return Image.fromarray(u8, mode="RGBA"), new_box


def clean_neck_chin_wings(img: Image.Image) -> Image.Image:
    """Remove chin cheek wings protruding outside the neck column so extreme yaw never reveals a ghost chin."""
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32).copy()
    h, w = arr.shape[:2]
    # True vertical neck column spans x=[141, 364] above the clavicle flare (y < 210)
    col_l = int(round(w * (141.0 / 502.0)))
    col_r = int(round(w * (364.0 / 502.0)))
    clavicle_y = int(round(h * (210.0 / 538.0)))
    v_tip_x = w * (255.0 / 502.0)
    v_side_y = h * (98.0 / 538.0)
    v_tip_y = h * (150.0 / 538.0)
    half_span = max(1.0, (col_r - col_l) * 0.5)

    # 1. Zero out jaw wings outside neck column above clavicle
    arr[:clavicle_y, :col_l, 3] = 0.0
    arr[:clavicle_y, col_r + 1 :, 3] = 0.0

    # 2. Inside neck column, extend the real shaded neck upward smoothly across the old chin V-cutout
    for x in range(col_l, col_r + 1):
        t_center = max(0.0, 1.0 - abs(x - v_tip_x) / half_span)
        cut_y = int(round(v_side_y + (v_tip_y - v_side_y) * t_center))
        sample_y0 = min(h - 4, cut_y + 10)
        sample_y1 = min(h - 1, sample_y0 + 6)
        ref_rgba = np.mean(arr[sample_y0:sample_y1, x, :], axis=0)
        blend_h = 10
        for y in range(0, min(h, cut_y + blend_h)):
            if y < cut_y:
                arr[y, x, :] = ref_rgba
            else:
                k = (y - cut_y) / float(blend_h)
                arr[y, x, :] = ref_rgba * (1.0 - k) + arr[y, x, :] * k

    # 3. Soft vertical fade at the very top so the neck vanishes smoothly behind face_base
    fade_top = int(round(h * (28.0 / 538.0)))
    if fade_top > 0:
        ramp = np.linspace(0.0, 1.0, fade_top, dtype=np.float32)
        ramp = ramp * ramp * (3.0 - 2.0 * ramp)
        arr[:fade_top, :, 3] *= ramp[:, None]

    cleaned = np.clip(np.round(arr), 0, 255).astype(np.uint8)
    cleaned = dilate_rgb_edges(cleaned, iterations=2)
    return Image.fromarray(cleaned, mode="RGBA")


def resize_premultiplied(img: Image.Image, scale: float) -> Image.Image:
    w, h = img.size
    nw = max(2, int(round(w * scale)))
    nh = max(2, int(round(h * scale)))
    arr = np.asarray(img.convert("RGBA"), dtype=np.float32)
    a = arr[:, :, 3:4] / 255.0
    premul = arr.copy()
    premul[:, :, :3] *= a
    premul_img = Image.fromarray(np.clip(np.round(premul), 0, 255).astype(np.uint8), mode="RGBA")
    resized_premul = np.asarray(premul_img.resize((nw, nh), Image.Resampling.LANCZOS), dtype=np.float32)
    ra = resized_premul[:, :, 3:4]
    out = np.zeros_like(resized_premul)
    nz = ra > 0.5
    out[:, :, :3] = np.where(nz, np.clip(resized_premul[:, :, :3] * (255.0 / np.maximum(ra, 1.0)), 0, 255), 0)
    out[:, :, 3:4] = ra
    u8 = np.clip(np.round(out), 0, 255).astype(np.uint8)
    u8 = dilate_rgb_edges(u8, iterations=3)
    return Image.fromarray(u8, mode="RGBA")


def build_part_spec(
    part_id: str,
    z_index: int,
    logical_box: list[float],
    tex_w: int,
    tex_h: int,
    side_r_box: list[float] | None = None,
    orig_logical_box: list[float] | None = None,
) -> dict[str, Any]:
    x0, y0, x1, y1 = logical_box
    w = round(x1 - x0, 4)
    h = round(y1 - y0, 4)
    cx = round(x0 + w * 0.5, 3)
    cy = round(y0 + h * 0.5, 3)
    cols, rows = MESH_GRIDS[part_id]
    tex_scale = round(tex_w / max(w, 1e-3), 6)

    # Default anatomical pivots
    pivot = {"x": cx, "y": cy}
    parent_id = "head_root"
    depth = 0.25
    default_visible = True
    is_diff_part = False
    deformers: list[dict[str, Any]] = []
    extra: dict[str, Any] = {}

    if part_id == "legs_shoes":
        parent_id = "root"
        pivot = {"x": cx, "y": round(y0 + h * 0.08, 3)}
        depth = -0.05
        deformers = [
            {"type": "translate", "param": "ParamBodyAngleX", "x": 0.45, "y": 0.0},
            {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -0.6},
        ]
    elif part_id == "skirt_pleated":
        parent_id = "torso"
        pivot = {"x": cx, "y": round(y0 + h * 0.08, 3)}
        depth = 0.04
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.06, "cylinderSquash": 0.08, "source": "body"},
            {"type": "physicsBend", "chainId": "skirt_pleated", "uvAxis": "v", "maxShiftPx": 18.0},
        ]
    elif part_id == "torso":
        parent_id = "root"
        pivot = {"x": 544.0, "y": round(y1 - h * 0.14, 3)}
        depth = 0.05
        deformers = [
            {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -3.2},
            {"type": "scale", "param": "ParamBreath", "x": 0.012, "y": 0.016, "base": 0.0},
            {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.85},
            {"type": "yawPitchParallax", "depth": 0.08, "cylinderSquash": 0.12, "source": "body"},
        ]
    elif part_id == "arm_L":
        parent_id = "torso"
        # Screen-left arm: shoulder sits near upper-right corner of arm_L bounds
        pivot = {"x": round(x1 - w * 0.18, 3), "y": round(y0 + h * 0.09, 3)}
        depth = -0.02
        deformers = [
            {"type": "translate", "param": "ParamBreath", "x": -0.8, "y": -2.0},
            {"type": "rotate", "param": "ParamBreath", "degPerUnit": -1.4},
            {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.35},
            {"type": "yawPitchParallax", "depth": -0.04, "cylinderSquash": 0.10, "source": "body"},
            {"type": "physicsBend", "chainId": "arm_L", "uvAxis": "v", "maxShiftPx": 12.0},
        ]
    elif part_id == "arm_R":
        parent_id = "torso"
        # Screen-right arm: shoulder sits near upper-left corner of arm_R bounds
        pivot = {"x": round(x0 + w * 0.18, 3), "y": round(y0 + h * 0.09, 3)}
        depth = -0.02
        deformers = [
            {"type": "translate", "param": "ParamBreath", "x": 0.8, "y": -2.0},
            {"type": "rotate", "param": "ParamBreath", "degPerUnit": 1.4},
            {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.35},
            {"type": "yawPitchParallax", "depth": -0.04, "cylinderSquash": 0.10, "source": "body"},
            {"type": "physicsBend", "chainId": "arm_R", "uvAxis": "v", "maxShiftPx": 12.0},
        ]
    elif part_id == "badge_star":
        parent_id = "torso"
        pivot = {"x": cx, "y": round(y0 + h * 0.08, 3)}
        depth = 0.22
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.22, "cylinderSquash": 0.08, "source": "body"},
            {"type": "physicsBend", "chainId": "badge_star", "uvAxis": "v", "maxShiftPx": 22.0},
        ]
    elif part_id == "headphones_band_back":
        parent_id = "torso"
        pivot = {"x": cx, "y": round(y0 + h * 0.5, 3)}
        depth = -0.04
        deformers = [
            {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -0.9},
            {"type": "yawPitchParallax", "depth": 0.08, "cylinderSquash": 0.08, "source": "body"},
        ]
    elif part_id == "headphones_cups_front":
        parent_id = "torso"
        pivot = {"x": cx, "y": round(y0 + h * 0.4, 3)}
        depth = 0.20
        deformers = [
            {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -1.1},
            {"type": "yawPitchParallax", "depth": 0.18, "cylinderSquash": 0.10, "source": "body"},
        ]
    elif part_id == "neck":
        parent_id = "torso"
        pivot = {"x": 548.0, "y": round(y1 - h * 0.18, 3)}
        depth = 0.02
        deformers = [
            {"type": "rotate", "param": "ParamAngleZ", "degPerUnit": 0.18},
            {"type": "yawPitchParallax", "depth": 0.02, "cylinderSquash": 0.08, "source": "head"},
        ]
        extra["stencilRef"] = 5
    elif part_id == "hair_back":
        pivot = {"x": 546.0, "y": round(y0 + h * 0.24, 3)}
        depth = -0.145
        deformers = [
            {"type": "yawPitchParallax", "depth": -0.145, "cylinderSquash": 0.08, "source": "head"},
            {"type": "physicsBend", "chainId": "hair_back", "uvAxis": "v", "maxShiftPx": 16.0},
        ]
    elif part_id == "face_base":
        pivot = {"x": 548.0, "y": round(y1 - h * 0.14, 3)}
        depth = 0.14
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.14, "cylinderSquash": 0.22, "source": "head"},
        ]
        extra["stencilRef"] = 4
    elif part_id in ("ear_L", "ear_R"):
        # Anchor pivot strictly at the original cheek-ear root junction (independent of the inner skin overlap tab)
        ref_x0, ref_y0, ref_x1, ref_y1 = orig_logical_box if orig_logical_box is not None else logical_box
        ref_w = ref_x1 - ref_x0
        ref_cy = round((ref_y0 + ref_y1) * 0.5, 3)
        pivot = {
            "x": round(ref_x1 - ref_w * 0.28, 3) if part_id == "ear_L" else round(ref_x0 + ref_w * 0.28, 3),
            "y": ref_cy,
        }
        depth = -0.16
        deformers = [
            {"type": "yawPitchParallax", "depth": -0.16, "cylinderSquash": 0.18, "source": "head"},
        ]
    elif part_id in ("hair_side_L", "hair_side_R"):
        pivot = {"x": round(x1 - w * 0.25, 3) if part_id == "hair_side_L" else round(x0 + w * 0.25, 3), "y": round(y0 + h * 0.08, 3)}
        depth = 0.22
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.22, "cylinderSquash": 0.12, "source": "head"},
            {"type": "physicsBend", "chainId": part_id, "uvAxis": "v", "maxShiftPx": 17.0},
        ]
    elif part_id == "hair_bangs":
        pivot = {"x": 546.0, "y": round(y0 + h * 0.08, 3)}
        depth = 0.36
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.36, "cylinderSquash": 0.16, "source": "head"},
            {"type": "physicsBend", "chainId": "hair_bangs", "uvAxis": "v", "maxShiftPx": 22.0},
        ]
        extra["castBangShadow"] = True
    elif part_id == "hairclip_moon":
        # Anchored rigidly onto hair_side_R where the clip physically sits on the temple strand
        parent_id = "hair_side_R"
        pivot = {"x": cx, "y": cy}
        depth = 0.42
        extra["rigidFollowParent"] = True
        sr_x0, sr_y0, sr_x1, sr_y1 = side_r_box if side_r_box is not None else [588.363, 148.346, 710.379, 419.740]
        extra["anchorUv"] = [
            round((cx - sr_x0) / (sr_x1 - sr_x0), 4),
            round((cy - sr_y0) / (sr_y1 - sr_y0), 4),
        ]
    elif part_id == "ahoge":
        pivot = {"x": round(x0 + w * 0.78, 3), "y": round(y1 - h * 0.12, 3)}
        depth = 0.36
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.36, "cylinderSquash": 0.10, "source": "head"},
            {"type": "physicsBend", "chainId": "ahoge", "uvAxis": "v", "invertUv": True, "maxShiftPx": 30.0},
        ]
    elif part_id == "glasses":
        pivot = {"x": cx, "y": cy}
        depth = 0.42
        default_visible = False
        is_diff_part = True
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.42, "cylinderSquash": 0.16, "source": "head"},
        ]
        extra["opacityParam"] = "ParamGlassesVisible"
    elif part_id == "nose":
        pivot = {"x": cx, "y": cy}
        depth = 0.36
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.36, "cylinderSquash": 0.14, "source": "head"},
        ]
    elif part_id in ("brow_L", "brow_R"):
        # Screen-left brow_L = character's right brow (ParamBrowRY/RAngle); screen-right brow_R = character's left brow (ParamBrowLY/LAngle)
        y_param = "ParamBrowRY" if part_id == "brow_L" else "ParamBrowLY"
        a_param = "ParamBrowRAngle" if part_id == "brow_L" else "ParamBrowLAngle"
        depth = 0.28
        deformers = [
            {"type": "translate", "param": y_param, "x": 0.0, "y": -6.5},
            {"type": "rotate", "param": a_param, "degPerUnit": -10.0 if part_id == "brow_L" else 10.0},
            {"type": "yawPitchParallax", "depth": 0.28, "cylinderSquash": 0.22, "source": "head"},
        ]
        extra["overBangsAlpha"] = 0.68
    elif part_id in ("eye_L_sclera", "eye_R_sclera"):
        open_param = "ParamEyeROpen" if part_id == "eye_L_sclera" else "ParamEyeLOpen"
        depth = 0.24
        close_y = round(y0 + h * 0.62, 3)
        extra["eyeCloseCurve"] = [
            [round(x0, 3), round(close_y - 1.5, 3)],
            [round(x0 + w * 0.25, 3), round(close_y + 0.6, 3)],
            [round(x0 + w * 0.50, 3), round(close_y + 1.2, 3)],
            [round(x0 + w * 0.75, 3), round(close_y + 0.6, 3)],
            [round(x1, 3), round(close_y - 1.5, 3)],
        ]
        extra["stencilRef"] = 1 if part_id == "eye_L_sclera" else 2
        deformers = [
            {"type": "squashToCurve", "param": open_param, "invert": True, "minThickness": 0.0},
            {"type": "yawPitchParallax", "depth": 0.24, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id in ("eye_L_iris", "eye_R_iris"):
        depth = 0.25
        extra["clipMaskBy"] = "eye_L_sclera" if part_id == "eye_L_iris" else "eye_R_sclera"
        # Restrained natural gaze range: +-4.2 logical px X, +-2.5 logical px Y
        deformers = [
            {"type": "translate", "param": "ParamEyeBallX", "x": 4.2, "y": 0.0},
            {"type": "translate", "param": "ParamEyeBallY", "x": 0.0, "y": -2.5},
            {"type": "yawPitchParallax", "depth": 0.25, "cylinderSquash": 0.20, "source": "head"},
        ]
    elif part_id in ("eye_L_highlights", "eye_R_highlights"):
        depth = 0.26
        extra["clipMaskBy"] = "eye_L_sclera" if part_id == "eye_L_highlights" else "eye_R_sclera"
        deformers = [
            {"type": "translate", "param": "ParamEyeBallX", "x": 4.6, "y": 0.0},
            {"type": "translate", "param": "ParamEyeBallY", "x": 0.0, "y": -2.8},
            {"type": "scale", "param": "ParamEyeStarScale", "x": 0.22, "y": 0.22, "base": 1.0},
            {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.18, "source": "head"},
        ]
    elif part_id in ("eye_L_lashes_lower", "eye_R_lashes_lower"):
        depth = 0.26
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id in ("eye_L_lashes_upper", "eye_R_lashes_upper"):
        open_param = "ParamEyeROpen" if part_id == "eye_L_lashes_upper" else "ParamEyeLOpen"
        depth = 0.27
        close_y = round(y0 + h * 0.68, 3)
        extra["eyeCloseCurve"] = [
            [round(x0, 3), round(close_y - 1.2, 3)],
            [round(x0 + w * 0.25, 3), round(close_y + 0.8, 3)],
            [round(x0 + w * 0.50, 3), round(close_y + 1.4, 3)],
            [round(x0 + w * 0.75, 3), round(close_y + 0.8, 3)],
            [round(x1, 3), round(close_y - 1.2, 3)],
        ]
        extra["overBangsAlpha"] = 0.26
        deformers = [
            {"type": "squashToCurve", "param": open_param, "invert": True, "minThickness": 0.22},
            {"type": "yawPitchParallax", "depth": 0.27, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id in ("eye_L_crease", "eye_R_crease"):
        # 原生 eye_*_crease 资产实为与 brow_L/R 像素级重合的误拆空心眉壳（非真双眼皮褶线），隐藏以防抬眉/切表情残影，同时保留 42 件槽位契约
        default_visible = False
        depth = 0.26
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id in ("eye_L_closed", "eye_R_closed"):
        depth = 0.27
        default_visible = False
        is_diff_part = True
        extra["overBangsAlpha"] = 0.26
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.27, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_closed":
        depth = 0.27
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.27, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_cavity":
        depth = 0.26
        default_visible = False
        is_diff_part = True
        extra["stencilRef"] = 3
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_tongue":
        depth = 0.265
        default_visible = False
        is_diff_part = True
        extra["clipMaskBy"] = "mouth_cavity"
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.265, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_teeth":
        depth = 0.268
        default_visible = False
        is_diff_part = True
        extra["clipMaskBy"] = "mouth_cavity"
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.268, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_lip_open":
        depth = 0.275
        default_visible = False
        is_diff_part = True
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.275, "cylinderSquash": 0.22, "source": "head"},
        ]
    elif part_id == "mouth_pout":
        depth = 0.275
        default_visible = False
        is_diff_part = True
        deformers = [
            {"type": "yawPitchParallax", "depth": 0.275, "cylinderSquash": 0.22, "source": "head"},
        ]

    spec: dict[str, Any] = {
        "id": part_id,
        "texture": f"assets/parts-v2/{part_id}.png",
        "zIndex": z_index,
        "parentId": parent_id,
        "bounds": {"x": round(x0, 4), "y": round(y0, 4), "width": w, "height": h},
        "textureScale": tex_scale,
        "pivot": pivot,
        "meshGrid": {"cols": cols, "rows": rows},
        "depth": depth,
        "defaultVisible": default_visible,
        "isDiffPart": is_diff_part,
        "deformers": deformers,
    }
    spec.update(extra)
    return spec


def build_rig_manifest(part_specs: list[dict[str, Any]]) -> dict[str, Any]:
    physics_chains = [
        {
            "id": "ahoge",
            "targetPartId": "ahoge",
            "segments": 2,
            "inputWeights": {"ParamAngleX": 0.9, "ParamAngleZ": 1.0, "ParamBodyAngleX": 0.4},
            "stiffness": 56.0,
            "damping": 8.4,
            "gravity": 0.45,
            "maxAngleDeg": 28.0,
        },
        {
            "id": "hair_bangs",
            "targetPartId": "hair_bangs",
            "segments": 2,
            "inputWeights": {"ParamAngleX": 0.85, "ParamAngleZ": 1.0, "ParamBodyAngleX": 0.45},
            "stiffness": 24.0,
            "damping": 5.8,
            "gravity": 0.42,
            "maxAngleDeg": 24.0,
        },
        {
            "id": "hair_side_L",
            "targetPartId": "hair_side_L",
            "segments": 3,
            "inputWeights": {"ParamAngleX": 0.65, "ParamAngleZ": 0.90, "ParamBodyAngleX": 0.40},
            "stiffness": 30.0,
            "damping": 7.8,
            "gravity": 0.58,
            "maxAngleDeg": 22.0,
        },
        {
            "id": "hair_side_R",
            "targetPartId": "hair_side_R",
            "segments": 3,
            "inputWeights": {"ParamAngleX": 0.65, "ParamAngleZ": 0.90, "ParamBodyAngleX": 0.40},
            "stiffness": 30.0,
            "damping": 7.8,
            "gravity": 0.58,
            "maxAngleDeg": 22.0,
        },
        {
            "id": "hair_back",
            "targetPartId": "hair_back",
            "segments": 3,
            "inputWeights": {"ParamAngleX": 0.52, "ParamAngleZ": 0.80, "ParamBodyAngleX": 0.42},
            "stiffness": 24.0,
            "damping": 8.2,
            "gravity": 0.65,
            "maxAngleDeg": 20.0,
        },
        {
            "id": "badge_star",
            "targetPartId": "badge_star",
            "segments": 1,
            "inputWeights": {"ParamBodyAngleX": 0.78, "ParamBodyAngleZ": 0.92, "ParamAngleX": 0.15},
            "stiffness": 28.0,
            "damping": 5.2,
            "gravity": 0.80,
            "maxAngleDeg": 24.0,
        },
        {
            "id": "skirt_pleated",
            "targetPartId": "skirt_pleated",
            "segments": 2,
            "inputWeights": {"ParamBodyAngleX": 0.65, "ParamBodyAngleZ": 0.72},
            "stiffness": 30.0,
            "damping": 6.2,
            "gravity": 0.75,
            "maxAngleDeg": 16.0,
        },
        {
            "id": "arm_L",
            "targetPartId": "arm_L",
            "segments": 2,
            "inputWeights": {"ParamBodyAngleX": 0.45, "ParamBodyAngleZ": 0.65, "ParamBreath": 0.25},
            "stiffness": 36.0,
            "damping": 7.2,
            "gravity": 0.70,
            "maxAngleDeg": 12.0,
        },
        {
            "id": "arm_R",
            "targetPartId": "arm_R",
            "segments": 2,
            "inputWeights": {"ParamBodyAngleX": 0.45, "ParamBodyAngleZ": 0.65, "ParamBreath": 0.25},
            "stiffness": 36.0,
            "damping": 7.2,
            "gravity": 0.70,
            "maxAngleDeg": 12.0,
        },
        {
            "id": "eye_jelly_L",
            "targetPartId": "eye_L_highlights",
            "segments": 1,
            "mode": "eyeJelly",
            "inputWeights": {"ParamAngleX": 0.55, "ParamEyeBallX": 1.0, "ParamEyeROpen": 0.6},
            "stiffness": 95.0,
            "damping": 7.8,
            "gravity": 0.20,
            "maxAngleDeg": 16.0,
        },
        {
            "id": "eye_jelly_R",
            "targetPartId": "eye_R_highlights",
            "segments": 1,
            "mode": "eyeJelly",
            "inputWeights": {"ParamAngleX": 0.55, "ParamEyeBallX": 1.0, "ParamEyeLOpen": 0.6},
            "stiffness": 95.0,
            "damping": 7.8,
            "gravity": 0.20,
            "maxAngleDeg": 16.0,
        },
    ]

    hit_areas = [
        {"id": "ahoge", "priority": 3, "partIds": ["ahoge"]},
        {
            "id": "face",
            "priority": 2,
            "partIds": ["face_base", "eye_L_sclera", "eye_R_sclera", "hair_bangs"],
        },
        {
            "id": "badge_torso",
            "priority": 1,
            "partIds": ["badge_star", "torso", "headphones_cups_front"],
        },
    ]

    expressions = [
        {
            "id": "calm_truth",
            "label": "平静求真",
            "transitionMs": 280,
            "blinkIntervalScale": 1.0,
            "paramDeltas": {},
            "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0},
            "paramOverrides": {},
            "onEnterImpulse": [],
        },
        {
            "id": "curious",
            "label": "好奇",
            "transitionMs": 280,
            "blinkIntervalScale": 0.95,
            "paramDeltas": {
                "ParamAngleZ": 8.5,
                "ParamAngleY": 3.5,
                "ParamBrowLY": 0.42,
                "ParamBrowLAngle": 0.28,
                "ParamBrowRY": -0.05,
                "ParamMouthForm": 0.28,
            },
            "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0},
            "paramOverrides": {"ParamEyeLSmile": 0.24, "ParamEyeRSmile": 0.24},
            "onEnterImpulse": [{"chainId": "ahoge", "impulseDegPerSec": 195.0}],
        },
        {
            "id": "focused",
            "label": "认真专注",
            "transitionMs": 300,
            "blinkIntervalScale": 1.25,
            "paramDeltas": {
                "ParamAngleY": -2.5,
                "ParamBrowLY": -0.26,
                "ParamBrowRY": -0.26,
                "ParamBrowLAngle": -0.32,
                "ParamBrowRAngle": -0.32,
                "ParamMouthForm": -0.28,
            },
            "eyeOpenScale": {"ParamEyeLOpen": 0.78, "ParamEyeROpen": 0.78},
            "paramOverrides": {},
            "onEnterImpulse": [],
        },
        {
            "id": "startled",
            "label": "微愣",
            "transitionMs": 250,
            "blinkIntervalScale": 1.15,
            "paramDeltas": {
                "ParamAngleY": 4.0,
                "ParamBrowLY": 0.58,
                "ParamBrowRY": 0.58,
                "ParamBrowLAngle": 0.20,
                "ParamBrowRAngle": 0.20,
                "ParamMouthForm": -0.58,
            },
            "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0},
            "paramOverrides": {
                "ParamEyeStarScale": 1.45,
                "ParamMouthOpenY": 0.45,
            },
            "onEnterImpulse": [
                {"chainId": "ahoge", "impulseDegPerSec": 230.0},
                {"chainId": "eye_jelly_L", "impulseDegPerSec": 140.0},
                {"chainId": "eye_jelly_R", "impulseDegPerSec": 140.0},
            ],
        },
        {
            "id": "sleepy",
            "label": "困倦疲惫",
            "transitionMs": 340,
            "blinkIntervalScale": 1.85,
            "paramDeltas": {
                "ParamAngleY": -7.5,
                "ParamAngleZ": -5.0,
                "ParamBrowLY": -0.32,
                "ParamBrowRY": -0.32,
                "ParamBrowLAngle": 0.34,
                "ParamBrowRAngle": 0.34,
                "ParamMouthForm": -0.22,
            },
            "eyeOpenScale": {"ParamEyeLOpen": 0.48, "ParamEyeROpen": 0.48},
            "paramOverrides": {},
            "onEnterImpulse": [],
        },
    ]

    return {
        "meta": {
            "id": "kuon-shin-v2",
            "version": 2,
            "canvasWidth": 1088,
            "canvasHeight": 1632,
            "maxYawDeg": 30,
            "maxPitchDeg": 30,
            "bodyMaxYawDeg": 10,
            "bodyMaxPitchDeg": 10,
            "registrationRef": "assets/v3-native/parts-index.json",
        },
        "cameras": {
            "bust": {"centerX": 544, "centerY": 420, "visibleHeight": 760},
            "full": {"centerX": 544, "centerY": 816, "visibleHeight": 1680},
        },
        "parts": part_specs,
        "physicsChains": physics_chains,
        "hitAreas": hit_areas,
        "expressions": expressions,
    }


def main() -> None:
    index = json.loads(SRC_INDEX.read_text(encoding="utf-8"))
    if set(index.keys()) != set(PART_ORDER):
        missing = sorted(set(PART_ORDER) - set(index.keys()))
        extra = sorted(set(index.keys()) - set(PART_ORDER))
        raise RuntimeError(f"Part mismatch: missing={missing}, extra={extra}")

    DST_PARTS_DIR.mkdir(parents=True, exist_ok=True)
    part_specs: list[dict[str, Any]] = []
    raw_bytes = 0
    mip_bytes = 0

    bangs_nat_box = list(index["hair_bangs"]["logical_box"])
    bangs_nat_im = Image.open(SRC_DIR / index["hair_bangs"]["file"]).convert("RGBA")
    side_r_box = list(index["hair_side_R"]["logical_box"])
    for z_idx, part_id in enumerate(PART_ORDER):
        entry = index[part_id]
        src_path = SRC_DIR / entry["file"]
        dst_path = DST_PARTS_DIR / f"{part_id}.png"
        scale = RESIZE_SCALES.get(part_id)
        logical_box = list(entry["logical_box"])
        orig_logical_box = list(logical_box)

        if part_id == "hair_back":
            with Image.open(src_path) as im:
                refined, logical_box = refine_hair_back_inner_volume(
                    im, logical_box, bangs_nat_im, bangs_nat_box
                )
                out_im = resize_premultiplied(refined, scale) if scale is not None else refined
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
        elif part_id in ("hair_side_L", "hair_side_R"):
            with Image.open(src_path) as im:
                side = "L" if part_id == "hair_side_L" else "R"
                lined, logical_box = extend_hair_side_temple_lining(
                    im, logical_box, bangs_nat_im, bangs_nat_box, side
                )
                out_im = resize_premultiplied(lined, scale) if scale is not None else lined
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
                if part_id == "hair_side_R":
                    side_r_box = list(logical_box)
        elif part_id == "hair_bangs":
            with Image.open(src_path) as im:
                trimmed, logical_box = trim_hair_bangs_side_wings(im, logical_box)
                out_im = resize_premultiplied(trimmed, scale) if scale is not None else trimmed
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
        elif part_id in ("ear_L", "ear_R"):
            with Image.open(src_path) as im:
                side = "L" if part_id == "ear_L" else "R"
                out_im, logical_box = extend_ear_root_tab(im, logical_box, side)
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
        elif scale is not None:
            with Image.open(src_path) as im:
                out_im = resize_premultiplied(im, scale)
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
        elif part_id == "neck":
            with Image.open(src_path) as im:
                out_im = clean_neck_chin_wings(im)
                out_im.save(dst_path, format="PNG", optimize=True)
                tw, th = out_im.size
        else:
            shutil.copyfile(src_path, dst_path)
            with Image.open(dst_path) as im:
                tw, th = im.size

        raw_bytes += tw * th * 4
        mip_bytes += compute_mipmapped_bytes(tw, th)
        part_specs.append(
            build_part_spec(
                part_id,
                z_idx,
                logical_box,
                tw,
                th,
                side_r_box=side_r_box,
                orig_logical_box=orig_logical_box,
            )
        )

    manifest = build_rig_manifest(part_specs)
    DST_RIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    DST_RIG_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    raw_mb = raw_bytes / 1048576.0
    mip_mb = mip_bytes / 1048576.0
    print(f"Promoted {len(part_specs)} parts -> {DST_PARTS_DIR}")
    print(f"Decoded RGBA8 raw: {raw_mb:.2f} MB | WebGL2 mipmapped: {mip_mb:.2f} MB (budget <= 24.00 MB)")
    if mip_mb > 24.0:
        raise RuntimeError(f"Mipmapped texture budget exceeded: {mip_mb:.2f} MB > 24.00 MB")


if __name__ == "__main__":
    main()

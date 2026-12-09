#!/usr/bin/env python3
"""Deterministic part-cutting and RigManifest generator for KuonShinLive2D.

Strict PRD §2.2 & §2.3 rules:
  - Builds a per-pixel zIndex visibility ownership map in both head (1254x1254)
    and body (1088x1632) domains: visible pixels are copied verbatim from the
    registered master plates; occluded backing regions are filled from the 5
    aligned plates in `assets/inpaint/`.
  - Every part is color-decontaminated against #110e1b and #FFFFFF, tightly
    cropped to its non-zero alpha bounding box + 6px transparent padding, and
    exported to `assets/parts/<id>.png`.
  - Emits `assets/rig/shin.rig.json` and `.workflow/parts-contact-sheet.png`.
"""

from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


REPO_ROOT = Path(__file__).resolve().parent.parent
BODY_MASTER_PATH = REPO_ROOT / "assets/master/shin-live2d-master.png"
HEAD_MASTER_PATH = REPO_ROOT / "assets/master/shin-live2d-master-head.png"
REG_JSON_PATH = REPO_ROOT / "assets/rig/master-registration.json"
COMP_REF_PATH = REPO_ROOT / ".workflow/master-composite-ref.png"

INPAINT_BLANK_FACE = REPO_ROOT / "assets/inpaint/head-blank-face.png"
INPAINT_HAIR_BACK = REPO_ROOT / "assets/inpaint/head-hair-back-solid.png"
INPAINT_MOUTH_OPEN = REPO_ROOT / "assets/inpaint/head-mouth-open.png"
INPAINT_GLASSES = REPO_ROOT / "assets/inpaint/head-glasses-overlay.png"
INPAINT_TORSO_CLEAN = REPO_ROOT / "assets/inpaint/body-torso-clean.png"

PARTS_OUT_DIR = REPO_ROOT / "assets/parts"
RIG_OUT_PATH = REPO_ROOT / "assets/rig/shin.rig.json"
CONTACT_SHEET_PATH = REPO_ROOT / ".workflow/parts-contact-sheet.png"

PART_PADDING_PX = 6
DARK_BG = (17, 14, 27)  # #110e1b


# ---------------------------------------------------------------------------
# Fast ROI-bounded morphological & color decontamination utilities (no SciPy)
# ---------------------------------------------------------------------------


def dilate_mask(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0 or not mask.any():
        return mask.copy()
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    return np.asarray(im.filter(ImageFilter.MaxFilter(radius * 2 + 1)), dtype=np.uint8) > 127


def erode_mask(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0 or not mask.any():
        return mask.copy()
    im = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    return np.asarray(im.filter(ImageFilter.MinFilter(radius * 2 + 1)), dtype=np.uint8) > 127


def _mask_bbox(mask: np.ndarray, pad: int = 1) -> tuple[int, int, int, int] | None:
    ys, xs = np.nonzero(mask)
    if ys.size == 0:
        return None
    h, w = mask.shape
    return (
        max(0, int(xs.min()) - pad),
        max(0, int(ys.min()) - pad),
        min(w, int(xs.max()) + 1 + pad),
        min(h, int(ys.max()) + 1 + pad),
    )


def fill_holes(mask: np.ndarray) -> np.ndarray:
    """Fill interior False holes inside a binary mask (ROI-accelerated)."""
    bbox = _mask_bbox(mask, pad=1)
    if bbox is None:
        return mask.copy()
    x0, y0, x1, y1 = bbox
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


def connected_components_largest(mask: np.ndarray, min_area: int = 1, keep_top_k: int = 1) -> np.ndarray:
    """Keep largest K 4-connected components (ROI-accelerated)."""
    bbox = _mask_bbox(mask, pad=0)
    if bbox is None:
        return np.zeros_like(mask, dtype=bool)
    x0, y0, x1, y1 = bbox
    sub = mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    labels = np.zeros((sh, sw), dtype=np.int32)
    cur_label = 0
    areas: list[tuple[int, int]] = []
    ys, xs = np.nonzero(sub)
    for r0, c0 in zip(ys.tolist(), xs.tolist()):
        if labels[r0, c0] != 0:
            continue
        cur_label += 1
        q: deque[tuple[int, int]] = deque([(r0, c0)])
        labels[r0, c0] = cur_label
        cnt = 0
        while q:
            y, x = q.popleft()
            cnt += 1
            if y > 0 and sub[y - 1, x] and labels[y - 1, x] == 0:
                labels[y - 1, x] = cur_label
                q.append((y - 1, x))
            if y + 1 < sh and sub[y + 1, x] and labels[y + 1, x] == 0:
                labels[y + 1, x] = cur_label
                q.append((y + 1, x))
            if x > 0 and sub[y, x - 1] and labels[y, x - 1] == 0:
                labels[y, x - 1] = cur_label
                q.append((y, x - 1))
            if x + 1 < sw and sub[y, x + 1] and labels[y, x + 1] == 0:
                labels[y, x + 1] = cur_label
                q.append((y, x + 1))
        areas.append((cnt, cur_label))

    areas.sort(reverse=True)
    if keep_top_k > 0:
        keep_ids = {lbl for cnt, lbl in areas[:keep_top_k] if cnt >= min_area}
    else:
        keep_ids = {lbl for cnt, lbl in areas if cnt >= min_area}
    out = np.zeros_like(mask, dtype=bool)
    if keep_ids:
        out[y0:y1, x0:x1] = np.isin(labels, list(keep_ids))
    return out


def keep_components_touching(mask: np.ndarray, seed_mask: np.ndarray) -> np.ndarray:
    """Keep only 4-connected components of `mask` that intersect `seed_mask`."""
    bbox = _mask_bbox(mask, pad=0)
    if bbox is None or not (mask & seed_mask).any():
        return np.zeros_like(mask, dtype=bool)
    x0, y0, x1, y1 = bbox
    sub = mask[y0:y1, x0:x1]
    seeds = sub & seed_mask[y0:y1, x0:x1]
    sh, sw = sub.shape
    out_sub = np.zeros_like(sub, dtype=bool)
    ys, xs = np.nonzero(seeds)
    q: deque[tuple[int, int]] = deque()
    for y, x in zip(ys.tolist(), xs.tolist()):
        out_sub[y, x] = True
        q.append((y, x))
    while q:
        y, x = q.popleft()
        if y > 0 and sub[y - 1, x] and not out_sub[y - 1, x]:
            out_sub[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < sh and sub[y + 1, x] and not out_sub[y + 1, x]:
            out_sub[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and sub[y, x - 1] and not out_sub[y, x - 1]:
            out_sub[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < sw and sub[y, x + 1] and not out_sub[y, x + 1]:
            out_sub[y, x + 1] = True
            q.append((y, x + 1))
    out = np.zeros_like(mask, dtype=bool)
    out[y0:y1, x0:x1] = out_sub
    return out


def sample_inward_rgb(
    rgb: np.ndarray,
    interior_mask: np.ndarray,
    target_mask: np.ndarray,
    prefer_radius: float = 1.0,
    max_r: int = 5,
) -> tuple[np.ndarray, np.ndarray]:
    """Sample interior_mask RGB for each pixel in target_mask, ordered by |r - prefer_radius|."""
    h, w = interior_mask.shape
    out = rgb.copy()
    found = interior_mask.copy()
    need = target_mask & ~interior_mask
    if not need.any() or not interior_mask.any():
        return out, found
    offsets: list[tuple[int, int, float]] = []
    for dy in range(-max_r, max_r + 1):
        for dx in range(-max_r, max_r + 1):
            r = math.hypot(dx, dy)
            if 0.5 < r <= max_r + 0.25:
                offsets.append((dy, dx, abs(r - prefer_radius)))
    offsets.sort(key=lambda t: t[2])

    p_rgb = np.pad(rgb, ((max_r, max_r), (max_r, max_r), (0, 0)), mode="edge")
    p_in = np.pad(interior_mask, max_r, mode="constant", constant_values=False)

    for dy, dx, _ in offsets:
        if not need.any():
            break
        sy = slice(max_r + dy, max_r + dy + h)
        sx = slice(max_r + dx, max_r + dx + w)
        hit = need & p_in[sy, sx]
        if hit.any():
            out[hit] = p_rgb[sy, sx][hit]
            found[hit] = True
            need[hit] = False
    return out, found


def rgb_luma(rgb: np.ndarray) -> np.ndarray:
    return 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]


def decontaminate_against_white(rgb: np.ndarray, hard_mask: np.ndarray, aa_radius: int = 1) -> np.ndarray:
    """Produce RGBA from a white-backed image with zero white halo on #110e1b and exact #FFFFFF match.

    Preserves crisp 1-2px dark/mid outline strokes at alpha=255 (exact original RGB),
    and only decontaminates light anti-aliased fringe pixels directly bordering #FFFFFF.
    """
    h, w = hard_mask.shape
    white = np.array([255.0, 255.0, 255.0], dtype=np.float32)

    non_white = np.any(rgb < 252.0, axis=-1)
    bg_white = ~non_white
    touching_white = dilate_mask(bg_white, max(1, aa_radius))

    fg_region = hard_mask & non_white
    # Only treat truly low-chroma near-white pixels directly bordering #FFFFFF as matte fringe;
    # never thin out solid moonlight-cream hair tips (#f6ead0, chroma ~38) or warm peach skin outlines (chroma ~22)!
    chroma = np.max(rgb, axis=-1) - np.min(rgb, axis=-1)
    is_light_fringe = touching_white & (np.min(rgb, axis=-1) >= 224.0) & (chroma < 18.0)
    core = fg_region & ~is_light_fringe
    rim = fg_region & is_light_fringe

    c_in, _ = sample_inward_rgb(rgb, core, rim, prefer_radius=1.0, max_r=6)

    alpha = np.zeros((h, w), dtype=np.float32)
    alpha[core] = 1.0
    out_rgb = rgb.copy()

    if rim.any():
        obs = rgb[rim]
        fg_est = c_in[rim]
        l_obs = rgb_luma(obs)
        l_in = rgb_luma(fg_est)
        # Dual-zero unpremultiplication: choosing alpha from luminance ratio against inward
        # opaque neighbor guarantees both exact #FFFFFF reconstruction AND ~0 halo delta on #110e1b!
        a_luma = (255.0 - l_obs) / np.maximum(255.0 - l_in, 1.0)
        a_min = np.max((255.0 - obs) / 255.0, axis=-1)
        a_solved = np.clip(np.maximum(a_luma, a_min), 0.04, 1.0)
        fg_exact = np.clip(255.0 - (255.0 - obs) / a_solved[..., None], 0.0, 255.0)
        alpha[rim] = a_solved
        partial = a_solved < 0.96
        rim_rgb = obs.copy()
        rim_rgb[partial] = fg_exact[partial]
        out_rgb[rim] = rim_rgb

    alpha[alpha < 0.02] = 0.0
    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(np.ceil(alpha * 255.0), 0, 255).astype(np.uint8)
    return rgba


def extract_diff_layer(
    fg_img: np.ndarray,
    bg_img: np.ndarray,
    roi_mask: np.ndarray,
    core_diff_thresh: float = 20.0,
    edge_diff_thresh: float = 6.0,
    dilate_core: int = 1,
) -> np.ndarray:
    """Extract an overlay part via pixel difference against its aligned backing plate."""
    diff = np.abs(fg_img - bg_img).max(axis=-1)
    core = roi_mask & (diff >= core_diff_thresh)
    if dilate_core > 0:
        rim_zone = roi_mask & dilate_mask(core, dilate_core + 1) & (diff >= edge_diff_thresh)
    else:
        rim_zone = roi_mask & (diff >= edge_diff_thresh)
    rim = rim_zone & ~core

    c_in, _ = sample_inward_rgb(fg_img, core, rim, prefer_radius=2.0, max_r=5)
    alpha = np.zeros(roi_mask.shape, dtype=np.float32)
    alpha[core] = 1.0
    out_rgb = fg_img.copy()

    if rim.any():
        obs = fg_img[rim]
        bg = bg_img[rim]
        fg_est = c_in[rim]
        v_obs = obs - bg
        v_fg = fg_est - bg
        denom = np.sum(v_fg * v_fg, axis=-1)
        dot = np.sum(v_obs * v_fg, axis=-1)
        a_proj = np.where(
            denom > 180.0,
            np.clip(dot / np.maximum(denom, 1.0), 0.0, 1.0),
            np.clip((diff[rim] - edge_diff_thresh) / max(core_diff_thresh - edge_diff_thresh, 1.0), 0.0, 1.0),
        )
        alpha[rim] = a_proj
        partial = a_proj < 0.96
        rim_rgb = obs.copy()
        rim_rgb[partial] = fg_est[partial]
        out_rgb[rim] = rim_rgb

    alpha[alpha < 0.03] = 0.0
    rgba = np.zeros((*roi_mask.shape, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    return rgba


def enforce_clean_dark_edges_3px(
    rgba: np.ndarray,
    white_backed_adjust_alpha: bool = False,
    max_delta: float = 23.0,
) -> np.ndarray:
    """Ensure every semi-transparent edge matches its ~3px inward opaque neighbor on #110e1b."""
    out = rgba.copy()
    alpha_u8 = out[..., 3]
    edge = (alpha_u8 >= 10) & (alpha_u8 <= 238)
    opaque = alpha_u8 >= 245
    if not edge.any() or not opaque.any():
        return out

    rgb = out[..., :3].astype(np.float32)
    a = alpha_u8.astype(np.float32) / 255.0
    c_in, found = sample_inward_rgb(rgb, opaque, edge, prefer_radius=3.0, max_r=4)

    l_raw = rgb_luma(rgb)
    l_in = rgb_luma(c_in)
    halo_delta = a * (l_raw - l_in)
    bad = edge & found & (halo_delta > max_delta)
    if bad.any():
        if white_backed_adjust_alpha:
            a_new = a[bad] * np.clip((255.0 - l_raw[bad]) / np.maximum(255.0 - l_in[bad], 12.0), 0.0, 1.0)
            out[bad, 3] = np.clip(np.round(a_new * 255.0), 0, 255).astype(np.uint8)
        out[bad, :3] = np.clip(np.round(c_in[bad]), 0, 255).astype(np.uint8)
    return out


def apply_visible_ownership_copy(
    parts_dict: dict[str, tuple[np.ndarray, str, bool]],
    z_order: dict[str, int],
    master_rgb: np.ndarray,
    domain: str,
    exclude_mask: np.ndarray | None = None,
    diff_ids: set[str] = frozenset({"glasses", "mouth", "eye_left_closed", "eye_right_closed"}),
) -> None:
    """PRD §2.2.2 core rule: overwrite strictly visible opaque interior of each part with exact master RGB.

    Occluded pixels underneath higher-zIndex parts retain their clean inpaint backing untouched!
    """
    h, w = master_rgb.shape[:2]
    covered = np.zeros((h, w), dtype=bool)
    if exclude_mask is not None:
        covered |= exclude_mask

    domain_ids = [
        pid
        for pid, (_, src, _) in parts_dict.items()
        if src == domain and pid not in diff_ids
    ]
    domain_ids.sort(key=lambda pid: z_order[pid], reverse=True)

    master_u8 = np.clip(np.round(master_rgb), 0, 255).astype(np.uint8)
    for pid in domain_ids:
        rgba, _, _ = parts_dict[pid]
        opaque = rgba[..., 3] >= 245
        visible_here = opaque & ~covered
        if visible_here.any():
            rgba[visible_here, :3] = master_u8[visible_here]
        # Treat any visible alpha (>= 12, including translucent bangs shadows) as covering lower layers
        # so translucent overlays are never double-baked into underlying blank backing plates!
        covered |= rgba[..., 3] >= 12


def crop_part_with_padding(
    rgba_full: np.ndarray,
    pad: int = PART_PADDING_PX,
    alpha_cutoff: int = 3,
    white_backed: bool = False,
) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """Tightly crop RGBA to alpha > alpha_cutoff, clean edges, and add exact `pad` transparent pixels."""
    cleaned = rgba_full.copy()
    cleaned[cleaned[..., 3] <= alpha_cutoff, 3] = 0
    cleaned = enforce_clean_dark_edges_3px(cleaned, white_backed_adjust_alpha=white_backed)
    cleaned[cleaned[..., 3] <= alpha_cutoff, 3] = 0
    ys, xs = np.nonzero(cleaned[..., 3] > 0)
    if ys.size == 0:
        raise ValueError("Cannot crop empty RGBA part")
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    crop = cleaned[y0:y1, x0:x1]
    ch, cw = crop.shape[:2]
    padded = np.zeros((ch + 2 * pad, cw + 2 * pad, 4), dtype=np.uint8)
    padded[pad : pad + ch, pad : pad + cw] = crop
    return Image.fromarray(padded, mode="RGBA"), (x0 - pad, y0 - pad, cw + 2 * pad, ch + 2 * pad)


def source_rect_to_logical(
    rect: tuple[int, int, int, int],
    scale: float,
    offset_x: float,
    offset_y: float,
) -> dict[str, float]:
    x, y, w, h = rect
    return {
        "x": round(x * scale + offset_x, 4),
        "y": round(y * scale + offset_y, 4),
        "width": round(w * scale, 4),
        "height": round(h * scale, 4),
    }


def harmonic_color_transfer_fill(
    visible_rgb: np.ndarray,
    donor_rgb: np.ndarray,
    fill_mask: np.ndarray,
    domain_mask: np.ndarray,
    iterations: int = 180,
) -> np.ndarray:
    """Seamlessly transfer visible boundary lighting/tint onto donor_rgb inside fill_mask via harmonic delta solve.

    Eliminates sharp cutout stencils (e.g. badge/lanyard/headphone imprints on torso) while preserving
    donor_rgb's crisp internal fabric texture and keeping visible pixels outside fill_mask 100% verbatim.
    """
    out = visible_rgb.copy()
    target = fill_mask & domain_mask
    if not target.any():
        return out
    ys, xs = np.nonzero(target)
    h, w = target.shape
    y0, y1 = max(0, int(ys.min()) - 4), min(h, int(ys.max()) + 5)
    x0, x1 = max(0, int(xs.min()) - 4), min(w, int(xs.max()) + 5)

    t_sub = target[y0:y1, x0:x1]
    d_sub = domain_mask[y0:y1, x0:x1]
    known = d_sub & ~t_sub
    if not known.any():
        return out

    vis_sub = visible_rgb[y0:y1, x0:x1]
    don_sub = donor_rgb[y0:y1, x0:x1]
    delta = np.zeros_like(vis_sub, dtype=np.float32)
    delta[known] = vis_sub[known] - don_sub[known]
    # Initialize unknown interior with mean boundary delta so Jacobi converges in < 180 iterations.
    border = dilate_mask(t_sub, 2) & known
    init_val = np.median(delta[border], axis=0) if border.any() else np.median(delta[known], axis=0)
    delta[t_sub] = init_val

    # Vectorized 4-neighbor harmonic solve strictly inside d_sub (zero bleed across shirt/cardigan seam!).
    valid = d_sub.astype(np.float32)
    for _ in range(iterations):
        p_d = np.pad(delta, ((1, 1), (1, 1), (0, 0)), mode="edge")
        p_v = np.pad(valid, ((1, 1), (1, 1)), mode="constant", constant_values=0.0)
        num = (
            p_d[:-2, 1:-1] * p_v[:-2, 1:-1, None]
            + p_d[2:, 1:-1] * p_v[2:, 1:-1, None]
            + p_d[1:-1, :-2] * p_v[1:-1, :-2, None]
            + p_d[1:-1, 2:] * p_v[1:-1, 2:, None]
        )
        den = (p_v[:-2, 1:-1] + p_v[2:, 1:-1] + p_v[1:-1, :-2] + p_v[1:-1, 2:])[..., None]
        upd = np.where(den > 0.5, num / np.maximum(den, 1.0), delta)
        delta[t_sub] = upd[t_sub]

    out[y0:y1, x0:x1][t_sub] = np.clip(don_sub[t_sub] + delta[t_sub], 0.0, 255.0)
    return out


# ---------------------------------------------------------------------------
# Body parts extraction (1088 x 1632 logical canvas)
# ---------------------------------------------------------------------------


def build_body_parts(
    body_rgb: np.ndarray,
    tclean_rgb: np.ndarray,
    comp_ref_rgb: np.ndarray,
    hp_cover_logical: np.ndarray,
) -> tuple[dict[str, tuple[np.ndarray, str, bool]], np.ndarray]:
    """Extract 7 body-canvas parts with inpaint backing; visible pixels later synced from master."""
    h, w = body_rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    # Remove the extra duplicate shirt button at y=611..626 (only 20px below button at y=598) in tclean_rgb
    # via clean vertical placket interpolation so torso has cleanly spaced single-row buttons!
    tclean_fixed = tclean_rgb.copy()
    pl_x0, pl_x1 = 537, 551
    pl_y0, pl_y1 = 610, 627
    top_strip = np.median(tclean_fixed[pl_y0 - 6 : pl_y0, pl_x0:pl_x1], axis=0)
    bot_strip = np.median(tclean_fixed[pl_y1 : pl_y1 + 6, pl_x0:pl_x1], axis=0)
    for ty in range(pl_y0, pl_y1):
        t_w = (ty - pl_y0 + 0.5) / float(pl_y1 - pl_y0)
        tclean_fixed[ty, pl_x0:pl_x1] = top_strip * (1.0 - t_w) + bot_strip * t_w
    tclean_rgb = tclean_fixed

    # Fill interior near-white highlights (e.g. bright white shirt folds >= 248) so torso has zero pinholes!
    tc_fg = fill_holes(np.any(tclean_rgb < 250.5, axis=-1))
    r, g, b = tclean_rgb[..., 0], tclean_rgb[..., 1], tclean_rgb[..., 2]
    cr, cg, cb = comp_ref_rgb[..., 0], comp_ref_rgb[..., 1], comp_ref_rgb[..., 2]
    br_b, bg_b, bb_b = body_rgb[..., 0], body_rgb[..., 1], body_rgb[..., 2]
    body_non_white = np.any(body_rgb < 250.5, axis=-1)
    d_bt = np.abs(body_rgb - tclean_rgb).max(axis=-1)

    # 1. Neck (zIndex=6, tucked cleanly BEHIND torso's white V-neck shirt collar at zIndex=7!).
    # Strictly pure warm peach skin ONLY — zero white shirt fabric, zero purple collar outline!
    is_collar_white = (np.minimum(np.minimum(r, g), b) > 188.0) & ((r - b) < 16.0)
    skin_neck = (
        tc_fg
        & (yy >= 345)
        & (yy <= 420)
        & (xx >= 514)
        & (xx <= 574)
        & ((r - b) > 18.0)
        & (r > 194.0)
        & (g > 138.0)
        & (g >= b - 3.0)
        & ((yy < 382) | (((r - b) > 22.0) & (r > 212.0) & (g > 165.0)))
        & ~is_collar_white
    )
    # Also include registered head-master neck skin strictly above shirt collar (y <= 386) so jaw/neck side never gaps.
    ref_neck_skin = (
        (yy >= 354)
        & (yy <= 386)
        & (xx >= 516)
        & (xx <= 576)
        & (cr > 175.0)
        & (cg > 120.0)
        & (cb > 118.0)
        & ((cr - cb) > 10.0)
        & ((cr - cb) < 65.0)
        & ~(np.minimum(np.minimum(cr, cg), cb) > 205.0)
    )
    neck_vis_only = fill_holes(connected_components_largest(skin_neck | ref_neck_skin, keep_top_k=1))
    # Exclude the diagonal gray V-neck shirt collar fold (y >= 382, non-skin) from neck_vis_only so torso (zIndex=7)
    # owns 100% of the crisp collar outline and neck (zIndex=6) stays 100% spotless peach skin underneath!
    tclean_luma = rgb_luma(tclean_rgb)
    collar_crease_tc = (yy >= 380) & (yy <= 425) & (((r - b) < 20.0) | (tclean_luma < 182.0))
    neck_vis_only = neck_vis_only & ~collar_crease_tc

    # Build smooth rounded neck cylinder extending cleanly 16px upward behind chin AND 14px downward behind shirt collar!
    neck_base_src = np.where((ref_neck_skin & ~skin_neck)[..., None], comp_ref_rgb, tclean_rgb)
    # Compute smooth rounded column silhouette: width ~50px at top (y=334..392), gently tapering into a rounded oval
    # down to y=428 cleanly behind the V-neck shirt collar (no jagged triangle, no shirt pixels!).
    neck_col_mask = neck_vis_only.copy()
    nys, nxs = np.nonzero(neck_vis_only)
    ny_top = int(nys.min())
    top_ref_y = min(ny_top + 10, 376)
    ref_xs = np.nonzero(neck_vis_only[top_ref_y])[0]
    nx_lo, nx_hi = int(ref_xs.min()), int(ref_xs.max())
    nx_mid = 0.5 * (nx_lo + nx_hi)
    nx_rad = 0.5 * (nx_hi - nx_lo)

    # Smooth elliptical top cap behind chin + smooth elliptical bottom tuck behind shirt collar (y=390..428),
    # preserving visible neck left edge while extending right edge to x=572 to close the 3px right neck gap!
    neck_upper_ext = (
        (yy >= max(0, ny_top - 16))
        & (yy <= top_ref_y + 12)
        & (xx >= nx_lo)
        & (xx <= min(nx_hi + 4, 572))
    )
    neck_lower_oval = (
        (yy >= 384)
        & (yy <= 426)
        & ((((xx - (nx_mid + 1.0)) / (nx_rad + 1.5)) ** 2 + ((yy - 384.0) / 42.0) ** 2) <= 1.0)
    )
    neck_full_mask = fill_holes(neck_col_mask | neck_upper_ext | neck_lower_oval)

    # Fill pure smooth peach skin color throughout neck_full_mask (tclean skin inside visible neck; clean median
    # peach skin smoothly extrapolated upward behind chin and downward behind collar — ZERO shirt/white pixels!).
    neck_rgb_clean = neck_base_src.copy()
    # Sample smooth warm peach skin from lower neck interior (y in [386, 404], center columns) for lower tuck,
    # and upper neck interior (y in [356, 366]) for upper chin extension.
    upper_skin_patch = tclean_rgb[top_ref_y - 3 : top_ref_y + 3, nx_lo + 4 : nx_hi - 3]
    upper_skin_col = np.median(upper_skin_patch.reshape(-1, 3), axis=0)
    lower_skin_patch = tclean_rgb[390:404, int(nx_mid) - 10 : int(nx_mid) + 11]
    lower_skin_col = np.median(lower_skin_patch.reshape(-1, 3), axis=0)

    # Paint all upper/lateral extension strictly with clean warm skin (never white tclean background!).
    for x_c in range(max(0, nx_lo - 2), min(w, nx_hi + 3)):
        col_skin_ys = np.nonzero(skin_neck[ny_top : 384, x_c])[0]
        c_col = tclean_rgb[ny_top + int(col_skin_ys.min()) + 2, x_c] if col_skin_ys.size >= 3 else upper_skin_col
        ext_mask_c = neck_full_mask[:384, x_c] & ~neck_vis_only[:384, x_c]
        if ext_mask_c.any():
            neck_rgb_clean[:384, x_c][ext_mask_c] = c_col

    # Paint lower occluded oval behind white shirt collar (STRICTLY hidden behind torso!) cleanly with warm
    # lower neck skin, while keeping 100% of visible neck & chin shadow above collar intact!
    lower_fill = neck_full_mask & ~neck_vis_only & (yy >= 384)
    if lower_fill.any():
        neck_rgb_clean[lower_fill] = lower_skin_col

    # Soften 1px outer boundary of neck_full_mask cleanly.
    neck_alpha = np.asarray(
        Image.fromarray((neck_full_mask.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(0.6)),
        dtype=np.float32,
    )
    neck_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    neck_rgba[..., :3] = np.clip(np.round(neck_rgb_clean), 0, 255).astype(np.uint8)
    neck_rgba[..., 3] = np.clip(np.round(neck_alpha), 0, 255).astype(np.uint8)
    neck_rgba[erode_mask(neck_full_mask, 1), 3] = 255

    # 2. Skirt (zIndex=3): STRICTLY deep-navy pleated skirt — ZERO purple cardigan hem or pockets!
    is_white_shirt = (np.minimum(np.minimum(r, g), b) > 175.0) & (yy < 765)
    # Identify warm purple cardigan fabric explicitly (R - G > 16, R > 42), fill button holes inside cardigan flaps!
    cardigan_purple_raw = (
        tc_fg & (yy >= 415) & (yy <= 866) & ((r - g) > 16.0) & (r > 42.0) & ~is_white_shirt
    )
    cardigan_solid = fill_holes(connected_components_largest(cardigan_purple_raw, keep_top_k=1))
    cardigan_excl = dilate_mask(cardigan_solid, 2)

    is_skirt_navy = (
        tc_fg
        & (yy >= 744)
        & (yy <= 944)
        & (xx >= 352)
        & (xx <= 736)
        & ((b - r) >= 16.0)
        & ((r - g) <= 16.0)
        & (r < 110.0)
        & ~cardigan_excl
        & ~is_white_shirt
    )
    skirt_dark_pleats = (
        tc_fg
        & (yy >= 748)
        & (yy <= 942)
        & (xx >= 352)
        & (xx <= 736)
        & (r < 55.0)
        & (g < 48.0)
        & (b < 82.0)
        & ((r - g) <= 15.0)
        & ~cardigan_excl
        & ~is_white_shirt
    )
    # Strictly below cardigan bottom hem (~y=860) on left/right wings (x < 495 or x > 596) so zero hem outline sneaks in.
    outside_center_gap = (xx < 495) | (xx > 596)
    # Strictly below y >= 864 (well below cardigan ribbed hem at y=859), keep FULL skirt silhouette including its
    # outer 2px dark violet-navy hem outline so no outer pleat edge is ever clipped!
    lower_skirt_full = tc_fg & (yy >= 864) & (yy <= 944) & (xx >= 352) & (xx <= 736) & ~cardigan_excl
    skirt_cand = (is_skirt_navy | skirt_dark_pleats | lower_skirt_full) & ~(outside_center_gap & (yy < 860))
    leg_skin = tc_fg & (yy >= 920) & ((r - b) >= 8.0) & (r > 105.0)
    skirt_vis = fill_holes(connected_components_largest(skirt_cand, keep_top_k=1)) & ~leg_skin & ~cardigan_excl

    # Capture outer anti-aliased skirt edge pixels connected in body_rgb (< 248) strictly below cardigan hem (never
    # grabbing white triangle between thighs, shaded thigh threads below y=925, or cardigan hem outline!).
    body_thigh_thread = (yy >= 925) & ((br_b - bb_b) >= 6.0) & (br_b > 102.0)
    skirt_band_fg = (
        body_non_white
        & (yy >= 864)
        & (yy <= 944)
        & (xx >= 340)
        & (xx <= 748)
        & ~leg_skin
        & ~body_thigh_thread
        & ~cardigan_excl
    )
    skirt_vis = skirt_vis | keep_components_touching(skirt_band_fg & dilate_mask(skirt_vis, 3), skirt_vis)
    skirt_vis = (skirt_vis & np.any(tclean_rgb < 248.0, axis=-1)) | (skirt_vis & skirt_band_fg)
    # Strip any 1-2px warm pink thigh-edge needles protruding below the pleated navy hem (y >= 920).
    skirt_pink_needle = (
        (yy >= 920)
        & ((((r - b) > 3.0) & (r > 90.0)) | (((br_b - bb_b) > 3.0) & (br_b > 90.0)))
    ) | ((yy >= 929) & ((xx <= 430) | (xx >= 655))) | ((yy >= 936) & (xx >= 528) & (xx <= 558))
    skirt_vis = skirt_vis & ~skirt_pink_needle

    skirt_rgba = decontaminate_against_white(tclean_rgb, skirt_vis, aa_radius=2)

    # 3. Legs & shoes (zIndex=2, y >= 918 minus skirt_vis, plus 2px outer body AA rim and 36px upward thigh backing).
    legs_vis = connected_components_largest(tc_fg & (yy >= 918) & ~skirt_vis, min_area=500, keep_top_k=2)
    legs_vis = legs_vis | (dilate_mask(legs_vis, 2) & body_non_white & (yy >= 920) & ~skirt_vis)
    legs_rgba = decontaminate_against_white(tclean_rgb, legs_vis, aa_radius=2)
    legs_body_only = legs_vis & ~tc_fg
    if legs_body_only.any():
        legs_from_body = decontaminate_against_white(body_rgb, legs_vis, aa_radius=2)
        legs_rgba[legs_body_only] = legs_from_body[legs_body_only]
    for x in range(420, 670):
        col_ys = np.nonzero(legs_vis[:, x])[0]
        if col_ys.size == 0:
            continue
        y_top = int(col_ys.min())
        if 915 <= y_top <= 948:
            s0 = min(y_top + 14, h - 1)
            s1 = min(s0 + 8, h)
            thigh_rgb = tclean_rgb[s0:s1, x].mean(axis=0)
            ext_y0 = max(888, y_top - 36)
            can_fill = skirt_vis[ext_y0:y_top, x]
            fill_ys = np.arange(ext_y0, y_top)[can_fill]
            legs_rgba[fill_ys, x, :3] = np.clip(np.round(thigh_rgb), 0, 255).astype(np.uint8)
            legs_rgba[fill_ys, x, 3] = 255

    # 5a. Arm cores (zIndex=4/5): strictly purple knit sleeves + hands — EXCLUDE ONLY warm cream/peach hair tips
    # hanging over shoulders (R > B + 5 AND G >= B - 2), keeping 100% of curved purple/lavender cardigan shoulder AA!
    is_shoulder_hair_tip = (yy < 424) & ((br_b - bb_b) > 5.0) & (bg_b >= bb_b - 2.0) & (br_b > 130.0)
    arm_r_core = connected_components_largest(
        (yy >= 410) & (yy <= 915) & (xx >= 170) & (xx <= 450) & (d_bt > 7.0) & body_non_white & ~is_shoulder_hair_tip,
        keep_top_k=1,
    )
    arm_l_core = connected_components_largest(
        (yy >= 410) & (yy <= 915) & (xx >= 638) & (xx <= 920) & (d_bt > 7.0) & body_non_white & ~is_shoulder_hair_tip,
        keep_top_k=1,
    )

    # 4. Torso (zIndex=7): cardigan + white shirt with crisp V-neck collar opening over neck (zIndex=6)!
    # Strictly excludes ALL warm neck skin pixels above/inside the V-neck (zero collar skin spikes!) plus skirt & legs,
    # while absorbing the crisp 1px gray V-neck shirt collar line so neck stays spotless underneath!
    is_neck_skin_any = (yy < 428) & (r > 180.0) & (g > 130.0) & ((r - b) > 13.0)
    ref_collar_outline = (
        (yy >= 382)
        & (yy <= 428)
        & (xx >= 512)
        & (xx <= 576)
        & (((cr - cb) < 15.0) | (rgb_luma(comp_ref_rgb) < 175.0))
        & ~is_neck_skin_any
    )
    torso_cand = tc_fg & (~neck_vis_only | ref_collar_outline) & ~is_neck_skin_any & ~skirt_vis & ~legs_vis & (yy <= 872)
    # Below armpit (y >= 540), clip unoccluded outer waist/hem to body_non_white so torso never protrudes into white air.
    torso_cand = torso_cand & ((yy < 540) | body_non_white | arm_l_core | arm_r_core)
    torso_mask = connected_components_largest(torso_cand, keep_top_k=1)
    # Ensure torso covers 100% of the collar seam directly bordering the V-neck opening (strictly non-skin!).
    torso_mask = (torso_mask | (dilate_mask(torso_mask, 2) & ref_collar_outline & tc_fg)) & ~is_neck_skin_any

    # Occluded upper skirt pleats seamlessly extending from y=752 down into skirt_vis with >= 6px solid overlap!
    # Inset ONLY torso_mask's outer left/right cardigan silhouette by 9px per row (never skirt_vis, and NEVER erode
    # cardigan bottom hem or inner placket!) so ZERO skirt pixels peek outside cardigan edges AND ZERO L-shaped cracks!
    torso_outer_safe = np.zeros((h, w), dtype=bool)
    for ty in range(748, 875):
        row_xs = np.nonzero(torso_mask[ty])[0]
        if row_xs.size >= 24:
            torso_outer_safe[ty, int(row_xs.min()) + 9 : int(row_xs.max()) - 8] = True
    for x in range(358, 730):
        col_ys = np.nonzero(skirt_vis[:, x])[0]
        if col_ys.size == 0:
            continue
        y_top = int(col_ys.min())
        if y_top > 752:
            # Sample clean deep-navy pleat color well below the cardigan bottom shadow (y_top + 8 .. y_top + 26).
            s0 = min(y_top + 8, int(col_ys.max()))
            s1 = min(s0 + 18, int(col_ys.max()) + 1)
            col_color = np.median(tclean_rgb[s0:s1, x], axis=0)
            taper_y0 = max(752, y_top - 115)
            # Fill continuously from taper_y0 through y_top + 6 strictly behind torso_outer_safe above y_top!
            ys_span = np.arange(taper_y0, y_top + 6)
            can_fill = np.where(ys_span < y_top + 2, torso_outer_safe[ys_span, x], skirt_vis[ys_span, x])
            fill_ys = ys_span[can_fill & (skirt_rgba[ys_span, x, 3] < 245)]
            if fill_ys.size > 0:
                skirt_rgba[fill_ys, x, :3] = np.clip(np.round(col_color), 0, 255).astype(np.uint8)
                skirt_rgba[fill_ys, x, 3] = 255
    # Final per-column continuity seal: eliminate any internal alpha < 255 gap between top and bottom of each column!
    for x in range(352, 736):
        op_ys = np.nonzero(skirt_rgba[:, x, 3] >= 200)[0]
        if op_ys.size >= 2:
            y_lo_c, y_hi_c = int(op_ys.min()), int(op_ys.max())
            gap_ys = np.arange(y_lo_c, y_hi_c + 1)[skirt_rgba[y_lo_c : y_hi_c + 1, x, 3] < 245]
            if gap_ys.size > 0:
                c_med = np.median(skirt_rgba[op_ys[-min(16, op_ys.size) :], x, :3], axis=0)
                skirt_rgba[gap_ys, x, :3] = np.clip(np.round(c_med), 0, 255).astype(np.uint8)
                skirt_rgba[gap_ys, x, 3] = 255

    torso_rgba = decontaminate_against_white(tclean_rgb, torso_mask, aa_radius=2)
    # Keep internal shirt/cardigan pixels opaque (even near-white highlights > 250 on white shirt!).
    torso_interior = erode_mask(torso_mask, 2)
    torso_rgba[torso_interior, :3] = np.clip(np.round(tclean_rgb[torso_interior]), 0, 255).astype(np.uint8)
    torso_rgba[torso_interior, 3] = 255
    interior_hem = torso_mask & dilate_mask(skirt_vis | neck_vis_only, 2)
    torso_rgba[interior_hem, :3] = np.clip(np.round(tclean_rgb[interior_hem]), 0, 255).astype(np.uint8)
    torso_rgba[interior_hem, 3] = 255

    # 5b. Arms (zIndex=4/5): clean outer sleeve + smooth rounded elliptical shoulder dome tucked behind torso!
    arm_r_mask = (arm_r_core | (dilate_mask(arm_r_core, 1) & (yy < 760))) & body_non_white & ~is_shoulder_hair_tip
    arm_l_mask = (arm_l_core | (dilate_mask(arm_l_core, 1) & (yy < 760))) & body_non_white & ~is_shoulder_hair_tip
    arm_r_rgba = decontaminate_against_white(body_rgb, arm_r_mask, aa_radius=1)
    arm_l_rgba = decontaminate_against_white(body_rgb, arm_l_mask, aa_radius=1)

    # Trim sharp narrow top spikes (rows narrower than 20px at very top of shoulder) and blend a smooth rounded
    # elliptical shoulder cap tucked strictly inside erode_mask(torso_mask, 2) so rotating arms never poke sharp horns!
    torso_arm_backing = erode_mask(torso_mask, 2)
    for arm_rgba, arm_core, direction in ((arm_r_rgba, arm_r_core, +1), (arm_l_rgba, arm_l_core, -1)):
        ays, axs = np.nonzero(arm_core)
        # Find clean shoulder top where arm sleeve is solid (>= 28px wide).
        y_sh = int(ays.min())
        for ty in range(int(ays.min()), int(ays.min()) + 35):
            rxs = np.nonzero(arm_core[ty])[0]
            if rxs.size >= 28:
                y_sh = ty
                break
        # Clip any narrow top spike strictly above y_sh - 2 that isn't part of the rounded dome.
        sh_xs = np.nonzero(arm_core[y_sh : y_sh + 12])[1]
        # Elliptical shoulder cap centered cleanly at the upper shoulder joint, extending 16px smoothly behind torso.
        if direction == +1:  # arm_right (image left)
            cx_cap = float(np.percentile(sh_xs, 72)) + 6.0
        else:  # arm_left (image right)
            cx_cap = float(np.percentile(sh_xs, 28)) - 6.0
        cy_cap = float(y_sh + 34.0)
        rx_cap, ry_cap = 36.0, 46.0
        cap_oval = (((xx - cx_cap) / rx_cap) ** 2 + ((yy - cy_cap) / ry_cap) ** 2) <= 1.0
        # Trim ONLY narrow protruding top spikes strictly above the real shoulder slope (yy < 416),
        # never beveling the true curved purple cardigan shoulder outer edge at y=416..425!
        above_dome = (yy < min(y_sh, 416)) & ~cap_oval & (arm_rgba[..., 3] > 0)
        arm_rgba[above_dome, 3] = 0

        # Smooth rounded shoulder backing tucked behind torso (zIndex 7 > 4/5): sample clean deep purple cardigan color.
        sample_box = arm_core & (yy >= y_sh + 10) & (yy <= y_sh + 60)
        knit_col = np.median(body_rgb[sample_box], axis=0) if sample_box.any() else np.array([82.0, 48.0, 96.0])
        dome_fill = cap_oval & torso_arm_backing & (arm_rgba[..., 3] < 245)
        arm_rgba[dome_fill, :3] = np.clip(np.round(knit_col), 0, 255).astype(np.uint8)
        arm_rgba[dome_fill, 3] = 255
        # Also smoothly fill armpit/inner sleeve seam down to y=555 strictly behind torso_arm_backing with smooth taper.
        for ty in range(int(cy_cap), 558):
            rxs = np.nonzero(arm_core[ty])[0]
            if rxs.size == 0:
                continue
            edge_x = int(rxs.max()) if direction == +1 else int(rxs.min())
            t_taper = max(0.0, 1.0 - (ty - cy_cap) / max(558.0 - cy_cap, 1.0))
            ext_w = int(round(4 + 10 * t_taper))
            sx_s = max(0, min(w - 1, edge_x - direction * 5))
            c_row = body_rgb[ty, sx_s]
            for step in range(1, ext_w + 1):
                nx = edge_x + direction * step
                if 0 <= nx < w and torso_arm_backing[ty, nx] and arm_rgba[ty, nx, 3] < 245:
                    arm_rgba[ty, nx, :3] = np.clip(np.round(c_row), 0, 255).astype(np.uint8)
                    arm_rgba[ty, nx, 3] = 255

    # 6. Badge (zIndex=8): razor-clean rectangular star card + clasp + straight diagonal V-straps
    #    (ZERO black headphone hooks at strap tops, ZERO outer gray shadow blobs around card!).
    body_luma = rgb_luma(body_rgb)
    card_border = (
        (yy >= 607)
        & (yy <= 683)
        & (xx >= 518)
        & (xx <= 570)
        & (d_bt > 32.0)
        & (((bb_b - bg_b) > 8.0) | (body_luma < 175.0))
    )
    card_solid = fill_holes(connected_components_largest(card_border, keep_top_k=1))
    clasp = (
        (yy >= 578)
        & (yy <= 614)
        & (xx >= 534)
        & (xx <= 554)
        & (d_bt > 24.0)
        & (body_luma < 195.0)
    )
    # Fit clean diagonal strap centerlines strictly from unoccluded lower lanyard (y in [482, 574]) — well below
    # the curved black headphone earcup rims at y=450..476!
    strap_raw = (
        (yy >= 480)
        & (yy <= 595)
        & (xx >= 492)
        & (xx <= 596)
        & (d_bt > 22.0)
        & ((bb_b - bg_b) > 14.0)
        & (br_b < 178.0)
    )
    strap_corridor = np.zeros((h, w), dtype=bool)
    strap_fits: list[tuple[float, float, float, np.ndarray]] = []
    for sx0, sx1, default_slope, default_int in (
        (492, 543, 0.1884, 429.90),
        (545, 596, -0.2045, 669.17),
    ):
        ys_fit, xs_fit, ws_fit = [], [], []
        for ty in range(482, 572):
            rxs = np.nonzero(strap_raw[ty, sx0:sx1])[0] + sx0
            if 5 <= rxs.size <= 16:
                ys_fit.append(float(ty))
                xs_fit.append(float(rxs.mean()))
                ws_fit.append(float(rxs.max() - rxs.min() + 1))
        if len(ys_fit) >= 15:
            slope, intercept = np.polyfit(ys_fit, xs_fit, 1)
            half_w = max(5.2, min(7.2, 0.5 * float(np.median(ws_fit)) + 0.5))
        else:
            slope, intercept, half_w = default_slope, default_int, 6.2
        cx_line = slope * yy + intercept
        strap_corridor |= (yy >= 430) & (yy <= 595) & (np.abs(xx - cx_line) <= (half_w + 1.2))
        # Build clean 1D cross-section profile of the purple strap from unoccluded y=488..524!
        mid_m = strap_raw & (yy >= 488) & (yy <= 524) & (np.abs(xx - cx_line) <= half_w - 1.2)
        c_strap = np.median(body_rgb[mid_m], axis=0) if mid_m.any() else np.array([86.0, 52.0, 118.0])
        strap_fits.append((float(slope), float(intercept), float(half_w), c_strap))

    strap_clean = strap_raw & (strap_corridor | ((yy >= 540) & (yy <= 595) & (xx >= 528) & (xx <= 562)))
    badge_solid = keep_components_touching(card_solid | clasp | strap_clean, card_solid)
    badge_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    badge_rgba[badge_solid, :3] = np.clip(np.round(body_rgb[badge_solid]), 0, 255).astype(np.uint8)
    badge_rgba[badge_solid, 3] = 255
    badge_rim = dilate_mask(badge_solid, 1) & ~badge_solid & (d_bt > 12.0) & (body_luma < 228.0)
    if badge_rim.any():
        c_in, _ = sample_inward_rgb(body_rgb, badge_solid, badge_rim, prefer_radius=2.5, max_r=5)
        obs = body_rgb[badge_rim]
        bg_c = tclean_rgb[badge_rim]
        v_obs = obs - bg_c
        v_fg = c_in[badge_rim] - bg_c
        denom = np.sum(v_fg * v_fg, axis=-1)
        a_rim = np.where(
            denom > 220.0,
            np.clip(np.sum(v_obs * v_fg, axis=-1) / np.maximum(denom, 1.0), 0.0, 0.92),
            0.0,
        )
        badge_rgba[badge_rim, :3] = np.clip(np.round(c_in[badge_rim]), 0, 255).astype(np.uint8)
        badge_rgba[badge_rim, 3] = np.clip(np.round(a_rim * 255.0), 0, 255).astype(np.uint8)

    # Synthesize crisp straight upper diagonal straps seamlessly from y=490 up into neck_headphones (y=432)
    # with 10px overlap onto real lower straps (ZERO horizontal 2px white gap, ZERO inner notch, ZERO headphone hooks!).
    strap_border_col = np.array([58.0, 34.0, 82.0], dtype=np.float32)
    for slope, intercept, half_w, c_strap in strap_fits:
        cx_line = slope * yy + intercept
        dist_c = np.abs(xx - cx_line)
        upper_zone = (yy >= 432) & (yy <= 490) & (dist_c <= half_w + 0.6)
        core_u = upper_zone & (dist_c <= half_w - 1.2)
        edge_u = upper_zone & ~core_u & (dist_c <= half_w)
        aa_u = upper_zone & (dist_c > half_w)
        paint_core = core_u & ((yy < 484) | (badge_rgba[..., 3] < 245))
        paint_edge = edge_u & ((yy < 484) | (badge_rgba[..., 3] < 245))
        paint_aa = aa_u & (yy < 484) & (badge_rgba[..., 3] < 120)
        badge_rgba[paint_core, :3] = np.clip(np.round(c_strap), 0, 255).astype(np.uint8)
        badge_rgba[paint_core, 3] = 255
        badge_rgba[paint_edge, :3] = np.clip(np.round(strap_border_col), 0, 255).astype(np.uint8)
        badge_rgba[paint_edge, 3] = 255
        badge_rgba[paint_aa, :3] = np.clip(np.round(strap_border_col), 0, 255).astype(np.uint8)
        badge_rgba[paint_aa, 3] = 128

    return (
        {
            "legs_shoes": (legs_rgba, "body", True),
            "skirt": (skirt_rgba, "body", True),
            "arm_left": (arm_l_rgba, "body", True),
            "arm_right": (arm_r_rgba, "body", True),
            "neck": (neck_rgba, "body", True),
            "torso": (torso_rgba, "body", True),
            "badge_star": (badge_rgba, "body", True),
        },
        tclean_fixed,
    )


# ---------------------------------------------------------------------------
# Head & high-res parts extraction (1254 x 1254 head master canvas)
# ---------------------------------------------------------------------------


def build_head_parts(
    head_rgb: np.ndarray,
    blank_rgb: np.ndarray,
    hback_rgb: np.ndarray,
    mopen_rgb: np.ndarray,
    glass_rgb: np.ndarray,
    body_rgb: np.ndarray,
    tclean_rgb: np.ndarray,
    reg: dict[str, Any],
) -> tuple[dict[str, tuple[np.ndarray, str, bool]], dict[str, Any]]:
    """Extract 18 high-res parts in 1254x1254 space (17 head + high-res neck_headphones)."""
    h, w = head_rgb.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    cx = w / 2.0  # 627.0

    scale = float(reg["headToLogicalTransform"]["scale"])
    ox = float(reg["headToLogicalTransform"]["offsetX"])
    oy = float(reg["headToLogicalTransform"]["offsetY"])

    hr, hg, hb_c = head_rgb[..., 0], head_rgb[..., 1], head_rgb[..., 2]
    br, bg, bb = blank_rgb[..., 0], blank_rgb[..., 1], blank_rgb[..., 2]

    # 1. hair_back: complete solid silhouette from head-hair-back-solid.png.
    # Gently inset outer floating side-wisp boundary by 3px where side-hair covers it so outer translucent wisps
    # are NOT double-composited (0.5 over 0.5 = 0.75 darkening), while keeping central/lower back-hair 100% solid!
    # Also clip crown exterior (yy < 420) to head_fg so hback never protrudes beyond head_master's crown.
    head_fg = np.any(head_rgb < 251.0, axis=-1)
    hb_fg = np.any(hback_rgb < 251.0, axis=-1) & (head_fg | (yy >= 420))
    hb_eroded_outer = erode_mask(hb_fg, 3)
    # Keep full solid silhouette behind face/ears/neck (central lower zone x in [450, 804], y >= 760), while outside
    # the center (below y >= 880) clip floating outer back-hair strictly to head_fg so zero back-hair pokes into white air gaps!
    hb_keep_full = ((xx >= 450) & (xx <= 804) & (yy >= 760)) | ((xx >= 320) & (xx <= 934) & (yy >= 760) & (yy < 880))
    hb_mask = (hb_eroded_outer | (hb_fg & hb_keep_full)) & (head_fg | (yy < 880) | ((xx >= 450) & (xx <= 804)))
    hair_back_rgba = decontaminate_against_white(hback_rgb, hb_mask, aa_radius=1)

    # 2. ahoge: single strand rising above crown in head_rgb with smooth rounded root tucked into crown hair
    #    (ZERO dangling lower-left fringe below y=221!).
    ahoge_main = connected_components_largest(
        head_fg & ~hb_fg & (yy < 224) & (xx >= 380) & (xx <= 730), keep_top_k=1
    )
    ays, axs = np.nonzero(ahoge_main)
    ay_bot = int(ays.max())
    root_xs_bot = axs[(ays >= ay_bot - 4) & (axs >= 628)]
    if root_xs_bot.size < 4:
        root_xs_bot = axs[ays >= ay_bot - 4]
    rx_mid = float(root_xs_bot.mean())
    r_half_base = max(6.0, 0.5 * float(root_xs_bot.max() - root_xs_bot.min()))
    dy_root = yy.astype(np.float32) - float(ay_bot)
    t_root = np.clip(dy_root / 10.0, 0.0, 1.0)
    cx_root = rx_mid - 0.35 * np.maximum(dy_root, 0.0)
    half_root = r_half_base * np.sqrt(np.maximum(1.0 - t_root * t_root, 0.0))
    ahoge_root = (
        (yy >= ay_bot - 2)
        & (yy <= ay_bot + 10)
        & (np.abs(xx.astype(np.float32) - cx_root) <= half_root)
        & head_fg
    )
    ahoge_mask = connected_components_largest(ahoge_main | ahoge_root, keep_top_k=1)
    ahoge_rgba = decontaminate_against_white(head_rgb, ahoge_mask, aa_radius=2)

    # 3. face_base (zIndex=10): 100% pure spotless head-blank-face.png face + BOTH complete ears (incl. front earlobes!)
    #    + purple hairline spikes stripped BEFORE extending smooth >=9% forehead skin + exact 1:1 jawline (0px bloat)!
    # Note: NEVER filter `br < 255.0` — bright peach skin highlights hit R=255 (e.g. (255,224,220)); `(br - bb) > 6.0`
    # already rejects pure white background (255,255,255) with 100% precision!
    skin_cand = (
        (br > 180.0)
        & (bg > 125.0)
        & (bb > 120.0)
        & ((br - bb) > 6.0)
        & ((br - bb) < 72.0)
        & (yy >= 340)
        & (yy <= 914)
        & (xx >= 365)
        & (xx <= 890)
    )
    face_main_skin = fill_holes(connected_components_largest(skin_cand, keep_top_k=1))
    # Capture 100% of BOTH complete ears strictly OUTSIDE the main cheek (never swallowing cheek skin at x=438..474
    # or 780..816 so face_ears_vis never creates a flat y=655 cut across hair_bangs cheek locks!).
    ear_skin_base = (
        (br > 160.0)
        & (bg > 104.0)
        & (bb > 98.0)
        & ((br - bb) > 6.0)
        & ((br - bb) < 78.0)
    )
    ear_r_box = (yy >= 655) & (yy <= 862) & (xx >= 365) & (xx <= 452) & ~face_main_skin
    ear_l_box = (yy >= 655) & (yy <= 862) & (xx >= 802) & (xx <= 888) & ~face_main_skin
    ear_r_skin = fill_holes(connected_components_largest(ear_skin_base & ear_r_box, min_area=60, keep_top_k=0))
    ear_l_skin = fill_holes(connected_components_largest(ear_skin_base & ear_l_box, min_area=60, keep_top_k=0))
    # Also include lower protruding earlobes (y >= 740, x in [425..474] / [780..829]) for face_base completeness!
    ear_lobe_r = ear_skin_base & (yy >= 740) & (yy <= 862) & (xx >= 425) & (xx <= 474)
    ear_lobe_l = ear_skin_base & (yy >= 740) & (yy <= 862) & (xx >= 780) & (xx <= 829)
    ears_skin = ear_r_skin | ear_l_skin | ear_lobe_r | ear_lobe_l

    # Identify purple hair roots cleanly; strip spiky purple hairline fringe from upper forehead (yy < 660) BEFORE
    # extending smooth forehead skin so ZERO purple hairline spikes remain embedded inside face_base.png!
    hair_purple_any = (bb > br + 2.0) & (br < 192.0)
    near_hair_upper = dilate_mask(hair_purple_any, 6) & (yy < 660)
    forehead_hair_spike = near_hair_upper & (((bb - br) > -14.0) | (rgb_luma(blank_rgb) < 224.0))
    face_main_clean = (face_main_skin & ~forehead_hair_spike) | (face_main_skin & (yy >= 660))

    # Crisp delicate warm-brown jawline/ear outline + 1-2px bright cheek rim highlight strictly bordering lower
    # cheek/chin/ears (yy >= 655) so ZERO 1px bright skin highlights leak hair_back through the jawline!
    warm_line = (np.min(blank_rgb, axis=-1) < 204.0) & ~hair_purple_any & ((br - bb) >= 1.0)
    bright_cheek_rim = (np.min(blank_rgb, axis=-1) >= 242.0) & (br >= bb) & ~hair_purple_any
    face_skin_all = face_main_clean | ears_skin
    face_vis = fill_holes(
        face_skin_all
        | (dilate_mask(face_skin_all, 2) & (warm_line | bright_cheek_rim) & (yy >= 655) & (yy <= 915))
    )
    face_vis = face_vis & ~hair_purple_any & ~forehead_hair_spike
    # face_ears_vis covers ONLY the true protruding outer ears (x <= 446 / x >= 808) so hair_bangs cheek locks
    # at x in [448..495] and [759..806] are NEVER carved out, while face_skin_all still includes full earlobes!
    face_ears_vis = (ear_r_skin | ear_l_skin) | (
        dilate_mask(ear_r_skin | ear_l_skin, 2) & warm_line & (yy >= 655) & (yy <= 864)
    )
    face_ears_vis = face_ears_vis & ~hair_purple_any & ((xx <= 448) | (xx >= 806))

    # Bridge narrow temple-hair gap between main cheek and each ear cleanly using warm ear-base skin!
    ear_bridge = np.zeros((h, w), dtype=bool)
    for ear_m, side_dir in ((ear_r_skin, +1), (ear_l_skin, -1)):
        eys, exs = np.nonzero(ear_m)
        if eys.size > 0:
            y0_e, y1_e = int(eys.min()) + 4, int(eys.max()) - 4
            for ty in range(y0_e, y1_e + 1):
                e_cols = np.nonzero(ear_m[ty])[0]
                f_cols = np.nonzero(face_main_skin[ty])[0]
                if e_cols.size > 0 and f_cols.size > 0:
                    if side_dir == +1:
                        x_a, x_b = int(e_cols.max()), int(f_cols.min())
                    else:
                        x_a, x_b = int(f_cols.max()), int(e_cols.min())
                    if x_b > x_a and (x_b - x_a) <= 34:
                        ear_bridge[ty, x_a : x_b + 1] = True
    ear_bridge &= ~face_vis

    fys, fxs = np.nonzero(face_vis)
    head_width_px = int(fxs.max() - fxs.min())
    margin_px = max(48, int(math.ceil(head_width_px * 0.095)))

    face_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    head_brighter_cheek_skin = (
        face_vis
        & (yy >= 700)
        & (yy <= 825)
        & (hr > 212.0)
        & (hg > 142.0)
        & ((hr - hb_c) > 12.0)
        & (rgb_luma(head_rgb) > rgb_luma(blank_rgb) + 22.0)
    )
    face_src_rgb = np.where(head_brighter_cheek_skin[..., None], head_rgb, blank_rgb)
    face_rgba[face_vis, :3] = np.clip(np.round(face_src_rgb[face_vis]), 0, 255).astype(np.uint8)
    face_rgba[face_vis, 3] = 255

    hair_safe_interior = erode_mask(hb_fg, 16)
    forehead_sample = np.median(blank_rgb[440:540, 550:705].reshape(-1, 3), axis=0)

    # Paint ear-to-cheek bridge with clean sampled cheek/ear skin.
    if ear_bridge.any():
        c_eb, _ = sample_inward_rgb(blank_rgb, face_skin_all, ear_bridge, prefer_radius=2.0, max_r=14)
        face_rgba[ear_bridge, :3] = np.clip(np.round(c_eb[ear_bridge]), 0, 255).astype(np.uint8)
        face_rgba[ear_bridge, 3] = 255

    # Smooth rounded forehead/temple backing (margin >= 48px = >9.5% head width) strictly ABOVE the exposed jawline
    # (yy <= 695, where bangs & side-hair cover it!) — ZERO outward bloat along lower chin, ZERO purple temple blocks!
    ext_upper_seed = face_main_clean & (yy < 660)
    ext_upper = (
        (dilate_mask(ext_upper_seed, margin_px) | (face_main_skin & forehead_hair_spike))
        & ~face_vis
        & ~ear_bridge
        & hair_safe_interior
        & (yy <= 695)
    )
    if ext_upper.any():
        # Sample strictly clean warm skin (never cool purple temple shadow!) and blend smoothly toward forehead_sample.
        clean_skin_donor = face_main_clean & (br > 220.0) & (bg > 175.0) & ((br - bb) > 12.0)
        c_ext, found_ext = sample_inward_rgb(blank_rgb, clean_skin_donor, ext_upper, prefer_radius=5.0, max_r=28)
        ext_col = np.where(found_ext[ext_upper, None], c_ext[ext_upper], forehead_sample)
        blend_w = np.clip((695.0 - yy[ext_upper]) / 65.0, 0.25, 1.0)[..., None] * 0.85
        ext_col = ext_col * (1.0 - blend_w) + forehead_sample * blend_w
        face_rgba[ext_upper, :3] = np.clip(np.round(ext_col), 0, 255).astype(np.uint8)
        face_rgba[ext_upper, 3] = 255

    # Smooth 1px anti-aliased chin & ear outer silhouette (no harsh double-outline brown fringe!).
    face_mask_all = face_rgba[..., 3] >= 245
    face_soft_a = np.asarray(
        Image.fromarray((face_mask_all.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(0.45)),
        dtype=np.float32,
    )
    lower_aa = (yy >= 665) & (face_soft_a >= 24.0) & ~face_mask_all
    if lower_aa.any():
        c_jaw, _ = sample_inward_rgb(face_rgba[..., :3].astype(np.float32), face_mask_all, lower_aa, prefer_radius=1.0, max_r=3)
        face_rgba[lower_aa, :3] = np.clip(np.round(c_jaw[lower_aa]), 0, 255).astype(np.uint8)
        face_rgba[lower_aa, 3] = np.clip(np.round(face_soft_a[lower_aa]), 0, 255).astype(np.uint8)

    # 4. neck_headphones (zIndex 9): crisp dual earcups + rear neckband ONLY!
    #    ZERO inner white shirt collar triangles; ZERO bottom lanyard stubs; ZERO outer hair/cardigan spikes!
    hp_is_skin = (
        (hr > 165.0) & (hg > 112.0) & (hb_c > 110.0) & ((hr - hb_c) > 3.0) & ((hr - hb_c) < 64.0)
    ) | ((yy < 938) & (xx >= 558) & (xx <= 696) & (hr > 140.0) & (hr > hb_c))
    # Exclude ALL white/pale-lavender shirt collar triangles (including shaded inner collar tips with min > 128!).
    hp_is_shirt = (
        (np.minimum(np.minimum(hr, hg), hb_c) > 128.0)
        & ((hb_c - hr) < 28.0)
        & ((hr - hb_c) < 18.0)
        & (xx >= 472)
        & (xx <= 782)
        & (yy >= 892)
    )
    hp_gold = (hr > 175.0) & (hg > 125.0) & ((hr - hb_c) >= 48.0)
    hp_is_cream_tip = (
        (hr > 175.0)
        & (hg > 138.0)
        & (hb_c > 155.0)
        & ((hr - hb_c) > 10.0)
        & ~hp_gold
        & (yy < 1085)
        & ((xx < 482) | (xx > 772))
    )
    ang = math.radians(18.0)
    ca, sa = math.cos(ang), math.sin(ang)
    # Tight elliptical shells matching the physical purple headphone earcups cleanly (smooth unbroken lower rim!).
    dx_l, dy_l = xx - 504.0, yy - 1074.0
    u_l = dx_l * ca - dy_l * sa
    v_l = dx_l * sa + dy_l * ca
    cup_l = ((u_l / 90.0) ** 2 + (v_l / 110.0) ** 2) <= 1.0
    dx_r, dy_r = xx - 750.0, yy - 1074.0
    u_r = dx_r * ca + dy_r * sa
    v_r = -dx_r * sa + dy_r * ca
    cup_r = ((u_r / 90.0) ** 2 + (v_r / 110.0) ** 2) <= 1.0
    band_outer = (((xx - 627.0) / 192.0) ** 2 + ((yy - 995.0) / 100.0) ** 2) <= 1.0
    band_inner = (((xx - 627.0) / 108.0) ** 2 + ((yy - 1012.0) / 58.0) ** 2) <= 1.0
    neckband_roi = band_outer & ~band_inner & (yy >= 892) & (yy <= 1020)

    d_bt = np.abs(body_rgb - tclean_rgb).max(axis=-1)
    xb_for_head = np.clip(np.round(xx * scale + ox).astype(np.int32), 0, body_rgb.shape[1] - 1)
    yb_for_head = np.clip(np.round(yy * scale + oy).astype(np.int32), 0, body_rgb.shape[0] - 1)
    in_body_hp_diff = d_bt[yb_for_head, xb_for_head] > 14.0

    # Exclude ONLY the two badge lanyard stubs protruding strictly below the earcup bottom curves (y >= 1168).
    hp_lanyard_stub = (yy >= 1168) & (
        ((xx >= 505) & (xx <= 555)) | ((xx >= 699) & (xx <= 749))
    )
    hp_luma = rgb_luma(head_rgb)
    hp_core_raw = (
        (cup_l | cup_r | neckband_roi)
        & (in_body_hp_diff | hp_gold | (hp_luma < 92.0))
        & ((yy <= 1164) | in_body_hp_diff)
        & ~face_vis
        & ~hp_is_skin
        & ~hp_is_shirt
        & ~hp_is_cream_tip
        & ~hp_lanyard_stub
        & (yy >= 892)
        & (yy <= 1180)
    )
    # 1px morphological opening STRICTLY on the top inner neckband (y < 1020) kills thin 1px shirt-collar outline
    # loops while preserving 100% of the crisp 1px outer metallic rim around both lower earcups!
    hp_top_clean = dilate_mask(connected_components_largest(erode_mask(hp_core_raw, 1), min_area=1200, keep_top_k=2), 1) & hp_core_raw
    hp_combined = np.where(yy < 1020, hp_top_clean, hp_core_raw)
    hp_mask = connected_components_largest(hp_combined, min_area=1200, keep_top_k=2)
    # Fill outer earcup notches where cream hair tips cross over the earcup rim (hair_side_* sits ABOVE at zIndex=20/21!)
    # so both earcups have smooth unbroken dark-purple arcs when side hair swings away!
    hp_notch_fill = (
        (cup_l | cup_r)
        & hp_is_cream_tip
        & dilate_mask(hp_mask, 16)
        & ~hp_mask
        & ~hp_is_skin
        & ~hp_is_shirt
        & (yy >= 930)
        & (yy <= 1110)
    )
    hp_solid = fill_holes(hp_mask | hp_notch_fill)
    hp_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    hp_rgba[hp_mask, :3] = np.clip(np.round(head_rgb[hp_mask]), 0, 255).astype(np.uint8)
    hp_rgba[hp_mask, 3] = 255
    hp_need_inpaint = hp_solid & ~hp_mask
    if hp_need_inpaint.any():
        dark_cup_donor = hp_mask & (hp_luma < 110.0) & ~hp_gold
        c_notch, found_n = sample_inward_rgb(head_rgb, dark_cup_donor, hp_need_inpaint, prefer_radius=3.0, max_r=22)
        fallback_cup = np.array([58.0, 32.0, 76.0], dtype=np.float32)
        fill_n = np.where(found_n[hp_need_inpaint, None], c_notch[hp_need_inpaint], fallback_cup)
        hp_rgba[hp_need_inpaint, :3] = np.clip(np.round(fill_n), 0, 255).astype(np.uint8)
        hp_rgba[hp_need_inpaint, 3] = 255
    hp_rim = dilate_mask(hp_solid, 1) & ~hp_solid & (cup_l | cup_r | neckband_roi) & ~hp_is_shirt & ~hp_is_skin
    if hp_rim.any():
        c_hp, _ = sample_inward_rgb(hp_rgba[..., :3].astype(np.float32), hp_solid, hp_rim, prefer_radius=1.5, max_r=4)
        hp_rgba[hp_rim, :3] = np.clip(np.round(c_hp[hp_rim]), 0, 255).astype(np.uint8)
        hp_rgba[hp_rim, 3] = 140

    # Pre-compute front-bangs anatomical sector so both hair_side_* (ear-front locks strictly outside bangs_sector)
    # and hair_bangs share one consistent boundary without horizontal cut seams!
    t_narrow = np.clip((yy.astype(np.float32) - 580.0) / 100.0, 0.0, 1.0)
    bangs_half_w = 248.0 - 36.0 * t_narrow
    crown_dome_ok = (yy >= 440) | ((((xx - cx) / 238.0) ** 2 + ((yy - 445.0) / 215.0) ** 2) <= 1.0)
    bangs_sector = (
        crown_dome_ok
        & (yy >= 225)
        & (yy <= 805)
        & (np.abs(xx.astype(np.float32) - cx) <= bangs_half_w)
        & ~dilate_mask(face_ears_vis, 3)
    )
    # Canonical purple-hair color predicate (B - R >= 8) for solid crown/dome hair, PLUS rose-purple gradient hair
    # predicate (B - G >= 16 & B >= R - 14 & R < 185 & not warm skin & not dark brown lash ink) for ear-front side locks
    # whose lower transition shifts to rose-plum (B - R in [-10, +8], B - G ~ 35..50)!
    is_purple_hair_head = ((hb_c - hr) >= 8.0) & (hr < 178.0) & (hg < 140.0)
    is_ear_lock_hair_color = (
        is_purple_hair_head
        | (
            ((hb_c - hg) >= 16.0)
            & ((hb_c - hr) >= -14.0)
            & (hr < 188.0)
            & (hg < 142.0)
            & ~(((hb_c - hr) <= 2.0) & (rgb_luma(head_rgb) < 76.0))
        )
    )

    # 5. Side hair (`hair_side_left` = image right x >= cx; `hair_side_right` = image left x < cx):
    #    Strictly pure swinging side-hair locks!
    #    - ZERO pink earlobes (100% owned by face_base!), while temple/ear-front purple & rose-plum side-locks
    #      stay cleanly on hair_side_* via `hair_color & face/ear & ~bangs_sector` (NO y>=650 flat top, NO luma<88 lash capture!)
    #    - ZERO inner rear back-hair triangle behind jawline/headphones (owned by hair_back zIndex=1!)
    #    - ZERO ribbed purple cardigan shoulder wedges (strictly gated by tclean cardigan coverage so outer hair never hollows!)
    d_hb_pre = np.abs(head_rgb - blank_rgb).max(axis=-1)
    ear_front_purple_lock = (
        (yy >= 440)
        & (yy <= 865)
        & ~bangs_sector
        & (face_ears_vis | face_vis)
        & (d_hb_pre > 14.0)
        & is_ear_lock_hair_color
        & ~((hr > 160.0) & (hg > 108.0) & ((hr - hb_c) > 8.0) & ((hb_c - hg) < 16.0))
    )
    # Strictly scoped to the left/right ear columns (x in [355..465] or [790..900]) so outer wispy lavender hair
    # strands at x~172..220 are NEVER misclassified as ear skin!
    in_ear_columns = ((xx >= 355) & (xx <= 465)) | ((xx >= 790) & (xx <= 900))
    is_any_ear_skin = (
        (yy >= 655)
        & (yy <= 875)
        & in_ear_columns
        & ~ear_front_purple_lock
        & (
            ((br > 160.0) & (bg > 104.0) & ((br - bb) > 6.0))
            | ((hr > 160.0) & (hg > 104.0) & ((hr - hb_c) > 6.0))
        )
    )
    is_lower_shirt_or_neck = (
        (yy >= 885)
        & (
            ((xx >= 546) & (xx <= 708) & hp_is_skin)
            | (
                (xx >= 455)
                & (xx <= 800)
                & (
                    ((np.minimum(np.minimum(br, bg), bb) > 155.0) & ((br - bb) < 12.0))
                    | ((np.minimum(np.minimum(hr, hg), hb_c) > 155.0) & ((hr - hb_c) < 12.0))
                )
            )
        )
    )
    is_inner_collar_zone = (yy >= 945) & (xx >= 475) & (xx <= 780) & ~hp_is_cream_tip & (rgb_luma(blank_rgb) > 135.0)
    hp_blocks_hair = hp_solid & ~hp_is_cream_tip
    # Exclude inner shadowed back-hair behind jawline & headphone band (owned cleanly by hair_back zIndex=1!
    # Smooth piecewise curve starting at y=750 hugging the earlobe -> lower cheek seamlessly with <= 1px/row slope,
    # eliminating the abrupt y=805 horizontal step on hair_side_left/right!).
    is_cream_tip_guard = (hr > 170.0) & (hg > 134.0) & (hb_c > 115.0) & ((hr - hb_c) > 8.0) & ~hp_gold
    bh_knots_y = np.array([750.0, 775.0, 795.0, 815.0, 845.0, 940.0], dtype=np.float32)
    bh_knots_w = np.array([202.0, 198.0, 186.0, 172.0, 174.0, 194.0], dtype=np.float32)
    inner_bh_half_w = np.interp(yy.astype(np.float32), bh_knots_y, bh_knots_w)
    is_inner_back_hair = (
        (yy >= 750)
        & (np.abs(xx.astype(np.float32) - cx) < inner_bh_half_w)
        & ~is_cream_tip_guard
    )
    # Exclude ALL ribbed purple cardigan shoulder wedges at bottom of side hair (y >= 1028 on cardigan shoulder
    # AND y >= 0.840*h outer cardigan cutoff) so ZERO dark cardigan triangles dangle beneath cream hair tips!
    tc_at_head = tclean_rgb[yb_for_head, xb_for_head]
    tc_cardigan_only = (
        ((tc_at_head[..., 0] - tc_at_head[..., 1]) > 10.0)
        & (tc_at_head[..., 0] < 148.0)
        & (tc_at_head[..., 2] < 168.0)
    )
    is_head_outer_cardigan = (
        (
            dilate_mask(
                (yy >= int(round(h * 0.840)))
                & (np.abs(xx - cx) > w * 0.172)
                & (hr < 145.0)
                & (hg < 102.0)
                & (hb_c < 170.0)
                & ((hb_c - hg) > 10.0),
                1,
            )
            | (
                (yy >= 1016)
                & (np.abs(xx - cx) > 180.0)
                & tc_cardigan_only
                & (hr < 130.0)
                & (hg < 88.0)
                & (hb_c < 158.0)
                & ((hb_c - hg) > 10.0)
            )
        )
        & ~is_cream_tip_guard
    )
    head_hair_fg = (
        (hb_fg | (head_fg & (yy <= int(round(h * 0.852)))))
        & (head_fg | (yy >= 420))
        & (yy >= 204)
        & ~face_vis
        & ~face_ears_vis
        & ~is_any_ear_skin
        & ~is_inner_back_hair
        & ~ahoge_mask
        & ~hp_blocks_hair
        & ~is_lower_shirt_or_neck
        & ~is_inner_collar_zone
        & ~is_head_outer_cardigan
    ) | ear_front_purple_lock
    hair_over_face = (
        dilate_mask(head_hair_fg, 1) & face_main_skin & ~face_ears_vis & ~is_any_ear_skin & (rgb_luma(blank_rgb) < 195.0)
    )
    head_hair_fg = head_hair_fg | hair_over_face

    side_left_raw = head_hair_fg & (xx >= int(cx) - 8)
    side_right_raw = head_hair_fg & (xx <= int(cx) + 8)
    def clean_side_hair(mask_side: np.ndarray) -> np.ndarray:
        main_mass = connected_components_largest(mask_side, min_area=400, keep_top_k=1)
        # Keep genuine outer floating wisps (|x - cx| > 260) while rejecting tiny stray inner specks near headphones/ear!
        outer_wisps = connected_components_largest(
            mask_side & (yy >= 240) & (np.abs(xx - cx) > 260), min_area=4, keep_top_k=0
        )
        return main_mass | outer_wisps | keep_components_touching(mask_side, main_mass)

    side_left_mask = clean_side_hair(side_left_raw)
    side_right_mask = clean_side_hair(side_right_raw)

    # Use verbatim head_rgb on ear-front purple locks (where blank_rgb had exposed ear skin!) and blank_rgb elsewhere.
    side_src_rgb = np.where(ear_front_purple_lock[..., None], head_rgb, blank_rgb)
    hair_side_left_rgba = decontaminate_against_white(side_src_rgb, side_left_mask, aa_radius=1)
    hair_side_right_rgba = decontaminate_against_white(side_src_rgb, side_right_mask, aa_radius=1)

    # Softly decontaminate the semi-transparent edge of ear_front_purple_lock against underlying blank_rgb ear skin!
    for side_rgba, side_mask in ((hair_side_left_rgba, side_left_mask), (hair_side_right_rgba, side_right_mask)):
        ef_m = ear_front_purple_lock & side_mask
        if ef_m.any():
            ef_layer = extract_diff_layer(head_rgb, blank_rgb, ef_m, core_diff_thresh=24.0, edge_diff_thresh=8.0, dilate_core=0)
            side_rgba[ef_m] = ef_layer[ef_m]

    for side_rgba, is_left_side in ((hair_side_left_rgba, True), (hair_side_right_rgba, False)):
        if is_left_side:
            fade_mid = np.clip((xx - (cx - 8.0)) / 10.0, 0.0, 1.0)
            in_mid_strip = (xx >= cx - 8) & (xx <= cx + 2) & (yy < 450)
        else:
            fade_mid = np.clip(((cx + 8.0) - xx) / 10.0, 0.0, 1.0)
            in_mid_strip = (xx >= cx - 2) & (xx <= cx + 8) & (yy < 450)
        side_rgba[in_mid_strip, 3] = np.round(side_rgba[in_mid_strip, 3] * fade_mid[in_mid_strip]).astype(np.uint8)

    # 6. Diff(head_rgb, blank_rgb) separates: hairclip_moon, brows, eyes, hair_bangs!
    d_hb = np.abs(head_rgb - blank_rgb).max(axis=-1)

    # 6a. hairclip_moon (image right: x in [772, 892], y in [436, 666]) — razor-clean golden moon + ring + star ONLY
    #     (preserve 100% of bright moonlight-gold specular highlights with B up to 220; ZERO purple hair fringe!).
    clip_box = (xx >= 772) & (xx <= 892) & (yy >= 436) & (yy <= 666)
    clip_gold = clip_box & (hr > 142.0) & (hg > 98.0) & ((hr - hb_c) > 18.0)
    clip_ring = (xx >= 814) & (xx <= 848) & (yy >= 544) & (yy <= 594) & (d_hb > 16.0) & ((hr - hb_c) > 10.0)
    # Include strictly 1px crisp warm/dark metallic outline directly touching gold/ring (reject cool purple hair shadow!).
    clip_purple_hair = (hb_c > hr + 2.0) & (hr < 138.0)
    clip_metal_core = fill_holes(clip_gold | clip_ring)
    clip_rim_outline = dilate_mask(clip_metal_core, 1) & ~clip_metal_core & ~clip_purple_hair & (d_hb > 10.0)
    clip_clean = connected_components_largest(
        keep_components_touching(clip_metal_core | clip_rim_outline, clip_gold), min_area=120, keep_top_k=1
    )
    hairclip_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    hairclip_rgba[clip_clean, :3] = np.clip(np.round(head_rgb[clip_clean]), 0, 255).astype(np.uint8)
    hairclip_rgba[clip_clean, 3] = 255
    # Soft 1px warm metallic AA rim (never dark purple hair shadow!).
    clip_aa = dilate_mask(clip_clean, 1) & ~clip_clean & ~clip_purple_hair & ((hr - hb_c) > 4.0) & (d_hb > 8.0)
    if clip_aa.any():
        c_cl, _ = sample_inward_rgb(head_rgb, clip_clean, clip_aa, prefer_radius=1.0, max_r=3)
        hairclip_rgba[clip_aa, :3] = np.clip(np.round(c_cl[clip_aa]), 0, 255).astype(np.uint8)
        hairclip_rgba[clip_aa, 3] = 148

    # 6b. Brows (#21 brow_left, #22 brow_right, rendered ABOVE hair_bangs in translucent-hair z-order):
    #     Use verbatim head_rgb across ALL columns in the brow corridor where the master shows a clear dark brow stroke;
    #     retain the smooth analytical arc only as fallback on columns where the master brow is too faint.
    brow_parts: dict[str, np.ndarray] = {}
    all_brows_visible_mask = np.zeros((h, w), dtype=bool)
    all_brows_corridor_mask = np.zeros((h, w), dtype=bool)
    brow_defs = [
        ("right", np.array([436.0, 526.0, 568.0]), np.array([613.0, 602.0, 609.0]), (430, 574)),
        ("left", np.array([686.0, 728.0, 818.0]), np.array([609.0, 602.0, 613.0]), (680, 824)),
    ]
    for side, bx_pts, by_pts, (bx0, bx1) in brow_defs:
        poly_init = np.polyfit(bx_pts, by_pts, 2)
        by0, by1 = 584, 626
        sub_h = head_rgb[by0:by1, bx0:bx1]
        sub_b = blank_rgb[by0:by1, bx0:bx1]
        sh, sw = sub_h.shape[:2]
        luma_h = rgb_luma(sub_h)
        is_skin_h = (sub_h[..., 0] > 195.0) & (sub_h[..., 1] > 145.0) & ((sub_h[..., 0] - sub_h[..., 2]) > 6.0)
        sd_h = np.abs(sub_h - sub_b).max(axis=-1)

        clean_xs, clean_ys, clean_cols = [], [], []
        open_skin_col = np.zeros(sw, dtype=bool)
        for qx in range(sw):
            gx = bx0 + qx
            y_est = float(np.polyval(poly_init, gx)) - by0
            y_lo_c = max(0, int(round(y_est - 5)))
            y_hi_c = min(sh, int(round(y_est + 6)))
            has_skin_above = is_skin_h[max(0, y_lo_c - 6) : y_lo_c, qx].any()
            has_skin_below = is_skin_h[y_hi_c : min(sh, y_hi_c + 6), qx].any()
            if has_skin_above and has_skin_below:
                open_skin_col[qx] = True
                dark_in = np.nonzero((luma_h[y_lo_c:y_hi_c, qx] < 130.0) & (sd_h[y_lo_c:y_hi_c, qx] > 20.0))[0]
                if dark_in.size >= 1:
                    ym = y_lo_c + float(dark_in.mean())
                    clean_xs.append(float(gx))
                    clean_ys.append(float(by0 + ym))
                    clean_cols.append(sub_h[int(round(ym)), qx])

        if len(clean_xs) >= 10:
            fit_xs = np.concatenate([np.array(clean_xs), bx_pts[[0, 2]]])
            fit_ys = np.concatenate([np.array(clean_ys), by_pts[[0, 2]]])
            fit_w = np.concatenate([np.ones(len(clean_xs)) * 2.0, np.array([1.2, 1.2])])
            poly_brow = np.polyfit(fit_xs, fit_ys, 2, w=fit_w)
            brow_col = np.median(np.array(clean_cols), axis=0)
        else:
            poly_brow = poly_init
            brow_col = np.array([72.0, 42.0, 76.0], dtype=np.float32)

        x_start, x_end = float(bx_pts[0]), float(bx_pts[2])
        brow_local_rgba = np.zeros((sh, sw, 4), dtype=np.uint8)
        for qx in range(sw):
            gx = float(bx0 + qx)
            if gx < x_start or gx > x_end:
                continue
            t_pos = (gx - x_start) / max(x_end - x_start, 1.0)
            taper = math.sin(math.pi * min(max(t_pos, 0.0), 1.0)) ** 0.55
            half_th = 0.90 + 1.65 * taper
            cy_local = float(np.polyval(poly_brow, gx)) - by0

            ry_lo = max(0, int(math.floor(cy_local - half_th - 0.8)))
            ry_hi = min(sh, int(math.ceil(cy_local + half_th + 0.8)) + 1)
            all_brows_corridor_mask[by0 + ry_lo : by0 + ry_hi, bx0 + qx] = True

            # Reference luminance 6..10px above and below the brow corridor for this column.
            yc_i = int(round(cy_local))
            ref_top = luma_h[max(0, yc_i - 10) : max(0, yc_i - 5), qx]
            ref_bot = luma_h[min(sh, yc_i + 6) : min(sh, yc_i + 11), qx]
            ref_vals = np.concatenate([ref_top, ref_bot])
            ref_luma = float(np.median(ref_vals)) if ref_vals.size > 0 else 120.0
            corr_lumas = luma_h[ry_lo:ry_hi, qx]
            col_contrast = (ref_luma - float(corr_lumas.min())) if corr_lumas.size > 0 else 0.0

            if open_skin_col[qx]:
                all_brows_visible_mask[by0 + ry_lo : by0 + ry_hi, bx0 + qx] = True

            if col_contrast >= 10.0:
                # Verbatim master pixels for every column where master has a visible brow ridge (skin OR over-hair!).
                for ry in range(ry_lo, ry_hi):
                    dist_y = abs(ry - cy_local)
                    if dist_y > half_th + 0.8:
                        continue
                    cov = float(np.clip((half_th + 0.65 - dist_y) / 1.15, 0.0, 1.0))
                    obs_p = sub_h[ry, qx]
                    if open_skin_col[qx]:
                        # Clean skin column: unpremultiply AA rim against blank skin so skin transitions seamlessly.
                        diff_v = float(sd_h[ry, qx])
                        if diff_v >= 6.0 and luma_h[ry, qx] < 215.0:
                            bg_p = sub_b[ry, qx]
                            v_obs = obs_p - bg_p
                            v_fg = brow_col - bg_p
                            denom = float(np.dot(v_fg, v_fg))
                            a_v = float(np.clip(np.dot(v_obs, v_fg) / max(denom, 1.0), 0.0, 1.0)) if denom > 120.0 else cov
                            a_out = min(1.0, max(a_v, cov * 0.85)) if (ref_luma - float(luma_h[ry, qx])) >= 14.0 else min(a_v, max(cov, 0.25))
                            if a_out >= 0.72:
                                brow_local_rgba[ry, qx, :3] = np.clip(np.round(obs_p), 0, 255).astype(np.uint8)
                                brow_local_rgba[ry, qx, 3] = 255
                            elif a_out > 0.04:
                                brow_local_rgba[ry, qx, :3] = np.clip(np.round(brow_col), 0, 255).astype(np.uint8)
                                brow_local_rgba[ry, qx, 3] = int(round(a_out * 255.0))
                    else:
                        # Over-hair translucent brow column: cover FULL brow stroke + dark AA halo at alpha=255 with
                        # verbatim head_rgb so apply_visible_ownership_copy marks the entire dark ridge `covered`
                        # (zero ink stamped back into hair_bangs AND exact 0 RGB error!).
                        drop = ref_luma - float(luma_h[ry, qx])
                        rel = drop / max(col_contrast, 1.0)
                        if dist_y <= half_th + 0.35 or (drop >= 4.0 and rel >= 0.16):
                            brow_local_rgba[ry, qx, :3] = np.clip(np.round(obs_p), 0, 255).astype(np.uint8)
                            brow_local_rgba[ry, qx, 3] = 255
                        elif drop >= 2.5 and dist_y <= half_th + 0.8:
                            brow_local_rgba[ry, qx, :3] = np.clip(np.round(obs_p), 0, 255).astype(np.uint8)
                            brow_local_rgba[ry, qx, 3] = int(round(max(rel, cov * 0.65) * 255.0))
            else:
                # Faint extreme-tip columns (contrast < 10 over dark purple hair): capture verbatim master ridge if
                # darker (drop >= 2.5) or smoothly connect continuous tapered tip so brow tail has zero 2px break!
                tip_fade = float(np.clip(min(t_pos, 1.0 - t_pos) / 0.05, 0.0, 1.0))
                for ry in range(ry_lo, ry_hi):
                    dist_y = abs(ry - cy_local)
                    drop = ref_luma - float(luma_h[ry, qx])
                    if dist_y <= half_th + 0.15 and drop >= 2.5:
                        brow_local_rgba[ry, qx, :3] = np.clip(np.round(sub_h[ry, qx]), 0, 255).astype(np.uint8)
                        brow_local_rgba[ry, qx, 3] = 255
                    elif tip_fade > 0.08:
                        cov = float(np.clip((half_th + 0.30 - dist_y) / 1.15, 0.0, 1.0)) * tip_fade
                        if cov > 0.10:
                            brow_local_rgba[ry, qx, :3] = np.clip(np.round(brow_col), 0, 255).astype(np.uint8)
                            brow_local_rgba[ry, qx, 3] = int(round(cov * 235.0))

        brow_full = np.zeros((h, w, 4), dtype=np.uint8)
        brow_full[by0:by1, bx0:bx1] = brow_local_rgba
        brow_parts[f"brow_{side}"] = brow_full

    # 6c. Eyes (6 parts; lids render ABOVE hair_bangs at zIndex 19/20 in translucent-hair order):
    #     - IRIS: smooth rounded-top tall oval extending >= 44 head px (> 8.8% head width!) above upper lash.
    #     - SCLERA: silky smooth almond mask (clipMaskBy source for iris!).
    #     - LID: full outer-corner lash wing + upper lash arch + crease + lower lash, verbatim head_rgb (NO blue clamp, NO bridge!).
    # Expanded outward by 20px (sw=194) so outer lash wings (head x ~ 417 / 837) sit comfortably inside local ROI,
    # while keeping sclera/iris/eyeCloseCurve at exact identical global 1254 coordinates!
    eye_configs = [
        # (side, (ex0, ey0, ex1, ey1), iris_cx_local, iris_cy_local, mirror_x)
        ("right", (396, 610, 590, 742), 122.0, 84.5, False),  # image left
        ("left", (664, 610, 858, 742), 72.0, 84.5, True),     # image right (exact mirror!)
    ]
    eye_parts: dict[str, np.ndarray] = {}
    eye_curves_head: dict[str, list[list[float]]] = {}
    all_eyes_non_hair_mask = np.zeros((h, w), dtype=bool)
    all_sclera_mask = np.zeros((h, w), dtype=bool)

    # Smooth almond control points shifted +20 for right ex0=396 (sw=194, sh=132 -> exact same global coords!).
    almond_xs_r = np.array([62.0, 70.0, 82.0, 98.0, 116.0, 134.0, 150.0, 164.0, 175.0])
    almond_up_r = np.array([79.5, 72.0, 66.5, 62.2, 61.0, 63.5, 68.5, 75.5, 86.0])
    almond_lo_r = np.array([86.0, 100.0, 111.0, 117.5, 119.5, 119.0, 115.0, 106.0, 94.0])

    for side, (ex0, ey0, ex1, ey1), icx, icy, mirror_x in eye_configs:
        sub_h = head_rgb[ey0:ey1, ex0:ex1]
        sub_b = blank_rgb[ey0:ey1, ex0:ex1]
        sh, sw = sub_h.shape[:2]
        syy, sxx = np.mgrid[0:sh, 0:sw].astype(np.float32)
        sr, sg, sb = sub_h[..., 0], sub_h[..., 1], sub_h[..., 2]
        sd = np.abs(sub_h - sub_b).max(axis=-1)
        luma_sub = rgb_luma(sub_h)

        if not mirror_x:
            ctrl_x = almond_xs_r
            ctrl_up = almond_up_r
            ctrl_lo = almond_lo_r
        else:
            ctrl_x = (sw - 1.0 - almond_xs_r)[::-1]
            ctrl_up = almond_up_r[::-1]
            ctrl_lo = almond_lo_r[::-1]
        x_almond_min, x_almond_max = float(ctrl_x[0]), float(ctrl_x[-1])

        xs_1d = np.arange(sw, dtype=np.float32)
        y_up_1d = np.interp(xs_1d, ctrl_x, ctrl_up)
        y_lo_1d = np.interp(xs_1d, ctrl_x, ctrl_lo)
        kern = np.array([1.0, 4.0, 6.0, 4.0, 1.0], dtype=np.float32) / 16.0
        y_up_1d = np.convolve(np.pad(y_up_1d, 2, mode="edge"), kern, mode="valid")
        y_lo_1d = np.convolve(np.pad(y_lo_1d, 2, mode="edge"), kern, mode="valid")
        y_up_2d = y_up_1d[None, :]
        y_lo_2d = y_lo_1d[None, :]

        # Smooth almond sclera mask (padded 3.5px under opaque upper lash & 1px under lower lash -> zero gap, clips iris!).
        dist_top = syy - (y_up_2d - 3.5)
        dist_bot = (y_lo_2d + 1.0) - syy
        dist_left = sxx - x_almond_min
        dist_right = x_almond_max - sxx
        almond_sdf = np.minimum(np.minimum(dist_top, dist_bot), np.minimum(dist_left, dist_right))
        sclera_almond_bool = almond_sdf >= 0.0
        sclera_alpha_f = np.clip((almond_sdf + 0.8) / 1.6, 0.0, 1.0)

        # 1) IRIS: smooth rounded-top capsule-oval extending >= 43 head px (> 8.6% head width!) above upper lash!
        #    Bottom half tightly hugs pure pink-violet iris rim (rx=38.2, ry=37.2, p=2.25 — crisp outer rim, ZERO sclera crescent!).
        rx_ir, ry_bot, ry_top = 38.2, 37.2, 68.0
        r_bot = (np.abs((sxx - icx) / rx_ir) ** 2.25 + np.abs((syy - icy) / ry_bot) ** 2.25) ** (1.0 / 2.25)
        r_top = np.hypot((sxx - icx) / rx_ir, (syy - icy) / ry_top)
        r_iris = np.where(syy >= icy, r_bot, r_top)
        iris_oval_bool = r_iris <= 1.0
        iris_alpha_f = np.clip((1.012 - r_iris) / 0.022, 0.0, 1.0)
        # Strictly zero outside smooth oval — ZERO stray outer black specks and ZERO internal alpha holes!
        iris_alpha_f[r_iris > 1.02] = 0.0

        # Protect 100% of the 4-point moonlight star (shifted +14 -> sy in [58, 96]).
        is_star_px = (sr > 180.0) & (sg > 150.0) & ((sr - sb) > 15.0) & (syy >= 58.0) & (syy <= 96.0)
        below_upper_lash = (syy >= (y_up_2d + 1.0)) | is_star_px
        iris_rgb_local = sub_h.copy()

        # Build a silky horizontally-smoothed 1D upper-iris base color curve across columns (ZERO hard 18px rectangle seam!).
        top_plum_core = np.array([86.0, 44.0, 108.0], dtype=np.float32)
        top_plum_crown = np.array([56.0, 25.0, 76.0], dtype=np.float32)
        outer_rim_dark = np.array([40.0, 18.0, 52.0], dtype=np.float32)
        col_base_raw = np.tile(top_plum_core[None, :], (sw, 1))
        col_base_w = np.zeros(sw, dtype=np.float32)
        for qx in range(sw):
            if abs(qx - icx) > rx_ir + 2.0:
                continue
            y_cut = int(math.ceil(y_up_1d[qx] + 1.5))
            s_lo = max(0, min(sh - 1, y_cut + 2))
            s_hi = min(sh, y_cut + 9)
            patch = sub_h[s_lo:s_hi, qx]
            # Exclude bright yellow star & specular glow so only clean upper-iris violet feeds the smooth horizontal curve.
            clean_p = (patch[:, 0] < 158.0) & (rgb_luma(patch) > 34.0) & (rgb_luma(patch) < 118.0) & (abs(qx - icx) >= 8.0)
            if clean_p.any():
                col_base_raw[qx] = np.median(patch[clean_p], axis=0)
                col_base_w[qx] = 1.0
        # Smoothly interpolate & Gaussian-filter across star centerline (sigma=6px) -> 100% seamless crown gradient!
        valid_qxs = np.nonzero(col_base_w > 0.5)[0]
        if valid_qxs.size >= 4:
            for ch_i in range(3):
                col_base_raw[:, ch_i] = np.interp(xs_1d, valid_qxs.astype(np.float32), col_base_raw[valid_qxs, ch_i])
            gk_x = np.arange(-12, 13, dtype=np.float32)
            gk = np.exp(-0.5 * (gk_x / 5.5) ** 2)
            gk /= gk.sum()
            for ch_i in range(3):
                col_base_raw[:, ch_i] = np.convolve(np.pad(col_base_raw[:, ch_i], 12, mode="edge"), gk, mode="valid")

        upper_iris_synth = (r_iris <= 1.03) & ~below_upper_lash
        for qx in range(sw):
            col_synth_ys = np.nonzero(upper_iris_synth[:, qx])[0]
            if col_synth_ys.size == 0:
                continue
            y_cut = int(math.ceil(y_up_1d[qx] + 1.5))
            base_col = col_base_raw[qx]
            for ry in col_synth_ys:
                dy_up = max(0.0, float(y_cut - ry))
                t_up = min(1.0, dy_up / 28.0)
                col_c = base_col * (1.0 - t_up) + top_plum_crown * t_up
                rim_w = float(np.clip((r_iris[ry, qx] - 0.84) / 0.14, 0.0, 1.0))
                col_c = col_c * (1.0 - 0.72 * rim_w) + outer_rim_dark * (0.72 * rim_w)
                iris_rgb_local[ry, qx] = col_c

        iris_local_rgba = np.zeros((sh, sw, 4), dtype=np.uint8)
        iris_local_rgba[..., :3] = np.clip(np.round(iris_rgb_local), 0, 255).astype(np.uint8)
        iris_local_rgba[..., 3] = np.clip(np.round(iris_alpha_f * 255.0), 0, 255).astype(np.uint8)
        iris_full = np.zeros((h, w, 4), dtype=np.uint8)
        iris_full[ey0:ey1, ex0:ex1] = iris_local_rgba

        # 2) SCLERA: silky-smooth almond with verbatim visible sclera wings (including natural corner/lower shading)
        #    + smooth harmonic-blurred fill strictly behind the iris (r_iris <= 1.005) so dynamic eye gaze reveals
        #    seamless white sclera while default pose matches master 1:1 along both sclera wings!
        sclera_rgb_local = np.zeros((sh, sw, 3), dtype=np.float32)
        sclera_clean_vis = (
            sclera_almond_bool
            & (r_iris > 1.005)
            & (syy >= y_up_2d - 0.5)
            & (syy <= y_lo_2d + 1.0)
            & (luma_sub > 100.0)
        )
        # Strict pure-white sclera subset for sampling clean row medians behind the iris.
        sclera_pure_ref = sclera_clean_vis & (sb > 175.0) & (sg > 155.0) & ((sr - sb) < 22.0)
        row_ref_col = np.zeros((sh, 3), dtype=np.float32)
        row_has_ref = np.zeros(sh, dtype=bool)
        for ry in range(sh):
            vxs = np.nonzero(sclera_pure_ref[ry])[0]
            if vxs.size >= 4:
                row_ref_col[ry] = np.median(sub_h[ry, vxs], axis=0)
                row_has_ref[ry] = True
        valid_rys = np.nonzero(row_has_ref)[0]
        if valid_rys.size >= 2:
            for ch_i in range(3):
                row_ref_col[:, ch_i] = np.interp(np.arange(sh), valid_rys, row_ref_col[valid_rys, ch_i])
            for ch_i in range(3):
                row_ref_col[:, ch_i] = np.convolve(np.pad(row_ref_col[:, ch_i], 2, mode="edge"), kern, mode="valid")
        else:
            for ry in range(sh):
                t_v = np.clip((ry - 62.0) / 30.0, 0.0, 1.0)
                row_ref_col[ry] = (1.0 - t_v) * np.array([204.0, 192.0, 214.0]) + t_v * np.array([251.0, 248.0, 252.0])

        sclera_eval = sclera_alpha_f > 0.01
        for ry in range(sh):
            ex_cols = np.nonzero(sclera_eval[ry])[0]
            if ex_cols.size == 0:
                continue
            vxs = np.nonzero(sclera_pure_ref[ry])[0]
            if vxs.size >= 4:
                left_c = np.median(sub_h[ry, vxs[: max(2, min(6, vxs.size // 2))]], axis=0)
                right_c = np.median(sub_h[ry, vxs[-max(2, min(6, vxs.size // 2)) :]], axis=0)
                x_l_ref, x_r_ref = float(vxs.min()), float(vxs.max())
                t_x = np.clip((ex_cols.astype(np.float32) - x_l_ref) / max(x_r_ref - x_l_ref, 1.0), 0.0, 1.0)
                sclera_rgb_local[ry, ex_cols] = left_c * (1.0 - t_x[..., None]) + right_c * t_x[..., None]
            else:
                sclera_rgb_local[ry, ex_cols] = row_ref_col[ry]
            v_all = np.nonzero(sclera_clean_vis[ry])[0]
            if v_all.size > 0:
                sclera_rgb_local[ry, v_all] = sub_h[ry, v_all]

        top_shadow_t = np.clip(((y_up_2d + 10.0) - syy) / 10.0, 0.0, 1.0)
        shadow_fill_zone = sclera_eval & ~sclera_clean_vis
        if shadow_fill_zone.any():
            sh_tint = np.array([196.0, 182.0, 206.0], dtype=np.float32)
            w_sh = (top_shadow_t[shadow_fill_zone] * 0.42)[..., None]
            sclera_rgb_local[shadow_fill_zone] = sclera_rgb_local[shadow_fill_zone] * (1.0 - w_sh) + sh_tint * w_sh
            blur_sc = np.asarray(
                Image.fromarray(np.clip(np.round(sclera_rgb_local), 0, 255).astype(np.uint8), mode="RGB").filter(
                    ImageFilter.GaussianBlur(2.5)
                ),
                dtype=np.float32,
            )
            sclera_rgb_local[shadow_fill_zone] = blur_sc[shadow_fill_zone]
        # Restore exact visible sclera wings verbatim after blur behind iris.
        sclera_rgb_local[sclera_clean_vis] = sub_h[sclera_clean_vis]

        sclera_local_rgba = np.zeros((sh, sw, 4), dtype=np.uint8)
        sclera_local_rgba[..., :3] = np.clip(np.round(sclera_rgb_local), 0, 255).astype(np.uint8)
        sclera_local_rgba[..., 3] = np.clip(np.round(sclera_alpha_f * 255.0), 0, 255).astype(np.uint8)
        sclera_full = np.zeros((h, w, 4), dtype=np.uint8)
        sclera_full[ey0:ey1, ex0:ex1] = sclera_local_rgba

        # 3) EYE LID (#19/#20, ABOVE hair_bangs): capture 100% of upper lash arch + FULL outer-corner lash wing
        #    via thick-ink connected components touching upper_lash_main, verbatim head_rgb (NO outer_foot_clip,
        #    NO blue-channel clamp, NO synthetic bridge!).
        # Exclude BOTH cool-purple bangs (B-R>=6) AND rose-purple temple locks (B-G>=22 & B>=R-4 & luma>=72)
        # outside the enclosed upper-lash specular highlight strip (almond interior), so outer-corner temple hair
        # below the lash wing is NEVER swallowed into eye_*_lid!
        in_lash_spec_zone = (
            (sxx >= x_almond_min)
            & (sxx <= x_almond_max)
            & (syy >= y_up_2d - 16.0)
            & (syy <= y_up_2d + 2.0)
        )
        is_bangs_in_eye = (
            (sd > 8.0)
            & (
                (((sb - sr) >= 6.0) & (luma_sub >= 66.0))
                | (((sb - sg) >= 22.0) & ((sb - sr) >= -4.0) & (luma_sub >= 72.0) & ~in_lash_spec_zone)
            )
            & ~(iris_oval_bool & (syy >= y_up_2d + 2.0))
        )

        # Wide outer-corner horizontal span (+30 head px outward past old x_wing_lo -> covers head x=410..576.5 / 676.5..843).
        if not mirror_x:
            x_wing_lo, x_wing_hi = 14.0, 180.5
            x_crease_lo, x_crease_hi = 66.0, 166.0
            x_low_lo, x_low_hi = 64.0, 180.0
            outer_wing_zone = sxx <= 66.0
            outer_flick_x = np.clip(1.0 - np.abs(sxx - 58.0) / 16.0, 0.0, 1.0)
        else:
            x_wing_lo, x_wing_hi = sw - 1.0 - 180.5, sw - 1.0 - 14.0
            x_crease_lo, x_crease_hi = sw - 1.0 - 166.0, sw - 1.0 - 66.0
            x_low_lo, x_low_hi = sw - 1.0 - 180.0, sw - 1.0 - 64.0
            outer_wing_zone = sxx >= (sw - 1.0 - 66.0)
            outer_flick_x = np.clip(1.0 - np.abs(sxx - (sw - 1.0 - 58.0)) / 16.0, 0.0, 1.0)

        y_up_ext = np.interp(xs_1d, ctrl_x, ctrl_up)
        u_wing = np.clip((sxx - x_wing_lo) / max(x_wing_hi - x_wing_lo, 1.0), 0.0, 1.0)
        arch_thick = 10.0 + 13.0 * (np.maximum(np.sin(math.pi * u_wing), 0.0) ** 0.40)
        # Allow outer-corner wing to sweep naturally downward to y_up_ext + 16 (head y ~ 705) with ZERO outer_foot_clip!
        lower_slack = np.where(outer_wing_zone, 16.0, 3.5)
        upper_lash_band = (
            (sxx >= x_wing_lo)
            & (sxx <= x_wing_hi)
            & (syy >= y_up_ext[None, :] - arch_thick - 9.0 * outer_flick_x)
            & (syy <= y_up_ext[None, :] + lower_slack)
            & ~(almond_sdf >= 2.5)
        )
        crease_band = (
            (sxx >= x_crease_lo)
            & (sxx <= x_crease_hi)
            & (syy >= y_up_ext[None, :] - 30.0)
            & (syy <= y_up_ext[None, :] - 19.0)
        )
        lower_lash_band = (
            (sxx >= x_low_lo)
            & (sxx <= x_low_hi)
            & (syy >= y_lo_2d - 1.5)
            & (syy <= y_lo_2d + 8.0)
            & ~(almond_sdf >= 1.5)
        )

        luma_b_sub = rgb_luma(sub_b)
        darker_than_skin = (luma_sub < luma_b_sub - 18.0) & (sd > 18.0) & (luma_sub < 145.0)

        upper_lash_core = (
            upper_lash_band
            & darker_than_skin
            & ~is_bangs_in_eye
            & ~iris_oval_bool
        ) | (
            upper_lash_band
            & (sd > 35.0)
            & (luma_sub < 68.0)
            & (syy <= y_up_ext[None, :] + 2.0)
            & ~is_bangs_in_eye
        )
        upper_lash_arch = fill_holes(connected_components_largest(upper_lash_core, min_area=40, keep_top_k=1))
        # Bridge the horizontal specular plum-lavender highlight band enclosed inside the upper lash thickness.
        upper_lash_in_band = (
            upper_lash_band
            & dilate_mask(upper_lash_arch, 4)
            & (luma_sub < 132.0)
            & (sd > 30.0)
            & (syy >= y_up_ext[None, :] - 16.0)
            & (syy <= y_up_ext[None, :] + 2.0)
        )
        upper_lash_main = fill_holes(
            connected_components_largest(upper_lash_arch | upper_lash_in_band, min_area=40, keep_top_k=1)
        )

        # Advisor Step 1: capture complete outer-corner lash wing & dark ink strokes touching upper_lash_main!
        # Thick ink criterion ((B-R<=2) & (luma<70)) hits 0 px in the inter-eye control zone and 100% of outer wings.
        raw_dark_ink = ((sb - sr) <= 2.0) & (luma_sub < 70.0)
        thick_ink = dilate_mask(erode_mask(raw_dark_ink, 1), 2)
        # Fine outer wing tip (head x=416..428 / 826..838): keep ONLY the crisp horizontal taper at sy in [70..75]
        # beyond sxx<=23 so the vertical hair-parting line grazing head x=417 (| bar) is NEVER absorbed!
        wing_tip_y_ok = np.where(
            (sxx <= 24.0) if not mirror_x else (sxx >= sw - 1.0 - 24.0),
            (syy >= 71.0) & (syy <= 74.5),
            (syy >= 68.0) & (syy <= 78.0),
        )
        fine_wing_tip = outer_wing_zone & wing_tip_y_ok & upper_lash_band & ((sb - sr) <= 1.0) & (luma_sub < 74.0)
        # Upward V-shaped lash flick spikes directly above upper lash arch (head y=646..666, sy=36..56):
        # bridge across the 2-3px crossing diagonal bangs strand using dilate(..., 2) + dilate(upper_lash_main, 5)
        # so the delicate upturned black V-spikes are captured 100% into eye_*_lid and NEVER stranded on hair!
        if not mirror_x:
            v_spike_box = (
                ((sxx >= 54.0) & (syy >= 36.0)) | ((sxx >= 48.0) & (syy >= 51.0))
            ) & (sxx <= 94.0) & (syy <= 62.0)
        else:
            sx_m = sw - 1.0 - sxx
            v_spike_box = (
                ((sx_m >= 54.0) & (syy >= 36.0)) | ((sx_m >= 48.0) & (syy >= 51.0))
            ) & (sx_m <= 94.0) & (syy <= 62.0)
        v_spike_cand = (
            v_spike_box
            & (syy <= y_up_ext[None, :] + 1.5)
            & ((sb - sr) <= 3.0)
            & (luma_sub < 94.0)
            & ~is_bangs_in_eye
        )
        flick_spikes = (
            upper_lash_band
            & (syy <= y_up_ext[None, :] + 1.5)
            & ((sb - sr) <= 2.0)
            & (luma_sub < 86.0)
            & ~is_bangs_in_eye
        ) | v_spike_cand
        # Clip vertical hair-parting bar at extreme tip (sxx <= 24 outside sy=[70.5..75.0]) & vertical purple hair edge below wing!
        outer_tip_v_clip = (
            ((sxx <= 24.0) & ((syy < 70.5) | (syy > 75.0)))
            if not mirror_x
            else ((sxx >= sw - 1.0 - 24.0) & ((syy < 70.5) | (syy > 75.0)))
        )
        outer_under_clip = (
            ((sxx < 46.0) & (syy > 80.0) & ((sb - sr) > -4.0))
            if not mirror_x
            else ((sxx > sw - 1.0 - 46.0) & (syy > 80.0) & ((sb - sr) > -4.0))
        )
        eye_ink_env = (
            (upper_lash_band | lower_lash_band | v_spike_box)
            & ~(almond_sdf >= 2.5)
            & ~is_bangs_in_eye
            & ~outer_tip_v_clip
            & ~outer_under_clip
        )
        lash_ink = keep_components_touching((thick_ink | fine_wing_tip | flick_spikes) & eye_ink_env, upper_lash_main)
        # Bridge across the narrow diagonal bangs strand (2-3px gap) specifically for v_spike_cand in y=646..666!
        v_spike_bridged = (
            keep_components_touching(dilate_mask(v_spike_cand & eye_ink_env, 2), dilate_mask(upper_lash_main | lash_ink, 4))
            & v_spike_cand
            & eye_ink_env
        )
        upper_lash_main = (
            fill_holes(upper_lash_main | lash_ink | v_spike_bridged)
            & ~(almond_sdf >= 2.5)
            & ~is_bangs_in_eye
            & ~outer_tip_v_clip
            & ~outer_under_clip
        )

        # Double-eyelid crease: delicate warm brown-pink crease arc (clean single stroke without outer hair-tick fork).
        crease_core = (
            crease_band
            & (luma_sub < luma_b_sub - 12.0)
            & (luma_sub > 82.0)
            & (luma_sub < 178.0)
            & ~is_bangs_in_eye
            & ((sr - sb) >= 4.0)
        )
        crease_clean = connected_components_largest(crease_core, min_area=10, keep_top_k=1)

        lower_lash_core = (
            lower_lash_band
            & (luma_sub < luma_b_sub - 10.0)
            & (luma_sub < 192.0)
            & ((sr - sb) >= -2.0)
            & ~is_bangs_in_eye
        )
        lower_lash_clean = connected_components_largest(lower_lash_core, min_area=3, keep_top_k=18)

        lid_core_opaque = (upper_lash_main | crease_clean | lower_lash_clean) & ~(almond_sdf >= 2.5)
        lid_valid = (
            lid_core_opaque
            | (dilate_mask(upper_lash_main, 1) & (upper_lash_band | v_spike_box) & (luma_sub < 165.0) & ~is_bangs_in_eye)
            | (dilate_mask(crease_clean, 1) & crease_band & (luma_sub < 178.0) & ((sr - sb) >= 2.0) & ~is_bangs_in_eye)
            | (dilate_mask(lower_lash_clean, 1) & lower_lash_band & (luma_sub < 182.0) & ((sr - sb) >= -1.0) & ~is_bangs_in_eye)
        ) & ~(almond_sdf >= 2.5)

        # Skin-backed AA rim uses diff unpremultiplication against blank skin; over-hair & opaque core use verbatim
        # head_rgb at alpha=255 so underlying inpainted hair never bleeds through semi-transparent lash rims!
        lid_local_rgba = extract_diff_layer(
            sub_h,
            sub_b,
            lid_valid,
            core_diff_thresh=18.0,
            edge_diff_thresh=6.0,
            dilate_core=0,
        )
        lid_local_rgba[lid_core_opaque, :3] = np.clip(np.round(sub_h[lid_core_opaque]), 0, 255).astype(np.uint8)
        lid_local_rgba[lid_core_opaque, 3] = 255
        # For outer wing / over-hair 1px rim (where underlying canvas is hair rather than blank skin),
        # keep verbatim dark master pixels opaque if clearly dark ink, avoiding mixed-background drift.
        over_hair_local = (luma_b_sub < 185.0) | outer_wing_zone
        over_hair_rim = (lid_valid & ~lid_core_opaque) & over_hair_local & ((sb - sr) <= 3.0) & (luma_sub < 96.0)
        lid_local_rgba[over_hair_rim, :3] = np.clip(np.round(sub_h[over_hair_rim]), 0, 255).astype(np.uint8)
        lid_local_rgba[over_hair_rim, 3] = 255

        lid_local_rgba[almond_sdf >= 2.5, 3] = 0
        lid_full = np.zeros((h, w, 4), dtype=np.uint8)
        lid_full[ey0:ey1, ex0:ex1] = lid_local_rgba

        eye_parts[f"eye_{side}_sclera"] = sclera_full
        eye_parts[f"eye_{side}_iris"] = iris_full
        eye_parts[f"eye_{side}_lid"] = lid_full
        all_sclera_mask[ey0:ey1, ex0:ex1] |= sclera_almond_bool

        # Exclude ONLY sclera + visible clipped iris + skin-side lid from initial hair_bangs diff ROI;
        # over-hair lash wings stay intact in hair_bangs so Step 3 cleanly inpaints purple hair underneath them
        # with ZERO 1px white gap along the lash-to-bangs border!
        is_skin_under_lid = (sub_b[..., 0] > 195.0) & (sub_b[..., 1] > 145.0) & ((sub_b[..., 0] - sub_b[..., 2]) > 8.0)
        eye_non_hair_local = (
            (sclera_local_rgba[..., 3] > 20)
            | ((iris_local_rgba[..., 3] > 20) & (sclera_local_rgba[..., 3] > 20))
            | ((lid_local_rgba[..., 3] >= 200) & is_skin_under_lid)
        ) & ~is_bangs_in_eye
        all_eyes_non_hair_mask[ey0:ey1, ex0:ex1] |= eye_non_hair_local

        curve_pts: list[list[float]] = []
        for frac in (0.0, 0.25, 0.5, 0.75, 1.0):
            qx = int(round(x_almond_min + frac * (x_almond_max - x_almond_min)))
            qx_c = max(0, min(sw - 1, qx))
            qy = float(y_up_1d[qx_c] + 0.72 * (y_lo_1d[qx_c] - y_up_1d[qx_c]))
            curve_pts.append([round((ex0 + qx_c) * scale + ox, 3), round((ey0 + qy) * scale + oy, 3)])
        eye_curves_head[side] = curve_pts

    # 6d. hair_bangs (zIndex=18): strict anatomical front-bangs fan!
    #     - Uses bangs_sector pre-computed before hair_side_*
    #     - ZERO ears, ZERO y<=560 stair step (upper_bangs_dome applies to all y via hair_color & bangs_sector)
    #     - ZERO transparent hole under hairclip_moon
    #     - Preserves 100% of translucent wispy air-bangs tips (diff extraction handles pink-tinted tips)
    mouth_closed_box = (xx >= 584) & (xx <= 672) & (yy >= 812) & (yy <= 858)
    clip_occ = dilate_mask(clip_clean, 3)
    clip_occ_tight = clip_clean
    clip_yellow_any = (
        dilate_mask(clip_clean, 5)
        & ~face_main_skin
        & (hr > 125.0)
        & (hg > 90.0)
        & ((hr - hb_c) > 10.0)
    )

    ear_or_warm_line = (
        (yy >= 640)
        & ((xx < 454) | (xx > 800))
        & (hr > 155.0)
        & (hg > 105.0)
        & ((hr - hb_c) > 6.0)
    )
    is_non_purple_brow = (yy >= 590) & (yy <= 624) & (hb_c < hr - 2.0) & ((hb_c - hg) < 8.0) & (rgb_luma(head_rgb) < 165.0)

    bangs_diff_roi = (
        bangs_sector
        & (d_hb > 8.0)
        & ~clip_occ_tight
        & ~clip_yellow_any
        & ~all_eyes_non_hair_mask
        & ~all_brows_visible_mask
        & ~is_non_purple_brow
        & ~ear_or_warm_line
        & ~mouth_closed_box
    )
    is_warm_skin_diff = (
        bangs_diff_roi
        & (hr > 195.0)
        & (hg > 140.0)
        & (hb_c > 130.0)
        & ((hr - hb_c) > 10.0)
        & ((hb_c - hg) < 6.0)
    )
    bangs_hair_roi = bangs_diff_roi & ~is_warm_skin_diff
    bangs_full = extract_diff_layer(
        head_rgb,
        blank_rgb,
        bangs_hair_roi,
        core_diff_thresh=14.5,
        edge_diff_thresh=6.0,
        dilate_core=1,
    )

    # Advisor Step 4 (remove y<=560 stair step): replace `yy <= 560 & ~face_skin_guard` with
    # `is_purple_hair_head & bangs_sector` across ALL y (keeping clip_band continuity under hairclip_moon).
    upper_bangs_dome = (
        erode_mask(head_fg, 4)
        & hb_fg
        & bangs_sector
        & is_purple_hair_head
        & ~ahoge_mask
        & ~clip_occ_tight
        & ~clip_yellow_any
        & ~all_eyes_non_hair_mask
        & ~all_sclera_mask
        & ~mouth_closed_box
    )
    in_clip_band = (xx >= 780) & (xx <= 886) & (yy >= 432) & (yy <= 645) & (
        ((xx - 832.0) / 56.0) ** 2 + ((yy - 540.0) / 108.0) ** 2 <= 1.0
    )
    upper_bangs_bell = upper_bangs_dome | (
        erode_mask(head_fg, 4) & hb_fg & in_clip_band & is_purple_hair_head & ~clip_occ_tight & ~clip_yellow_any
    )
    crown_src = np.where((clip_occ | clip_yellow_any)[..., None], blank_rgb, head_rgb)
    use_crown = upper_bangs_bell & (bangs_full[..., 3] < 255)
    bangs_full[use_crown, :3] = np.clip(np.round(crown_src[use_crown]), 0, 255).astype(np.uint8)
    bangs_full[use_crown, 3] = 255

    # Forehead & nose-bridge bangs cast shadows strictly on open forehead/upper cheek skin (never on ears or side-hair!).
    # Solve exact unpremultiplied (a_sh, pigment) so `a_sh * pigment + (1 - a_sh) * bg_s == obs_s` (0 RGB drift!)
    # while keeping pigment <= 135 (safe on #110e1b dark background, zero white halo!).
    near_bangs_locks = dilate_mask(bangs_full[..., 3] >= 120, 24)
    is_skin_shadow = (
        is_warm_skin_diff
        & face_main_skin
        & ~face_ears_vis
        & near_bangs_locks
        & (yy >= 430)
        & (yy <= 750)
        & (xx >= 445)
        & (xx <= 809)
        & (rgb_luma(head_rgb) < rgb_luma(blank_rgb) - 4.0)
    )
    if is_skin_shadow.any():
        bg_s = blank_rgb[is_skin_shadow]
        obs_s = head_rgb[is_skin_shadow]
        # Minimum alpha guaranteeing pigment in [25, 145] while reconstructing obs_s exactly!
        a_lower = np.max(np.maximum(bg_s - obs_s, 0.0) / np.maximum(bg_s - 25.0, 1.0), axis=-1)
        a_upper = np.max(np.maximum(obs_s - bg_s, 0.0) / np.maximum(255.0 - bg_s, 1.0), axis=-1)
        a_sh = np.clip(np.maximum(a_lower * 1.12, a_upper * 1.12), 0.04, 0.72)
        pigment = np.clip((obs_s - (1.0 - a_sh[..., None]) * bg_s) / np.maximum(a_sh[..., None], 1e-3), 0.0, 255.0)
        # Keep pigment dark enough for #110e1b halo check ONLY by bumping alpha proportionally (exact obs_s preserved!)
        l_bg = rgb_luma(bg_s)
        l_obs = rgb_luma(obs_s)
        a_for_dark_pig = np.where(l_bg > l_obs + 1.0, (l_bg - l_obs) / np.maximum(l_bg - 115.0, 20.0), a_sh)
        a_sh = np.clip(np.maximum(a_sh, a_for_dark_pig), 0.04, 0.76)
        pigment = np.clip((obs_s - (1.0 - a_sh[..., None]) * bg_s) / np.maximum(a_sh[..., None], 1e-3), 0.0, 255.0)
        a_sh_u8 = np.clip(np.round(a_sh * 255.0), 0, 255).astype(np.uint8)
        use_sh = a_sh_u8 > bangs_full[is_skin_shadow, 3]
        sh_ys, sh_xs = np.nonzero(is_skin_shadow)
        sh_ys, sh_xs = sh_ys[use_sh], sh_xs[use_sh]
        bangs_full[sh_ys, sh_xs, :3] = np.clip(np.round(pigment[use_sh]), 0, 255).astype(np.uint8)
        bangs_full[sh_ys, sh_xs, 3] = a_sh_u8[use_sh]

    # Seamlessly fill 100% of the region behind hairclip_moon (ZERO transparent hole, ZERO yellow bleed,
    # and STRICTLY scoped to clip_occ | clip_yellow_any outside face_main_skin so right-eyelid skin is NEVER painted purple!).
    behind_clip_all = (clip_occ | clip_yellow_any) & hb_fg & ~face_main_skin & (yy >= 432) & (yy <= 670) & (xx >= 764) & (xx <= 890)
    b_r, b_g, b_b = bangs_full[..., 0].astype(np.float32), bangs_full[..., 1].astype(np.float32), bangs_full[..., 2].astype(np.float32)
    clean_purple_bangs = (
        (bangs_full[..., 3] >= 220)
        & ~clip_occ
        & ~clip_yellow_any
        & (b_b >= b_r - 5.0)
        & (b_r < 175.0)
        & (b_g < 130.0)
    )
    blank_is_purple_hair = (bb >= br - 2.0) & (br < 178.0) & (bg < 132.0) & hb_fg
    if behind_clip_all.any():
        # Step 1: Use verbatim blank_rgb purple hair wherever blank_rgb already has clean purple hair!
        use_blank_p = behind_clip_all & blank_is_purple_hair
        bangs_full[use_blank_p, :3] = np.clip(np.round(blank_rgb[use_blank_p]), 0, 255).astype(np.uint8)
        bangs_full[use_blank_p, 3] = 255
        # Step 2: For any remaining pixel under the inner moon tip (where blank_rgb was forehead skin),
        # fill seamlessly from clean vertical/adjacent purple bangs strands via harmonic interpolation!
        need_inpaint = behind_clip_all & ~use_blank_p
        if need_inpaint.any():
            donor_mask = clean_purple_bangs | (blank_is_purple_hair & (xx >= 720) & (xx <= 920) & (yy >= 410) & (yy <= 700))
            donor_rgb = np.where(clean_purple_bangs[..., None], bangs_full[..., :3].astype(np.float32), blank_rgb)
            c_in_hair, found_h = sample_inward_rgb(donor_rgb, donor_mask, need_inpaint, prefer_radius=3.0, max_r=40)
            fallback_purple = np.array([86.0, 46.0, 108.0], dtype=np.float32)
            fill_col = np.where(found_h[need_inpaint, None], c_in_hair[need_inpaint], fallback_purple)
            bangs_full[need_inpaint, :3] = np.clip(np.round(fill_col), 0, 255).astype(np.uint8)
            bangs_full[need_inpaint, 3] = 255
        # Smooth harmonic blend across the clip-inpaint boundary so there is ZERO visible moon-shaped color seam!
        clip_dom = (bangs_full[..., 3] >= 200) & (yy >= 410) & (yy <= 695) & (xx >= 740) & (xx <= 905)
        b_rgb_f = bangs_full[..., :3].astype(np.float32)
        b_donor = np.where(blank_is_purple_hair[..., None], blank_rgb, b_rgb_f)
        b_blended = harmonic_color_transfer_fill(b_rgb_f, b_donor, behind_clip_all, clip_dom, iterations=120)
        bangs_full[behind_clip_all, :3] = np.clip(np.round(b_blended[behind_clip_all]), 0, 255).astype(np.uint8)
        bangs_full[behind_clip_all, 3] = 255

    # Guarantee ZERO yellow clip pixels AND ZERO internal transparent pinholes remain inside clip_box,
    # AND zero stray warm ear pixels remain in the outer ear columns!
    b_r2, b_g2, b_b2 = bangs_full[..., 0].astype(np.float32), bangs_full[..., 1].astype(np.float32), bangs_full[..., 2].astype(np.float32)
    stray_yellow_bangs = clip_box & (bangs_full[..., 3] > 10) & (b_r2 > 115.0) & ((b_r2 - b_b2) > 6.0)
    clip_holes = clip_box & fill_holes(bangs_full[..., 3] >= 128) & (bangs_full[..., 3] < 245)
    fix_clip_px = stray_yellow_bangs | clip_holes
    if fix_clip_px.any():
        c_yfix, found_y = sample_inward_rgb(bangs_full[..., :3].astype(np.float32), clean_purple_bangs, fix_clip_px, prefer_radius=3.0, max_r=28)
        bangs_full[fix_clip_px, :3] = np.clip(
            np.round(np.where(found_y[fix_clip_px, None], c_yfix[fix_clip_px], np.array([86.0, 46.0, 108.0]))),
            0,
            255,
        ).astype(np.uint8)
        bangs_full[fix_clip_px, 3] = 255
    stray_ear_in_bangs = (yy >= 655) & ((xx < 462) | (xx > 792)) & (bangs_full[..., 3] > 10) & (b_r2 > 170.0) & ((b_r2 - b_b2) > 5.0)
    bangs_full[stray_ear_in_bangs, 3] = 0

    # Keep strictly connected bangs locks + forehead shadows (drops any stray detached outer side-hair fragments!).
    bangs_main_mass = connected_components_largest(bangs_full[..., 3] >= 120, min_area=400, keep_top_k=1)
    bangs_attached = keep_components_touching(bangs_full[..., 3] >= 40, bangs_main_mass)
    bangs_keep = dilate_mask(bangs_attached, 2) | is_skin_shadow
    bangs_full[~bangs_keep, 3] = 0

    # 6e. Advisor Step 3 — Remove lid & brow ink from hair_bangs / hair_side_left / hair_side_right,
    #     and move jaw/ear-root dark warm contour hooks (y >= 736) from hair to face_base!
    # CRITICAL: capture BOTH thick ink AND fine 2px upturned V-spike lash tips (y=646..668) without blind 1px erosion,
    # AND replace the old hardcoded vertical x=451/x=803 outer-temple fill box with a smooth natural curved edge
    # interpolated from real temple hair above (y=640..656) & below (y=706..722) the outer lash wing!
    lid_union_cov = (eye_parts["eye_left_lid"][..., 3] >= 12) | (eye_parts["eye_right_lid"][..., 3] >= 12)
    brow_union_cov = (brow_parts["brow_left"][..., 3] >= 12) | (brow_parts["brow_right"][..., 3] >= 12)
    eye_roi_both = (yy >= 610) & (yy <= 742) & (((xx >= 396) & (xx <= 590)) | ((xx >= 664) & (xx <= 858)))
    raw_eye_ink = eye_roi_both & ((hb_c - hr) <= 2.0) & (rgb_luma(head_rgb) < 70.0)
    # Include un-eroded thin black V-spike lash residues near lid (y >= 645) so 2px spikes are NEVER left behind!
    thin_lid_ink = (
        eye_roi_both
        & (yy >= 645)
        & dilate_mask(lid_union_cov, 4)
        & ((hb_c - hr) <= 3.0)
        & (rgb_luma(head_rgb) < 82.0)
    )
    stray_eye_ink = (
        (dilate_mask(erode_mask(raw_eye_ink, 1), 1) & eye_roi_both & ((hb_c - hr) <= 4.0) & (rgb_luma(head_rgb) < 88.0))
        | thin_lid_ink
    )

    ink_inpaint_mask = (lid_union_cov | brow_union_cov | all_brows_corridor_mask | stray_eye_ink) & ~all_sclera_mask
    ink_clear_allowed = (lid_union_cov | brow_union_cov | stray_eye_ink) & ~all_sclera_mask

    # Fit smooth natural temple-lock inner edge curves x_nat_L(y) and x_nat_R(y) across y in [644..720] directly
    # from unoccluded bangs hair above (y=638..656) and below (y=706..724) the outer lash wings — ZERO vertical cliff!
    bangs_clean_for_curve = (bangs_full[..., 3] >= 220) & ~dilate_mask(ink_inpaint_mask, 1) & ~all_sclera_mask & ~is_skin_shadow
    def _fit_temple_edge_curve(is_left_img: bool) -> np.ndarray:
        top_ys, top_xs, bot_ys, bot_xs = [], [], [], []
        for ty in range(638, 657):
            if is_left_img:
                idx_f = np.nonzero(~bangs_clean_for_curve[ty, 405:495])[0]
                if idx_f.size and idx_f[0] > 4:
                    top_ys.append(float(ty)); top_xs.append(float(405 + int(idx_f[0]) - 1))
            else:
                idx_f = np.nonzero(~bangs_clean_for_curve[ty, 759:849])[0]
                if idx_f.size and idx_f[-1] < 85:
                    top_ys.append(float(ty)); top_xs.append(float(759 + int(idx_f[-1]) + 1))
        for ty in range(706, 725):
            if is_left_img:
                xs_b = np.nonzero(bangs_clean_for_curve[ty, 410:475])[0]
                if xs_b.size >= 4:
                    bot_ys.append(float(ty)); bot_xs.append(float(410 + int(xs_b.max())))
            else:
                xs_b = np.nonzero(bangs_clean_for_curve[ty, 779:844])[0]
                if xs_b.size >= 4:
                    bot_ys.append(float(ty)); bot_xs.append(float(779 + int(xs_b.min())))
        if is_left_img:
            xt = float(np.median(top_xs)) if top_xs else 458.0
            xb = float(np.median(bot_xs)) if bot_xs else 446.0
            # Gentle natural outward curve sweeping past outer eye corner without any vertical flat segment!
            xm = min(xt, xb) - 7.5
        else:
            xt = float(np.median(top_xs)) if top_xs else 796.0
            xb = float(np.median(bot_xs)) if bot_xs else 808.0
            xm = max(xt, xb) + 7.5
        # Smooth quadratic curve passing through (y=648, xt), (y=681, xm), (y=714, xb) -> continuous slope!
        poly_c = np.polyfit(np.array([648.0, 681.0, 714.0]), np.array([xt, xm, xb]), 2)
        ys_1d = np.arange(h, dtype=np.float32)
        return np.polyval(poly_c, np.clip(ys_1d, 646.0, 718.0)).astype(np.float32)

    x_nat_L_1d = _fit_temple_edge_curve(is_left_img=True)
    # Enforce exact horizontal mirror symmetry for right temple edge so image-right outer eye corner
    # matches image-left's silky smooth arc with ZERO asymmetric jagged cutout under the star hairclip!
    x_nat_R_1d = (float(w) - x_nat_L_1d).astype(np.float32)
    x_nat_L_2d = x_nat_L_1d[:, None]
    x_nat_R_2d = x_nat_R_1d[:, None]
    in_temple_band = (yy >= 646) & (yy <= 716)
    temple_hair_side_nat = in_temple_band & (
        ((xx >= 396) & (xx <= x_nat_L_2d)) | ((xx >= x_nat_R_2d) & (xx <= 858))
    )
    temple_eye_side_nat = in_temple_band & (xx > x_nat_L_2d) & (xx < x_nat_R_2d)

    def remove_ink_from_hair_part(part_rgba: np.ndarray, extra_donor_rgba: np.ndarray | None = None) -> None:
        a_cur = part_rgba[..., 3]
        hit_any = (a_cur > 0) & ink_inpaint_mask
        if not hit_any.any():
            return
        rgb_f = part_rgba[..., :3].astype(np.float32)
        donor_excl = dilate_mask(ink_inpaint_mask, 2)
        clean_hair = (a_cur >= 220) & ~donor_excl & ~all_sclera_mask & ~is_skin_shadow & (rgb_luma(rgb_f) < 155.0)
        ch_h = dilate_mask(clean_hair, 5)
        has_above = np.zeros((h, w), dtype=bool)
        has_below = np.zeros((h, w), dtype=bool)
        for dy in range(1, 21):
            has_above[dy:, :] |= ch_h[:-dy, :]
            has_below[:-dy, :] |= ch_h[dy:, :]
        vert_hair_ctx = has_above & has_below
        not_bare_skin = ~((br > 205.0) & (bg > 155.0) & ((br - bb) > 10.0) & ~temple_hair_side_nat)
        closed_ctx = fill_holes(erode_mask(dilate_mask(clean_hair, 8), 8)) & not_bare_skin
        # Smooth curved outer-temple backing strictly on the hair side of x_nat_L/R(y) (ZERO vertical x=451/803 cliff!).
        outer_temple_wing_ctx = temple_hair_side_nat & dilate_mask(clean_hair, 14)
        hair_ctx = (
            (vert_hair_ctx | closed_ctx | outer_temple_wing_ctx)
            & ~all_sclera_mask
            & ~all_brows_visible_mask
            & ~(lid_union_cov & temple_eye_side_nat & ~vert_hair_ctx)
        )

        to_inpaint = hit_any & hair_ctx
        # Strictly clear pixels inside `ink_clear_allowed` ONLY where they are actually covered by lid/brow/stray_ink
        # AND outside natural hair context — and inside temple_hair_side_nat, always fill smooth purple hair backing
        # over lid_union_cov | stray_eye_ink (prevents jagged speckled cutout on outer eye-corner hair!).
        outer_wing_notch_fill = (
            outer_temple_wing_ctx
            & (lid_union_cov | stray_eye_ink)
            & ~all_sclera_mask
            & (a_cur < 245)
            & (((part_rgba is bangs_full) & bangs_sector) | (part_rgba is not bangs_full))
        )
        # Also seal any 1-3px internal speckled hole created inside temple_hair_side_nat on hair_bangs / hair_side
        # where thin_lid_ink grazed purple hair edges!
        temple_speck_seal = (
            outer_temple_wing_ctx
            & fill_holes((a_cur >= 200) | (hit_any & hair_ctx) | outer_wing_notch_fill)
            & ~all_sclera_mask
            & (a_cur < 245)
        )
        to_inpaint = to_inpaint | outer_wing_notch_fill | temple_speck_seal
        to_clear = (a_cur > 0) & ink_clear_allowed & ~hair_ctx & ~outer_wing_notch_fill & ~temple_speck_seal

        if to_clear.any():
            part_rgba[to_clear, 3] = 0

        if to_inpaint.any():
            donor_m = clean_hair
            donor_rgb = rgb_f.copy()
            if extra_donor_rgba is not None:
                ex_clean = (extra_donor_rgba[..., 3] >= 220) & ~donor_excl & ~all_sclera_mask & (rgb_luma(extra_donor_rgba[..., :3].astype(np.float32)) < 155.0)
                use_ex = ex_clean & ~donor_m
                donor_rgb[use_ex] = extra_donor_rgba[use_ex, :3].astype(np.float32)
                donor_m = donor_m | ex_clean
            seeded = rgb_f.copy()
            c_in, found_in = sample_inward_rgb(donor_rgb, donor_m, to_inpaint, prefer_radius=2.0, max_r=26)
            fallback_p = np.array([86.0, 46.0, 108.0], dtype=np.float32)
            seeded[to_inpaint] = np.where(found_in[to_inpaint, None], c_in[to_inpaint], fallback_p)

            ty_all, tx_all = np.nonzero(to_inpaint)
            for col_x in np.unique(tx_all).tolist():
                col_ys = np.nonzero(to_inpaint[:, col_x])[0]
                if col_ys.size == 0:
                    continue
                splits = np.where(np.diff(col_ys) > 1)[0] + 1
                for run in np.split(col_ys, splits):
                    y_top, y_bot = int(run[0]), int(run[-1])
                    up_ys = np.nonzero(donor_m[max(0, y_top - 14) : y_top, col_x])[0]
                    dn_ys = np.nonzero(donor_m[y_bot + 1 : min(h, y_bot + 15), col_x])[0]
                    if up_ys.size > 0 and dn_ys.size > 0:
                        y_u = max(0, y_top - 14) + int(up_ys[-1])
                        y_d = y_bot + 1 + int(dn_ys[0])
                        c_u = donor_rgb[y_u, col_x]
                        c_d = donor_rgb[y_d, col_x]
                        t_v = (run.astype(np.float32) - y_u) / max(float(y_d - y_u), 1.0)
                        seeded[run, col_x] = c_u[None, :] * (1.0 - t_v[:, None]) + c_d[None, :] * t_v[:, None]

            dom_m = clean_hair | to_inpaint
            zero_donor = np.zeros_like(seeded)
            harm = harmonic_color_transfer_fill(seeded, zero_donor, to_inpaint, dom_m, iterations=120)
            blended = 0.55 * seeded + 0.45 * harm
            part_rgba[to_inpaint, :3] = np.clip(np.round(blended[to_inpaint]), 0, 255).astype(np.uint8)
            part_rgba[to_inpaint, 3] = 255

            # Soft 1.2px anti-aliased feather right along the natural temple curve under lid_union_cov!
            aa_edge_L = in_temple_band & lid_union_cov & (xx > x_nat_L_2d - 1.2) & (xx <= x_nat_L_2d + 0.6) & to_inpaint
            aa_edge_R = in_temple_band & lid_union_cov & (xx >= x_nat_R_2d - 0.6) & (xx < x_nat_R_2d + 1.2) & to_inpaint
            if aa_edge_L.any():
                a_f = np.clip((x_nat_L_1d[yy[aa_edge_L]] + 0.4 - xx[aa_edge_L]) / 1.4, 0.25, 1.0)
                part_rgba[aa_edge_L, 3] = np.clip(np.round(a_f * 255.0), 0, 255).astype(np.uint8)
            if aa_edge_R.any():
                a_f = np.clip((xx[aa_edge_R] - (x_nat_R_1d[yy[aa_edge_R]] - 0.4)) / 1.4, 0.25, 1.0)
                part_rgba[aa_edge_R, 3] = np.clip(np.round(a_f * 255.0), 0, 255).astype(np.uint8)

    # Run Step 3 ink removal on bangs and both side hair layers (strictly BEFORE Step 4 side backing!).
    remove_ink_from_hair_part(bangs_full)
    remove_ink_from_hair_part(hair_side_left_rgba, extra_donor_rgba=bangs_full)
    remove_ink_from_hair_part(hair_side_right_rgba, extra_donor_rgba=bangs_full)

    # Move jaw / ear-root dark warm contour hooks (y >= 736) from hair_bangs (and side hair) to face_base!
    # Strictly color/border driven (NO hard horizontal `yy >= 785` guillotine!) so cheek hair tips taper naturally.
    face_opaque_m = face_rgba[..., 3] >= 245
    jaw_ear_border = dilate_mask(face_ears_vis | ~face_main_skin, 16)
    blank_luma_full = rgb_luma(blank_rgb)
    head_luma_full = rgb_luma(head_rgb)
    jaw_hook_mask = (
        (bangs_full[..., 3] >= 12)
        & face_opaque_m
        & (yy >= 736)
        & jaw_ear_border
        & (blank_luma_full > 175.0)
        & (head_luma_full < 178.0)
        & (
            (((hb_c - hg) < 24.0) & ((hr - hb_c) >= 6.0))
            | ((yy >= 786) & ((hb_c - hg) < 32.0) & ~is_purple_hair_head)
        )
    )
    if jaw_hook_mask.any():
        bangs_full[jaw_hook_mask, 3] = 0
        hair_side_left_rgba[jaw_hook_mask, 3] = 0
        hair_side_right_rgba[jaw_hook_mask, 3] = 0
        jaw_face_write = jaw_hook_mask & (blank_luma_full > 182.0) & ((hb_c - hg) < 18.0) & ((hr - hb_c) >= 10.0)
        face_rgba[jaw_face_write, :3] = np.clip(np.round(head_rgb[jaw_face_write]), 0, 255).astype(np.uint8)
    else:
        jaw_face_write = np.zeros((h, w), dtype=bool)

    # Post-cleanup connectivity pass on bangs_full: drop any detached lower-corner purple island or stray 3px dot
    # severed by jaw_hook_mask removal (preserving forehead cast shadows!).
    bangs_main_post = connected_components_largest(bangs_full[..., 3] >= 120, min_area=400, keep_top_k=1)
    bangs_keep_post = dilate_mask(keep_components_touching(bangs_full[..., 3] >= 40, bangs_main_post), 1) | is_skin_shadow
    bangs_full[~bangs_keep_post, 3] = 0

    # Strip any stray dark bangs pixel sitting over clean open right-eyelid skin BEFORE computing Step 4 seam backing
    # so hair_bangs's final opaque boundary is 100% identical to what verify-parts evaluates!
    stray_reye_skin_pre = (
        (xx >= 764)
        & (xx <= 792)
        & (yy >= 616)
        & (yy <= 656)
        & (hr > 220.0)
        & (hg > 175.0)
        & ((hr - hb_c) > 10.0)
    )
    bangs_full[stray_reye_skin_pre, 3] = 0

    # 6f. Advisor Step 4 — Extend hair_side_left & hair_side_right >= 40 head px underneath de-inked hair_bangs
    #     along the temple/forehead seam, tapering smoothly below y=700 along the natural ear-front curve so
    #     hair_side_* NEVER copies hair_bangs's cheek-hook tip (x=485/769) and NEVER forms a horizontal notch!
    bangs_opaq_255 = bangs_full[..., 3] == 255
    bangs_opaq_245 = bangs_full[..., 3] >= 245
    bangs_edge_245 = bangs_opaq_245 & ~erode_mask(bangs_opaq_245, 1)
    all_side_opaq_cur = (hair_side_left_rgba[..., 3] >= 245) | (hair_side_right_rgba[..., 3] >= 245)
    all_side_vis_cur = all_side_opaq_cur & ~bangs_opaq_245
    all_seam_edge = bangs_edge_245 & dilate_mask(all_side_vis_cur, 4)

    # Smooth tapering inner-edge envelope for side_ext below the ear top (y=706):
    # - y <= 706: full 44px temple/forehead seam backing (0 temple cracks).
    # - y in [706..730]: smoothly tapers at ~0.87 px/row from x=447/807 to outer ear lock x=426/828,
    #   completely excluding hair_bangs's free cheek-hook tips (y=730..784, x=455..485 / 769..799)
    #   from hair_side_* so turning/swaying NEVER produces a 50px wrench-notch cliff!
    taper_y = np.array([706.0, 730.0, 784.0], dtype=np.float32)
    taper_max_x_R = np.interp(yy.astype(np.float32), taper_y, np.array([447.0, 426.0, 426.0], dtype=np.float32))
    taper_min_x_L = np.interp(yy.astype(np.float32), taper_y, np.array([807.0, 828.0, 828.0], dtype=np.float32))

    for side_rgba, is_left_side in ((hair_side_left_rgba, True), (hair_side_right_rgba, False)):
        side_opaq_cur = side_rgba[..., 3] >= 245
        half_guard = (xx >= int(cx) - 8) if is_left_side else (xx <= int(cx) + 8)
        taper_ok = (
            ((yy <= 706) | (xx >= taper_min_x_L))
            if is_left_side
            else ((yy <= 706) | (xx <= taper_max_x_R))
        )
        side_ext = (
            (dilate_mask(side_opaq_cur, 46) | dilate_mask(all_seam_edge, 44))
            & bangs_opaq_255
            & ~all_sclera_mask
            & ~is_skin_shadow
            & half_guard
            & taper_ok
            & (yy >= 240)
            & (yy <= 730)
            & (side_rgba[..., 3] < 245)
        )
        if side_ext.any():
            side_rgba[side_ext, :3] = bangs_full[side_ext, :3]
            side_rgba[side_ext, 3] = 255
        # Smoothly trim any leftover protrusion of hair_side_* past taper_ok in y=706..784 (whether from
        # ear_front_purple_lock or side_ext) so hair_side_* follows the smooth outer-ear lock line cleanly!
        if is_left_side:
            cheek_overhang = (yy >= 706) & (yy <= 784) & (xx < taper_min_x_L) & (side_rgba[..., 3] > 0)
        else:
            cheek_overhang = (yy >= 706) & (yy <= 784) & (xx > taper_max_x_R) & (side_rgba[..., 3] > 0)
        if cheek_overhang.any():
            # Keep only pixels NOT covered by bangs/ear-gap? Actually any pixel in x > 426 / x < 828 at y=706..784
            # is either under bangs_full (zIndex=18) or protruding into exposed ear/cheek, so clearing strictly
            # under bangs OR strictly narrow ear-front sliver keeps default composite 100% intact!
            safe_trim = cheek_overhang & (bangs_opaq_245 | (yy >= 736))
            side_rgba[safe_trim, 3] = 0
        # Drop any tiny detached speck (< 40px) left inside the inner cheek area after jaw-hook removal.
        side_main = connected_components_largest(side_rgba[..., 3] >= 40, min_area=400, keep_top_k=1)
        side_outer_w = connected_components_largest(
            (side_rgba[..., 3] >= 40) & (yy >= 240) & (np.abs(xx - cx) > 260), min_area=4, keep_top_k=0
        )
        side_keep = dilate_mask(side_main | side_outer_w | keep_components_touching(side_rgba[..., 3] >= 20, side_main), 1)
        side_rgba[~side_keep, 3] = 0

    # PRD §2.2.2: Copy verbatim head_master RGB onto genuinely UNOCCLUDED clean cheek/ear/eyelid blush skin
    # (strictly outside 1px-padded sclera, lid, brow, mouth, bangs, and ear-front locks) so natural peach blush,
    # soft eyelid tint & inner ear shading match master 1:1 while eye sockets & brow beds stay 100% spotless blank face!
    eye_socket_guard = dilate_mask(all_sclera_mask | lid_union_cov | brow_union_cov, 1)
    bangs_1px_guard = dilate_mask(bangs_full[..., 3] >= 12, 1)
    head_vis_clean_skin = (
        (
            (
                face_vis
                & (yy >= 640)
                & (hr > 168.0)
                & (hg > 110.0)
                & (hb_c > 105.0)
                & ((hr - hb_c) > 6.0)
                & ((hb_c - hg) < 8.0)
            )
            | (
                face_vis
                & (yy >= 480)
                & (yy < 640)
                & ~bangs_1px_guard
                & (hr > 188.0)
                & (hg > 134.0)
                & (hb_c > 125.0)
                & ((hr - hb_c) > 6.0)
                & ((hb_c - hg) < 8.0)
            )
            | (
                (face_ears_vis | ear_lobe_r | ear_lobe_l)
                & (hr > 128.0)
                & (hg > 70.0)
                & ((hr - hb_c) > 8.0)
            )
            | jaw_face_write
        )
        & ~eye_socket_guard
        & ~all_brows_visible_mask
        & ~mouth_closed_box
        & ~ear_front_purple_lock
        & (bangs_full[..., 3] < 12)
        & (hair_side_left_rgba[..., 3] < 20)
        & (hair_side_right_rgba[..., 3] < 20)
    )
    if head_vis_clean_skin.any():
        face_rgba[head_vis_clean_skin, :3] = np.clip(np.round(head_rgb[head_vis_clean_skin]), 0, 255).astype(np.uint8)

    # 7. mouth (zIndex 19, isDiffPart=True): 100% solid interior (fill_holes eliminates all white-teeth pinholes!),
    #    zero external speckles, open height/width <= 0.58 <= 0.60, plus exact 7-point closeCurve from head_master!
    mouth_roi = (xx >= 588) & (xx <= 668) & (yy >= 812) & (yy <= 858)
    m_diff = np.abs(mopen_rgb - blank_rgb).max(axis=-1)
    mouth_core_raw = mouth_roi & (m_diff >= 14.0)
    mouth_solid = fill_holes(connected_components_largest(mouth_core_raw, min_area=200, keep_top_k=1))
    # Guarantee open height / width <= 0.58 (PRD §2.3 <= 0.60).
    mys, mxs = np.nonzero(mouth_solid)
    mw_px = int(mxs.max() - mxs.min() + 1)
    mh_px = int(mys.max() - mys.min() + 1)
    max_mh = int(math.floor(mw_px * 0.58))
    if mh_px > max_mh:
        excess = mh_px - max_mh
        mouth_solid[int(mys.max()) - excess + 1 :, :] = False
    mouth_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    mouth_rgba[mouth_solid, :3] = np.clip(np.round(mopen_rgb[mouth_solid]), 0, 255).astype(np.uint8)
    mouth_rgba[mouth_solid, 3] = 255
    # Crisp 1px anti-aliased outer lip edge strictly bordering mouth_solid (zero stray outer pink blush speckles!).
    mouth_rim = dilate_mask(mouth_solid, 1) & ~mouth_solid & mouth_roi & (m_diff >= 12.0)
    if mouth_rim.any():
        c_mr, _ = sample_inward_rgb(mopen_rgb, mouth_solid, mouth_rim, prefer_radius=1.0, max_r=3)
        obs_m = mopen_rgb[mouth_rim]
        bg_m = blank_rgb[mouth_rim]
        v_om = obs_m - bg_m
        v_fm = c_mr[mouth_rim] - bg_m
        den_m = np.sum(v_fm * v_fm, axis=-1)
        a_mr = np.where(den_m > 120.0, np.clip(np.sum(v_om * v_fm, axis=-1) / np.maximum(den_m, 1.0), 0.0, 0.92), 0.0)
        mouth_rgba[mouth_rim, :3] = np.clip(np.round(c_mr[mouth_rim]), 0, 255).astype(np.uint8)
        mouth_rgba[mouth_rim, 3] = np.clip(np.round(a_mr * 255.0), 0, 255).astype(np.uint8)
    # Seal any 1px corner notch inside mouth_rgba >= 128 so internal_holes == 0 px!
    mouth_int_hole = fill_holes(mouth_rgba[..., 3] >= 128) & (mouth_rgba[..., 3] < 245)
    if mouth_int_hole.any():
        mouth_rgba[mouth_int_hole, :3] = np.clip(np.round(mopen_rgb[mouth_int_hole]), 0, 255).astype(np.uint8)
        mouth_rgba[mouth_int_hole, 3] = 255

    # Extract exact 7-point closed-mouth smile curve from head_rgb vs blank_rgb (logical coordinates).
    m_line_mask = (xx >= 590) & (xx <= 666) & (yy >= 818) & (yy <= 842) & (d_hb > 24.0)
    mly, mlx = np.nonzero(m_line_mask)
    mouth_close_curve: list[list[float]] = []
    if mlx.size >= 10:
        ml_x0, ml_x1 = int(mlx.min()), int(mlx.max())
        raw_xs, raw_ys = [], []
        for qx in range(ml_x0, ml_x1 + 1):
            cys = np.nonzero(m_line_mask[:, qx])[0]
            if cys.size > 0:
                ws = d_hb[cys, qx]
                raw_xs.append(float(qx))
                raw_ys.append(float(np.sum(cys * ws) / np.sum(ws)))
        poly_mouth = np.polyfit(np.array(raw_xs), np.array(raw_ys), 2)
        for frac in np.linspace(0.0, 1.0, 7):
            qx_f = ml_x0 + frac * (ml_x1 - ml_x0)
            qy_f = float(np.polyval(poly_mouth, qx_f))
            mouth_close_curve.append([round(qx_f * scale + ox, 3), round(qy_f * scale + oy, 3)])
    else:
        mouth_close_curve = [
            [536.614, 335.854],
            [540.809, 337.348],
            [544.655, 337.871],
            [548.675, 337.955],
            [552.696, 337.869],
            [556.891, 337.156],
            [560.736, 335.745],
        ]

    # 8. glasses (zIndex 25, defaultVisible=False, isDiffPart=True): extracted from head-glasses-overlay.png vs head_rgb!
    glass_roi = (xx >= 442) & (xx <= 812) & (yy >= 654) & (yy <= 776)
    glass_diff = np.abs(glass_rgb - head_rgb).max(axis=-1)
    glasses_rgba = extract_diff_layer(
        glass_rgb,
        head_rgb,
        glass_roi & dilate_mask(glass_diff > 14.0, 2),
        core_diff_thresh=18.0,
        edge_diff_thresh=6.0,
        dilate_core=1,
    )
    frame_mask = glasses_rgba[..., 3] > 90
    for lens_cx, lens_cy, lens_rx, lens_ry in ((521.0, 712.0, 62.0, 44.0), (733.0, 712.0, 62.0, 44.0)):
        inside_lens = ((((xx - lens_cx) / lens_rx) ** 2 + ((yy - lens_cy) / lens_ry) ** 2) <= 0.90) & ~frame_mask
        glasses_rgba[inside_lens, 0] = 185
        glasses_rgba[inside_lens, 1] = 178
        glasses_rgba[inside_lens, 2] = 212
        glasses_rgba[inside_lens, 3] = 10

    parts_out: dict[str, tuple[np.ndarray, str, bool]] = {
        "hair_back": (hair_back_rgba, "head", True),
        "neck_headphones": (hp_rgba, "head", False),
        "face_base": (face_rgba, "head", False),
        "eye_left_sclera": (eye_parts["eye_left_sclera"], "head", False),
        "eye_left_iris": (eye_parts["eye_left_iris"], "head", False),
        "eye_left_lid": (eye_parts["eye_left_lid"], "head", False),
        "eye_right_sclera": (eye_parts["eye_right_sclera"], "head", False),
        "eye_right_iris": (eye_parts["eye_right_iris"], "head", False),
        "eye_right_lid": (eye_parts["eye_right_lid"], "head", False),
        "brow_left": (brow_parts["brow_left"], "head", False),
        "brow_right": (brow_parts["brow_right"], "head", False),
        "mouth": (mouth_rgba, "head", False),
        "hair_side_left": (hair_side_left_rgba, "head", True),
        "hair_side_right": (hair_side_right_rgba, "head", True),
        "hair_bangs": (bangs_full, "head", False),
        "hairclip_moon": (hairclip_rgba, "head", False),
        "ahoge": (ahoge_rgba, "head", True),
        "glasses": (glasses_rgba, "head", False),
    }
    extra = {
        "eyeCloseCurves": eye_curves_head,
        "mouthCloseCurve": mouth_close_curve,
        "headWidthPx": head_width_px,
        "faceMarginPx": margin_px,
        "mouthClosedMask": mouth_closed_box,
    }
    return parts_out, extra


# ---------------------------------------------------------------------------
# Rig Manifest synthesis (PRD §2.4, §3.1, §4.2, §4.3)
# ---------------------------------------------------------------------------


Z_ORDER_MAP: dict[str, int] = {
    "hair_back": 1,
    "legs_shoes": 2,
    "skirt": 3,
    "arm_left": 4,
    "arm_right": 5,
    "neck": 6,
    "torso": 7,
    "badge_star": 8,
    "neck_headphones": 9,
    "face_base": 10,
    "eye_left_sclera": 11,
    "eye_left_iris": 12,
    "eye_right_sclera": 13,
    "eye_right_iris": 14,
    "mouth": 15,
    "hair_side_left": 16,
    "hair_side_right": 17,
    "hair_bangs": 18,
    "eye_left_lid": 19,
    "eye_right_lid": 20,
    "brow_left": 21,
    "brow_right": 22,
    "hairclip_moon": 23,
    "ahoge": 24,
    "glasses": 25,
}


def default_pivot_for_part(pid: str, b: dict[str, float]) -> dict[str, float]:
    cx = b["x"] + b["width"] * 0.5
    cy = b["y"] + b["height"] * 0.5
    if pid in ("hair_back", "hair_bangs", "hair_side_left", "hair_side_right", "skirt"):
        return {"x": round(cx, 3), "y": round(b["y"] + b["height"] * 0.12, 3)}
    if pid == "ahoge":
        return {"x": round(b["x"] + b["width"] * 0.62, 3), "y": round(b["y"] + b["height"] * 0.88, 3)}
    if pid == "badge_star":
        return {"x": round(cx, 3), "y": round(b["y"] + b["height"] * 0.05, 3)}
    if pid == "arm_left":
        return {"x": round(b["x"] + b["width"] * 0.14, 3), "y": round(b["y"] + b["height"] * 0.10, 3)}
    if pid == "arm_right":
        return {"x": round(b["x"] + b["width"] * 0.86, 3), "y": round(b["y"] + b["height"] * 0.10, 3)}
    if pid in ("face_base", "neck"):
        return {"x": round(cx, 3), "y": round(b["y"] + b["height"] * 0.85, 3)}
    if pid == "torso":
        return {"x": round(cx, 3), "y": round(b["y"] + b["height"] * 0.82, 3)}
    if pid == "legs_shoes":
        return {"x": round(cx, 3), "y": round(b["y"] + b["height"] * 0.96, 3)}
    return {"x": round(cx, 3), "y": round(cy, 3)}


def build_rig_manifest(
    part_specs: list[dict[str, Any]],
    reg: dict[str, Any],
    eye_curves: dict[str, list[list[float]]],
    mouth_close_curve: list[list[float]],
) -> dict[str, Any]:
    cw = int(reg["logicalCanvas"]["width"])
    ch = int(reg["logicalCanvas"]["height"])
    spec_by_id = {s["id"]: s for s in part_specs}
    # Compute hairclip_moon rigid anchorUv relative to hair_bangs bounds (rigid follow without mesh distortion!).
    bangs_b = spec_by_id["hair_bangs"]["bounds"]
    clip_b = spec_by_id["hairclip_moon"]["bounds"]
    clip_piv = default_pivot_for_part("hairclip_moon", clip_b)
    clip_anchor_uv = [
        round(min(max((clip_piv["x"] - bangs_b["x"]) / max(bangs_b["width"], 1.0), 0.0), 1.0), 4),
        round(min(max((clip_piv["y"] - bangs_b["y"]) / max(bangs_b["height"], 1.0), 0.0), 1.0), 4),
    ]
    # Center mouth pivot directly on the midpoint of closeCurve!
    mid_pt = mouth_close_curve[len(mouth_close_curve) // 2]
    mouth_pivot = {"x": round(float(mid_pt[0]), 3), "y": round(float(mid_pt[1]), 3)}

    meta_table: dict[str, dict[str, Any]] = {
        "hair_back": {
            "zIndex": 1, "parentId": "head_root", "meshGrid": {"cols": 12, "rows": 14}, "depth": -0.35,
            "deformers": [
                {"type": "yawPitchParallax", "depth": -0.35, "cylinderSquash": 0.18},
                {"type": "physicsBend", "chainId": "hair_back", "uvAxis": "v", "maxShiftPx": 26.0},
            ],
        },
        "legs_shoes": {
            "zIndex": 2, "parentId": "root", "meshGrid": {"cols": 6, "rows": 8}, "depth": -0.05,
            "deformers": [{"type": "translate", "param": "ParamBodyAngleX", "x": 0.35, "y": 0.0}],
        },
        "skirt": {
            "zIndex": 3, "parentId": "torso", "meshGrid": {"cols": 10, "rows": 8}, "depth": 0.05,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.08, "cylinderSquash": 0.12, "source": "body"},
                {"type": "physicsBend", "chainId": "skirt", "uvAxis": "v", "maxShiftPx": 18.0},
            ],
        },
        "arm_left": {
            "zIndex": 4, "parentId": "torso", "meshGrid": {"cols": 6, "rows": 10}, "depth": 0.02,
            "deformers": [
                {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.45},
                {"type": "rotate", "param": "ParamBreath", "degPerUnit": -1.8},
            ],
        },
        "arm_right": {
            "zIndex": 5, "parentId": "torso", "meshGrid": {"cols": 6, "rows": 10}, "depth": 0.02,
            "deformers": [
                {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.45},
                {"type": "rotate", "param": "ParamBreath", "degPerUnit": 1.8},
            ],
        },
        "neck": {
            "zIndex": 6, "parentId": "torso", "meshGrid": {"cols": 6, "rows": 6}, "depth": 0.06,
            "deformers": [
                {"type": "translate", "param": "ParamAngleX", "x": 0.08, "y": 0.0},
                {"type": "rotate", "param": "ParamAngleZ", "degPerUnit": 0.18},
            ],
        },
        "torso": {
            "zIndex": 7, "parentId": "root", "meshGrid": {"cols": 10, "rows": 12}, "depth": 0.10,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.14, "cylinderSquash": 0.16, "source": "body"},
                {"type": "rotate", "param": "ParamBodyAngleZ", "degPerUnit": 0.55},
                {"type": "scale", "param": "ParamBreath", "x": 0.012, "y": 0.016},
                {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -3.2},
            ],
        },
        "badge_star": {
            "zIndex": 8, "parentId": "torso", "meshGrid": {"cols": 6, "rows": 10}, "depth": 0.20,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.22, "cylinderSquash": 0.08, "source": "body"},
                {"type": "physicsBend", "chainId": "badge_star", "uvAxis": "v", "maxShiftPx": 22.0},
            ],
        },
        "neck_headphones": {
            "zIndex": 9, "parentId": "torso", "meshGrid": {"cols": 8, "rows": 6}, "depth": 0.24,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.24, "cylinderSquash": 0.12, "source": "body"},
                {"type": "translate", "param": "ParamBreath", "x": 0.0, "y": -2.6},
            ],
        },
        "face_base": {
            "zIndex": 10, "parentId": "head_root", "meshGrid": {"cols": 14, "rows": 14}, "depth": 0.12,
            "deformers": [{"type": "yawPitchParallax", "depth": 0.12, "cylinderSquash": 0.24}],
        },
        "eye_left_sclera": {
            "zIndex": 11, "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 8}, "depth": 0.26,
            "eyeCloseCurve": eye_curves["left"],
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.26},
                {"type": "squashToCurve", "param": "ParamEyeLOpen", "invert": True},
                {"type": "bendCurve", "param": "ParamEyeLSmile", "amplitudePx": -6.0},
            ],
        },
        "eye_left_iris": {
            "zIndex": 12, "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 8}, "depth": 0.27,
            "clipMaskBy": "eye_left_sclera",
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.27, "cylinderSquash": 0.24},
                {"type": "translate", "param": "ParamEyeBallX", "x": 11.0, "y": 0.0},
                {"type": "translate", "param": "ParamEyeBallY", "x": 0.0, "y": -7.5},
                {"type": "scale", "param": "ParamEyeStarScale", "x": 0.18, "y": 0.18, "base": 1.0},
            ],
        },
        "eye_left_lid": {
            "zIndex": Z_ORDER_MAP["eye_left_lid"], "parentId": "face_base", "meshGrid": {"cols": 10, "rows": 8}, "depth": 0.29,
            "eyeCloseCurve": eye_curves["left"],
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.29, "cylinderSquash": 0.26},
                {"type": "squashToCurve", "param": "ParamEyeLOpen", "invert": True},
                {"type": "bendCurve", "param": "ParamEyeLSmile", "amplitudePx": -6.5},
            ],
        },
        "eye_right_sclera": {
            "zIndex": Z_ORDER_MAP["eye_right_sclera"], "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 8}, "depth": 0.26,
            "eyeCloseCurve": eye_curves["right"],
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.26, "cylinderSquash": 0.26},
                {"type": "squashToCurve", "param": "ParamEyeROpen", "invert": True},
                {"type": "bendCurve", "param": "ParamEyeRSmile", "amplitudePx": -6.0},
            ],
        },
        "eye_right_iris": {
            "zIndex": Z_ORDER_MAP["eye_right_iris"], "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 8}, "depth": 0.27,
            "clipMaskBy": "eye_right_sclera",
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.27, "cylinderSquash": 0.24},
                {"type": "translate", "param": "ParamEyeBallX", "x": 11.0, "y": 0.0},
                {"type": "translate", "param": "ParamEyeBallY", "x": 0.0, "y": -7.5},
                {"type": "scale", "param": "ParamEyeStarScale", "x": 0.18, "y": 0.18, "base": 1.0},
            ],
        },
        "eye_right_lid": {
            "zIndex": Z_ORDER_MAP["eye_right_lid"], "parentId": "face_base", "meshGrid": {"cols": 10, "rows": 8}, "depth": 0.29,
            "eyeCloseCurve": eye_curves["right"],
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.29, "cylinderSquash": 0.26},
                {"type": "squashToCurve", "param": "ParamEyeROpen", "invert": True},
                {"type": "bendCurve", "param": "ParamEyeRSmile", "amplitudePx": -6.5},
            ],
        },
        "brow_left": {
            "zIndex": Z_ORDER_MAP["brow_left"], "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 4}, "depth": 0.30,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.30, "cylinderSquash": 0.24},
                {"type": "translate", "param": "ParamBrowLY", "x": 0.0, "y": -8.0},
                {"type": "rotate", "param": "ParamBrowLAngle", "degPerUnit": 10.0},
                {"type": "bendCurve", "param": "ParamBrowLAngle", "amplitudePx": 3.5},
            ],
        },
        "brow_right": {
            "zIndex": Z_ORDER_MAP["brow_right"], "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 4}, "depth": 0.30,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.30, "cylinderSquash": 0.24},
                {"type": "translate", "param": "ParamBrowRY", "x": 0.0, "y": -8.0},
                {"type": "rotate", "param": "ParamBrowRAngle", "degPerUnit": -10.0},
                {"type": "bendCurve", "param": "ParamBrowRAngle", "amplitudePx": 3.5},
            ],
        },
        "mouth": {
            "zIndex": Z_ORDER_MAP["mouth"], "parentId": "face_base", "meshGrid": {"cols": 10, "rows": 8}, "depth": 0.32,
            "isDiffPart": True,
            "maxOpenHeightToWidthRatio": 0.58,
            "closeCurve": mouth_close_curve,
            "pivotOverride": mouth_pivot,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.32, "cylinderSquash": 0.22},
                {"type": "squashToCurve", "param": "ParamMouthOpenY", "invert": True, "curveRef": "closeCurve", "minThickness": 0.055},
                {"type": "bendCurve", "param": "ParamMouthForm", "amplitudePx": -4.2},
            ],
        },
        "hair_side_left": {
            "zIndex": Z_ORDER_MAP["hair_side_left"], "parentId": "head_root", "meshGrid": {"cols": 10, "rows": 14}, "depth": 0.36,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.36, "cylinderSquash": 0.20},
                {"type": "physicsBend", "chainId": "hair_side_left", "uvAxis": "v", "maxShiftPx": 24.0},
            ],
        },
        "hair_side_right": {
            "zIndex": Z_ORDER_MAP["hair_side_right"], "parentId": "head_root", "meshGrid": {"cols": 10, "rows": 14}, "depth": 0.36,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.36, "cylinderSquash": 0.20},
                {"type": "physicsBend", "chainId": "hair_side_right", "uvAxis": "v", "maxShiftPx": 24.0},
            ],
        },
        "hair_bangs": {
            "zIndex": Z_ORDER_MAP["hair_bangs"], "parentId": "head_root", "meshGrid": {"cols": 12, "rows": 10}, "depth": 0.44,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.44, "cylinderSquash": 0.18},
                {"type": "physicsBend", "chainId": "hair_bangs", "uvAxis": "v", "maxShiftPx": 13.0},
            ],
        },
        "hairclip_moon": {
            "zIndex": 23, "parentId": "hair_bangs", "meshGrid": {"cols": 2, "rows": 2}, "depth": 0.44,
            "rigidFollowParent": True,
            "anchorUv": clip_anchor_uv,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.44, "cylinderSquash": 0.18},
            ],
        },
        "ahoge": {
            "zIndex": 24, "parentId": "head_root", "meshGrid": {"cols": 6, "rows": 8}, "depth": 0.42,
            "deformers": [
                {"type": "yawPitchParallax", "depth": 0.42, "cylinderSquash": 0.12},
                {"type": "physicsBend", "chainId": "ahoge", "uvAxis": "v", "invertUv": True, "maxShiftPx": 30.0},
            ],
        },
        "glasses": {
            "zIndex": 25, "parentId": "face_base", "meshGrid": {"cols": 8, "rows": 4}, "depth": 0.56,
            "defaultVisible": False,
            "isDiffPart": True,
            "opacityParam": "ParamGlassesVisible",
            "deformers": [{"type": "yawPitchParallax", "depth": 0.56, "cylinderSquash": 0.16}],
        },
    }

    ordered_parts: list[dict[str, Any]] = []
    for spec in part_specs:
        pid = spec["id"]
        cfg = meta_table[pid]
        entry: dict[str, Any] = {
            "id": pid,
            "texture": spec["texture"],
            "zIndex": cfg["zIndex"],
            "parentId": cfg["parentId"],
            "bounds": spec["bounds"],
            "textureScale": spec["textureScale"],
            "pivot": cfg.get("pivotOverride", default_pivot_for_part(pid, spec["bounds"])),
            "meshGrid": cfg["meshGrid"],
            "depth": cfg["depth"],
            "defaultVisible": cfg.get("defaultVisible", True),
            "isDiffPart": cfg.get("isDiffPart", False),
            "deformers": cfg["deformers"],
        }
        for opt_k in (
            "clipMaskBy",
            "eyeCloseCurve",
            "closeCurve",
            "rigidFollowParent",
            "anchorUv",
            "opacityParam",
            "maxOpenHeightToWidthRatio",
        ):
            if opt_k in cfg:
                entry[opt_k] = cfg[opt_k]
        ordered_parts.append(entry)

    ordered_parts.sort(key=lambda p: p["zIndex"])

    return {
        "meta": {
            "id": "kuon-shin-v1",
            "version": 1,
            "canvasWidth": cw,
            "canvasHeight": ch,
            "maxYawDeg": 18,
            "maxPitchDeg": 12,
            "bodyMaxYawDeg": 8,
            "bodyMaxPitchDeg": 6,
            "registrationRef": "assets/rig/master-registration.json",
        },
        "cameras": {
            "bust": {"centerX": 544.0, "centerY": 420.0, "visibleHeight": 760.0},
            "full": {"centerX": 544.0, "centerY": 816.0, "visibleHeight": 1680.0},
        },
        "parts": ordered_parts,
        "physicsChains": [
            {
                "id": "ahoge",
                "targetPartId": "ahoge",
                "inputWeights": {"ParamAngleX": 0.45, "ParamAngleY": 0.35, "ParamAngleZ": 0.85, "ParamBodyAngleX": 0.25},
                "stiffness": 42.0,
                "damping": 5.2,
                "gravity": 0.15,
                "maxAngleDeg": 32.0,
            },
            {
                "id": "hair_bangs",
                "targetPartId": "hair_bangs",
                "inputWeights": {"ParamAngleX": 0.35, "ParamAngleZ": 0.65, "ParamBodyAngleX": 0.20},
                "stiffness": 58.0,
                "damping": 8.8,
                "gravity": 0.45,
                "maxAngleDeg": 14.0,
            },
            {
                "id": "hair_side_left",
                "targetPartId": "hair_side_left",
                "inputWeights": {"ParamAngleX": 0.50, "ParamAngleZ": 0.80, "ParamBodyAngleX": 0.35},
                "stiffness": 34.0,
                "damping": 6.4,
                "gravity": 0.55,
                "maxAngleDeg": 22.0,
            },
            {
                "id": "hair_side_right",
                "targetPartId": "hair_side_right",
                "inputWeights": {"ParamAngleX": 0.50, "ParamAngleZ": 0.80, "ParamBodyAngleX": 0.35},
                "stiffness": 34.0,
                "damping": 6.4,
                "gravity": 0.55,
                "maxAngleDeg": 22.0,
            },
            {
                "id": "hair_back",
                "targetPartId": "hair_back",
                "inputWeights": {"ParamAngleX": 0.40, "ParamAngleZ": 0.70, "ParamBodyAngleX": 0.40},
                "stiffness": 24.0,
                "damping": 5.8,
                "gravity": 0.65,
                "maxAngleDeg": 20.0,
            },
            {
                "id": "badge_star",
                "targetPartId": "badge_star",
                "inputWeights": {"ParamBodyAngleX": 0.75, "ParamBodyAngleZ": 0.90, "ParamAngleX": 0.15},
                "stiffness": 28.0,
                "damping": 5.0,
                "gravity": 0.80,
                "maxAngleDeg": 24.0,
            },
            {
                "id": "skirt",
                "targetPartId": "skirt",
                "inputWeights": {"ParamBodyAngleX": 0.65, "ParamBodyAngleZ": 0.70},
                "stiffness": 30.0,
                "damping": 6.2,
                "gravity": 0.75,
                "maxAngleDeg": 16.0,
            },
        ],
        "hitAreas": [
            {"id": "ahoge", "priority": 3, "partIds": ["ahoge"]},
            {"id": "face", "priority": 2, "partIds": ["face_base", "eye_left_sclera", "eye_right_sclera", "hair_bangs"]},
            {"id": "badge_torso", "priority": 1, "partIds": ["badge_star", "torso", "neck_headphones"]},
        ],
        "expressions": [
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
                    "ParamAngleZ": 9.0,
                    "ParamAngleY": 3.5,
                    "ParamBrowLY": 0.35,
                    "ParamBrowLAngle": 0.25,
                    "ParamBrowRY": -0.05,
                    "ParamMouthForm": 0.15,
                },
                "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0},
                "paramOverrides": {},
                "onEnterImpulse": [{"chainId": "ahoge", "impulseDegPerSec": 190.0}],
            },
            {
                "id": "focused",
                "label": "认真专注",
                "transitionMs": 300,
                "blinkIntervalScale": 1.25,
                "paramDeltas": {
                    "ParamAngleY": -2.5,
                    "ParamBrowLY": -0.22,
                    "ParamBrowRY": -0.22,
                    "ParamBrowLAngle": -0.28,
                    "ParamBrowRAngle": -0.28,
                    "ParamMouthForm": -0.25,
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
                    "ParamBrowLY": 0.55,
                    "ParamBrowRY": 0.55,
                    "ParamBrowLAngle": 0.18,
                    "ParamBrowRAngle": 0.18,
                },
                "eyeOpenScale": {"ParamEyeLOpen": 1.0, "ParamEyeROpen": 1.0},
                "paramOverrides": {"ParamEyeStarScale": 1.45, "ParamMouthOpenY": 0.42},
                "onEnterImpulse": [{"chainId": "ahoge", "impulseDegPerSec": 220.0}],
            },
            {
                "id": "sleepy",
                "label": "困倦疲惫",
                "transitionMs": 340,
                "blinkIntervalScale": 1.85,
                "paramDeltas": {
                    "ParamAngleY": -8.0,
                    "ParamAngleZ": -5.0,
                    "ParamBrowLY": -0.30,
                    "ParamBrowRY": -0.30,
                    "ParamBrowLAngle": 0.32,
                    "ParamBrowRAngle": 0.32,
                    "ParamMouthForm": -0.18,
                },
                "eyeOpenScale": {"ParamEyeLOpen": 0.46, "ParamEyeROpen": 0.46},
                "paramOverrides": {},
                "onEnterImpulse": [],
            },
        ],
    }


def _squash_mouth_highres(
    mouth_img: Image.Image,
    mouth_part: dict[str, Any],
    sc: float,
    ox: float,
    oy: float,
) -> tuple[np.ndarray, int, int]:
    """Evaluate default-pose squashToCurve (ParamMouthOpenY=0) in native high-res head space."""
    arr = np.asarray(mouth_img.convert("RGBA"), dtype=np.float32)
    ph, pw = arr.shape[:2]
    x0 = int(round((float(mouth_part["bounds"]["x"]) - ox) / sc))
    y0 = int(round((float(mouth_part["bounds"]["y"]) - oy) / sc))
    curve = mouth_part.get("closeCurve")
    if not curve or len(curve) < 2:
        return arr, x0, y0
    min_th = 0.055
    for d in mouth_part.get("deformers", []):
        if d.get("type") == "squashToCurve":
            min_th = float(d.get("minThickness", min_th))
            break
    c_xs = np.array([(pt[0] - ox) / sc - x0 for pt in curve], dtype=np.float32)
    c_ys = np.array([(pt[1] - oy) / sc - y0 for pt in curve], dtype=np.float32)
    xs_local = np.arange(pw, dtype=np.float32)
    y_curve_col = np.interp(xs_local, c_xs, c_ys)

    out_pm = np.zeros((ph, pw, 3), dtype=np.float32)
    out_a = np.zeros((ph, pw), dtype=np.float32)
    # Supersample 8 vertical taps per output pixel across the squashed mouth footprint.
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
    out_rgba = np.zeros((ph, pw, 4), dtype=np.float32)
    nz = out_a > 1e-4
    out_rgba[nz, :3] = np.clip(out_pm[nz] / out_a[nz, None], 0.0, 255.0)
    out_rgba[..., 3] = np.clip(out_a * 255.0, 0.0, 255.0)
    return out_rgba, x0, y0


def _composite_rig_to_rgb(
    rig: dict[str, Any],
    part_images: dict[str, Image.Image],
    reg: dict[str, Any],
) -> Image.Image:
    cw = int(rig["meta"]["canvasWidth"])
    ch = int(rig["meta"]["canvasHeight"])
    sc = float(reg["headToLogicalTransform"]["scale"])
    ox = float(reg["headToLogicalTransform"]["offsetX"])
    oy = float(reg["headToLogicalTransform"]["offsetY"])
    hr_w = int(reg["sources"]["headMaster"]["width"])
    hr_h = int(reg["sources"]["headMaster"]["height"])

    canvas_rgb = np.full((ch, cw, 3), 255.0, dtype=np.float32)

    def flush_hr(h_pm: np.ndarray, h_a: np.ndarray) -> None:
        inv_s = 1.0 / sc
        coeffs = (inv_s, 0.0, -ox * inv_s, 0.0, inv_s, -oy * inv_s)
        warped = [
            np.asarray(
                Image.fromarray(ch_arr, mode="F").transform(
                    (cw, ch), Image.Transform.AFFINE, coeffs, resample=Image.Resampling.BICUBIC, fillcolor=0.0
                ),
                dtype=np.float32,
            )
            for ch_arr in (h_pm[..., 0], h_pm[..., 1], h_pm[..., 2], h_a)
        ]
        canvas_rgb[...] = np.clip(
            np.stack(warped[:3], axis=-1) + canvas_rgb * (1.0 - warped[3][..., None]),
            0.0,
            255.0,
        )

    # Pre-cache high-res alpha maps for any clipMaskBy targets (e.g. eye_left_sclera, eye_right_sclera).
    hr_clip_masks: dict[str, np.ndarray] = {}
    needed_masks = {p["clipMaskBy"] for p in rig["parts"] if p.get("clipMaskBy")}

    h_pm: np.ndarray | None = None
    h_a: np.ndarray | None = None
    for p in sorted(rig["parts"], key=lambda item: float(item["zIndex"])):
        if not p.get("defaultVisible", True):
            continue
        pid = p["id"]
        if p.get("isDiffPart", False) and pid != "mouth":
            continue
        im = part_images[pid]
        if pid == "mouth" and p.get("closeCurve"):
            arr, x0, y0 = _squash_mouth_highres(im, p, sc, ox, oy)
        else:
            arr = np.asarray(im, dtype=np.float32)
            x0 = int(round((float(p["bounds"]["x"]) - ox) / sc)) if float(p.get("textureScale", 1.0)) > 1.01 else int(round(float(p["bounds"]["x"])))
            y0 = int(round((float(p["bounds"]["y"]) - oy) / sc)) if float(p.get("textureScale", 1.0)) > 1.01 else int(round(float(p["bounds"]["y"])))
        a = arr[..., 3] / 255.0
        if float(p.get("textureScale", 1.0)) > 1.01:
            if h_pm is None:
                h_pm = np.zeros((hr_h, hr_w, 3), dtype=np.float32)
                h_a = np.zeros((hr_h, hr_w), dtype=np.float32)
            sx0, sy0 = max(0, -x0), max(0, -y0)
            dx0, dy0 = max(0, x0), max(0, y0)
            cw_c = min(arr.shape[1] - sx0, hr_w - dx0)
            ch_c = min(arr.shape[0] - sy0, hr_h - dy0)
            if cw_c > 0 and ch_c > 0:
                s_rgb = arr[sy0 : sy0 + ch_c, sx0 : sx0 + cw_c, :3]
                s_a = a[sy0 : sy0 + ch_c, sx0 : sx0 + cw_c].copy()
                if pid in needed_masks:
                    m_full = np.zeros((hr_h, hr_w), dtype=np.float32)
                    m_full[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] = s_a
                    hr_clip_masks[pid] = m_full
                mask_id = p.get("clipMaskBy")
                if mask_id and mask_id in hr_clip_masks:
                    s_a = s_a * hr_clip_masks[mask_id][dy0 : dy0 + ch_c, dx0 : dx0 + cw_c]
                h_pm[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] = (
                    s_rgb * s_a[..., None] + h_pm[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] * (1.0 - s_a[..., None])
                )
                h_a[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] = s_a + h_a[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] * (1.0 - s_a)
        else:
            if h_pm is not None and h_a is not None:
                flush_hr(h_pm, h_a)
                h_pm = None
                h_a = None
            sx0, sy0 = max(0, -x0), max(0, -y0)
            dx0, dy0 = max(0, x0), max(0, y0)
            cw_c = min(arr.shape[1] - sx0, cw - dx0)
            ch_c = min(arr.shape[0] - sy0, ch - dy0)
            if cw_c > 0 and ch_c > 0:
                s_rgb = arr[sy0 : sy0 + ch_c, sx0 : sx0 + cw_c, :3]
                s_a = a[sy0 : sy0 + ch_c, sx0 : sx0 + cw_c]
                canvas_rgb[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] = (
                    s_rgb * s_a[..., None] + canvas_rgb[dy0 : dy0 + ch_c, dx0 : dx0 + cw_c] * (1.0 - s_a[..., None])
                )
    if h_pm is not None and h_a is not None:
        flush_hr(h_pm, h_a)

    return Image.fromarray(np.clip(np.round(canvas_rgb), 0, 255).astype(np.uint8), mode="RGB")


def main() -> int:
    reg = json.loads(REG_JSON_PATH.read_text(encoding="utf-8"))
    head_scale = float(reg["headToLogicalTransform"]["scale"])
    head_ox = float(reg["headToLogicalTransform"]["offsetX"])
    head_oy = float(reg["headToLogicalTransform"]["offsetY"])
    head_tex_scale = float(reg["sources"]["headMaster"]["textureScale"])

    body_rgb = np.asarray(Image.open(BODY_MASTER_PATH).convert("RGB"), dtype=np.float32)
    head_rgb = np.asarray(Image.open(HEAD_MASTER_PATH).convert("RGB"), dtype=np.float32)
    blank_rgb = np.asarray(Image.open(INPAINT_BLANK_FACE).convert("RGB"), dtype=np.float32)
    hback_rgb = np.asarray(Image.open(INPAINT_HAIR_BACK).convert("RGB"), dtype=np.float32)
    mopen_rgb = np.asarray(Image.open(INPAINT_MOUTH_OPEN).convert("RGB"), dtype=np.float32)
    glass_rgb = np.asarray(Image.open(INPAINT_GLASSES).convert("RGB"), dtype=np.float32)
    tclean_rgb = np.asarray(Image.open(INPAINT_TORSO_CLEAN).convert("RGB"), dtype=np.float32)
    comp_ref_img = Image.open(COMP_REF_PATH).convert("RGB")
    comp_ref_rgb = np.asarray(comp_ref_img, dtype=np.float32)

    head_parts, extra = build_head_parts(
        head_rgb, blank_rgb, hback_rgb, mopen_rgb, glass_rgb, body_rgb, tclean_rgb, reg
    )

    bw, bh = comp_ref_img.size
    by_g, bx_g = np.mgrid[0:bh, 0:bw].astype(np.float32)
    # Match Pillow AFFINE pixel-center convention (+0.5).
    xh_map = np.round((bx_g + 0.5 - head_ox) / head_scale).astype(np.int32)
    yh_map = np.round((by_g + 0.5 - head_oy) / head_scale).astype(np.int32)
    in_h = (xh_map >= 0) & (xh_map < head_rgb.shape[1]) & (yh_map >= 0) & (yh_map < head_rgb.shape[0])

    hp_cover_logical = np.zeros((bh, bw), dtype=bool)
    hp_a_h = head_parts["neck_headphones"][0][..., 3] >= 20
    hp_cover_logical[in_h] = hp_a_h[yh_map[in_h], xh_map[in_h]]

    body_parts, tclean_fixed = build_body_parts(body_rgb, tclean_rgb, comp_ref_rgb, hp_cover_logical)

    all_raw = {**body_parts, **head_parts}

    # PRD §2.2.2 Exclusive Visibility Ownership Pass (Advisor Step 5):
    # 1. Head domain (1254x1254): eye_*_lid (19/20) and brow_* (21/22) are INCLUDED here (removed from diff_ids)
    #    so their visible pixels copy verbatim head_rgb AND mark underlying de-inked hair pixels as `covered`,
    #    preventing master ink from ever being stamped back into hair_bangs / hair_side_*!
    clip_excl_head = dilate_mask(head_parts["hairclip_moon"][0][..., 3] > 20, 1)
    apply_visible_ownership_copy(
        all_raw,
        Z_ORDER_MAP,
        head_rgb,
        domain="head",
        exclude_mask=extra["mouthClosedMask"] | clip_excl_head,
        diff_ids=frozenset(
            {
                "glasses",
                "mouth",
                "eye_left_closed",
                "eye_right_closed",
                "hair_back",
                "face_base",
                "eye_left_sclera",
                "eye_right_sclera",
                "eye_left_iris",
                "eye_right_iris",
                "hairclip_moon",
            }
        ),
    )
    # Final post-ownership hygiene guard on hair_bangs: guarantee ZERO yellow clip spill & ZERO outer-ear skin pixels!
    bangs_post = all_raw["hair_bangs"][0]
    hh_p, hw_p = bangs_post.shape[:2]
    yy_p, xx_p = np.mgrid[0:hh_p, 0:hw_p]
    bpr = bangs_post[..., 0].astype(np.float32)
    bpb = bangs_post[..., 2].astype(np.float32)
    clip_box_p = (xx_p >= 772) & (xx_p <= 892) & (yy_p >= 436) & (yy_p <= 666)
    stray_y_post = clip_box_p & (bangs_post[..., 3] > 10) & (bpr > 130.0) & ((bpr - bpb) > 10.0)
    if stray_y_post.any():
        clean_p_post = (bangs_post[..., 3] >= 220) & ~stray_y_post & (bpb >= bpr - 4.0) & (bpr < 170.0)
        c_fix_p, ok_fix_p = sample_inward_rgb(bangs_post[..., :3].astype(np.float32), clean_p_post, stray_y_post, prefer_radius=3.0, max_r=28)
        bangs_post[stray_y_post, :3] = np.clip(
            np.round(np.where(ok_fix_p[stray_y_post, None], c_fix_p[stray_y_post], np.array([86.0, 46.0, 108.0]))),
            0,
            255,
        ).astype(np.uint8)
    stray_ear_post = (
        (yy_p >= 655)
        & ((xx_p < 462) | (xx_p > 792))
        & ~clip_box_p
        & (bangs_post[..., 3] > 10)
        & (bpr > 170.0)
        & ((bpr - bpb) > 5.0)
    )
    # Also strip any stray dark bangs pixel sitting over clean open right-eyelid skin (x in [764..792], y in [616..656]).
    stray_reye_skin = (
        (xx_p >= 764)
        & (xx_p <= 792)
        & (yy_p >= 616)
        & (yy_p <= 656)
        & (head_rgb[..., 0] > 220.0)
        & (head_rgb[..., 1] > 175.0)
        & ((head_rgb[..., 0] - head_rgb[..., 2]) > 10.0)
    )
    bangs_post[stray_ear_post | stray_reye_skin, 3] = 0
    # Sync visible inner shadowed back-hair directly behind jawline/above headphones (y in [780, 940]) onto hair_back
    # without ever touching occluded areas behind face/ears/neck or shirt/cardigan below y=940!
    hb_rgba = all_raw["hair_back"][0]
    hh_h, hh_w = head_rgb.shape[:2]
    hyy, hxx = np.mgrid[0:hh_h, 0:hh_w]
    above_hb_cov = np.zeros((hh_h, hh_w), dtype=bool)
    for pid, (rgba_h, src, _) in head_parts.items():
        if src == "head" and pid not in ("hair_back", "glasses", "mouth"):
            above_hb_cov |= rgba_h[..., 3] >= 12
    # Also exclude neck/torso logical area mapped back into head space.
    bx_from_h = np.clip(np.round(hxx * head_scale + head_ox).astype(np.int32), 0, bw - 1)
    by_from_h = np.clip(np.round(hyy * head_scale + head_oy).astype(np.int32), 0, bh - 1)
    neck_or_torso_cov = (body_parts["neck"][0][..., 3] >= 12) | (body_parts["torso"][0][..., 3] >= 12)
    body_cov_h = neck_or_torso_cov[by_from_h, bx_from_h]
    hm_not_shirt_or_neck = ~((hxx >= 520) & (hxx <= 734) & (hyy >= 920))
    # Sync visible inner shadowed back-hair behind jawline/ears/above headphones (y in [765, 1020]) onto hair_back
    # with a soft 14px vertical feather across y=765..779 so turning never exposes a hard luminance seam below ears!
    vis_inner_hb = (
        (hb_rgba[..., 3] >= 245)
        & ~above_hb_cov
        & ~body_cov_h
        & hm_not_shirt_or_neck
        & (hyy >= 765)
        & (hyy <= 1020)
        & (np.abs(hxx - hh_w / 2.0) <= 230)
    )
    if vis_inner_hb.any():
        w_hb = np.clip((hyy[vis_inner_hb].astype(np.float32) - 765.0) / 14.0, 0.0, 1.0)[..., None]
        cur_hb = hb_rgba[vis_inner_hb, :3].astype(np.float32)
        blended_hb = cur_hb * (1.0 - w_hb) + head_rgb[vis_inner_hb] * w_hb
        hb_rgba[vis_inner_hb, :3] = np.clip(np.round(blended_hb), 0, 255).astype(np.uint8)

    # 2. Body domain (1088x1632): build mask of logical pixels covered by ANY head part with zIndex >= 9
    #    (neck_headphones, face_base, side hair, bangs, etc.) so body parts underneath keep clean inpaint backing!
    head_cover_logical = np.zeros((bh, bw), dtype=bool)
    for pid, (rgba_h, src, _) in head_parts.items():
        if src != "head" or pid in ("glasses", "mouth", "hair_back"):
            continue
        if Z_ORDER_MAP[pid] >= 9:
            a_h = rgba_h[..., 3] >= 160
            head_cover_logical[in_h] |= a_h[yh_map[in_h], xh_map[in_h]]

    # Copy exact composite-reference onto visible body pixels (including visible neck chin-shadow above collar!),
    # excluding head-occluded zones; then clean torso's occluded zones & neck's collar-hidden lower oval!
    apply_visible_ownership_copy(
        all_raw,
        Z_ORDER_MAP,
        comp_ref_rgb,
        domain="body",
        exclude_mask=head_cover_logical,
    )
    torso_rgba = all_raw["torso"][0]
    neck_rgba_post = all_raw["neck"][0]
    badge_rgba = all_raw["badge_star"][0]
    # Keep neck's hidden lower tuck STRICTLY behind torso's shirt collar (torso alpha >= 30 & y >= 382) 100% pure
    # peach skin (sampled from bright lower-neck skin y=392..406, NEVER dark chin shadow!), while keeping 100% of
    # the visible V-neck neck skin & chin shadow completely untouched!
    nr_p = neck_rgba_post[..., 0].astype(np.float32)
    nb_p = neck_rgba_post[..., 2].astype(np.float32)
    neck_hidden_tuck = (neck_rgba_post[..., 3] > 10) & (torso_rgba[..., 3] >= 30) & (by_g >= 382)
    neck_left_edge_purple = (
        (neck_rgba_post[..., 3] > 10)
        & (bx_g <= 523)
        & (by_g >= 360)
        & (((nr_p - nb_p) < 12.0) | (rgb_luma(neck_rgba_post[..., :3].astype(np.float32)) < 165.0))
    )
    neck_fix = neck_hidden_tuck | neck_left_edge_purple
    if neck_fix.any():
        neck_clean_skin_ref = (
            (neck_rgba_post[..., 3] >= 240)
            & (torso_rgba[..., 3] < 20)
            & (by_g >= 390)
            & (by_g <= 406)
            & ((nr_p - nb_p) >= 16.0)
        )
        neck_fill_col = (
            np.median(neck_rgba_post[neck_clean_skin_ref, :3].astype(np.float32), axis=0)
            if neck_clean_skin_ref.any()
            else np.array([253.0, 224.0, 220.0], dtype=np.float32)
        )
        neck_rgba_post[neck_fix, :3] = np.clip(np.round(neck_fill_col), 0, 255).astype(np.uint8)
    torso_opaq = torso_rgba[..., 3] >= 200
    tc_shirt_dom = torso_opaq & (np.min(tclean_fixed, axis=-1) > 165.0) & (by_g < 765)
    tc_card_dom = torso_opaq & ~tc_shirt_dom
    # Strip any 1px warm skin spike strictly above the V-neck shirt collar (y < 428).
    t_r = torso_rgba[..., 0].astype(np.float32)
    t_g = torso_rgba[..., 1].astype(np.float32)
    t_b = torso_rgba[..., 2].astype(np.float32)
    collar_skin_spike = (by_g < 428) & (torso_rgba[..., 3] > 10) & (t_r > 175.0) & (t_g > 125.0) & ((t_r - t_b) > 12.0)
    torso_rgba[collar_skin_spike, 3] = 0

    # Replace occluded badge/lanyard/headphone zones on torso with globally calibrated spotless tclean_fixed
    # STRICTLY inside truly occluded interior (badge alpha >= 180 | head_cover_logical) — zero visible shirt bleach!
    badge_cov = badge_rgba[..., 3] >= 180
    occ_torso_raw = (badge_cov | head_cover_logical) & torso_opaq
    for dom_mask in (tc_shirt_dom, tc_card_dom):
        vis_clean = dom_mask & ~dilate_mask(occ_torso_raw, 6)
        occ_dom = occ_torso_raw & dom_mask
        if not occ_dom.any():
            continue
        if vis_clean.any():
            delta_rgb = np.median(torso_rgba[vis_clean, :3].astype(np.float32) - tclean_fixed[vis_clean], axis=0)
            delta_rgb = np.clip(delta_rgb, -14.0, 14.0)
        else:
            delta_rgb = np.zeros(3, dtype=np.float32)
        clean_cal = np.clip(tclean_fixed + delta_rgb[None, None, :], 0.0, 255.0)
        occ_f = np.asarray(
            Image.fromarray((occ_dom.astype(np.uint8) * 255), mode="L").filter(ImageFilter.GaussianBlur(3.0)),
            dtype=np.float32,
        ) / 255.0
        w_clean = np.where(erode_mask(occ_dom, 2), 1.0, np.where(occ_dom, np.clip(occ_f * 1.4, 0.4, 1.0), 0.0))
        cur_rgb = torso_rgba[..., :3].astype(np.float32)
        blended = cur_rgb * (1.0 - w_clean[..., None]) + clean_cal * w_clean[..., None]
        torso_rgba[occ_dom, :3] = np.clip(np.round(blended[occ_dom]), 0, 255).astype(np.uint8)

    PARTS_OUT_DIR.mkdir(parents=True, exist_ok=True)
    RIG_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)

    part_specs: list[dict[str, Any]] = []
    part_images: dict[str, Image.Image] = {}
    total_bytes = 0

    for pid, (rgba_full, src_kind, white_backed) in all_raw.items():
        cropped_img, rect = crop_part_with_padding(
            rgba_full, pad=PART_PADDING_PX, white_backed=white_backed
        )
        out_path = PARTS_OUT_DIR / f"{pid}.png"
        cropped_img.save(out_path, format="PNG")
        part_images[pid] = cropped_img
        total_bytes += cropped_img.width * cropped_img.height * 4

        if src_kind == "head":
            bounds = source_rect_to_logical(rect, head_scale, head_ox, head_oy)
            tex_scale = round(head_tex_scale, 6)
        else:
            bounds = source_rect_to_logical(rect, 1.0, 0.0, 0.0)
            tex_scale = 1.0

        part_specs.append(
            {
                "id": pid,
                "texture": f"assets/parts/{pid}.png",
                "bounds": bounds,
                "textureScale": tex_scale,
            }
        )

    rig = build_rig_manifest(part_specs, reg, extra["eyeCloseCurves"], extra["mouthCloseCurve"])
    RIG_OUT_PATH.write_text(json.dumps(rig, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Build contact sheet on #110e1b dark background.
    comp_img = _composite_rig_to_rgb(rig, part_images, reg)
    parts_sorted = sorted(rig["parts"], key=lambda p: p["zIndex"])
    cols = 5
    rows = math.ceil(len(parts_sorted) / cols)
    cell_w, cell_h, label_h, gap = 260, 260, 28, 10
    grid_w = cols * cell_w + (cols + 1) * gap
    grid_h = rows * (cell_h + label_h) + (rows + 1) * gap

    cmp_h = 520
    cmp_w_each = int(round(cmp_h * comp_ref_img.width / comp_ref_img.height))
    p_comp_full = comp_img.resize((cmp_w_each, cmp_h), Image.Resampling.BICUBIC)
    p_ref_full = comp_ref_img.resize((cmp_w_each, cmp_h), Image.Resampling.BICUBIC)
    head_box = (325, 45, 765, 485)
    z_size = (cmp_h - 40, cmp_h - 40)
    p_comp_head = comp_img.crop(head_box).resize(z_size, Image.Resampling.NEAREST)
    p_ref_head = comp_ref_img.crop(head_box).resize(z_size, Image.Resampling.NEAREST)

    total_w = max(grid_w, cmp_w_each * 2 + z_size[0] * 2 + gap * 5)
    total_h = 44 + grid_h + cmp_h + 56
    sheet = Image.new("RGB", (total_w, total_h), DARK_BG)
    draw = ImageDraw.Draw(sheet)
    draw.text(
        (gap, 12),
        f"KuonShinLive2D V1 Parts Contact Sheet | {len(parts_sorted)} parts | decoded RGBA8 = {total_bytes / (1024 * 1024):.2f} MB | face_margin={extra['faceMarginPx']}px ({extra['faceMarginPx'] / extra['headWidthPx'] * 100:.1f}% head width)",
        fill=(246, 234, 208),
    )

    for idx, p in enumerate(parts_sorted):
        r_idx, c_idx = divmod(idx, cols)
        x0 = gap + c_idx * (cell_w + gap)
        y0 = 44 + gap + r_idx * (cell_h + label_h + gap)
        draw.rectangle([x0, y0, x0 + cell_w - 1, y0 + cell_h + label_h - 1], outline=(59, 47, 92), width=1)
        im = part_images[p["id"]]
        tag = " [DIFF]" if p.get("isDiffPart") else ""
        draw.text((x0 + 6, y0 + 6), f"#{p['zIndex']:02d} {p['id']} ({im.width}x{im.height}){tag}", fill=(224, 166, 232))
        max_w, max_h = cell_w - 16, cell_h - 16
        s = min(max_w / im.width, max_h / im.height, 2.5)
        rw, rh = max(1, int(round(im.width * s))), max(1, int(round(im.height * s)))
        thumb = im.resize((rw, rh), Image.Resampling.BICUBIC)
        sheet.paste(thumb, (x0 + (cell_w - rw) // 2, y0 + label_h + (cell_h - rh) // 2), thumb)

    fy = 44 + grid_h + 10
    draw.text(
        (gap, fy),
        "Default Pose Compare: [1] Parts Composite (Full)  |  [2] Master Composite Ref (Full)  |  [3] Parts Composite (Head 2x)  |  [4] Master Ref (Head 2x)",
        fill=(246, 234, 208),
    )
    py_cmp = fy + 26
    cur_x = gap
    for panel in (p_comp_full, p_ref_full, p_comp_head, p_ref_head):
        sheet.paste(panel, (cur_x, py_cmp))
        cur_x += panel.width + gap

    CONTACT_SHEET_PATH.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(CONTACT_SHEET_PATH, format="PNG")

    print(
        f"Built {len(parts_sorted)} parts -> {PARTS_OUT_DIR}, rig -> {RIG_OUT_PATH}, "
        f"contact sheet -> {CONTACT_SHEET_PATH} (decoded RGBA8 = {total_bytes} bytes / {total_bytes / (1024 * 1024):.2f} MB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

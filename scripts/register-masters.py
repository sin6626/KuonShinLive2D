#!/usr/bin/env python3
"""Register the high-res head master onto the full-body logical canvas.

Outputs:
  - assets/rig/master-registration.json
  - .workflow/master-composite-ref.png
  - .workflow/master-registration-check.png
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BODY_PATH = REPO_ROOT / "assets/master/shin-live2d-master.png"
DEFAULT_HEAD_PATH = REPO_ROOT / "assets/master/shin-live2d-master-head.png"
DEFAULT_REG_JSON = REPO_ROOT / "assets/rig/master-registration.json"
DEFAULT_COMPOSITE_OUT = REPO_ROOT / ".workflow/master-composite-ref.png"
DEFAULT_CHECK_OUT = REPO_ROOT / ".workflow/master-registration-check.png"


def to_gray(rgb: np.ndarray) -> np.ndarray:
    return (
        0.299 * rgb[..., 0].astype(np.float32)
        + 0.587 * rgb[..., 1].astype(np.float32)
        + 0.114 * rgb[..., 2].astype(np.float32)
    )


def sobel_magnitude(gray: np.ndarray) -> np.ndarray:
    p = np.pad(gray, 1, mode="edge")
    gx = (
        -p[:-2, :-2]
        + p[:-2, 2:]
        - 2.0 * p[1:-1, :-2]
        + 2.0 * p[1:-1, 2:]
        - p[2:, :-2]
        + p[2:, 2:]
    )
    gy = (
        -p[:-2, :-2]
        - 2.0 * p[:-2, 1:-1]
        - p[:-2, 2:]
        + p[2:, :-2]
        + 2.0 * p[2:, 1:-1]
        + p[2:, 2:]
    )
    return np.hypot(gx, gy)


def foreground_mask(rgb: np.ndarray, bg_thresh: int = 248) -> np.ndarray:
    """Return True for non-white foreground pixels."""
    return np.any(rgb < bg_thresh, axis=-1)


def tight_bbox(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(mask)
    if ys.size == 0:
        raise ValueError("Empty foreground mask")
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    return x0, y0, x1 - x0, y1 - y0


def warp_head_to_canvas(
    head_img: Image.Image,
    canvas_size: tuple[int, int],
    scale: float,
    offset_x: float,
    offset_y: float,
    resample: int = Image.Resampling.BICUBIC,
    fillcolor: tuple[int, int, int] | int = (255, 255, 255),
) -> Image.Image:
    """Map head image onto logical canvas via xl = xh * scale + offset_x."""
    inv_s = 1.0 / scale
    # PIL AFFINE maps output pixel (xl, yl) -> input pixel (xh, yh):
    # xh = (xl - offset_x) / scale, yh = (yl - offset_y) / scale
    coeffs = (inv_s, 0.0, -offset_x * inv_s, 0.0, inv_s, -offset_y * inv_s)
    return head_img.transform(
        canvas_size,
        Image.Transform.AFFINE,
        coeffs,
        resample=resample,
        fillcolor=fillcolor,
    )


def sample_head_on_roi(
    head_arr: np.ndarray,
    xs_canvas: np.ndarray,
    ys_canvas: np.ndarray,
    scale: float,
    offset_x: float,
    offset_y: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Bilinear sample head_arr (H, W) or (H, W, C) at logical canvas coords."""
    h, w = head_arr.shape[:2]
    xh = (xs_canvas - offset_x) / scale
    yh = (ys_canvas - offset_y) / scale

    valid = (xh >= 0.0) & (xh <= w - 1.001) & (yh >= 0.0) & (yh <= h - 1.001)
    x0 = np.clip(np.floor(xh).astype(np.int32), 0, w - 2)
    y0 = np.clip(np.floor(yh).astype(np.int32), 0, h - 2)
    fx = np.clip(xh - x0, 0.0, 1.0)
    fy = np.clip(yh - y0, 0.0, 1.0)

    if head_arr.ndim == 3:
        fx = fx[..., None]
        fy = fy[..., None]

    v00 = head_arr[y0, x0]
    v10 = head_arr[y0, x0 + 1]
    v01 = head_arr[y0 + 1, x0]
    v11 = head_arr[y0 + 1, x0 + 1]
    sampled = (
        v00 * (1.0 - fx) * (1.0 - fy)
        + v10 * fx * (1.0 - fy)
        + v01 * (1.0 - fx) * fy
        + v11 * fx * fy
    )
    return sampled, valid


def zncc_masked(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> float:
    va = a[mask]
    vb = b[mask]
    if va.size < 64:
        return -1.0
    ma = va.mean()
    mb = vb.mean()
    da = va - ma
    db = vb - mb
    denom = float(np.sqrt(np.dot(da, da) * np.dot(db, db)))
    if denom < 1e-6:
        return -1.0
    return float(np.dot(da, db) / denom)


def fft_zncc_best_shift(
    body_feat: np.ndarray,
    templ_feat: np.ndarray,
    templ_mask: np.ndarray,
) -> tuple[float, int, int]:
    """Find (score, dy, dx) maximizing masked cross-correlation via FFT."""
    hb, wb = body_feat.shape
    ht, wt = templ_feat.shape
    if ht >= hb or wt >= wb:
        return -1.0, 0, 0

    t_masked = templ_feat * templ_mask
    n_mask = float(templ_mask.sum())
    if n_mask < 32:
        return -1.0, 0, 0

    t_mean = float(t_masked.sum() / n_mask)
    t_zero = (templ_feat - t_mean) * templ_mask
    t_norm = math.sqrt(float(np.sum(t_zero * t_zero)))
    if t_norm < 1e-6:
        return -1.0, 0, 0

    fh = 1 << (hb + ht - 1).bit_length()
    fw = 1 << (wb + wt - 1).bit_length()

    f_body = np.fft.rfft2(body_feat, s=(fh, fw))
    f_body2 = np.fft.rfft2(body_feat * body_feat, s=(fh, fw))
    f_tz = np.fft.rfft2(t_zero[::-1, ::-1], s=(fh, fw))
    f_m = np.fft.rfft2(templ_mask[::-1, ::-1], s=(fh, fw))

    num = np.fft.irfft2(f_body * f_tz, s=(fh, fw))[ht - 1 : hb, wt - 1 : wb]
    sum_b = np.fft.irfft2(f_body * f_m, s=(fh, fw))[ht - 1 : hb, wt - 1 : wb]
    sum_b2 = np.fft.irfft2(f_body2 * f_m, s=(fh, fw))[ht - 1 : hb, wt - 1 : wb]

    var_b = np.maximum(sum_b2 - (sum_b * sum_b) / n_mask, 1e-6)
    ncc_map = num / (np.sqrt(var_b) * t_norm)

    flat_idx = int(np.argmax(ncc_map))
    dy, dx = divmod(flat_idx, ncc_map.shape[1])
    return float(ncc_map[dy, dx]), int(dy), int(dx)


def estimate_registration(
    body_img: Image.Image,
    head_img: Image.Image,
) -> tuple[float, float, float, dict[str, Any]]:
    body_rgb = np.asarray(body_img, dtype=np.uint8)
    head_rgb = np.asarray(head_img, dtype=np.uint8)
    bw, bh = body_img.size
    hw, hh = head_img.size

    # Use upper half of body as search ROI (head + shoulders comfortably inside).
    roi_x0, roi_y0 = int(bw * 0.12), 0
    roi_x1, roi_y1 = int(bw * 0.88), int(bh * 0.48)
    body_roi_rgb = body_rgb[roi_y0:roi_y1, roi_x0:roi_x1]

    # Focus matching template on stable head + hair + face + headphones (exclude bottom shoulder cut).
    head_core_y0 = int(hh * 0.04)
    head_core_y1 = int(hh * 0.86)
    head_core_x0 = int(hw * 0.08)
    head_core_x1 = int(hw * 0.92)
    head_core_img = head_img.crop((head_core_x0, head_core_y0, head_core_x1, head_core_y1))

    # Stage 1: Coarse search at 1/4 resolution via FFT masked ZNCC on gradient + inverted luminance.
    ds = 4
    body_roi_ds_img = Image.fromarray(body_roi_rgb).resize(
        (body_roi_rgb.shape[1] // ds, body_roi_rgb.shape[0] // ds),
        Image.Resampling.AREA if hasattr(Image.Resampling, "AREA") else Image.Resampling.BILINEAR,
    )
    body_roi_ds_gray = to_gray(np.asarray(body_roi_ds_img, dtype=np.uint8))
    body_roi_ds_grad = sobel_magnitude(body_roi_ds_gray)
    body_roi_ds_inv = 255.0 - body_roi_ds_gray

    best_coarse = (-1e9, 0.35, 0.0, 0.0)
    for scale in np.linspace(0.24, 0.48, 49):
        tw = max(16, int(round(head_core_img.width * scale / ds)))
        th = max(16, int(round(head_core_img.height * scale / ds)))
        if tw >= body_roi_ds_gray.shape[1] - 2 or th >= body_roi_ds_gray.shape[0] - 2:
            continue
        t_img = head_core_img.resize((tw, th), Image.Resampling.BILINEAR)
        t_rgb = np.asarray(t_img, dtype=np.uint8)
        t_gray = to_gray(t_rgb)
        t_grad = sobel_magnitude(t_gray)
        t_inv = 255.0 - t_gray
        t_mask = foreground_mask(t_rgb, bg_thresh=248).astype(np.float32)

        s_grad, dy, dx = fft_zncc_best_shift(body_roi_ds_grad, t_grad, t_mask)
        # Evaluate luminance agreement at the same shift to break edge ambiguities.
        patch_inv = body_roi_ds_inv[dy : dy + th, dx : dx + tw]
        s_inv = zncc_masked(patch_inv, t_inv, t_mask > 0.5)
        score = 0.65 * s_grad + 0.35 * s_inv

        if score > best_coarse[0]:
            off_x = roi_x0 + dx * ds - head_core_x0 * scale
            off_y = roi_y0 + dy * ds - head_core_y0 * scale
            best_coarse = (score, float(scale), float(off_x), float(off_y))

    _, cur_scale, cur_ox, cur_oy = best_coarse

    # Stage 2: Full-resolution coordinate refinement on the stable head core (top 84% of head image).
    body_gray = to_gray(body_rgb)
    body_grad = sobel_magnitude(body_gray)
    head_gray = to_gray(head_rgb)
    head_grad = sobel_magnitude(head_gray)
    head_fg = foreground_mask(head_rgb, bg_thresh=248)

    # Pre-select evaluation box in logical canvas around coarse estimate.
    pad = 24
    ex0 = max(0, int(math.floor(cur_ox + head_core_x0 * cur_scale)) - pad)
    ey0 = max(0, int(math.floor(cur_oy + head_core_y0 * cur_scale)) - pad)
    ex1 = min(bw, int(math.ceil(cur_ox + head_core_x1 * cur_scale)) + pad)
    ey1 = min(bh, int(math.ceil(cur_oy + head_core_y1 * cur_scale)) + pad)

    ys_grid, xs_grid = np.mgrid[ey0:ey1, ex0:ex1].astype(np.float32)
    b_gray_roi = body_gray[ey0:ey1, ex0:ex1]
    b_grad_roi = body_grad[ey0:ey1, ex0:ex1]
    b_rgb_roi = body_rgb[ey0:ey1, ex0:ex1].astype(np.float32)
    b_fg_roi = foreground_mask(body_rgb[ey0:ey1, ex0:ex1], bg_thresh=248)

    # Core evaluation mask in head image coordinates (exclude bottom shoulder crop below 84%).
    ys_h = np.arange(hh, dtype=np.float32)[:, None]
    xs_h = np.arange(hw, dtype=np.float32)[None, :]
    in_upper_core = (ys_h < hh * 0.84).astype(np.float32)
    # Give facial/hairline/hairclip/headphone zone extra weight over thin ahoge tip.
    face_weight = np.where(
        (ys_h >= hh * 0.24) & (ys_h <= hh * 0.80) & (xs_h >= hw * 0.16) & (xs_h <= hw * 0.84),
        1.0,
        0.35,
    ).astype(np.float32)
    head_eval_mask_arr = head_fg.astype(np.float32) * in_upper_core
    head_weight_arr = face_weight * in_upper_core

    def eval_objective(sc: float, ox: float, oy: float) -> float:
        h_g, valid = sample_head_on_roi(head_gray, xs_grid, ys_grid, sc, ox, oy)
        h_gr, _ = sample_head_on_roi(head_grad, xs_grid, ys_grid, sc, ox, oy)
        h_m, _ = sample_head_on_roi(head_eval_mask_arr, xs_grid, ys_grid, sc, ox, oy)
        h_w, _ = sample_head_on_roi(head_weight_arr, xs_grid, ys_grid, sc, ox, oy)
        yh = (ys_grid - oy) / sc
        m = valid & ((h_m > 0.5) | b_fg_roi) & (yh >= 0.0) & (yh <= hh * 0.84)
        m_face = m & (h_w > 0.7)
        s_g = zncc_masked(b_gray_roi, h_g, m)
        s_gr = zncc_masked(b_grad_roi, h_gr, m)
        s_fg = zncc_masked(b_gray_roi, h_g, m_face)
        s_fgr = zncc_masked(b_grad_roi, h_gr, m_face)
        return 0.30 * s_gr + 0.25 * s_g + 0.25 * s_fgr + 0.20 * s_fg

    best_score = eval_objective(cur_scale, cur_ox, cur_oy)

    # Multi-resolution coordinate ascent (down to 0.0001 scale and 0.05px offset).
    steps = [
        (0.004, 2.0),
        (0.002, 1.0),
        (0.0008, 0.5),
        (0.0003, 0.2),
        (0.0001, 0.05),
    ]
    for s_step, xy_step in steps:
        improved = True
        iters = 0
        while improved and iters < 25:
            improved = False
            iters += 1
            for ds_k, dx_k, dy_k in (
                (s_step, 0.0, 0.0),
                (-s_step, 0.0, 0.0),
                (0.0, xy_step, 0.0),
                (0.0, -xy_step, 0.0),
                (0.0, 0.0, xy_step),
                (0.0, 0.0, -xy_step),
                # Coupled scale + center-preserving shift to escape diagonal valleys.
                (s_step, -0.5 * hw * s_step, -0.5 * hh * s_step),
                (-s_step, 0.5 * hw * s_step, 0.5 * hh * s_step),
            ):
                cand_s = cur_scale + ds_k
                cand_ox = cur_ox + dx_k
                cand_oy = cur_oy + dy_k
                sc_val = eval_objective(cand_s, cand_ox, cand_oy)
                if sc_val > best_score + 1e-7:
                    best_score = sc_val
                    cur_scale, cur_ox, cur_oy = cand_s, cand_ox, cand_oy
                    improved = True

    # Compute detailed alignment diagnostics on the aligned core region.
    h_rgb_warped, valid = sample_head_on_roi(
        head_rgb.astype(np.float32), xs_grid, ys_grid, cur_scale, cur_ox, cur_oy
    )
    h_gray_warped, _ = sample_head_on_roi(head_gray, xs_grid, ys_grid, cur_scale, cur_ox, cur_oy)
    h_grad_warped, _ = sample_head_on_roi(head_grad, xs_grid, ys_grid, cur_scale, cur_ox, cur_oy)
    yh_grid = (ys_grid - cur_oy) / cur_scale
    h_fg_warped = np.any(h_rgb_warped < 248.0, axis=-1)
    core_zone = valid & (yh_grid >= 0.0) & (yh_grid <= hh * 0.84) & (h_fg_warped | b_fg_roi)

    # Inner facial core (eyes, brows, mouth, cheeks, hairclip): yh in [0.30, 0.72], xh in [0.22, 0.78]
    xh_grid = (xs_grid - cur_ox) / cur_scale
    face_zone = (
        valid
        & (yh_grid >= hh * 0.30)
        & (yh_grid <= hh * 0.72)
        & (xh_grid >= hw * 0.22)
        & (xh_grid <= hw * 0.78)
    )

    abs_diff_core = np.abs(b_rgb_roi - h_rgb_warped)
    max_ch_diff_core = abs_diff_core.max(axis=-1)
    abs_diff_face = abs_diff_core[face_zone]

    # Silhouette IoU inside core zone.
    inter = int(np.sum(valid & (yh_grid >= 0.0) & (yh_grid <= hh * 0.84) & h_fg_warped & b_fg_roi))
    union = int(np.sum(core_zone))
    silhouette_iou = float(inter / max(union, 1))

    metrics = {
        "combinedObjective": round(best_score, 6),
        "grayZnccCore": round(zncc_masked(b_gray_roi, h_gray_warped, core_zone), 6),
        "gradZnccCore": round(zncc_masked(b_grad_roi, h_grad_warped, core_zone), 6),
        "grayZnccFace": round(zncc_masked(b_gray_roi, h_gray_warped, face_zone), 6),
        "gradZnccFace": round(zncc_masked(b_grad_roi, h_grad_warped, face_zone), 6),
        "rgbMaeCore": round(float(abs_diff_core[core_zone].mean()), 3),
        "rgbRmseCore": round(float(np.sqrt(np.mean((b_rgb_roi[core_zone] - h_rgb_warped[core_zone]) ** 2))), 3),
        "rgbMaeFace": round(float(abs_diff_face.mean()), 3),
        "maxChDiffP90Core": round(float(np.percentile(max_ch_diff_core[core_zone], 90)), 2),
        "silhouetteIoUCore": round(silhouette_iou, 6),
    }
    return cur_scale, cur_ox, cur_oy, metrics


def build_composite_reference(
    body_img: Image.Image,
    head_img: Image.Image,
    scale: float,
    offset_x: float,
    offset_y: float,
    shoulder_feather_start: float = 0.848,
    shoulder_feather_end: float = 0.864,
    center_feather_start: float = 0.935,
    center_feather_end: float = 0.962,
) -> tuple[Image.Image, Image.Image, np.ndarray]:
    """Composite the registered head master seamlessly onto the full-body master.

    Keeps 100% head master across the entire head, full hair tips (down to ~0.852 H),
    face, neck, and both headphone earcups (down to ~0.935 H), while cleanly masking out
    the head master's cropped outer cardigan shoulders so zero shoulder ghost remains.
    """
    bw, bh = body_img.size
    hw, hh = head_img.size

    warped_head = warp_head_to_canvas(
        head_img,
        (bw, bh),
        scale,
        offset_x,
        offset_y,
        resample=Image.Resampling.BICUBIC,
        fillcolor=(255, 255, 255),
    )

    body_arr = np.asarray(body_img, dtype=np.float32)
    head_arr = np.asarray(warped_head, dtype=np.float32)

    ys = np.arange(bh, dtype=np.float32)[:, None]
    xs = np.arange(bw, dtype=np.float32)[None, :]
    # Match Pillow Image.Transform.AFFINE pixel-center sampling convention (+0.5).
    xh = (xs + 0.5 - offset_x) / scale
    yh = (ys + 0.5 - offset_y) / scale

    in_x = np.clip(np.minimum(xh, (hw - 1.0) - xh) / 16.0, 0.0, 1.0)
    in_top = np.clip(yh / 8.0, 0.0, 1.0)

    # Central neck + curved headphone earcups mask in head coordinates.
    # Below the chin/ears (yh >= 0.78*H), never paste head master's white background over body master's
    # arms/shoulders, and below the curved earcup bottom hand off shirt/lanyard cleanly to body master.
    dx_norm = np.abs(xh / hw - 0.5)
    center_t = np.clip((dx_norm - 0.172) / (0.215 - 0.172), 0.0, 1.0)
    center_weight = 0.5 * (1.0 + np.cos(math.pi * center_t))

    # Tilted elliptical envelopes covering both purple crescent headphone earcups (long axis tilts inward at bottom).
    ang = math.radians(18.0)
    ca, sa = math.cos(ang), math.sin(ang)
    dx_l, dy_l = xh - 504.0, yh - 1074.0
    r_cup_l = np.sqrt(((dx_l * ca - dy_l * sa) / 88.0) ** 2 + ((dx_l * sa + dy_l * ca) / 104.0) ** 2)
    dx_r, dy_r = xh - 750.0, yh - 1074.0
    r_cup_r = np.sqrt(((dx_r * ca + dy_r * sa) / 88.0) ** 2 + ((-dx_r * sa + dy_r * ca) / 104.0) ** 2)
    cup_r_min = np.minimum(r_cup_l, r_cup_r)
    in_earcup_soft = np.clip((1.04 - cup_r_min) / 0.08, 0.0, 1.0)

    # Mask out head master's cropped outer purple cardigan shoulder (below hair tips y_head >= 0.842 H, outside headphones).
    # Require genuine purple cardigan (hb > hg + 10) so warm-brown/cream hair tips are NEVER erased!
    hr, hg, hb = head_arr[..., 0], head_arr[..., 1], head_arr[..., 2]
    is_outer_cardigan = (
        (yh >= hh * 0.842)
        & (dx_norm > 0.172)
        & (hr < 145.0)
        & (hg < 102.0)
        & (hb < 170.0)
        & ((hb - hg) > 10.0)
    )
    from PIL import ImageFilter

    cardigan_dilated = Image.fromarray((is_outer_cardigan.astype(np.uint8) * 255), mode="L").filter(
        ImageFilter.MaxFilter(3)
    )
    cardigan_soft = (
        np.asarray(cardigan_dilated.filter(ImageFilter.GaussianBlur(0.8)), dtype=np.float32) / 255.0
    )
    # Guarantee 100% suppression inside is_outer_cardigan itself so blur never leaks 3% dark shoulder onto white air.
    cardigan_soft = np.maximum(cardigan_soft, is_outer_cardigan.astype(np.float32))

    # Smoothly restrict head alpha below chin/ears (yh >= 0.78*H) ONLY where body_master actually has
    # cardigan sleeves/shoulders/shirt (never letting body_master's mismatched low-res floating hair tips
    # ghost through head_master's white gaps between high-res hair strands!).
    br_b, bg_b, bb_b = body_arr[..., 0], body_arr[..., 1], body_arr[..., 2]
    body_is_garment = (
        (ys >= 412.0)
        & (
            ((br_b < 140.0) & (bg_b < 102.0) & (bb_b < 165.0) & ((bb_b - bg_b) > 10.0))  # purple knit cardigan
            | ((np.minimum(np.minimum(br_b, bg_b), bb_b) > 175.0) & ((br_b - bb_b) < 12.0) & (xs >= 460.0) & (xs <= 628.0))  # white shirt
        )
    )
    garment_dilated = Image.fromarray((body_is_garment.astype(np.uint8) * 255), mode="L").filter(
        ImageFilter.MaxFilter(5)
    )
    garment_soft = (
        np.asarray(garment_dilated.filter(ImageFilter.GaussianBlur(1.0)), dtype=np.float32) / 255.0
    )
    # Never let body_master's mismatched low-res floating hair tips above the shoulders (y < 421, non-garment)
    # bleed into ref!
    body_is_non_cardigan_hair = (ys < 421.0) & ~body_is_garment & np.any(body_arr < 248.0, axis=-1)
    garment_soft = np.where(body_is_non_cardigan_hair, 0.0, garment_soft)
    head_fg_soft = np.clip((253.5 - np.min(head_arr, axis=-1)) / 10.0, 0.0, 1.0)
    lower_zone = np.clip((yh - hh * 0.76) / (hh * 0.04), 0.0, 1.0)
    # Outside garment pixels (e.g. air / body's duplicate hair tips), keep head_master opaque (1.0) so
    # zero ghost low-res hair tips leak behind head_master's crisp high-res hair tips!
    fg_gate = (1.0 - lower_zone * garment_soft) + (lower_zone * garment_soft) * head_fg_soft

    # Base vertical cutoff for hair tips & central neck/collar (above lanyard straps), extended smoothly
    # downward ONLY inside the curved earcup envelopes so earcups stay 100% high-res while lanyard shows cleanly.
    y_start_base = hh * (shoulder_feather_start + (0.880 - shoulder_feather_start) * center_weight)
    y_end_base = hh * (shoulder_feather_end + (0.900 - shoulder_feather_end) * center_weight)
    t_bot_base = np.clip((yh - y_start_base) / np.maximum(y_end_base - y_start_base, 1.0), 0.0, 1.0)
    in_bot_base = 0.5 * (1.0 + np.cos(math.pi * t_bot_base))
    in_bot_base = np.where(yh >= y_end_base, 0.0, in_bot_base)

    # Inside earcups, extend cutoff down to exact earcup bottom (center_feather_start..center_feather_end).
    t_bot_cup = np.clip(
        (yh - hh * center_feather_start) / max(hh * (center_feather_end - center_feather_start), 1.0),
        0.0,
        1.0,
    )
    in_bot_cup = 0.5 * (1.0 + np.cos(math.pi * t_bot_cup))
    in_bot_cup = np.where(yh >= hh * center_feather_end, 0.0, in_bot_cup)

    in_bot = np.maximum(in_bot_base, in_earcup_soft * in_bot_cup)

    alpha_2d = in_x * in_top * in_bot * fg_gate * (1.0 - cardigan_soft * (1.0 - center_weight))
    # Replace body_master's mismatched low-res floating hair tips (y < 421, non-garment) ONLY where head_arr is
    # pure white air (>= 245) — applied AFTER cardigan_soft so adjacent cardigan blur never re-leaks floating tips,
    # while never exposing head_arr's dark cropped outer shoulders (where head_is_white_air is False)!
    head_is_white_air = np.min(head_arr, axis=-1) >= 245.0
    alpha_2d = np.where(
        body_is_non_cardigan_hair & head_is_white_air & (yh < hh * 0.864) & (in_x > 0.5) & (in_top > 0.5),
        1.0,
        alpha_2d,
    )
    alpha = alpha_2d[..., None]

    comp_arr = head_arr * alpha + body_arr * (1.0 - alpha)
    # Where cropped head outer cardigan meets body's floating low-res cream hair tip right next to exterior white air
    # above the shoulder, neither master has real foreground -> set clean white background so no 2px smudge remains.
    near_head_air = (
        np.asarray(
            Image.fromarray((head_is_white_air.astype(np.uint8) * 255), mode="L").filter(ImageFilter.MaxFilter(3))
        )
        > 0
    )
    body_is_cream_hair = (ys < 420.0) & ((br_b - bb_b) > 8.0) & (bg_b >= bb_b - 2.0) & (br_b > 150.0)
    exterior_seam_air = is_outer_cardigan & body_is_cream_hair & near_head_air
    comp_arr[exterior_seam_air] = 255.0
    comp_img = Image.fromarray(np.clip(np.round(comp_arr), 0, 255).astype(np.uint8), mode="RGB")
    return comp_img, warped_head, alpha_2d


def build_check_collage(
    body_img: Image.Image,
    warped_head: Image.Image,
    composite_img: Image.Image,
    blend_alpha: np.ndarray,
    scale: float,
    offset_x: float,
    offset_y: float,
    head_size: tuple[int, int],
    metrics: dict[str, Any],
) -> Image.Image:
    """Create a 4-panel zoomed visual inspection sheet for human verification."""
    bw, bh = body_img.size
    hw, hh = head_size
    pad = 24
    cx0 = max(0, int(math.floor(offset_x)) - pad)
    cy0 = max(0, int(math.floor(offset_y)) - pad)
    cx1 = min(bw, int(math.ceil(offset_x + hw * scale)) + pad)
    cy1 = min(bh, int(math.ceil(offset_y + hh * scale)) + pad + 40)
    crop_box = (cx0, cy0, cx1, cy1)

    zoom = 2
    pw = (cx1 - cx0) * zoom
    ph = (cy1 - cy0) * zoom

    p_body = body_img.crop(crop_box).resize((pw, ph), Image.Resampling.NEAREST)
    p_head = warped_head.crop(crop_box).resize((pw, ph), Image.Resampling.NEAREST)
    p_comp = composite_img.crop(crop_box).resize((pw, ph), Image.Resampling.NEAREST)

    # Anaglyph overlay only inside blended head zone; neutral gray outside so shoulders aren't washed cyan.
    alpha_crop = blend_alpha[cy0:cy1, cx0:cx1]
    alpha_zoom = np.asarray(
        Image.fromarray(np.clip(alpha_crop * 255.0, 0, 255).astype(np.uint8)).resize(
            (pw, ph), Image.Resampling.NEAREST
        ),
        dtype=np.float32,
    ) / 255.0
    gb = to_gray(np.asarray(p_body, dtype=np.uint8))
    gh = to_gray(np.asarray(p_head, dtype=np.uint8))
    # Inside head region: R=body, G/B=head; outside: neutral body gray.
    g_mix = gh * alpha_zoom + gb * (1.0 - alpha_zoom)
    anaglyph = np.stack([gb, g_mix, g_mix], axis=-1)
    p_diff = Image.fromarray(np.clip(anaglyph, 0, 255).astype(np.uint8), mode="RGB")

    header_h = 56
    gap = 12
    canvas_w = pw * 4 + gap * 5
    canvas_h = ph + header_h + gap * 2
    sheet = Image.new("RGB", (canvas_w, canvas_h), (17, 14, 27))
    draw = ImageDraw.Draw(sheet)

    summary = (
        f"scale={scale:.6f} (textureScale={1.0 / scale:.4f})  "
        f"offset=({offset_x:.2f}, {offset_y:.2f})  "
        f"gradZNCC_core={metrics['gradZnccCore']:.4f}  "
        f"gradZNCC_face={metrics['gradZnccFace']:.4f}  "
        f"RGB_MAE_face={metrics['rgbMaeFace']:.2f}  "
        f"IoU={metrics['silhouetteIoUCore']:.4f}"
    )
    draw.text((gap, 8), summary, fill=(246, 234, 208))

    labels = [
        "1. Body Master (2x)",
        "2. Registered Head Master (2x)",
        "3. Composite Reference (2x)",
        "4. Red/Cyan Overlay (shift shows fringe)",
    ]
    panels = [p_body, p_head, p_comp, p_diff]
    for idx, (label, panel) in enumerate(zip(labels, panels)):
        px = gap + idx * (pw + gap)
        draw.text((px, 32), label, fill=(224, 166, 232))
        sheet.paste(panel, (px, header_h))

    return sheet


def main() -> int:
    parser = argparse.ArgumentParser(description="Register head master onto body logical canvas.")
    parser.add_argument("--body", type=Path, default=DEFAULT_BODY_PATH)
    parser.add_argument("--head", type=Path, default=DEFAULT_HEAD_PATH)
    parser.add_argument("--out-json", type=Path, default=DEFAULT_REG_JSON)
    parser.add_argument("--out-composite", type=Path, default=DEFAULT_COMPOSITE_OUT)
    parser.add_argument("--out-check", type=Path, default=DEFAULT_CHECK_OUT)
    args = parser.parse_args()

    body_img = Image.open(args.body).convert("RGB")
    head_img = Image.open(args.head).convert("RGB")

    scale, offset_x, offset_y, metrics = estimate_registration(body_img, head_img)
    composite_img, warped_head, blend_alpha = build_composite_reference(
        body_img, head_img, scale, offset_x, offset_y
    )
    check_img = build_check_collage(
        body_img,
        warped_head,
        composite_img,
        blend_alpha,
        scale,
        offset_x,
        offset_y,
        head_img.size,
        metrics,
    )

    head_fg = foreground_mask(np.asarray(head_img, dtype=np.uint8), bg_thresh=248)
    hx, hy, h_w, h_h = tight_bbox(head_fg)
    # Estimate head+hair vertical span inside head image (excluding cut shoulders below 84%).
    head_upper_fg = head_fg.copy()
    head_upper_fg[int(head_img.height * 0.84) :, :] = False
    ux, uy, uw, uh = tight_bbox(head_upper_fg)

    reg_payload = {
        "version": 1,
        "logicalCanvas": {
            "width": body_img.width,
            "height": body_img.height,
        },
        "sources": {
            "bodyMaster": {
                "path": "assets/master/shin-live2d-master.png",
                "width": body_img.width,
                "height": body_img.height,
                "textureScale": 1.0,
            },
            "headMaster": {
                "path": "assets/master/shin-live2d-master-head.png",
                "width": head_img.width,
                "height": head_img.height,
                "textureScale": round(1.0 / scale, 6),
            },
        },
        "headToLogicalTransform": {
            "scale": round(scale, 6),
            "offsetX": round(offset_x, 4),
            "offsetY": round(offset_y, 4),
            "formula": "logical = headPixel * scale + offset",
        },
        "headMasterBoundsInLogical": {
            "x": round(offset_x, 4),
            "y": round(offset_y, 4),
            "width": round(head_img.width * scale, 4),
            "height": round(head_img.height * scale, 4),
        },
        "headCoreBoundsInHeadPixels": {
            "x": ux,
            "y": uy,
            "width": uw,
            "height": uh,
            "fullForegroundBbox": {"x": hx, "y": hy, "width": h_w, "height": h_h},
        },
        "headCoreBoundsInLogical": {
            "x": round(ux * scale + offset_x, 4),
            "y": round(uy * scale + offset_y, 4),
            "width": round(uw * scale, 4),
            "height": round(uh * scale, 4),
        },
        "compositeBlend": {
            "shoulderFeatherStartHeadYRatio": 0.848,
            "shoulderFeatherEndHeadYRatio": 0.864,
            "centerFeatherStartHeadYRatio": 0.935,
            "centerFeatherEndHeadYRatio": 0.962,
            "centerHalfWidthRatioRange": [0.172, 0.215],
            "outerCardiganCutoffHeadYRatio": 0.842,
            "compositeRefPath": ".workflow/master-composite-ref.png",
            "checkCollagePath": ".workflow/master-registration-check.png",
        },
        "metrics": metrics,
    }

    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_composite.parent.mkdir(parents=True, exist_ok=True)
    args.out_check.parent.mkdir(parents=True, exist_ok=True)

    args.out_json.write_text(json.dumps(reg_payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    composite_img.save(args.out_composite, format="PNG")
    check_img.save(args.out_check, format="PNG")

    print(json.dumps(reg_payload, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

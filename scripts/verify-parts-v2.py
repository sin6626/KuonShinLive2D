#!/usr/bin/env python3
"""KuonShinLive2D v2 42-part asset & VRAM gate verifier."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
RIG_PATH = REPO_ROOT / "assets/rig/shin.rig.json"
PARTS_V2_DIR = REPO_ROOT / "assets/parts-v2"
DIST_DIR = REPO_ROOT / "dist"
MAX_MIPMAPPED_VRAM_BYTES = 24 * 1024 * 1024


def compute_mipmapped_rgba_bytes(width: int, height: int) -> int:
    w = max(1, width)
    h = max(1, height)
    total = 0
    while True:
        total += w * h * 4
        if w == 1 and h == 1:
            break
        w = max(1, w >> 1)
        h = max(1, h >> 1)
    return total


def main() -> int:
    errors: list[str] = []
    if not RIG_PATH.exists():
        print(f"ERROR: missing {RIG_PATH}", file=sys.stderr)
        return 1

    rig = json.loads(RIG_PATH.read_text(encoding="utf-8"))
    meta = rig.get("meta", {})
    parts = rig.get("parts", [])
    chains = rig.get("physicsChains", [])

    if meta.get("id") != "kuon-shin-v2" or meta.get("version") != 2:
        errors.append(f"Expected meta kuon-shin-v2 / version=2, got {meta.get('id')} / {meta.get('version')}")
    if len(parts) != 42:
        errors.append(f"Expected 42 parts in shin.rig.json, got {len(parts)}")
    if len(chains) != 11:
        errors.append(f"Expected 11 physicsChains in shin.rig.json, got {len(chains)}")

    raw_bytes = 0
    mip_bytes = 0
    referenced_names: set[str] = set()

    for part in parts:
        pid = part["id"]
        tex_rel = part["texture"]
        if not tex_rel.startswith("assets/parts-v2/"):
            errors.append(f"Part {pid} texture must live under assets/parts-v2/: {tex_rel}")
        tex_path = REPO_ROOT / tex_rel
        referenced_names.add(tex_path.name)
        if not tex_path.exists():
            errors.append(f"Missing texture file for {pid}: {tex_rel}")
            continue
        with Image.open(tex_path) as img:
            rgba = img.convert("RGBA")
            w, h = rgba.size
            alpha_extrema = rgba.getchannel("A").getextrema()
            if alpha_extrema[1] == 0:
                errors.append(f"Part {pid} texture is completely transparent")
            bounds = part["bounds"]
            scale = float(part["textureScale"])
            exp_w = bounds["width"] * scale
            exp_h = bounds["height"] * scale
            if abs(w - exp_w) > 2.5 or abs(h - exp_h) > 2.5:
                errors.append(
                    f"Part {pid} size mismatch: png=({w}x{h}) vs bounds*scale=({exp_w:.1f}x{exp_h:.1f})"
                )
            raw_bytes += w * h * 4
            mip_bytes += compute_mipmapped_rgba_bytes(w, h)

    disk_pngs = {p.name for p in PARTS_V2_DIR.glob("*.png")}
    if disk_pngs != referenced_names:
        extra = sorted(disk_pngs - referenced_names)
        missing = sorted(referenced_names - disk_pngs)
        errors.append(f"assets/parts-v2 mismatch: extra={extra}, missing={missing}")

    if mip_bytes > MAX_MIPMAPPED_VRAM_BYTES:
        errors.append(
            f"Mipmapped VRAM {mip_bytes / 1048576:.2f} MB exceeds {MAX_MIPMAPPED_VRAM_BYTES / 1048576:.2f} MB budget"
        )

    if DIST_DIR.exists():
        legacy_parts = DIST_DIR / "assets/parts"
        if legacy_parts.exists():
            errors.append("Legacy dist/assets/parts directory leaked into production bundle")
        for forbidden in ("assets/v2-head-proto", "assets/v2-full", "assets/v3-native"):
            if (DIST_DIR / forbidden).exists():
                errors.append(f"Temporary directory leaked into dist: {forbidden}")
        dist_v2 = DIST_DIR / "assets/parts-v2"
        if not dist_v2.exists():
            errors.append("Missing dist/assets/parts-v2 directory")
        else:
            dist_pngs = {p.name for p in dist_v2.glob("*.png")}
            if dist_pngs != referenced_names:
                errors.append(
                    f"dist/assets/parts-v2 count mismatch: got {len(dist_pngs)}, expected {len(referenced_names)}"
                )

    print(
        f"[verify-parts-v2] parts={len(parts)} chains={len(chains)} "
        f"rawVRAM={raw_bytes / 1048576:.2f}MB mipmappedVRAM={mip_bytes / 1048576:.2f}MB"
    )
    if errors:
        for err in errors:
            print(f"FAIL: {err}")
        print("OVERALL: FAIL")
        return 1

    print("OVERALL: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

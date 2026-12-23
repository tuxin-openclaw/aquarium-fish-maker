---
name: aquarium-fish-maker
description: "Create, cut out, normalize, validate, and package custom pixel fish or 8x9 animated spritesheets (spritesheet.webp + pet.json) compatible with Tuxin Aquarium and OpenAI Codex Desktop Pets. Use when the user asks to design, generate, fix, or pack a custom aquarium fish, pixel marine pet, or spritesheet."
---

# Aquarium Fish Maker

Build ready-to-swim custom pixel fish for **Tuxin Aquarium** (`/aquarium`) and **OpenAI Codex Desktop Pets** (`~/.codex/pets/<id>/`).

Choose one of two workflows based on the user's goal and image-generation budget:

| Mode | Output | Best For | Image-Gen Calls |
|---|---|---|---|
| **A. Single Fish** *(default)* | `fish.webp` (transparent, trimmed) | Fast, cheap, reliable; Tuxin Aquarium automatically adds sinusoidal tail-wagging, bobbing, horizontal flip, and emote bubbles | 1 |
| **B. 8×9 Animated Atlas** | `spritesheet.webp` (`1536×1872`) + `pet.json` + `contact-sheet.png` | True multi-frame animation (`idle`, `swim`, `wave`, `eat`, `sleep`) compatible with both Tuxin Aquarium and Codex Pets v1 | 5–6 (row-by-row from 1 base reference; `run-left` is auto-mirrored) |

---

## Mode A: Single Transparent Fish (Recommended Default)

1. **Generate or accept 1 image** of a single marine creature using this prompt template:
   ```text
   Draw one ultra-cute chibi retro pixel-art marine creature, full body, strict left-facing side view (head on the left, tail on the right).
   Style: crisp 32-bit pixel art, clean 1-2px dark outline (#171329), big cute head proportion, glossy eyes, soft pink blush, cel-shaded pixel highlights.
   Pure transparent background (or flat solid pure white background if the generator cannot output alpha), generous margin around fins and tail, single subject only, no text, no watermark, no grid lines, no water backdrop or cast shadow.
   Subject: <user description>
   ```
2. **Process & validate** with the bundled deterministic script (handles border flood-fill cutout for white/solid/checkerboard backgrounds, trims excess transparent margin, and encodes crisp WebP):
   ```bash
   node scripts/pack-fish.mjs single \
     --input raw-fish.png \
     --out ./output-fish \
     --name "小橘猫鱼" \
     --cutout \
     --tolerance 42
   ```
   - Omit `--cutout` if the source image already has a clean alpha channel.
   - Use `--tolerance 24` (light) if the fish has very pale outlines, or `--tolerance 68` (strong) for noisy JPEG backgrounds.
3. **Deliver**: Tell the user to open Tuxin Aquarium → **领养小鱼 → 导入图片** and drop `<out>/fish.webp`.

---

## Mode B: Full 8×9 Animated Atlas (Codex Pet v1 + Tuxin Aquarium)

Never ask an image model to draw all 72 cells of an 8×9 atlas in a single prompt—frames will drift in size and alignment. Follow the reference-guided row-by-row pipeline instead:

### Step 1: Lock a Canonical Base Image (`base.png`)
Generate or use 1 clean character reference (`base.png`) showing the creature's exact palette, silhouette, and proportions. Every subsequent row edit MUST pass `base.png` as a visual reference.

### Step 2: Generate Action Strips Row-by-Row
Generate one horizontal strip per state (white or transparent background, equal-spaced cells in a single row, no labels or borders):

| Row Index | State | Frames | Prompt Focus |
|---|---|---|---|
| `0` | `idle` | 6 | Gentle floating breath cycle, facing left, subtle fin flutter |
| `1` | `run-right` | 8 | Active swimming to the **right** (head right, tail left), smooth tail wave |
| `2` | `run-left` | 8 | **Do NOT generate** — `pack-fish.mjs` mirrors Row 1 automatically |
| `3` | `wave` | 4 | Happy greeting wiggle / raised fin / joyful eyes |
| `4` | `eat` | 5 | Excited upward hop & chomp animation |
| `6` | `sleep` | 6 | Calm resting / closed `- -` sleepy eyes |

*(Rows `5` failed, `7` running, and `8` review are optional; if omitted, `pack-fish.mjs` fills them cleanly from `idle` / `run-right` so the 8×9 atlas stays valid for both Tuxin Aquarium and Codex Desktop.)*

### Step 3: Pack, Anchor-Normalize & Validate Deterministically
Run `pack-fish.mjs pack` to slice each horizontal strip into individual frames, remove solid/checkerboard backgrounds if `--cutout` is enabled, trim each frame's alpha bounding box, normalize every frame to uniform scale anchored to the cell center-bottom (`192×208`), mirror `run-right` → `run-left`, assemble `1536×1872` `spritesheet.webp`, write `pet.json`, and render `contact-sheet.png`:

```bash
node scripts/pack-fish.mjs pack \
  --out ./my-pet \
  --id "cyber-octopus" \
  --name "赛博小章鱼" \
  --description "A glowing retro pixel octopus companion" \
  --idle ./strips/idle.png \
  --run-right ./strips/run-right.png \
  --wave ./strips/wave.png \
  --eat ./strips/eat.png \
  --sleep ./strips/sleep.png \
  --cutout
```

*(You can also pass `--config pack.json` to supply per-frame file arrays instead of strips; run `node scripts/pack-fish.mjs --help` for full CLI flags.)*

### Step 4: Visual QA & Selective Regeneration
1. Inspect `<out>/contact-sheet.png` visually:
   - Check that every active cell has one centered creature with consistent scale (no jumping or shrinking between frames).
   - Check that unused trailing cells in rows `0` (cols 6–7), `3` (cols 4–7), `4` (cols 5–7), and `6` (cols 6–7) are completely transparent.
2. Re-run `node scripts/pack-fish.mjs validate --input <out>/spritesheet.webp` to verify atlas geometry, transparency, row gutters, and trailing empty slots.
3. If a single row looks off, regenerate **only that row** and re-run `pack`.

### Step 5: Import / Install
- **Tuxin Aquarium**: Open **领养小鱼 → 导入图片** and drag both `spritesheet.webp` and `pet.json` together.
- **Codex Desktop**: Copy the output folder to `~/.codex/pets/<id>/` and refresh Pets in Settings.

---

## Rules & Pitfalls
- **Strict transparency check**: Never ship an opaque JPEG/PNG as an atlas; Tuxin Aquarium rejects opaque vertical photos so they aren't mistakenly sliced.
- **Name length**: Keep `displayName` ≤ 16 UTF-16 characters (never split emoji mid-cluster).
- **Small pixel art**: Images `≤ 192×192` are automatically encoded as lossless WebP to preserve razor-sharp pixel edges.

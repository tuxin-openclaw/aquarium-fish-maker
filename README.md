# Aquarium Fish Maker Skill

An open-source Agent Skill for creating, cutting out, normalizing, validating, and packaging custom pixel fish and **8×9 animated spritesheets** (`spritesheet.webp` + `pet.json`) compatible with **Tuxin Aquarium** and **OpenAI Codex Desktop Pets**.

## Features

- **Mode A — Fast Single Fish**: Cleanly cuts out white/solid/checkerboard backgrounds via border flood-fill (preserving interior white eyes & highlights), trims excess transparent padding, and outputs crisp `fish.webp` (lossless for pixel art `≤ 192px`). Tuxin Aquarium automatically animates it with sinusoidal tail-wagging, bobbing, and emote bubbles.
- **Mode B — Full 8×9 Animated Atlas (`1536×1872`)**: Reference-guided row-by-row pipeline inspired by Codex `hatch-pet`. Auto-mirrors `run-right` → `run-left`, normalizes every cell to uniform scale & anchor (`192×208`), writes `spritesheet.webp` + `pet.json`, renders a visual QA `contact-sheet.png`, and validates transparency, row gutters, and trailing empty slots.

## Install for Any Agent

```bash
npx skills add https://github.com/tuxin-openclaw/aquarium-fish-maker --skill aquarium-fish-maker
```

Or copy this directory into your agent's skills directory (e.g., `~/.agents/skills/` or `~/.codex/skills/`).

## CLI Quick Reference

Requires Node.js >= 22 and `sharp`.

```bash
# 1. Single transparent fish (auto-cutout white/solid background + trim)
node skills/aquarium-fish-maker/scripts/pack-fish.mjs single \
  --input raw-fish.png \
  --out ./out-fish \
  --name "小橘猫鱼" \
  --cutout

# 2. Pack an 8x9 animated spritesheet + pet.json + QA contact sheet
node skills/aquarium-fish-maker/scripts/pack-fish.mjs pack \
  --out ./out-pet \
  --id "cyber-octo" \
  --name "赛博小章鱼" \
  --idle ./strips/idle.png \
  --run-right ./strips/run-right.png \
  --wave ./strips/wave.png \
  --eat ./strips/eat.png \
  --sleep ./strips/sleep.png \
  --cutout

# 3. Validate any existing 8x9 or 8x11 spritesheet
node skills/aquarium-fish-maker/scripts/pack-fish.mjs validate \
  --input ./out-pet/spritesheet.webp
```

## Importing the Output

- **Tuxin Aquarium (`/aquarium`)**: Open **领养小鱼 → 导入图片** and drag in `fish.webp` (single mode) or both `spritesheet.webp` + `pet.json` together (atlas mode).
- **Codex Desktop**: Copy the output directory into `~/.codex/pets/<id>/` and refresh Pets in Settings.

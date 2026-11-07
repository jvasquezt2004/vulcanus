---
name: Vulcanus Desktop
description: A chat beside a live folder board, drawn as torn paper clippings pinned over a dimmed classical statue.
colors:
  paper: "oklch(0.975 0.006 245)"
  paper-dark: "oklch(0.33 0.032 250)"
  desk: "oklch(0.955 0.01 245)"
  desk-dark: "oklch(0.21 0.026 252)"
  ink: "oklch(0.2 0.025 255)"
  ink-dark: "oklch(0.95 0.008 245)"
  slate: "oklch(0.5 0.055 248)"
  slate-dark: "oklch(0.42 0.05 248)"
  slate-deep: "oklch(0.36 0.05 250)"
  slate-deep-dark: "oklch(0.34 0.045 250)"
  ember: "oklch(0.7 0.17 52)"
  ember-dark: "oklch(0.74 0.16 55)"
  ember-foreground: "oklch(0.2 0.025 255)"
  muted-foreground: "oklch(0.45 0.03 252)"
  muted-foreground-dark: "oklch(0.74 0.03 245)"
  border: "oklch(0.85 0.02 245)"
  border-dark: "oklch(0.38 0.03 250)"
  destructive: "oklch(0.52 0.2 27)"
  destructive-dark: "oklch(0.68 0.19 25)"
  ring: "oklch(0.52 0.09 250)"
typography:
  display:
    fontFamily: "'Bodoni Moda Variable', 'Bodoni 72', serif"
    fontSize: "2.4rem"
    fontWeight: 500
    lineHeight: 1.05
    letterSpacing: "-0.01em"
  display-sm:
    fontFamily: "'Bodoni Moda Variable', 'Bodoni 72', serif"
    fontSize: "1.65rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  body:
    fontFamily: "'Geist Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  caption-title:
    fontFamily: "'Geist Variable', ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.25
  label-mono:
    fontFamily: "'Geist Mono Variable', ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.25
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.625rem"
  xl: "0.875rem"
spacing:
  clip-gap: "34px"
  clip-pad: "10px"
  grid-cell: "64px"
  composer-inset: "20px"
components:
  button-send:
    backgroundColor: "{colors.ember}"
    textColor: "{colors.ember-foreground}"
    rounded: "{rounded.md}"
    size: "28px"
  button-primary:
    backgroundColor: "{colors.slate-deep}"
    textColor: "{colors.paper}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  clipping:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    padding: "10px"
    width: "232px"
  clipping-folder:
    backgroundColor: "{colors.slate}"
    textColor: "{colors.paper}"
    padding: "20px 10px 10px"
  label-title:
    backgroundColor: "{colors.slate-deep}"
    textColor: "{colors.paper}"
    typography: "{typography.display}"
    padding: "16px 24px"
  tag-new:
    backgroundColor: "{colors.ember}"
    textColor: "{colors.ember-foreground}"
    typography: "{typography.label-mono}"
    padding: "4px 10px"
---

# Design System: Vulcanus Desktop

## Overview

**Creative North Star: "The Pinned Desk"**

A desk covered in cool paper and slate card, pinned over a pale marble statue of Vulcan that sits low behind everything. The folder the agent works in is the desk: each file is a torn clipping, tilted by hand, and new work drops onto it. The chat is a plain, quiet column beside it. Dark mode is the same desk after hours: deep slate ink, marble paper, the statue dimmed.

The system is two registers. The chat column and controls are restrained shadcn-style UI (Geist, soft 10px radii, tonal slate surfaces). The board and its labels are the collage: ragged paper edges, drop shadows, small rotations, a Didone wordmark. The collage lives on the board and on the slate header strips; it does not leak into the chat body or form controls.

Ember (a warm orange) is the single signal color and is deliberately scarce. It means exactly three things: something is new, something is running, and send.

**Key Characteristics:**
- Cool blue-grey neutrals, all tinted toward hue 245-255; no pure black or white surfaces.
- Slate for structure (headers, folders), paper for content, ink for text, ember for signals only.
- Depth comes from the paper clippings (drop-shadow filters over a ragged mask); UI controls stay flat and tonal.
- Three type voices, each with a narrow job.
- Motion is one gesture: a clipping drops onto the board.

## Colors

A slate, paper, and ink palette with one ember accent; light and dark are the same hues with lightness inverted. Values in the frontmatter are normative; the `-dark` entries are the `.dark` overrides.

### Primary
- **Deep Slate** (`slate-deep`): the title labels on the board and chat header, primary buttons, audio play button, range accent. The darkest structural surface in light mode.
- **Foundry Slate** (`slate`): folder clippings and the folder tab, selection tint (38% mix).

### Secondary (the signal)
- **Ember** (`ember`, with `ember-foreground` ink on it): the NEW stamp, the "n new files · show" button, the busy pulse dot, the narrow-layout new-file dot, the audio progress fill, the textarea caret, and the enabled Send button. Nothing else.

### Neutral
- **Desk** (`desk` / `desk-dark`): app background, chat column.
- **Paper** (`paper` / `paper-dark`): clipping backing, cards, popovers, sidebar. Cool, never warm cream.
- **Ink** (`ink` / `ink-dark`): all text. Captions and metadata use `muted-foreground`.
- **Border** (`border`, `input`): hairline separators and input strokes. The board grid line is ink-slate at 14% alpha (`--board-line`), a 64px grid that pans and scales with the content.
- **Destructive** (`destructive`): errors only (load failure, retry).

### Named Rules
**The Scarce Ember Rule.** Ember appears only for new, running, and send. It is never a hover color, a link color, a decorative fill, or a selected state. If a screen shows more than one or two ember elements, something is wrong.

**The Cool Tint Rule.** Every neutral carries hue 245-255. Text on slate is near-white (`oklch(0.985 0.004 245)`), never pure `#fff` by token.

## Typography

**Display Font:** Bodoni Moda Variable (fallback Bodoni 72, serif)
**Body Font:** Geist Variable (fallback ui-sans-serif, system-ui)
**Label/Mono Font:** Geist Mono Variable (fallback ui-monospace)

**Character:** a high-contrast classical Didone for the two moments of voice, set against a neutral grotesque and its mono sibling that do all the working. Body text uses tabular numerals globally.

### Hierarchy
- **Display** (500, 2.4rem, 1.05): the board's current-folder title on its slate label. Optical sizing auto, -0.01em tracking.
- **Display small** (500, 1.65-1.75rem): the "Vulcanus" wordmark in the chat header (1.75rem), chat empty-state title (1.65rem), board empty-state titles at 1.5rem ("Pick a folder to pin", "Nothing pinned yet").
- **Body** (400, 14px): chat prose, descriptions, buttons (500, 0.8-0.875rem).
- **Caption title** (500, 13px, 1.25): clipping file name, truncated with a title tooltip.
- **Label mono** (400, 11-12px): paths and breadcrumbs (11.5px), sizes and ages on clippings (12px), page counts, zoom percent, harness versions, inline code, and the NEW stamp (700, 12px, wide tracking).

### Named Rules
**The Display Is Rare Rule.** Bodoni is the wordmark, the board title, and empty-state titles only. Never a button, label, tab, badge, or data.

**The Mono Is Data Rule.** Anything a person might copy or compare (paths, byte sizes, durations, timestamps, versions, code) is Geist Mono. Mono is not decoration for headings.

## Layout

Two columns from 900px up: chat `minmax(380px, 2fr)` and board `3fr`, separated by a hairline border. Below 900px they become one pane each, toggled by a header button; the ember dot on that button signals new files while the board is hidden. The page itself never scrolls (`overflow: hidden`, full height).

The board is a pannable, zoomable surface (zoom 25%-250%, wheel pans, ctrl/cmd-wheel or pinch zooms around the pointer, keys `+ - 0`). It auto-fits once per folder, then leaves the view alone once the person moves it. Clippings sit in explicit masonry columns (not CSS multicol): column width 232px, gap 34px, 2 to 6 columns chosen from file count and panel width, each new arrival goes to the shortest column and is stacked on top of its column; existing files keep their column. Odd columns are offset down 30px, and each clipping has a name-hashed left nudge of 0-19px and tilt of -2.6 to +2.6deg, so nothing aligns like a table. Clipping widths vary by kind (folder 196, text 208, pdf 190, audio 232, image 232, video 224, other 188). Vertical rhythm between clippings is 36px (mb-9). Floating chrome is inset 16-24px from the board edges; the chat composer is inset 20px.

## Elevation & Depth

Hybrid. Controls are flat and tonal: borders, slate and paper surfaces, `shadow-sm` only on the board toolbar. Depth is reserved for the collage: clippings and labels lift off the board with stacked drop-shadow filters.

### Shadow Vocabulary
- **Clipping at rest** (`filter: drop-shadow(0 1px 1.5px oklch(0.2 0.04 255 / 0.28)) drop-shadow(0 6px 10px oklch(0.2 0.04 255 / 0.16))`): follows the ragged mask, so the torn edge casts the shadow.
- **Clipping hovered or focused** (`drop-shadow(0 2px 2px oklch(0.2 0.04 255 / 0.3)) drop-shadow(0 12px 18px oklch(0.2 0.04 255 / 0.2))`): the clipping straightens to 0deg and lifts 3px.

### Named Rules
**The Shadow Follows The Tear Rule.** Shadows on paper are drop-shadow filters on the masked element, never box-shadow rectangles, so the ragged edge is what casts.

## Shapes

Two geometries. UI is softly rounded (base radius 0.625rem; scale 0.6x, 0.8x, 1x, 1.4x of it; icon buttons 12px max). Collage is ragged: no radius, a torn outline.

The ragged edge is an authored SVG path (a rectangle whose four edges wobble, 14 steps per side, with a 1.6 unit inset), used as a CSS mask on a backing "paper" layer only, so the content on top stays crisp. Six deterministic variants (seeded; the same seed always draws the same edge) are picked per file from a hash of its name. Paper layers extend 8px past the content (`-inset-2`; 12px on empty-state cards). Folder clippings are slate with a small ragged tab (64x16) on top-left. Thumbnails (image, video, pdf, text, audio strip) are square-cornered inside the paper, on `muted/60` or white. Circular shapes are only the audio and video play buttons and the busy dot. The statue is a fixed full-bleed background anchored right-center, `cover`, at 0.62 opacity (light) or 0.5 with `brightness(0.62) saturate(0.85)` (dark).

## Components

### Title labels (signature)
A slate-deep ragged strip with near-white text: the board's folder title with a mono breadcrumb beneath it (rotated -0.8deg), and the chat header strip holding the wordmark. They exist so text stays legible over any part of the statue. The breadcrumb's current segment is semibold; segments hover to `white/15`.

### Clipping (signature)
A file or folder pinned as paper. Paper backing, 10px padding, a thumbnail suited to the kind, then a two-line caption (name 13px medium, mono meta 12px: size and relative age, or item count for folders). Whole clipping is one open target. Hover/focus: straighten, lift, deeper shadow. Fresh clippings carry a NEW stamp (ember, mono bold 12px, rotated 6deg, top-right, shadow-md) and run the drop-in animation. Audio clippings have a slate round play button with an ember progress line; only one plays at a time.

### Buttons
- **Shape:** rounded 10px (`rounded-lg`); small 28px height, icon-sm 28px square.
- **Primary:** slate-deep fill, near-white text, 80% on hover. 1px press nudge on active.
- **Ghost / secondary:** tonal slate hover (muted), used in the board toolbar and header (on slate: `white/15` hover).
- **Send:** the only ember button: 28px square arrow, ember fill. Disabled: secondary fill, border, 50% text, not ember. Stop is a default (slate) square while a run is busy.
- **Focus:** 2px `ring` outline offset 2px, plus a 3px ring at 50% on buttons.

### Inputs / Composer
A card-tinted (`card/90`) input group: borderless textarea (min 56px high), a footer of two borderless 28px select triggers (model with harness name in muted text, effort) and Send. Caret is ember. Selects open sectioned menus, one group per harness with a mono version number and a hairline separator.

### Badges and status
Header badges (MCP, Auto-approve) are outlined chips on slate: `white/10` fill, `white/35` border. They are always visible: honest machinery is part of the product.

### Empty states
A single masked paper card centered on the board with a Bodoni title, one muted sentence, and at most one button. Loading is a plain mono line.

### Motion
One gesture: `clip-drop`, 0.5s `cubic-bezier(0.16, 1, 0.3, 1)`, from opacity 0, 22px above, scale 1.07 to rest, applied backwards-only so it never pins hover. Hover lift is 0.18s on the same curve. Busy and loading use `animate-pulse` and `animate-spin`. Under `prefers-reduced-motion: reduce` the clip transition and drop animation are removed.

## Do's and Don'ts

### Do:
- **Do** reserve ember for new, running and send, and give each of those at most one ember element in view.
- **Do** put a ragged-paper backing on anything that floats over the statue and carries text (slate-deep for titles, paper for content).
- **Do** mask only the backing layer; keep text and thumbnails on an unmasked layer above it.
- **Do** set paths, sizes, ages and code in Geist Mono; set the wordmark, board title and empty-state titles in Bodoni.
- **Do** derive tilt and paper variant from a hash of the item's name so a file looks the same every time.
- **Do** keep light and dark on the same hues; dark lowers the statue, it does not swap the palette.
- **Do** honor `prefers-reduced-motion` for any new board animation.

### Don't:
- **Don't** use ember for hover, selection, links, decoration, or any second status.
- **Don't** set Bodoni on buttons, labels, badges, tabs or data.
- **Don't** apply ragged edges, rotation or drop-shadow stacks to chat messages, inputs, menus or toolbars; the collage stays on the board and header strips.
- **Don't** use box-shadow rectangles on clippings, or tile the board into an aligned grid of equal cards.
- **Don't** use pure black or white surfaces; tint neutrals to hue 245-255.
- **Don't** place text directly on the statue without a paper or slate backing.
- **Don't** hardcode harness or model names in the UI; they come from the harnesses.

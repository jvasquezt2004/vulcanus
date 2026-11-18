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
- Motion is spatial: every change on the board has a visible path (files drop in, fly into folders, fall into the trash; folders are dived into).

## Colors

A slate, paper, and ink palette with one ember accent; light and dark are the same hues with lightness inverted. Values in the frontmatter are normative; the `-dark` entries are the `.dark` overrides.

### Primary
- **Deep Slate** (`slate-deep`): the title labels on the board and chat header, primary buttons, audio play button, range accent. The darkest structural surface in light mode.
- **Foundry Slate** (`slate`): folder clippings and the folder tab, selection tint (38% mix). In the macOS app a selected clipping gets a 2.5pt tint ring that follows its torn edge and tilt, a faint tint wash beneath the paper, and its name on a tint pill (slate-deep on folders), as in Finder; the pill's text is `on-tint` (near-white in light, deep ink in dark) to hold 4.5:1.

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
- **Caption title** (500, 13px, 1.25): clipping file name, up to two lines, then shortened in the middle so the end (numbers, dates, extension) stays readable; full name in the tooltip.
- **Kind tab** (Geist Mono 600, 9.5px, 0.8px tracking, capitals): the file's extension (max five letters; ZIP or FILE without one) on a small torn slate tab stuck to the clipping's top-left corner, tilted -2°. Files only; folders keep their blank tab. macOS app; Tauri port pending.
- **Label mono** (400, 11-12px): paths and breadcrumbs (11.5px), the clipping detail line (12px: size · duration for audio and video, or page count for PDFs · age; when it doesn't fit it drops the size, then the detail), page counts, zoom percent, harness versions, inline code, and the NEW stamp (700, 12px, wide tracking).

### Named Rules
**The Display Is Rare Rule.** Bodoni is the wordmark, the board title, and empty-state titles only. Never a button, label, tab, badge, or data.

**The Mono Is Data Rule.** Anything a person might copy or compare (paths, byte sizes, durations, timestamps, versions, code) is Geist Mono. Mono is not decoration for headings.

## Layout

Two columns from 900px up: chat `minmax(380px, 2fr)` and board `3fr`, separated by a hairline border. Below 900px they become one pane each, toggled by a header button; the ember dot on that button signals new files while the board is hidden. The page itself never scrolls (`overflow: hidden`, full height).

The board is a pannable, zoomable surface (zoom 25%-250%, wheel pans, ctrl/cmd-wheel or pinch zooms around the pointer, keys `+ - 0`). In the macOS app, dragging on empty board draws a selection box (tint 12% fill, 80% hairline; ⇧ or ⌘ adds to the selection) and ⌥-drag pans; on a narrow board the clippings start below the stacked controls. It auto-fits once per folder, then leaves the view alone once the person moves it. Clippings sit in explicit masonry columns (not CSS multicol): column width 232px, gap 34px, 2 to 6 columns chosen from file count and panel width, each new arrival goes to the shortest column and is stacked on top of its column; existing files keep their column. Odd columns are offset down 30px, and each clipping has a name-hashed left nudge of 0-19px and tilt of -2.6 to +2.6deg, so nothing aligns like a table. Clipping widths vary by kind (folder 196, text 208, pdf 190, audio 232, image 232, video 224, other 188). Vertical rhythm between clippings is 36px (mb-9). The first arrangement of a folder reads in order, top to bottom; only later arrivals go on top. Floating chrome is inset 16-24px from the board edges; the chat composer is inset 20px.

**Size and order (macOS app; Tauri port pending).** Three clipping sizes trade richness for count, chosen in the board controls or with ⌘1/⌘2/⌘3 and remembered per Mac:

| | Column | Gap | Rhythm | Odd offset | Max columns | Clipping |
|---|---|---|---|---|---|---|
| Large | 232 | 34 | 36 | 30 | 6 | everything above |
| Medium | 176 | 26 | 28 | 22 | 8 | widths x0.76, 6-line excerpts, 12.5/11px captions |
| Small | 124 | 20 | 24 | 14 | 12 | 112 tiles (folders 116): thumbnail (max 96 high) and a two-line name, no detail line, as in Finder's icon view |

Smaller sizes also choose more columns for the same file count. Order: **As It Happens** (default: the agent's new files on top, folders by name, files newest first, clippings keep their place), **Name**, **Kind**, **Size** (folders first) and **Date Modified** (everything mixed, newest first); the strict orders re-flow on every change. Changing size or order glides the cards to their new places, then refits. The controls are one glass group of two capsules: arrange (refresh, order, size) and view (zoom, fit, Show in Finder); on a narrow board they stack.

**HTML files** are ordinary clippings with a small live preview (the page laid out at 720 CSS px and zoomed down, ignoring the pointer); opening one shows the full interactive page in the viewer. The macOS app no longer has a full-width canvas; the Tauri app still does until the port.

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

### Folder stack (signature)
A folder clipping holds its newest three entries as small papers (74x70) standing up out of its top edge, behind the slate, as in a real folder: picture, video and PDF thumbnails, a few typed lines for text, a slate card for a subfolder, otherwise the extension in mono. They sit clear of the tab, newest in front, each tilted by a hash of its name (±6°). At rest 24pt shows; hovering the folder lifts them to 34pt and fans them; holding a file over it opens them to 48pt, and after 0.9s the folder opens (spring-loading, as in Finder). A file moved in lands first, then slides up as the newest paper. Empty folders stay flat. The macOS app has it; the Tauri port is pending.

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
Every change on the board has a visible path. The macOS app implements all of these; the Tauri app currently has `clip-drop` and hover only.

- **Folder dive (the focal moment):** opening a folder scales the board up to 1.7x around the folder's card while the folder's own board grows in from 0.3x around the same point; going back out runs it in reverse around the card of the folder being left. Incoming 0.5s `cubic-bezier(0.2, 0.7, 0.2, 1)`; the outgoing board clears in 0.2s ease-out so the two never sit half-visible together. The title label changes with it. The camera holds still during the dive, then glides (about 0.35s, cubic ease-out) to fit the new folder; layout growth also glides instead of cutting.
- **Drop (`clip-drop`):** new files fall in, 0.5s `cubic-bezier(0.16, 1, 0.3, 1)`, from opacity 0, 22px above, scale 1.07 to rest.
- **Reflow:** cards that change place glide (spring 0.5s, bounce 0.12). A leaving card collapses its slot inside its own exit, so neighbours slide into the gap in the same motion; arrivals open theirs.
- **Fly:** a file moved onto a folder card stays solid and shrinks into that card (0.45s, `cubic-bezier(0.45, 0, 0.2, 1)`), above other cards. The folder holds its old count for 0.3s, then bumps (to 1.07, bouncy spring back) as the count changes.
- **Fall:** a trashed file tips over (16°), drops and fades, 0.28s ease-in, beneath the neighbour taking its place. Other removals fade (0.22s).
- **Ink drying:** a file modified in the last 2.5s shows a slate sheen sweeping its thumbnail and an ember pulse with "writing…" in its caption (the running signal); the NEW stamp lands only once it settles. One ember element per card at a time.
- **Folder stack:** the peeking papers rise and fan on a spring (0.35s, bounce 0.2) when the folder is hovered or a file is held over it; a new paper slides up out of the folder (0.45s) once the file flying in has landed.
- **Hover:** 0.18s on the drop curve. The lift is visual only: the hit area stays the card's resting frame, so a lifted card never steals a neighbour's pointer.
- **Reduced motion:** reflow and exits become 0.2s fades (slots still close, gently), the folder change is a cross-fade, the camera cuts, and there is no bump, sheen, pulse or drop. Toasts fade instead of sliding. Busy and loading use `animate-pulse` and `animate-spin` on the web.

## Do's and Don'ts

### Do:
- **Do** reserve ember for new, running and send, and give each of those at most one ember element in view.
- **Do** put a ragged-paper backing on anything that floats over the statue and carries text (slate-deep for titles, paper for content).
- **Do** mask only the backing layer; keep text and thumbnails on an unmasked layer above it.
- **Do** set paths, sizes, ages and code in Geist Mono; set the wordmark, board title and empty-state titles in Bodoni.
- **Do** derive tilt and paper variant from a hash of the item's name so a file looks the same every time.
- **Do** keep light and dark on the same hues; dark lowers the statue, it does not swap the palette.
- **Do** honor `prefers-reduced-motion` (Reduce Motion on macOS) for any new board animation.
- **Do** give every change on the board a path: where a file goes, it visibly goes there.

### Don't:
- **Don't** use ember for hover, selection, links, decoration, or any second status.
- **Don't** set Bodoni on buttons, labels, badges, tabs or data.
- **Don't** apply ragged edges, rotation or drop-shadow stacks to chat messages, inputs, menus or toolbars; the collage stays on the board and header strips.
- **Don't** use box-shadow rectangles on clippings, or tile the board into an aligned grid of equal cards.
- **Don't** use pure black or white surfaces; tint neutrals to hue 245-255.
- **Don't** place text directly on the statue without a paper or slate backing.
- **Don't** hardcode harness or model names in the UI; they come from the harnesses.

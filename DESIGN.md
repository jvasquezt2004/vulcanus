---
name: Vulcanus Desktop
description: A chat beside a live folder board, set on the empty side of a studio photograph of Vulcan, with the forge light marking the agent's work.
colors:
  desk: "#cfc7c1"
  desk-dark: "#1f2933"
  paper: "#fbfaf9"
  paper-dark: "#2d3641"
  ink: "#121418"
  ink-dark: "#efefed"
  slate: "#4e6073"
  slate-dark: "#3f4f60"
  slate-deep: "#2a3644"
  slate-deep-dark: "#27323f"
  on-slate: "#f8f8f9"
  ember: "#ec7a2e"
  ember-dark: "#f69048"
  on-ember: "#121418"
  tint: "#2a3f57"
  tint-dark: "#84a2bf"
  on-tint: "#f7fafc"
  on-tint-dark: "#0f1724"
  folder-teal: "#1f525a"
  folder-teal-dark: "#2b6c76"
  folder-navy: "#25324a"
  folder-navy-dark: "#3a4d70"
  folder-moss: "#485233"
  folder-moss-dark: "#626e45"
  folder-plum: "#5d3544"
  folder-plum-dark: "#7a4a5e"
  folder-slate-blue: "#3b526d"
  folder-slate-blue-dark: "#516e8f"
  folder-forest: "#2a4a3e"
  folder-forest-dark: "#3c6857"
  folder-umber: "#5a4131"
  folder-umber-dark: "#7a5943"
  shadow: "#080d17"
typography:
  display:
    fontFamily: "'Funnel Display', ui-sans-serif, system-ui, sans-serif"
    fontSize: "46px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-1.2px"
  display-md:
    fontFamily: "'Funnel Display', ui-sans-serif, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.15
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  caption-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.25
  label-mono:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.25
  kind-pill:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "9.5px"
    fontWeight: 500
    letterSpacing: "0.9px"
  stamp:
    fontFamily: "ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "10.5px"
    fontWeight: 700
    letterSpacing: "1px"
rounded:
  pill-sm: "5px"
  inset: "10px"
  thumb: "11px"
  card-sm: "13px"
  card-md: "16px"
  bubble: "18px"
  card-lg: "20px"
  composer: "22px"
  sheet: "26px"
  capsule: "999px"
spacing:
  card-pad: "10px"
  column-gap: "34px"
  rhythm: "36px"
  board-side: "48px"
  title-inset: "28px"
  chrome-inset: "16px"
  reading-measure: "640px"
components:
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card-lg}"
    padding: "12px"
    width: "208px"
  card-folder:
    backgroundColor: "{colors.slate}"
    textColor: "{colors.on-slate}"
    rounded: "{rounded.card-lg}"
    padding: "20px 12px 12px"
    width: "196px"
  kind-pill:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.kind-pill}"
    rounded: "{rounded.capsule}"
    padding: "3px 7px"
  tag-new:
    backgroundColor: "{colors.ember}"
    textColor: "{colors.on-ember}"
    typography: "{typography.stamp}"
    rounded: "{rounded.capsule}"
    padding: "3px 8px"
  name-selected:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.on-tint}"
    typography: "{typography.caption-title}"
    rounded: "{rounded.pill-sm}"
    padding: "1px 5px"
  board-title:
    textColor: "{colors.ink}"
    typography: "{typography.display}"
  button-send:
    backgroundColor: "{colors.ember}"
    textColor: "{colors.on-ember}"
    rounded: "{rounded.capsule}"
    size: "28px"
  button-primary:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.on-tint}"
    rounded: "{rounded.capsule}"
  composer:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.composer}"
    padding: "12px"
  user-bubble:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "10px 14px"
  empty-state-card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
    padding: "28px"
    width: "380px"
---

# Design System: Vulcanus Desktop

> **Client status.** This system is built and shipping in the native macOS app (`apps/vulcanus-macos`, SwiftUI). The Tauri/React client (`apps/vulcanus-ui`, Windows and Linux) has the visual world: tokens, both studio photographs (their backdrops pre-faded to transparent PNGs, since its web engines do not apply CSS masks to the page background reliably), Funnel Display, folder cloth, content-shaped file cards, the glass veil, the forge light and wide video cards. Where this file says Liquid Glass, Tauri uses a CSS `backdrop-filter` frost on floating chrome only; cards use a tinted fill with a top-lit edge and no live blur, so hover stays cheap on software-rendered WebKit. The board behaviour is ported too: sizes and orders (Ctrl/Cmd 1-3), the folder stack, the folder dive, fly and fall exits with the folder bump, gliding reflow (a measured masonry), drag-select (Alt-drag or the middle button pans) and spring-loading. Differences: the HTML card preview is a scaled, pointer-free sandboxed frame rather than a snapshot, the dive grows the new folder in without zooming the old one out, and an exit plays before its file operation runs.

## Overview

**Creative North Star: "Studio Sweep"**

Vulcan is photographed like a product on a seamless studio backdrop, and the board is the empty side of that photograph. The canvas is the backdrop's own colour (warm taupe by day, deep slate by night), so the window runs straight into the photo with no seam. The bust stands on the right of the board at full strength; the folder's name is set large in Funnel Display on the open space to its left, and the files sit beneath it as softly rounded cards, each tinted by what it is.

The system has two registers. Window structure is native: sidebar, toolbar, menus, sheets and popovers are the platform's own, with Liquid Glass on macOS 26 and the system material before it. The board is the brand: kind-tinted cards with a thin glass rim around a solid panel, a slight hand-placed tilt, and the forge light. The chat column sits on the same canvas so the window reads as one room.

Ember is the single signal and appears as the forge light: the card the agent is writing glows warm from beneath and breathes; a new file keeps a low glow and a NEW pill until it is opened; Send and the running pulse are ember. Everything else is ink, canvas, card tones and the slate tint.

**Key Characteristics:**
- The canvas is the photograph's backdrop colour; the statue is the brand and is never dimmed.
- Cards are tinted Liquid Glass: files in warm ivory (the backdrop's own family, lighter), folders in deep cloth colours that stand out against it. The tint is strong enough that text stays crisp; text never sits on the bare photo.
- One display face (Funnel Display) for the board title, wordmark and empty states; the system UI face for working text; monospace for anything copied or compared.
- Ember means running, new and send, nothing else.
- Every change on the board has a visible path.

## Colors

A warm studio taupe and cool night slate, near-black ink, six muted kind tones and one ember. Values in the frontmatter are normative and are written as sRGB hex from `Brand.swift`; each `-dark` entry is the Dark Mode value of the same token.

### Primary
- **Studio Slate** (`slate`): structure in the chrome (no longer folder cards: folders wear their own cloth colour, see Folder cloth). Text on slate and on folder cloth is `on-slate`.
- **Deep Slate** (`slate-deep`): the selected folder's name pill, the audio and viewer play buttons, subfolder papers in the folder stack take their own cloth colour, the viewer's scrubber.
- **Control Tint** (`tint`): the app's accent for controls, selection rings and washes, the drag-select box, breadcrumb drop targets, primary and Stop buttons. Lifted to a pale blue-grey in Dark Mode so selections stay legible; text on it is `on-tint` (10.3:1 light, 6.8:1 dark).

### Secondary (the signal)
- **Forge Ember** (`ember`, `on-ember` ink on it): the forge glow under a card being written or new, the NEW pill, the running pulse (breadcrumb "agent working", caption "writing…", chat "Working…"), the "n new files · show" button, the audio progress fill, the composer caret, and the enabled Send button.

### Neutral
- **Studio Backdrop** (`desk`): the canvas of the board and the chat column. Sampled from the photographs so the board and photo meet without an edge.
- **Clean Sheet** (`paper`): text and HTML cards, user message bubbles, empty-state cards, the kind pill.
- **Ink** (`ink`): all text on canvas and cards (11:1 on the light canvas, 12.8:1 on the dark). Secondary text is ink at reduced opacity or the system secondary colour.
- **Folder cloth** (`folder-teal`, `folder-navy`, `folder-moss`, `folder-plum`, `folder-slate-blue`, `folder-forest`, `folder-umber`): every folder takes one, chosen by its name; a sibling that would repeat a colour already on the board takes the next free one, so neighbours always differ (colours repeat only past seven folders). No orange in the set: that is the forge light. Files are `paper` (warm ivory); their kind reads from the thumbnail and the kind pill.
- **Shadow** (`shadow`): the deep ink all shadows are cast in; never pure black.
- **Errors** use the system red (8% fill, 25% hairline) and are the only red.

### Named Rules
**The Forge Light Rule.** Ember appears only for running, new and send. It is never a hover, selection, link or decoration colour. Selection is the slate tint.

**The Seamless Backdrop Rule.** The canvas colour is the photograph's backdrop. Change one and the other must be resampled; a visible seam between board and photo is a defect.

**Hand placement.** Cards show a grab cursor; dragging carries the card itself (at board scale, lifted 4.5% with a deeper shadow, swaying up to ±5° with the drag's speed, settling with a soft spring when it lands), with a small glass hint at the pointer ("Move to …", "Place here"); folder cards and breadcrumb segments light up under it. On macOS the drag hands over to the system (as file icons) when it leaves the board, so files can still go to Finder or another app. The board lays itself out automatically, but any card can be dragged to an empty spot and it stays there (per folder, remembered on that machine). It is purely visual: the file does not move; dropping onto a folder still moves the file into it. A placed card leaves the flow and the others close up behind it. **Tidy Up** (order menu, and the board's context menu on macOS) returns to the automatic layout; changing the size or order also tidies up.

**Selection as context.** Files selected on the board ride along with the next message: the composer shows them as tint chips (each removable, plus "Don't attach") and its placeholder becomes "Ask about the selected files…". The prompt carries them as a labelled list after the person's words (`[Files I selected on the board, relative to the working folder]` then `- path` lines; the same format in both apps), and the sent message shows them as chips under the words. Once sent, the selection is not attached again until it changes.

**File faces.** Each file card is designed around its content, inside a 5pt band of the card's own glass (3pt at Small). Every piece of glass on a file card (the band, caption bars, kind pills, play discs) wears one tint, `glass-veil` (ivory at 80%), so it looks the same over any picture and text stays crisp; folders keep their cloth colours. **Pictures** (images, video posters, PDF first pages, web-page snapshots) fill the card edge to edge at their own shape, never cropped (video cards span two columns so the whole 16:9 frame shows), with the name and details on a Liquid Glass caption bar over the lower third, the kind pill and the video play disc as small glass pieces on the picture; **documents** read as a page on near-solid ivory: a short first line becomes the title (Markdown marks stripped), then the opening lines in the system face (mono for code and data), fading out; **recordings** show their real waveform (40 peaks read from the file) beside a deep-slate play disc, the played part in ember. Archives and other files keep the plain layout.

**The Folders Carry The Colour Rule.** Colour on the board belongs to folders (containers you go into); files stay ivory so the board reads calm. Do not tint files by kind, and do not add a folder colour closer to another than the existing ones are to each other.

## Typography

**Display Font:** Funnel Display, bundled (SIL OFL), semibold (fallback system-ui)
**Body Font:** SF Pro, the system UI face (on the web: system-ui)
**Label/Mono Font:** SF Mono, the system monospace (on the web: ui-monospace)

**Character:** a wide, modern grotesk display with soft terminals for the few moments of voice, beside the native UI face for everything working and its mono sibling for data.

### Hierarchy
- **Display** (600, 46pt, -1.2pt tracking, one line): the current folder's name on the canvas, top-left of the board. The launch wordmark "Vulcanus" uses the same face at 40pt.
- **Display medium** (600, 30pt): empty-state titles on the board and in the chat ("Pick a folder to pin", "Nothing pinned yet", "What should we work on?").
- **Body** (400, 13pt, the system body size): chat prose, composer, buttons, descriptions. Chat replies and the thread hold a 640pt reading measure; user bubbles are at most 520pt wide.
- **Caption title** (600, 13 / 12.5 / 11.5pt by card size): the file name, up to two lines, then shortened in the middle so the end (numbers, dates, extension) stays readable; full name in the tooltip.
- **Label mono** (400, 12pt; 11pt on medium and small cards): the breadcrumb, the caption's detail line (size · duration or page count · age; when it does not fit it drops the size, then the detail), zoom percent, paths in the chat, tool-call details (11.5pt), text excerpts (11.5 / 10 / 7.5pt).
- **Kind pill** (mono 500, 9.5pt, 0.9pt tracking, capitals): the file's extension, at most five letters (ZIP or FILE without one).
- **Stamp** (mono 700, 10.5pt, 1pt tracking): the NEW pill only.

### Named Rules
**The Display Is Rare Rule.** Funnel Display is the board title, the wordmark and empty-state titles. Never a button, label, pill, badge or data.

**The Mono Is Data Rule.** Anything a person might copy or compare (paths, sizes, durations, dates, versions, extensions, code) is monospace. Mono is not decoration for headings.

## Layout

The window is a native three-column split: history sidebar (200-320pt, ideal 240), chat (from 360pt, ideal 520) and the board. Below 1180pt of window width the history tucks away and can be reopened. The board fills the rest.

**The board** is a pannable, zoomable canvas (25%-250%; wheel and trackpad pan, pinch or ⌘/⌃-scroll zoom around the pointer, keys `+ - 0`, two-finger double-tap fits). It is left-aligned: the folder title sits 28pt in and 22pt down, the cards start 48pt in under it (150pt top inset), and the photograph fills the right third behind. Fitting matches the board's width to the panel, shrinks for height only down to 70%, never enlarges past 100%, and happens once per folder; after the person pans or zooms, layout changes leave the view alone. Dragging on empty board draws a selection box (tint 12% fill, 80% hairline; ⇧ or ⌘ adds); ⌥-drag pans. Under 640pt the controls stack below the title and the cards start below both.

**Masonry.** Explicit columns, 2 up to the size's maximum, chosen from file count and the panel's empty side (66% of its width), so cards stop short of Vulcan. The first arrangement of a folder reads in order, top to bottom; later arrivals go on top of the shortest column and existing cards keep their column. Odd columns start lower, and each card has a name-hashed left nudge (0-11pt) and tilt (-1.5° to +1.5°), so the board stays a little hand-placed and never reads as a table. Card widths vary by kind at Large: folder 196, text 208, PDF 190, audio, image and HTML 232, video 224, other 188.

**Size and order.** Three card sizes trade richness for count, chosen in the board controls or with ⌘1/⌘2/⌘3 and remembered per Mac:

| | Column | Gap | Rhythm | Odd offset | Max columns | Card |
|---|---|---|---|---|---|---|
| Large | 232 | 34 | 36 | 30 | 6 | full card: thumbnail or excerpt, name, kind pill, detail line; radius 20, padding 10 |
| Medium | 176 | 26 | 28 | 22 | 8 | widths x0.76, 6-line excerpts, 12.5/11pt captions; radius 16, padding 8 |
| Small | 124 | 20 | 24 | 14 | 12 | 112pt tiles (folders 116): thumbnail (max 96 high) and a two-line name, no detail line or kind pill, as in Finder's icon view; radius 13, padding 7 |

Smaller sizes also choose more columns for the same file count. Order: **As It Happens** (default: the agent's new files on top, cards keep their place), **Name**, **Kind**, **Size** and **Date Modified**; the strict orders re-flow on every change. Changing size or order glides the cards to their new places, then refits.

**Floating chrome** is inset 16pt (controls top-right, composer at the bottom of the chat); the toast and the "new files" button sit 20pt above the board's bottom edge.

**The photograph.** One image per appearance, sized to the larger of 78% of the board's width or 90% of its height and anchored to the right edge; it fades into the canvas from its left edge to 40% across and over the top and bottom 14%, so it has no visible boundary. It is full strength in both appearances.

## Elevation & Depth

Hybrid, and quiet. Native chrome uses the platform's materials. On the board, depth is a soft two-layer contact shadow under every card, the tinted glass of the card itself, and light: the forge glow rises from beneath a card, it does not sit on top.

### Shadow Vocabulary
- **Card at rest** (`0 1px 3px rgb(8 13 23 / 0.10), 0 8px 32px rgb(8 13 23 / 0.12)`): every card, user bubble and empty-state card (user bubbles at 8% for both layers).
- **Card lifted** (an extra `rgb(8 13 23 / 0.22)` copy of the card shape, offset 10pt down and blurred 16pt): fades in under the hovered card.
- **Small paper** (`0 1px 4px rgb(8 15 31 / 0.22)`): folder-stack papers, the NEW pill (20%).
- **Forge glow** (the card shape in ember, 6pt lower, blurred 18pt while writing and 14pt while new): see Components.

### Named Rules
**The Tint Carries The Text Rule.** A card's glass is tinted strongly enough to read as its colour (files at 86% ivory, folders at 80% cloth), so the photograph only shows faintly through and text holds its contrast. Before macOS 26 the tint becomes a near-solid fill with a soft top-lit hairline.

**The Light From Below Rule.** The forge glow is drawn beneath the card and spills out under its lower edge. It never tints the card face or the text.

## Shapes

Soft continuous corners everywhere on the board, scaled with the card: card 20 / 16 / 13pt (Large / Medium / Small), thumbnails and inner panels 11 / 7pt, text and audio wells 10 / 7pt. The selection ring follows the card at radius +4 and 4pt outside it; the selection wash at radius +6, 7pt outside. Pills (kind, NEW, toolbar status, controls, toast) are capsules; name and breadcrumb highlights are 5pt. The composer is 22pt, user bubbles 18pt, empty-state cards 26pt, the viewer sheet 28pt. Circles are only the play buttons, Send and Stop, and the pulse dots. Cards tilt slightly; nothing else on screen does except the NEW pill (-4°) and the folder-stack papers.

## Components

### Board card (signature)
A file or folder as a soft rounded card of **tinted Liquid Glass**: warm ivory for files, the folder's cloth colour for folders (before macOS 26: the tint at 96% / 90% with a top-lit white hairline fading from 50% to 8%). Padding is the size's padding plus 2pt inside the rim; folders add 8pt on top. Content: a thumbnail suited to the kind (Quick Look image, video poster with a 36pt ink play disc, PDF first page on white, a faded mono text excerpt in an ink 4.5% well, an audio strip with a deep-slate play button and ember progress line, a picture of the HTML page, laid out at 720 CSS px in a sealed offscreen web view and taken again when the file changes; nothing live sits on the board), then the caption: name and kind pill on one line, mono detail line beneath at 65% (95% on folders). Folders show a light folder symbol and their item count. The whole card is one open target; its resting frame is the hit area, so lifts, glows and rings never steal a neighbour's pointer.

- **Hover:** tilt eases to 30% of its rest angle, scale 1.014, lift 5pt, lifted shadow fades in (0.18s).
- **Selected:** 2.5pt tint ring, a 20% tint wash around the card, and the name on a tint pill in `on-tint` (folders: deep-slate pill, `on-slate` text), as in Finder.
- **Drop target:** straightens to 0°, scale 1.05, lift 5pt, dashed tint ring (6/4).
- **Cut:** 50% opacity.

### Forge light (signature)
The card the agent is writing glows ember from beneath and breathes (opacity 0.55 to 0.85, 1.1s ease-in-out, repeating); its caption reads "writing…" beside an ember pulse dot. When writing stops it settles to a low glow (0.32) and the NEW pill lands; both stay until the file is opened. With Reduce Motion the glow holds still. At most one ember mark per card at a time: the pulse while writing, then the glow and pill. While a turn runs, the chat composer sits on the same forge light, so "the agent is working" looks the same in the chat and on the board.

### NEW pill
Ember capsule, `on-ember` mono stamp, rotated -4°, on the card's top-left corner (6pt out, 9pt up), small paper shadow. It lands with a scale-down from 1.6x.

### Kind pill
The extension in mono capitals on a clean-sheet capsule (88%) with an ink 10% hairline, ink at 80%, trailing the name on the caption's first line. Files only, Large and Medium only.

### Folder stack (signature)
A folder card holds its newest three entries as small papers (74x70, 8pt corners) standing up out of its top edge, behind the slate: picture, video and PDF thumbnails, a few lines of 6pt mono for text, a deep-slate card for a subfolder, otherwise the extension in mono. They sit clear of the folder's left edge, newest in front, each tilted by a hash of its name (±6°). At rest 24pt shows; hovering lifts them to 34pt and fans them; holding a file over the folder opens them to 48pt, and after 0.9s the folder opens (spring-loading, as in Finder). A file moved in lands first, then slides up as the newest paper. Empty folders show none. Drawn at Large and scaled with the card.

### Board title
The folder's name in Display, ink, straight on the canvas, with a mono breadcrumb beneath (ink at 74%, which holds 4.5:1 on the light canvas; the current segment semibold in full ink). Each segment opens its folder and is a drop target (tint 22% highlight). While a run is busy, an ember pulse dot and "agent working" follow the path. It hugs the name and truncates only when the board has no room.

### Board controls
Two glass capsules that read as one group (a glass container merges them on macOS 26): **arrange** (refresh, order menu, size segmented control) and **view** (zoom out, mono zoom percent, zoom in, fit, Show in Finder, after a hairline divider). Icon-only, borderless buttons with tooltips naming the shortcut. Side by side at top-right; stacked under the title on a narrow board.

### Buttons
- **Shape:** native glass buttons on macOS 26 (bordered before); Send and Stop are circles.
- **Primary:** prominent glass tinted `tint` ("Choose Folder…", Stop).
- **Signal:** prominent glass tinted `ember` with `on-ember` text, only for Send and "n new files · show".
- **Secondary:** plain glass (chat starter prompts, grouped).
- **Disabled Send:** no ember; untinted with the secondary label colour.

### Inputs / Composer
A glass panel (22pt corners, 12pt padding, inset 16pt) floating over the bottom of the chat, which scrolls beneath it. A borderless text editor (40-160pt high, system body), the placeholder "Ask the agent…" (or the reason sending is unavailable), and a footer of the model and effort pickers with Send or Stop at the end. The caret is ember. Return sends; Shift- or Option-Return adds a line.

### Chat thread
On the canvas, 640pt measure, 24pt side and 20pt vertical padding. User messages are clean-sheet bubbles (18pt, at most 520pt, right-aligned, faint shadow). Replies are unboxed Markdown (GitHub style, selectable). Tool calls and reasoning are compact disclosure rows with the target in mono; expanded output sits in a quaternary-fill well (8pt corners, max 240pt). Before the first output a 7pt ember pulse reads "Working…". Failures are a red label on a red 8% well with a red 25% hairline.

### Toolbar status
Native toolbar buttons (glass on macOS 26) with symbol and title: MCP, Sandbox, Auto-approve. Healthy states use the primary label colour; a problem turns the item orange. Clicking explains it in a popover with a link to the matching Settings tab. They are always visible: honest machinery is part of the product.

### Empty states
A clean-sheet card (26pt corners, max 380pt) centred on the board, or unboxed in the chat column: a Display-medium title, one secondary sentence, at most one prominent button (chat starters are the exception: three plain glass prompts). Loading is a mono line on a small 12pt card.

### Motion
Every change on the board has a visible path. Debug builds can slow all of it (`VULCANUS_SLOW_MOTION`) or force the reduced path (`VULCANUS_REDUCE_MOTION`).

- **Folder dive (the focal moment):** opening a folder scales the board up to 1.7x around the folder's card while the folder's own board grows in from 0.3x around the same point; going back out runs it in reverse around the card being left. Incoming 0.5s `cubic-bezier(0.2, 0.7, 0.2, 1)`; the outgoing board clears in 0.2s ease-out so the two never sit half-visible together. The title changes on the same curve. The camera holds still during the dive, then glides (about 0.35s, cubic ease-out) to fit; layout growth also glides.
- **Drop:** new files fall in, 0.5s `cubic-bezier(0.16, 1, 0.3, 1)`, from opacity 0, 22pt above, scale 1.07 to rest.
- **Reflow:** cards that change place glide. A leaving card collapses its slot inside its own exit, so neighbours slide into the gap in the same motion; arrivals open theirs.
- **Fly:** a file moved onto a folder card stays solid and shrinks into that card (0.45s, `cubic-bezier(0.45, 0, 0.2, 1)`). The folder holds its old count for 0.3s, then bumps (to 1.07, bouncy spring back) as the count changes.
- **Fall:** a trashed file tips over (16°), drops and fades, 0.28s ease-in. Other removals fade and shrink to 0.94 (0.22s).
- **Forge light:** glow fades in and out over 0.6s ease-out; the breath is 1.1s ease-in-out; the caption state changes on the drop curve (0.35s).
- **Folder stack:** papers rise and fan on a spring (0.35s, bounce 0.2); a new paper slides up out of the folder (0.45s spring, bounce 0.15) after the incoming file has landed.
- **Hover:** 0.18s on the drop curve; visual only.
- **Pulse:** ember dots fade to 35% and back, 0.8s ease-in-out.
- **Reduced motion:** reflow and exits become 0.2s fades (slots still close), the folder change is a cross-fade, the camera cuts, hover and drop-target changes cut instead of easing, pulse dots hold still, and there is no bump, breath, drop or fly. Toasts fade instead of sliding.

### Accessibility
Each card is one VoiceOver button labelled with its name ("Folder …" for folders) and valued with its detail line, "new", "being written", or a folder's newest entries; selection adds the selected trait. Rename and Move to Trash are named actions. The board title is a "Working folder" container with the current crumb selected. Decorative layers (photo, glow, stamp, kind pill, folder stack) are hidden from VoiceOver.

## Do's and Don'ts

### Do:
- **Do** reserve ember for running, new and send, and show at most one ember mark per card.
- **Do** put every piece of board text on a solid panel (card tone, clean sheet) or on the open canvas left of the statue.
- **Do** keep glass to edges and floating chrome; on cards it is a 4pt rim around a solid panel.
- **Do** tint each card by its kind and keep that mapping identical in both appearances.
- **Do** derive tilt, nudge and folder-paper angle from a hash of the item's name, so a file looks the same every time.
- **Do** set paths, sizes, ages, extensions and code in monospace; set the board title, wordmark and empty-state titles in Funnel Display.
- **Do** keep window structure native (split view, toolbar, menus, sheets, popovers).
- **Do** honour Reduce Motion for any new board animation, and give every change on the board a path.

### Don't:
- **Don't** use ember for hover, selection, links, decoration or any second status; selection is the slate tint.
- **Don't** dim, blur, tint or crop the statue to make room; move the content instead.
- **Don't** place text on the statue or on a glass surface without a solid backing.
- **Don't** set Funnel Display on buttons, labels, pills, badges or data.
- **Don't** tilt chat messages, inputs, menus or toolbars; the hand-placed tilt belongs to board cards.
- **Don't** tile the board into an aligned grid of equal cards, or centre it; it is left-aligned under its title.
- **Don't** use pure black for shadows or surfaces; shadows are cast in the deep ink.
- **Don't** hardcode harness or model names in the UI; they come from the harnesses.

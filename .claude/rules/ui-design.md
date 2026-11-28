---
description: Visual design rules for the BlomboUI client (tokens, components, motion, icons, copy)
paths:
  - "src/client/**/*.tsx"
  - "src/client/**/*.css"
---

# UI design rules

Full spec: `docs/design-system.md`. Live reference: the Design Lab (`/lab`).

**Direction.** Dark, calm, precise. The images are the color; the UI stays out of their way. Hand-built controls, no component-library look. **No glassmorphism, no decorative gradients, no emoji icons.** Orange belongs to Generate only: a flat `bg-generate` fill, whatever the accent.

**Shape.** Tight corners and flat fills. `rounded-md` (4 px) for buttons and inputs, `rounded-lg` (5) for cards, menus and toasts, `rounded-xl` (6) for dialogs; nothing past `2xl` (8). `rounded-full` only for avatars, dots, swatches, count badges, slider tracks and thumbs, switches, progress bars and spinners; buttons, chips, tags and word badges stay square-ish. No glows, bevels, hover lifts or big soft shadows: floating layers use `shadow-pop`.

**Color**
- Raw colors only in `src/client/styles/tokens.css`. Tailwind's default palette is cleared, so use token classes: `bg-surface`, `bg-surface-2`, `bg-field`, `bg-sunken`, `border-line`, `text-fg/fg-2/fg-3/fg-4`, `text-accent-ink`, `bg-accent`, palette `bg-purple/15 text-purple-ink`.
- Surface ladder: `bg → surface → surface-2 → surface-3 (floating)`. A control uses the token that contrasts with its immediate container.
- Status is never color alone: pair it with an icon or a word.
- Check every change in the **Blombo** and **Light** themes, and with a non-blue accent.

**Type.** Geist / Geist Mono by default; the UI font is a setting through the `--font-ui` token, so never name a font family in components (use `font-sans` / `font-mono`). UI base `text-sm` (13 px). Group titles `label-caps`. Numbers `tabular`; seeds, sizes and paths `font-mono`. Headings `text-balance`.

**Components.** Import from `@client/ui` only (`Button`, `IconButton`, `Slider`, `ScrubField`, `NumberField`, `Select`, `Segmented`, `Switch`, `Checkbox`, `Chip`, `Tabs`, `Tooltip`, `Popover`, `Menu`, `Dialog`, `Sheet`, `Collapsible`, `InheritRow`, `ModelCard`, `Avatar`, `EmptyState`, `DropZone`, `Veil`, `ProgressBar`, `CopyButton`, `PropertyList`, `TreeRow`, `InlineInput`, `StarRating`, `CommandPalette`, `Tour`, `toast`…). Floating layers follow the z-index order in `docs/design-system.md` → Layers. Don't restyle a control locally: add a variant in `ui/` and show it in the Lab. Sensitive thumbnails use `Veil` / `ModelCard nsfw blurNsfw` (blurred until clicked, per the profile setting).

**Icons.** `<Icon name>` from `@client/icons/Icon`, names from `icons/paths.ts`. Name new icons by action. Icon-only buttons are `IconButton` with a `label`.

**Motion** (`lib/motion.ts`): `snappy` for direct responses, `bouncy` for arrivals, `glide` for large surfaces, `exitFast` for leaving. Keep it quick: ~100 ms for direct responses, ≤200 ms for large surfaces, hover fades 90 ms (the default), no transition on rows that follow the pointer or arrow keys. Shared morphs via `layoutId`. A sliding indicator sits on `z-0` under `z-10` labels.

**Narrow screens.** Below 1024 px the layout is compact (`docs/design-system.md` → Narrow screens): add `max-lg:` classes on top of the desktop ones, never change the desktop layout to make room. Side-by-side panes stack or move into a `Sheet`; fixed widths get a `max-lg:` override. A control that appears on hover also gets `pointer-coarse:opacity-100`. Check new screens at 375 px wide as well.

**Positioning gotcha.** Base styles live in `@layer base` so utilities win. When a component adds `relative` by default, let callers pass `absolute` (see `positioned()` in `ui/Art.tsx`) instead of stacking both.

**Copy.** Sentence case. Buttons say what happens. Errors say what to do next. In the UI it's *workflow*, *layout*, *profile*, *stage*; never *binding* or *manifest*.

**No flavor text.** The owner's explicit rule: don't add explanatory sentences to the UI. Labels, buttons, values and errors only. No captions under headings, no "they show up here" lines, no file paths or how-it-works notes, no descriptions of what a control does next to the control (a `tip` on hover is the most a setting gets). An empty state is its title alone ("No logs yet"), plus a short next step only when there's an action to take. When unsure, leave the text out. This holds for every view, the Training tab above all.

**Accessibility.** Visible focus (`focus-ring`), labels on icon-only controls, arrow keys in segmented/tabs/menus/selects, Enter/Escape in editable values. A modal layer that isn't a `Dialog` uses `useModalFocus`. A new text color token goes into `styles/contrast.test.ts` (4.5:1, hints 3:1, in every theme and accent).

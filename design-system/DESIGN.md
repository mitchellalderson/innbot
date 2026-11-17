# innbot design system

innbot is an agent workspace. It should feel like part of Inngest: the same calm dark canvas,
the same matcha green for "go", the same plain engineering voice. It should also feel quieter
than the marketing site, because people read and approve work in it all day.

Files in this folder:

| File | What it is |
|---|---|
| `tokens.css` | Every colour, type, spacing, radius and motion value as CSS custom properties. Dark by default, light by `[data-theme="light"]` or the OS setting. |
| `tailwind-preset.ts` | A Tailwind v3 preset that maps utilities to the tokens. Also loads in v4 with `@config`. |
| `preview.html` | Swatches, type scale and a three-column app mock in both themes. Open it in a browser; no build step. |

---

## 1. Where the values come from

All colour values are taken from Inngest's own stylesheets on www.inngest.com (fetched Nov 2026).
Nothing was eyedropped.

| Source | What we took |
|---|---|
| `_next/static/chunks/0z5b9i-km4cxo.css` (`:root` and `.dark`) | Inngest's product palette (`--color-carbon-*`, `--color-stone-*`, `--color-matcha-*`, `--color-breeze-*`, `--color-ruby-*`, `--color-honey-*`, `--color-purplehaze-*`, `--color-inngest-lux`) and the semantic layer the dashboard uses: dark canvas = `stone-950`, primary button = `matcha-600`, hover `matcha-700`, pressed `matcha-900`, danger button = `ruby-700`, dark link = `inngest-lux`, light link = `breeze-600`. Font stacks (`CircularXX`, `CircularXXMono`, `Whyte Inktrap`, `WhyteV1`). Radii (`rounded` 4, `-md` 6, `-lg` 8, `-xl` 12). |
| `_next/static/chunks/1291qhwz4.wcp.css` (`:root` v1 vars) | Marketing "v1" palette: `--color-v1-border-active` = breeze-500 `#2389F1` (our focus colour), the brand accents salmon `#F65C4F`, blue `#013CF6`, green `#0BDD48`, amber `#FCC43F`. Type sizes (`text-v1-body-xs` 14/20, `body-sm-loose` 16/24, `heading-sm` 26/31.2, `heading-card` 32/40, `display-xs` 40/50, `-0.01em` tracking). Motion curves `cubic-bezier(.2,.8,.2,1)` and `cubic-bezier(.7,0,.15,1)` at 0.2–0.36s. |
| `_next/static/chunks/0fvfey1ygc8ha.css` | Code colours (Shiki), and confirmation that docs code uses JetBrains Mono. |
| `fonts-cdn.inngest.com/fonts.css` | Circular XX weights 200–900. Its header restricts the licence to www.inngest.com. |

**What the marketing site does that innbot does not.** The homepage uses salmon CTAs, uppercase
Whyte Inktrap headlines, uppercase mono eyebrows and gradient/texture sheens. Those are
marketing moves. innbot follows the product rules below: sentence case, no gradients, and red-ish
colour only for destructive actions. Salmon therefore appears only in the brand stripe and the
wordmark, never on a control.

### Fonts

- **Display:** `Whyte Inktrap` → `WhyteV1`/`Whyte` → `Inter Display` → `Inter` → system UI.
  Wordmark and page titles only.
- **Sans:** `CircularXX` → `Inter` → `-apple-system` (SF Pro) → `Segoe UI` → Roboto.
- **Mono:** `CircularXXMono` → `JetBrains Mono` → `ui-monospace` (SF Mono) → Menlo.

Circular XX (Lineto) and ABC Whyte (Dinamo) are commercial faces licensed to www.inngest.com only.
Do not hotlink `fonts-cdn.inngest.com` from innbot; its `@font-face` URLs are root-relative and would
not resolve anyway. If Inngest licenses the faces for the app, bundle the files and uncomment the
`@font-face` block in `tokens.css`. Until then the app uses the fallbacks, which were chosen to
stand on their own: on macOS the sans and display stacks land on SF Pro and the mono on SF Mono.
Inter and JetBrains Mono (both OFL) can be self-hosted for a closer Circular feel on other platforms.

---

## 2. Brand principles (from Inngest)

1. **Engineering calm.** Inngest's product UI is near-black warm canvas, neutral greys and a single
   green for "go". It reads like a tool, not a campaign.
2. **Green means go.** Matcha green is the primary action and success colour across Inngest's
   dashboard. innbot keeps that: Send, Approve, Save are green.
3. **Plain words.** Inngest copy is direct and technical. Say what happened and what is next.
4. **Code is first-class.** Mono is used without apology for code, tool names and IDs.
5. **One loud moment.** The brand trio (salmon, blue, green) is striking; use it once per view at most.

---

## 3. Product rules

These come from the innbot product spec and are not negotiable. Tokens and components below are
built to make them easy to follow.

1. **Clean and simple, with lots of white space.** Default to fewer elements and more room. The
   transcript is centred and limited to `--transcript-max` (720px).
2. **Sentence case, short copy.** One short line per option. Detail goes in a tooltip or docs.
   No uppercase labels, no Title Case buttons. "Allow once", not "Allow Once".
3. **Depth from surface tone only.** No shadows, gradients, blur or glass. Lift is shown by moving
   from `--bg` to `--surface-1`, `-2`, `-3`. The Tailwind preset removes `shadow-*`,
   `bg-gradient-*` and `backdrop-blur-*` so they cannot be used by accident.
4. **Colour roles.**
   - `--accent` (matcha) for the primary action, selection and Send. One primary per view.
   - `--focus` (breeze blue) for hover-to-focus feedback and keyboard focus rings.
   - `--danger` (ruby) only for destructive actions and failures. Never for emphasis.
   - `--waiting` (honey amber) as an **outline** on anything waiting for the user.
5. **A strong border means clickable.** `--border-strong` outlines controls (secondary buttons,
   inputs, cards that open something). `--border-subtle` hairlines only divide. Never put a strong
   border on something inert.
6. **Status is a dot plus a word.** An 8px dot in a `--status-*` colour followed by the state in
   `--text-muted`: "● Working". No pills, chips, tags or uppercase badges. The word is always present
   (or, in a tight row, in the tooltip *and* the accessible name), so colour is never the only signal.
   Dots also differ in shape where a row has no word: working pulses, waiting is a ring, failed is a
   square, offline is hollow.
7. **Type roles.** `--font-display` for the wordmark and page titles only. `--font-sans` for
   everything else. `--font-mono` for code, tool names, tool calls, paths and IDs.
8. **Motion is functional.** A streaming caret, a pulse on "working", short expands (≤200ms). No
   decorative motion. Under `prefers-reduced-motion: reduce` the duration tokens drop to 0, and
   components must stop the pulse and caret loops (use Tailwind `motion-safe:`).
9. **Centred, limited-width transcript.** User and agent text share one left edge.
10. **Colour is never the only signal.** Every state has a word, a shape or an icon too.

### No pure white or pure black

The dark canvas is Inngest's `stone-950` `#0C0A09`; light is `stone-50` `#FAFAF9` with
`stone-900` ink. Surfaces use the stone ramp so both themes feel warm.

---

## 4. Tokens

See `tokens.css` for the full list. The key semantic values:

| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#0C0A09` stone-950 | `#FAFAF9` stone-50 | App canvas, agent replies |
| `--surface-1` | `#1C1917` stone-900 | `#F5F5F4` stone-100 | Sidebar, user message tint, cards |
| `--surface-2` | `#292524` stone-800 | `#E7E5E4` stone-200 | Hover, nested blocks, input fill |
| `--surface-3` | `#44403C` stone-700 | `#D6D3D1` stone-300 | Pressed, tooltip, active menu item |
| `--border-subtle` | `#292524` | `#E7E5E4` | Dividers |
| `--border-strong` | `#57534E` stone-600 | `#A8A29E` stone-400 | Clickable outlines |
| `--text` | `#F5F5F4` | `#1C1917` | Body |
| `--text-muted` | `#A8A29E` | `#57534E` | Secondary text, status words |
| `--text-subtle` | `#78716C` | `#78716C` | Timestamps, hints |
| `--accent` | `#027A48` matcha-600 | `#027A48` | Primary fill, Send |
| `--accent-hover` | `#016239` matcha-700 | `#016239` | Primary hover |
| `--accent-text` | `#66BD8B` matcha-400 | `#027A48` | Selection marks, accent icons |
| `--focus` | `#2389F1` breeze-500 | `#1365D6` breeze-600 | Focus ring, hover on links |
| `--danger` | `#F54A3F` ruby-500 | `#CB2A1D` ruby-600 | Destructive text/icon |
| `--danger-fill` | `#A52015` ruby-700 | `#A52015` | Destructive button |
| `--waiting` | `#FCC43F` honey-300 | `#D56B13` honey-500 | Needs-you outline |
| `--success` | `#66BD8B` | `#027A48` | Done |
| `--info` | `#52B2FD` breeze-400 | `#1365D6` | Working, info |

**Type scale** (size / line height): xs 12/16 · sm 13/18 · base 14/20 · md 16/24 · lg 20/28 ·
xl 26/32 · 2xl 32/40 · display 40/50. Body is 14px (`--text-base`); transcript text is 16/24
(`--text-md`) for reading. Weights: 400 and 500 only. Display and xl+ use `-0.01em` tracking.

**Spacing:** 4px base: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80.

**Radii:** sm 4 (dots, kbd), md 6 (buttons, inputs, rows), lg 8 (cards), xl 12 (dialogs, sheets),
full (avatars, toggles, the jump pill).

**Motion:** instant 80ms, fast 120ms (hover), base 200ms (expand), slow 300ms (sheet), pulse 1.6s,
caret 1s. Ease `--ease-out` for entering, `--ease-in-out` for moving.

### Tailwind

v3: `presets: [require("./design-system/tailwind-preset")]`. v4: `@config "./design-system/tailwind-preset.ts";`
after `@import "tailwindcss";`. Or, CSS-first v4:

```css
@import "tailwindcss";
@import "./design-system/tokens.css";
@theme inline {
  --color-bg: var(--bg);
  --color-surface-1: var(--surface-1);
  --color-surface-2: var(--surface-2);
  --color-surface-3: var(--surface-3);
  --color-text: var(--text);
  --color-muted: var(--text-muted);
  --color-subtle: var(--text-subtle);
  --color-strong: var(--border-strong);
  --color-accent: var(--accent);
  --color-accent-hover: var(--accent-hover);
  --color-accent-text: var(--accent-text);
  --color-accent-soft: var(--accent-soft);
  --color-focus: var(--focus);
  --color-danger: var(--danger);
  --color-waiting: var(--waiting);
  --color-success: var(--success);
  --color-info: var(--info);
  --font-display: var(--font-display);
  --font-sans: var(--font-sans);
  --font-mono: var(--font-mono);
  --radius-md: var(--radius-md);
  --radius-lg: var(--radius-lg);
  --shadow-*: initial;
}
```

Note: in v4, `--color-subtle` gives both `text-subtle` and `border-subtle`; map it to
`--text-subtle` for text and use `border-[var(--border-subtle)]` or add `--color-hairline` for dividers.
The `.ts` preset avoids this clash by giving text and border their own colour maps.

---

## 5. Icons

**Lucide** (ISC licence, `lucide-react`). Outline only, never filled.

| Size | Stroke | Where |
|---|---|---|
| 14px | 1.75 | Inline with 13px text, row trailing actions, tool lines |
| 16px | 1.5 | Default: buttons, menu items, sidebar rows, inputs |
| 20px | 1.5 | Composer actions, header actions, empty states |

Icons take `currentColor` and inherit `--text-muted`; they turn `--text` on hover. Icon-only buttons
always have a tooltip and an `aria-label`. Suggested glyphs: `plus` new topic, `house` Home,
`hash` channel, `bot` agent, `wrench` tool call, `shield` untrusted content, `key-round` secret,
`repeat` routine, `git-fork` fan-out, `arrow-down` jump to latest, `arrow-up` Send, `square` Stop,
`chevron-right` disclosure, `ellipsis` row menu, `check`, `x`.

---

## 6. Components

Conventions: **states** listed are default, hover, focus-visible, active/pressed, selected, disabled.
Disabled always means `--text-disabled` text, no hover change, `cursor: not-allowed`, and borders
drop to `--border-subtle`; a disabled control keeps its label and gets a tooltip saying why.
Focus-visible is always a 2px `--focus` outline with 2px offset (inset `-2px` inside lists).

### 6.1 Sidebar

**Container:** `--surface-1`, width `--sidebar-width` (248px), padding 8px, a `--border-subtle`
hairline on the right. Section headings are `--text-xs`, `--text-subtle`, sentence case ("Agents",
"Channels"), 16px above, 4px below.

**Agent row.** Height 32px, radius md, padding 0 8px, gap 8px.
Anatomy: avatar (20px circle, agent's colour) · name (`--text-base`, `--text`) · spacer ·
waiting badge · unread dot. The status dot sits on the avatar's bottom-right (8px, 2px ring of
`--surface-1`).
- Waiting badge: a count in `--text-xs`, `--waiting-text`, inside a 1px `--waiting` outline, radius
  full, min-width 18px, height 18px. Outline only, no fill. Accessible name "2 waiting on you".
- Unread dot: 6px, `--text` colour; name switches to weight 500. Hidden when a waiting badge shows.
- Hover: `--surface-2`. Selected: `--accent-soft` fill and a 2px `--accent-text` bar on the left
  edge; name in `--text`. Pressed: `--surface-3`. Focus: inset ring. Archived: name `--text-subtle`.
- Tooltip on the status dot gives the fleet state word ("Needs you", "Working", "Offline").

**Channel row.** Same metrics. `#` in `--text-subtle` mono, then the slug in sans. Trailing:
working mark (a 6px `--status-working` dot that pulses) and unread dot. Archived channels
appear in a collapsed "Archived" list with a ghost "Restore" button on hover.

**Fleet line.** `--text-sm`, `--text-muted`: "1 needs you · 2 working". The "needs you" part uses
`--waiting-text` and is a link to the first waiting agent.

### 6.2 Message stream

- Column: centred, `max-width: --transcript-max`, padding 0 24px, 24px between messages.
- **User message:** a full-width flat band in `--surface-1` that spans the centre column edge to
  edge, with the text at the transcript's left edge (padding 12px 0, same horizontal inset as agent
  text). No bubble, no radius beyond `--radius-lg` on the band, no alignment change.
- **Agent reply:** directly on `--bg`, same left edge. Header line: avatar 20px · name (500) ·
  time (`--text-subtle`, `--text-xs`). Body `--text-md`. Shield icon after the name marks posts
  written after reading untrusted content (tooltip explains).
- Code blocks: `--surface-1`, radius md, `--font-mono` 13/20, a `--border-subtle` hairline.
- **Streaming caret:** a 2×16px `--text` bar after the last character, blinking at `--duration-caret`
  with `steps(1)`. Under reduced motion it stays solid.
- "Thought for 12s": a ghost disclosure row, `--text-subtle`, chevron right → down.
- Long message: clamps at ~24 lines with a fade-free "Show more" link button (no gradient).
- Quiet notes (memory saved, joined, retried): centred, `--text-xs`, `--text-subtle`, no icon fill.
- Session divider: a `--border-subtle` hairline with a centred label in `--text-xs` `--text-subtle`.

### 6.3 Work card

Groups all tool calls between two messages.
- Container: `--bg` with a 1px `--border-strong` outline (it is clickable) and radius lg. Header row 32px: `wrench` 14px · "Worked for 42s" (`--text-sm`, `--text-muted`) ·
  chevron. While running: "Working · 12s" with the pulsing working dot.
- Call lines: 28px rows, `--font-mono` `--text-sm`. Tool name in `--text`, argument summary in
  `--text-muted`, truncated; trailing status: duration in `--text-subtle`, or a failed square dot +
  "Failed" in `--danger-text`. Hairline `--border-subtle` between lines.
- Hover line: `--surface-2`. Click expands its output below in a `--surface-1` mono block (max 240px,
  scrolls); a running tool streams there.
- **Fold:** a finished card with more than 6 calls collapses to a tally: "list_dir ×40 · read_file ×3"
  in mono `--text-muted`. Click unfolds. Fold/unfold animates height over `--duration-base`.
- In topic channels the card is replaced by a ghost "See work" button.

### 6.4 Approval card

- Container: `--bg`, radius lg, **1.5px `--waiting` outline** while waiting, padding 16px, gap 12px.
- Title: "Research wants to run shell" (`--text-base` 500). Agent avatar 20px leads.
- Effect line: dot + word ("● Write", "● Destructive" in `--danger`), then a one-line summary.
- "Why" in `--text-muted`; Input as a collapsed mono block ("Show input").
- Actions row: **Allow once** (primary, shows `⌘⏎` hint in `--text-on-accent` at 70%) · menu button
  "More" for run / conversation / always · **Deny** (secondary; `Esc` hint). Deny is not red: it is
  not destructive.
- A plain Enter never approves. Tainted runs hide the standing choices and say why in one line.
- Answered: collapses to one line, outline drops to `--border-subtle`: "✓ Allowed once · shell".
- Repeats: "shell · ls ×8 approved". Bulk: Allow all / Deny all in the header.

### 6.5 Secret request card

- Same frame as the approval card (waiting outline). Icon `key-round`.
- Title "Research needs a GitHub token". The agent's reason is labelled: "Research says:" then the
  quoted reason in `--text-muted`, so the agent's words are never mistaken for the app's.
- Field: password input with **Paste** (reads the clipboard only on click) and **Show** ghost buttons
  inside the trailing slot. Primary **Save**, ghost **Not now**.
- Saved: collapses to "Research saved GITHUB_TOKEN" with a check; the value is never shown again.

### 6.6 Outbox strip

- Sits directly above the composer, inside the transcript width. `--surface-1`, radius lg top
  corners, hairline separators. Header: "Outbox · 2" (`--text-sm`), collapsible.
- Item: effect dot + summary (one line, truncated) · expiry in `--text-subtle` ("Expires in 4h") ·
  actions **Approve** (small primary), **Edit** (ghost), **Reject** (ghost; opens a note field).
- Out of date: summary in `--text-subtle`, only **Discard** (ghost).
- Waits share this slot: "Waiting: reply from @ops" with **Cancel**.

### 6.7 Routine row

One design in three places (agent panel, channel panel, Library › Routines). Height 48px, two lines.
- Line 1: `repeat` 14px · routine name (`--text`) · spacer · row menu (`ellipsis`, ghost icon button,
  visible on hover/focus).
- Line 2 (`--text-sm`, `--text-muted`): schedule in words "Weekdays at 8:00 AM" · "Next: tomorrow 8:00 AM".
- State as dot + word on line 2: "● Paused: budget · resumes Mon", "■ Last run failed" (danger),
  "○ Last run quiet" (idle).
- Menu: Run now · Edit · Pause / Resume · Delete (danger item, separated by a hairline).
- Routine card in chat: same content inside a `--border-strong` card; click opens the editor.

### 6.8 Sub-agent fan-out card

- One card for all children. `--bg`, `--border-strong` outline, radius lg.
- Header: `git-fork` · "Asked 3 agents" · progress "1 done" in `--text-muted`.
- One 36px line per child: avatar · `research/pricing` (mono for the label part) · question
  (truncated, `--text-muted`) · trailing status (dot + word) or "Waiting for your approval" in
  `--waiting-text` with the line's left edge marked by a 2px `--waiting` bar. Clicking a line opens
  the child's conversation; chevron on hover.

### 6.9 Activity line

- One line under the newest item: working dot (pulsing) · phase word · elapsed time.
  "Thinking · 4s", "Running a tool · 12s", "Waiting on 3 agents · 1 done".
- `--text-sm`, `--text-muted`, no container. Updates in place; never adds height jitter (fixed 20px).
- Channel live lines: one per member, "Research · Running http_fetch" (tool name mono).

### 6.10 Jump to latest pill

- Floats 16px above the composer, centred on the transcript. `--surface-3` fill, `--text`,
  `--text-sm`, radius full, height 28px, padding 0 12px, `arrow-down` 14px. Count when known:
  "3 new · Jump to latest". No shadow: the darker/lighter surface tone separates it.
- Hover: fill `--border-strong` (one step past `--surface-3` in both themes). Fades in over `--duration-fast`. Appears only while the reader is scrolled up.

### 6.11 Composer

- Inside the transcript width, bottom-anchored, 16px from the window edge.
- Container: `--surface-1`, 1px `--border-strong` outline, radius lg, padding 12px; min 1 line,
  grows to ~10 lines then scrolls. Focus-within: outline becomes `--focus` (1px + 1px ring).
- Placeholder in `--text-subtle`: "Message Research".
- Toolbar row: attach and `@` ghost icon buttons left; **Send** right: a 28px square primary icon
  button (`arrow-up`, `--accent`). Disabled Send (empty) uses `--surface-3` fill and
  `--text-disabled` icon. While the agent works Send becomes **Stop** (secondary, `square` icon) and
  the hint line reads "Research will read this at its next step. Stop ends the run."
- Offline: hint "Reconnecting…", Send disabled. Not sent: "Not sent · Retry" in `--danger-text`.

### 6.12 Buttons

Height 32px (`--control-height`), 28px small, 40px large. Radius md. Padding 0 12px. Text
`--text-base` weight 500. Icon 16px, gap 6px. Sentence case.

| Variant | Default | Hover | Pressed | Disabled |
|---|---|---|---|---|
| Primary | `--accent` fill, `--text-on-accent` | `--accent-hover` | `--accent-pressed` | `--surface-2` fill, `--text-disabled` |
| Secondary | transparent, 1px `--border-strong`, `--text` | border `--border-strong-hover`, `--surface-1` fill | `--surface-2` | border `--border-subtle`, `--text-disabled` |
| Ghost | transparent, `--text-muted` | `--surface-2`, `--text` | `--surface-3` | `--text-disabled` |
| Destructive | `--danger-fill`, `--text-on-danger` | `--danger-fill-hover` | `--danger-fill-hover` | `--surface-2`, `--text-disabled` |

One primary per view. Destructive buttons sit in confirmation dialogs that state the impact; the
first trigger (e.g. a menu item "Delete") is a danger-coloured menu item, not a filled button.
Focus: 2px `--focus` outline, 2px offset. Loading: label stays, a 14px spinner replaces the icon
(static under reduced motion).

### 6.13 Inputs

- Height 32px, radius md, `--bg` fill, 1px `--border-strong`, padding 0 10px, `--text-base`.
- Placeholder `--text-subtle`. Hover border `--border-strong-hover`. Focus border `--focus` plus
  1px `--focus` ring (no glow).
- Label above: `--text-sm` 500 `--text`, 6px gap. Help below: `--text-sm` `--text-muted`.
- Error: border `--danger`, message below in `--danger-text` with an `circle-alert` 14px icon.
- Disabled: `--surface-1` fill, `--border-subtle`, `--text-disabled`.
- Textarea, select and search follow the same rules; select uses `chevrons-up-down`.

### 6.14 Toggles

- Track 32×18, radius full. Off: `--surface-3` track. On: `--accent` track. Thumb 14px,
  `--text-on-accent` when on, `--text-muted` when off; moves over `--duration-fast`.
- Always paired with a text label on the left; the label is the click target too.
- Focus ring on the track. Disabled: track `--surface-2`, thumb `--text-disabled`.
- A safety-relevant setting shows its one-line note under the label; when the current value is the
  less safe one, the note uses `--waiting-text` with a `triangle-alert` icon.

### 6.15 Menus

- `--surface-2` fill, 1px `--border-subtle` hairline, radius lg, padding 4px, min-width 180px.
  No shadow; the surface step and hairline separate it from the page.
- Item 28px, radius sm, padding 0 8px, icon 16px `--text-muted`, label `--text-base`.
  Hover/keyboard-active: `--surface-3`. Shortcut right-aligned in `--text-subtle` mono `--text-xs`.
- Checked item: `check` icon in `--accent-text`. Danger item: label and icon `--danger-text`, hover
  `--surface-3` (never a red fill). Separators are hairlines with 4px margin.
- Opens in `--duration-fast` (opacity only).

### 6.16 Dialogs and sheets

- Scrim: `--overlay`. Dialog: `--surface-1`, 1px `--border-subtle`, radius xl, width 440px,
  padding 24px. Title `--text-lg` 500 in sans (not display). Body `--text-base` `--text-muted`.
- Buttons right-aligned: secondary/ghost "Cancel" then the primary or destructive action. Errors
  appear above the buttons.
- Destructive dialogs state impact first ("Deletes 3 routines. This cannot be undone.").
- Sheet (agent create/edit): slides from the right over `--duration-slow`, width 480px, `--surface-1`,
  hairline on its left edge. Advanced options fold behind one row with a summary subtitle.
- Esc closes; focus is trapped and returned to the trigger.

### 6.17 Tooltips

- `--surface-3` fill, `--text`, `--text-xs`, radius sm, padding 4px 8px, max-width 240px.
- Open after 400ms hover or immediately on focus; no arrow. One short sentence. Shortcuts in mono.

### 6.18 Toasts

- Bottom-left of the centre column, stacked upward, max 3. `--surface-2` fill, 1px
  `--border-subtle`, radius lg, padding 12px, width 320px.
- Status as dot + word lead; one line of text; an optional ghost action ("Undo", "Open").
- Auto-dismiss after 5s unless hovered or it carries an action; errors stay until dismissed.
- Toasts never carry approvals; those belong in the conversation.

### 6.19 Status dot

| State | Shape | Colour token | Word |
|---|---|---|---|
| Needs you | ring (2px outline) | `--status-waiting` | Needs you |
| Working | filled, pulses | `--status-working` | Working |
| Done recently | filled | `--status-done` | Done |
| Failed | square | `--status-failed` | Failed |
| Queued / scheduled | filled | `--status-queued` | Queued |
| Over budget | half-filled | `--status-over-budget` | Over budget |
| Idle | filled | `--status-idle` | Idle |
| Offline | hollow ring | `--status-offline` | Offline |
| Archived | none | — | Archived |

8px, `aria-hidden`; the word carries meaning. Pulse: opacity 1 → 0.35 over `--duration-pulse`,
disabled under reduced motion.

### 6.20 Brand stripe

The single loud element: a 3px bar split into salmon / blue / green thirds
(`--brand-salmon`, `--brand-blue`, `--brand-green`). Use at most once per view: under the wordmark
in the sidebar, or across the top of the welcome screen. Never as a status signal.

### 6.21 Phones and touch

Below 768px the app is a phone layout; desktop with a mouse is unchanged.
- **Sidebar** is an off-canvas drawer (min(304px, 85vw)) opened by a menu button at the start of each
  top bar. It closes on navigation, a tap on the scrim, Esc or its own close button.
- **Side panel** opens as a full-screen sheet ("Details"); 768–1179px keeps the 320px overlay.
- **Dialogs** become bottom sheets: square bottom corners, their own scroll, a close button in the
  title row, and the buttons pinned under a hairline. Agent and routine sheets go full width.
- **Targets** are 44px. The `touch:` Tailwind variant (`(hover: none), (max-width: 767px)`) raises
  buttons, icon buttons, rows, menu items and inputs; small buttons keep their look and get a 44px
  hit area. Inputs are 16px there so iOS doesn't zoom on focus.
- **Hover-only actions** (row menus, Restore, memory and doc actions) are always visible on touch.
  Tooltips on non-interactive content open on tap for a moment. Shortcut hints are hidden.
- **Keyboard and safe areas.** The root follows the visible viewport (`--app-height`, falling back
  to `100dvh`), so the composer stays above the keyboard. Top bars, sheets and the composer pad for
  `env(safe-area-inset-*)`. On touch, Return adds a line; the Send button sends.
- **Overflow.** The page never scrolls sideways: long URLs wrap, code and tables scroll inside
  themselves, and tab rows (settings sections, activity filters) scroll sideways on their own.

---

## 7. Guesses and open questions

- The light theme uses Inngest's stone ramp instead of its carbon (neutral) ramp, to satisfy the
  spec's "warm paper, no pure white". Inngest's own light dashboard is carbon-based.
- Dark surfaces 1–3 use stone-900/800/700. Inngest's dark dashboard mixes `stone-950` canvas with
  carbon greys; the all-stone ramp is our choice for warmth.
- Purple (`purplehaze`) for queued is a guess at Inngest's convention.
- `--accent-soft`, `--overlay`, the 13px and 20px type steps, and all layout sizes are derived,
  not taken from Inngest CSS.
- Medium (500) weight assumes Circular Medium is available; with system fallbacks it maps cleanly.

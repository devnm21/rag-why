# UI Context

## Theme

**Light-first Editorial Research Workspace** (inspired by Harvey AI, Linear, and Claude Artifacts). Users here are reading contracts, policies, and financial tables where legibility, calm authority, and unmistakable provenance matter more than flashy gradients. Warm paper-ivory base surfaces, crisp 1px hairline borders, high-contrast ink text, tabular numerals for financial figures, and distinct semantic badges for citation verification, version currency, abstention, and conflict alerts.

## Colors

Define all color tokens as CSS custom properties in `apps/web/src/app/globals.css`. Components must reference these tokens (via Tailwind theme mappings or CSS variables)—never raw hardcoded hex values.

| Role | CSS Variable | Value |
| --- | --- | --- |
| App canvas background | `--bg-base` | `#F8F7F4` |
| Primary panel surface (chat / viewer) | `--bg-surface` | `#FFFFFF` |
| Subtle surface (sidebar / code / table header) | `--bg-subtle` | `#F1EFEA` |
| Hover / active row surface | `--bg-hover` | `#E8E5DD` |
| Citation highlight wash | `--bg-citation-highlight` | `#FEF3C7` |
| Primary ink text | `--text-primary` | `#161615` |
| Secondary body text | `--text-secondary` | `#4A4945` |
| Muted metadata / timestamps | `--text-muted` | `#625F55` |
| Primary brand accent (deep slate-indigo) | `--accent-primary` | `#1E3A5F` |
| Primary accent hover | `--accent-primary-hover` | `#162C49` |
| Citation pill surface | `--accent-citation-bg` | `#EBF2FA` |
| Citation pill text/border | `--accent-citation-fg` | `#1E3A5F` |
| Hairline border | `--border-default` | `#E4E2DC` |
| Strong focus / active border | `--border-strong` | `#BDB9AF` |
| Input boundary (fields/search; ≥3:1 non-text) | `--border-input` | `#82807A` |
| Success / Active version (`Ready`, `v2 Active`) | `--state-success` | `#15803D` |
| Success subtle background | `--state-success-bg` | `#DCFCE7` |
| Warning / Conflict flagged / Superseded | `--state-warning` | `#B45309` |
| Warning subtle background | `--state-warning-bg` | `#FEF3C7` |
| Neutral Abstained callout border/icon | `--state-abstain` | `#475569` |
| Neutral Abstained subtle background | `--state-abstain-bg` | `#F1F5F9` |
| Error / Failed ingest / Delete action | `--state-error` | `#B91C1C` |
| Error subtle background | `--state-error-bg` | `#FEE2E2` |

## Typography

| Role | Font | Variable / Utility |
| --- | --- | --- |
| Primary UI & chat prose | `Geist Sans` (fallback `Inter`, system-ui) | `--font-sans` |
| Citations, page badges, hashes, table numbers | `Geist Mono` + `tabular-nums` | `--font-mono` |

- Always apply `font-variant-numeric: tabular-nums` (`tabular-nums`) on Markdown tables, page numbers, file sizes, and version badges.
- Chat prose uses `15px` (`text-[15px] leading-relaxed`) with constrained reading measure (`max-w-3xl`) for effortless long-form scanning.

## Border Radius

| Context | Class |
| --- | --- |
| Citation pills, version/status badges | `rounded-md` |
| Inputs, buttons, document list rows | `rounded-lg` |
| Document Brief cards, chat composer, callout banners | `rounded-xl` |
| Modals & slide-over drawers | `rounded-2xl` |

## Component Conventions

- **Primitives**: Accessible headless primitives (Radix UI / clean Tailwind components in `apps/web/src/components/ui/`)—small, composable, keyboard-navigable (`Esc` closes drawers/modals, `Cmd/Ctrl+Enter` submits chat).
- **Citation Pills (`[1]`)**: Inline interactive buttons (`bg-[var(--accent-citation-bg)] text-[var(--accent-citation-fg)] font-mono text-xs px-1.5 py-0.5 rounded-md`) showing tooltip preview (`Doc Title · v2 · p. 14`) on hover and opening the Source Inspector jumped to that page on click.
- **Answer Trust States**:
  - `answered`: Clean prose + bottom citation strip summarizing unique sources used.
  - `abstained`: Distinct slate callout card (`--state-abstain-bg`) stating *"Not found in your uploaded documents"* + specific explanation of what information is absent—never looking like a generic crash error.
  - `conflict_flagged`: Amber callout banner (`--state-warning-bg`) noting conflicting figures across active documents with direct citations to each source.

## Layout Patterns

- **Desktop 3-Pane Workspace (`100dvh`, zero outer page scroll)**:
  1. **Left Vault Sidebar (`280px` fixed, collapsible on `<1024px`)**: User account menu, primary Upload dropzone button, searchable Document List with live status spinners (`Queued` / `Processing`), overflow menu (`Update document`, `Inspect brief`, `Delete`), and conversation list.
  2. **Center Chat & Orientation Stage (`flex-1 min-w-0`)**: Top scope bar (filter chat to `All active documents (N)` or specific checked docs), scrollable message stream (or **Workspace Orientation Grid** with Document Brief cards + clickable starter questions when starting a new thread), and sticky bottom composer.
  3. **Right Source Inspector Drawer (`440px–520px` resizable/collapsible panel)**: Opens automatically when a citation `[1]` or document is inspected. Top header shows `Document Title`, `Version badge` (`v2 Active` or `v1 Superseded`), and page navigation; top card highlights the exact **verbatim quote**; bottom pane embeds the authenticated PDF viewer scrolled directly to `#page=N`.
- **Mobile (`<768px`)**: Left Vault Sidebar and Right Source Inspector render as full-height slide-over sheets over the Center Chat Stage.

## Icons

- `lucide-react` stroke icons only (`strokeWidth={1.75}`).
- Standard sizes: `h-3.5 w-3.5` inside badges/citation pills, `h-4 w-4` in buttons and list rows, `h-5 w-5` in empty states.

## Contrast Corrections (2026-12-12, WCAG AA re-audit)

Measured failures in the original tokens: `--text-muted #78766F` was 4.24:1 on `--bg-base` (now `#625F55`, 5.96:1 on canvas / 6.39:1 on surface). Dark accent used as *text* `#4A7FC1` was 4.09:1 on dark surface — dark theme now splits accent into **fill** `--accent-primary #35619E` (white button text ≈5.5:1) and **text** `--accent-text #7FA6D9` (6.71:1 on dark surface). All other light/dark state token pairs measured ≥4.5:1 for text. Components must use `--accent-text` (not `--accent-primary`) for accent-colored *text* on dark surfaces. Input/search boundaries use `--border-input` (light `#82807A`, 3.95:1 on white / 3.69:1 on canvas; dark `#8B8776`, 4.68:1 on dark surface), meeting the 3:1 non-text contrast requirement — hairline `--border-default` (1.30:1) is decorative only and must never be an input's sole boundary cue.

Dark theme token values (same variable names, dark values): `--bg-base #151412`, `--bg-surface #1E1D1A`, `--bg-subtle #26241F`, `--bg-hover #2E2C26`, `--bg-citation-highlight #3A3110`, `--text-primary #F1EEE3`, `--text-secondary #C7C2B2`, `--text-muted #979180`, `--accent-primary #35619E`, `--accent-primary-hover #2A518A`, `--accent-text #7FA6D9`, `--accent-citation-bg #1E3A5F`, `--accent-citation-fg #B9D2F2`, `--border-default #36332B`, `--border-strong #55503F`, `--border-input #8B8776`, `--state-success #86EFAC` on `#14532D`, `--state-warning #FBBF24` on `#453108`, `--state-abstain #A5BAD6` on `#242E3D`, `--state-error #FCA5A5` on `#450A0A`.

## Interaction Contracts (2026-12-12 design review revision)

These contracts govern Penpot page `12 · Revised Handoff` and the rewired prototype (page `11`). Handoff annotations live *outside* the boards, never as in-product copy.

- **Scope (per turn, explicit):** The exact document set for the next message is shown beside the composer (scope chip with document/version names + count) and is editable before sending. Saved turns show their sources through citations. A starter question identifies its document in the chip before sending. With zero documents selected, Send is disabled and **Choose documents** is reachable; the composer never silently broadens scope. Vault document rows are static management cards (`Inspect brief`, `Retry`, `Delete`), not selectable items, so chat selection lives solely in **Choose documents**.
- **Updates (no version management):** The UI does not maintain versions — there is no version history, rollback, or **Make active** action in v1. Uploading a replacement file updates the document: while the new file prepares, or if preparation fails, new answers keep using the current file; once the new file is ready, new answers use the updated document automatically. Success and failure are both messaged in-line. **Old answers keep the citations they originally used** (filename/version/location exactly as cited at that time) — updates never rewrite history.
- **Saved scope:** The document selection travels with each question request. Only the sources actually cited in the answer are saved with that message — never a stored list of the full selection for the turn.
- **Deletion:** Deleting a document **immediately** removes access: document rows, chunks/embeddings, and the saved `verbatimQuote` excerpts in earlier messages are scrubbed in the same transaction, so nothing from it can be found, opened, or cited again. The physical blob purge then runs **asynchronously** (outbox/queue with retries) — access is already gone while cleanup finishes in the background. **Earlier answer text is preserved**; its citations render as `Source deleted` with no excerpt. The document-level confirmation must state both parts (immediate removal incl. excerpt scrubbing; background blob purge) before the user confirms.
- **Answer states:** `abstained` copy is *"I couldn't find enough evidence in the selected documents to answer this."* plus what is missing. `conflict_flagged` shows both terms with document name, date where known, and a citation for each, with a way to inspect both sources. Interrupted streams render `Answer interrupted` with **Retry question** (retry replaces the interrupted attempt using the original prompt and document selection held by the client. After a reload, the user confirms the selection in the composer before resending). Streaming announces completion to assistive tech, not each token.
- **Inspector:** Header always shows filename + cited version + location together (PDF `p. N`; Markdown heading path + line range; TXT line range; CSV row reference — where available). Excerpt sits above the source view. **Open source** is available when the file exists. If the preview fails, the excerpt stays readable with a "Preview unavailable" state. Vision-derived table excerpts are labelled *Extracted text* unless verified verbatim. Closing (×/Esc/back) returns focus to the invoking citation and restores scroll/draft.
- **Upload & processing:** Status is per-file and simple (`Preparing` / `Ready` / `Failed — action`), not a pipeline timeline; users may leave and return to a recognizable state. Mixed batches report each file's outcome; ready files are usable while others finish. A locked PDF says *"This PDF is password-protected. Choose an unlocked copy."* (rejected = choose another file; retryable processing error = **Retry** — distinct actions). In v1, a document is askable only at atomic `Ready` (brief generation is part of preparation; other ready documents remain usable).
- **Auth focus:** Use a visible offset focus outline with `--accent-text`. Use `--border-input` for fields and search.
- **Auth editorial panel (left, `≥900px`):** Branding sits at the top; the *"Answers with citations."* headline, one supporting sentence (*"Ask a question of your documents and see the exact sentence behind every claim."*), and one static miniature of the real citation workflow are vertically centred as a group. The miniature is labelled **Example** and is non-interactive (no buttons/links): a realistic question (*"How long do I have to submit an expense?"*), a short answer carrying a static `[1]` marker, a short connector, and the aligned quoted source sentence from the synthetic `expense-policy.pdf · v2` with the matching `30 days` term highlighted and filename/`p. 4` chips (mono, `tabular-nums`). It uses only theme tokens (surface card on `--bg-subtle`, `--bg-citation-highlight` wash) — no artwork, generic feature list, or README filler. Below `900px` the panel is compact (brand + headline only, demo hidden) so sign-in/sign-up stays first; on short wide viewports (`≤760px` height compact spacing, `≤560px` demo hidden) the hero never pushes the form off-screen. At 320px/200% text the hidden demo leaves no overflow.
- **First-run & auth:** Field label is **Email**. File limits sit next to the chooser. Before first upload, plain-language data handling states what is sent for AI processing (extracted document text, plus page images for table-heavy/complex pages sent to the same provider for table extraction) and what deletion removes (immediate access + excerpt scrubbing; background blob purge). Signup and credential-error states are designed, with errors inline and focus moved to the error summary.
- **Responsive/A11Y:** At 320 CSS px with 200% text the full journey (upload → scope → send → inspect → return) works without horizontal page scroll; wide tables scroll within their own region. Citation and page controls have accessible names; dialogs/sheets trap and return focus; progress/finish states are announced (`aria-live`) without per-token chatter. Verify hit areas (≥40px), focus order/visibility, and contrast in implementation tests, not by mockup inspection alone.
- **Vault footer & composer (2026-12-12 polish):** The footer is a single compact row — a 40px icon-only theme button (accessible name is the *switch-to* label, e.g. "Switch to dark theme"; the `rag_theme` cookie still persists the choice) beside a compact account dropdown trigger. The dropdown (opening upward from the footer, `z-index` above the vault scroll area) carries the signed-in email and **Sign out**; Escape/outside pointer/focus dismiss it and Escape restores focus to the trigger; dismissal is held while sign-out is pending and a failed sign-out keeps its inline error (and focus) inside the open menu. The composer textarea auto-grows with typed, wrapped, or programmatically set drafts until a viewport-aware cap (`min(240px, max(120px, 35dvh))`, recomputed on resize), then scrolls internally, and shrinks back when cleared. Plain Enter inserts a newline; Cmd/Ctrl+Enter invokes the exact same send handler as the button (IME composition never sends; the handler still guards disabled scope/busy). The send button is a fixed 40×40 icon button anchored inside the input's bottom-right boundary, with a dedicated column so wrapping and scrolling never place text under it. On desktop the vault is always visible, so the center stage no longer repeats the vault's loading/error/empty catalog status; narrower viewports (vault behind a drawer) keep the center status. On sign-in, sign-up, and session-error screens the theme icon sits beside the card title. The vault holds the upload action, limits, and a short AI-processing disclosure. The center shows active uploads, failures, and replacement choices. At wide viewports the title row, briefs, conversation, and composer share a centered column capped at 960px. Keep UI copy to labels and feedback that help people act.

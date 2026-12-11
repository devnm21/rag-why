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
| Muted metadata / timestamps | `--text-muted` | `#78766F` |
| Primary brand accent (deep slate-indigo) | `--accent-primary` | `#1E3A5F` |
| Primary accent hover | `--accent-primary-hover` | `#162C49` |
| Citation pill surface | `--accent-citation-bg` | `#EBF2FA` |
| Citation pill text/border | `--accent-citation-fg` | `#1E3A5F` |
| Hairline border | `--border-default` | `#E4E2DC` |
| Strong focus / active border | `--border-strong` | `#BDB9AF` |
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
  1. **Left Vault Sidebar (`280px` fixed, collapsible on `<1024px`)**: User account menu, primary Upload dropzone button, searchable Document List with live status spinners (`Queued` / `Processing`), version pill (`v2`), overflow menu (`Upload new version`, `Version history & rollback`, `Inspect brief`, `Delete`), and conversation list.
  2. **Center Chat & Orientation Stage (`flex-1 min-w-0`)**: Top scope bar (filter chat to `All active documents (N)` or specific checked docs), scrollable message stream (or **Workspace Orientation Grid** with Document Brief cards + clickable starter questions when starting a new thread), and sticky bottom composer.
  3. **Right Source Inspector Drawer (`440px–520px` resizable/collapsible panel)**: Opens automatically when a citation `[1]` or document is inspected. Top header shows `Document Title`, `Version badge` (`v2 Active` or `v1 Superseded`), and page navigation; top card highlights the exact **verbatim quote**; bottom pane embeds the authenticated PDF viewer scrolled directly to `#page=N`.
- **Mobile (`<768px`)**: Left Vault Sidebar and Right Source Inspector render as full-height slide-over sheets over the Center Chat Stage.

## Icons

- `lucide-react` stroke icons only (`strokeWidth={1.75}`).
- Standard sizes: `h-3.5 w-3.5` inside badges/citation pills, `h-4 w-4` in buttons and list rows, `h-5 w-5` in empty states.

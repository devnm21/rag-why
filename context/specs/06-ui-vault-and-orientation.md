# Unit 06 · Workspace shell, navigation, and orientation foundations

## This slice

Build the protected responsive workspace shell, vault navigation, accessible overlay behavior, orientation cards, and explicit scope controls. The live page stays honest with an empty catalog. Document upload, updates, retries, deletes, server briefs, and chat are specified below as the next slice and are not implemented here.

`context/ui-context.md` (Interaction Contracts, 2026-12-12) governs visual and interaction decisions. Older boards `09` are layout reference only. Do not ship version history, Make active, rollback, a right-hand inspector, or a conversation list.

## Boundary

Edit only:

- `apps/web/src/**`
- this spec
- `context/progress-tracker.md` (supervisor updates the tracker after verification)

Do not edit the API, shared contracts, auth routing decisions, theme cookie behavior, or auth screens except where the workspace page already imports them. Do not add `apps/web/src/app/api/**`. Do not install packages. Do not add provisional DTO fetches. Vitest stays on `environment: "node"`; put behavior tests in pure functions.

Depends on Unit 05: server session probe, `decideRoute`, `SessionFailurePanel`, `ThemeToggle`, `SignOutButton`, and the existing CSS tokens.

## Shipped props

One client owner, `WorkspaceShell`, receives data. It does not fetch.

```ts
export type ReadyBriefContent = {
  docType: string | null;
  effectiveDate: string | null;
  pageLabel: string | null;
  summary: string;
  starterQuestions: readonly string[];
};

export type WorkspaceDocument = {
  id: string;
  name: string;
  /** Active version only, for example "v2". */
  versionLabel: string;
  /** How many versions exist. Display only. */
  versionCount: number;
  /** Present only for the active ready version. Null hides the brief card and the scope checkbox. */
  brief: ReadyBriefContent | null;
};

export type WorkspaceShellProps = {
  email: string | null;
  initialTheme: "light" | "dark";
  documents: readonly WorkspaceDocument[];
};
```

`apps/web/src/app/workspace/page.tsx` passes `documents={[]}` plus the probed email and server theme. No sample titles, no starter questions, and no placeholder rows in the page or in `WorkspaceShell`'s default props.

## Session guard

Keep the Unit 05 decision table:

| Probe | Workspace |
| --- | --- |
| `anonymous` | `redirect("/sign-in")` |
| `unavailable` | `SessionFailurePanel` and `ThemeToggle`. Do not mount `WorkspaceShell`. Do not redirect. |
| `authenticated` | `WorkspaceShell` |

Sign-out copy stays `Sign out` / `Signing out…` / `Couldn't sign out. Try again.` The theme control keeps its accessible name (`Switch to dark theme` / `Switch to light theme`).

## Local state

Hold this state in one owner. Do not poll `document.activeElement`.

| Field | Initial | Changes |
| --- | --- | --- |
| `searchQuery` | `""` | Search field only. |
| `openSurface` | `"none"` | `"vault"`, `"scope"`, or `"brief"`. One at a time. |
| `inspectedDocumentId` | `null` | Vault row focus / brief inspection. Independent of scope. |
| `draft` | `""` | Composer and starter questions. |
| `selectedDocumentIds` | `[]` | Explicit scope checkboxes and starter questions only. |
| `centerScrollTop` | `0` | Saved when an overlay opens, restored when it closes. |

Pure reducer in `apps/web/src/components/workspace/workspace-model.ts`, with `assertNever` on the action union. Test it without a DOM.

Rules:

- Search filters by case-insensitive substring on `name`. It never adds or removes `selectedDocumentIds`. Hidden selected documents stay selected.
- A vault row click sets `inspectedDocumentId` only. It does not change scope.
- `Inspect brief` sets `inspectedDocumentId`, opens `"brief"`, and does not change scope or draft.
- A starter question sets `draft` to that question and `selectedDocumentIds` to `[that document id]` only (it replaces any previous selection). It closes overlays.
- `New chat` clears `draft` and `selectedDocumentIds`. It leaves search, theme, and scroll alone.
- Scope checkboxes list only documents whose `brief` is non-null. Toggling one id does not select siblings.
- Opening a surface closes any other surface. Closing returns to `"none"`.
- Empty selection stays empty. Nothing auto-selects "all documents".

## Scope label

`formatScopeLabel(documents, selectedDocumentIds)`:

- No matching selected ids: `{ text: "No documents selected", countLabel: null }`.
- Otherwise `text` is `Name versionLabel` joined with ` · ` in catalog order, and `countLabel` is `(N of M)` where N is the selected count and M is `documents.length`.
- Unknown ids are dropped from the label and do not throw.
- Do not append the word `active`. Do not invent names.

Composer chrome:

- Heading line `Scope for next question:` followed by the label. When the count exists, show it after the names.
- Button `Choose documents` opens the scope surface.
- Placeholder `Choose documents before asking.` when nothing is selected, otherwise `Ask in the scope shown above…`.
- `Ask` is `type="button"`, `disabled`, `aria-disabled="true"`, with description `Asking isn't available yet.` Do not submit, navigate, or call `fetch`.

## Surfaces

`OverlayDialog` (`apps/web/src/components/ui/OverlayDialog.tsx`):

- `role="dialog"`, `aria-modal="true"`, labelled by the surface heading.
- On open, remember the invoker, move focus to the close control, and trap Tab / Shift+Tab inside the dialog.
- `Escape` and the close control close it.
- On close, restore focus to the invoker when it is still connected. Do not move focus on a timer.
- While open, remember and restore the center scroller's `scrollTop` and leave `draft` mounted so keystrokes survive.
- The center scroller is not unmounted when a dialog opens.

Which surface is a dialog:

| Width | Vault | Scope and brief |
| --- | --- | --- |
| `>=1024px` | Inline `<aside>`, not a dialog. | Dialog. |
| `768–1023px` | Dialog opened from the 72px rail. | Dialog. Opening one closes the other. |
| `<768px` | Full-height dialog opened from `Documents`. | Dialog. |

Use `matchMedia` listeners for those two breakpoints, not a resize poll and not a focus poll. Server render assumes desktop (`>=1024`). The client corrects after mount. Desktop must not trap focus in the vault.

## Layout

The workspace frame is `height: 100dvh`, `min-width: 0`, `overflow: hidden` on that frame only. Auth pages keep document scroll. Do not set `overflow: hidden` on `body`.

- Desktop (`>=1024px`): vault column `280px` fixed, center `flex-1 min-w-0`. No third column.
- Tablet (`768–1023px`): persistent `72px` rail (Documents button, wordmark mark). Vault list is the dialog, not a second permanent column. Center holds orientation and composer.
- Mobile (`<768px`): no rail. Header control `Documents` opens the full-height vault sheet (`inset: 0`, width `100%`).

Center column is a flex column: title row, scrollable orientation, composer. The composer stays in the column (not `position: fixed` over the page). Orientation and the vault list scroll inside their own regions. Scope text wraps. No `white-space: nowrap` on the scope line. No fixed widths that exceed `320px` once padding is included.

At 320 CSS pixels and at 200% text the page itself has no horizontal scrollbar. Interactive controls are at least 40×40 CSS pixels. `:focus-visible` stays the existing 2px `--accent-text` outline. Icons are `lucide-react` at `strokeWidth={1.75}`. No raw hex in JSX `className` strings. Use the tokens already in `globals.css`. Primary buttons use the existing accent button treatment; secondary actions use surface, `--text-primary`, and `--border-input`. Search and composer fields use `border: 1px solid var(--border-input)`.

### Regions

Vault:

- Wordmark `ViralLens`, label `Document Chat`.
- Search label `Search documents`, placeholder `Search documents by name`.
- List heading `Your documents`. Each ready or not-ready row shows `name` and `versionLabel`. A row with a brief also offers `Inspect brief`.
- Empty catalog: `No documents yet.` and `Documents you add will show up here.` No upload button, dropzone, file input, or limits panel.
- Footer: email when present, `ThemeToggle`, `SignOutButton`.

Orientation:

- Title `Document briefs`.
- `New chat` always visible.
- One card per document with `brief !== null`: title, `versionLabel`, optional `docType`, `effectiveDate`, `pageLabel` (`tabular-nums`), `summary`, and one button per starter question. The button's accessible name is the question text.
- Zero ready briefs: `No briefs yet.` and `A brief appears here when a document is ready.` No skeleton cards.

Brief dialog:

- Shows that document's name, version label, version count (`N versions` with `tabular-nums`), and brief fields.
- Close label `Close`.
- Does not change scope.

Scope dialog:

- Heading `Choose documents`.
- One checkbox per ready document, name `Include {name} {versionLabel} in the next question`.
- Zero ready documents: `No documents to choose yet.`
- Close label `Done`.

Copy that must not appear in `apps/web/src`: `Forgot password`, sample titles (`Refund Policy`, `Master Services`, `Q3 Financial`, `Employee Handbook`), `Make active`, `Version history`, `Source Inspector`, and any `fetch(` or `/api/documents` under `components/workspace` or `components/ui/OverlayDialog.tsx`. A source guard test may scan those files.

## Responsive reference

Read these files. Do not copy their sample documents into the app.

- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/12d.png` — desktop briefs, search, scope line, composer. Ignore the conversation list and the populated rows.
- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/12i.png` — 320px wrapping, composer reachable, controls at least 40px. Ignore the chat thread, citation, and table; those are Unit 07.
- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/09a.png` — 72px rail only. Ignore its upload button, mock briefs, and "All active documents" scope.
- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/README.md` — board index. Page 12 is the handoff; pages 01–10 are older.

## Tests

Pure tests in `workspace-model.test.ts`:

- Search does not change selection.
- Row inspect does not change selection.
- Starter question replaces draft and selection with that document only.
- New chat clears draft and selection and keeps the query.
- Scope toggles are explicit and do not expand to other ids.
- Opening one surface replaces the previous.
- Scope label for `[]` and for a two-document selection.
- Unknown selected ids are omitted.

Keep `pnpm --filter @rag/web typecheck`, `pnpm --filter @rag/web test`, and `pnpm --filter @rag/web build` passing. Do not weaken `source-guards.test.ts`.

## Remaining integration (not this slice)

Units 02 and 03 own the contract. Wire these only after that contract is verified. Do not invent client DTOs or call these routes now.

> **Live vault slice (implemented in the web app):** the items below are now wired in `apps/web` against the verified Unit 02 contract — real catalog load through `apps/web/src/lib/api`, per-file check-upload preflight with Update / Keep as separate / Cancel, bounded visible-page polling, retry for latest failed+retryable versions, and delete with the required confirmation copy. Ask remains disabled (Unit 07). Verified with `pnpm --filter @rag/shared build`, `pnpm --filter @rag/web typecheck`, and `pnpm --filter @rag/web test`; no browser verification was run for this slice.

- Preflight `POST /api/documents/check-upload` before any store: normalized filename stem, size `<= 25 MB`, page count `<= 150`, password-protected PDFs rejected with `This PDF is password-protected. Choose an unlocked copy.`
- One file per multipart request, taken from a user-selected batch. Each file reports its own `Preparing` / `Ready` / `Failed` outcome. Ready files stay usable while others finish.
- A matching stem asks `Update` versus `Keep as separate` as two distinct actions. Cancel stores nothing.
- While a replacement is pending or failed, the active brief stays askable and new answers keep using the current file. When the replacement is ready, new answers use it automatically. There is no version-history screen and no manual activation control.
- Retry is offered only for eligible processing failures, not for the password rejection.
- Delete confirmation states both facts: access, rows, and saved excerpts are removed now; blob purge continues in the background. Earlier answer text remains; citations render `Source deleted`.
- First-upload UI then shows limits beside the chooser and the plain-language data note: extracted text, plus page images for table-heavy pages, are sent for processing; deletion removes access and excerpts immediately and purges the file in the background.
- Server-backed briefs replace the empty catalog: summary, type, effective date, page label, and starter questions for the active ready version only.
- Unit 07 adds chat send, streaming, citation pills, and the Source Inspector. `Ask` stays disabled until that send handler exists.

## Acceptance for this slice

- Authenticated `/workspace` shows the shell, empty vault, empty briefs, empty scope, disabled `Ask`, theme toggle, and sign-out.
- Session failure and anonymous redirect behave as in Unit 05.
- Desktop, tablet, and 320px layouts match the breakpoint table in light and dark, including 200% text, with no horizontal page scroll.
- Keyboard: one dialog at a time, focus trapped, Escape closes, focus and draft and center scroll survive.
- Search and inspect do not select. Starter questions and checkboxes are the only selectors. New chat resets draft and selection.
- No network call is added for documents or chat.

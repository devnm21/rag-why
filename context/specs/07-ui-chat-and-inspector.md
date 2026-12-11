# Unit 07 · Streaming chat and Source Inspector

`context/ui-context.md` (Interaction Contracts) governs copy and tokens. Penpot page `12` boards `12H`, `12J`, and `12K` are the inspector reference. Handoff annotations on those boards are not product copy. PDF locations in `CitationSnapshot` have page numbers only; section headings in the mockups are not a schema field.

Unit 07 presenter slice is accepted; the workspace chat and inspector wiring slice is built on top of it (this update). The unit is not claimed end-to-end accepted while the send/retry HTTP routes are unmounted at the parent commit (see Limits).

## This slice (wiring)

Shipped under `apps/web`, mounted from `/workspace`:

- `WorkspaceShell` composes the chat thread and composer beside the existing Unit 06 vault, briefs, upload, replacement, retry, and delete surfaces. `apps/web/src/app/workspace/page.tsx` reads only the `conversation` search param and passes a validated id to the shell.
- Conversation HTTP in `apps/web/src/lib/api/conversations.ts`: list/create/get/patch/delete plus one-POST send and retry. Responses are parsed with the shared Zod schemas; send/retry inputs are validated with `AdmitTurnInputSchema` / `RetryTurnInputSchema` (scope deduped first-seen). A non-2xx response is a JSON `ApiErrorEnvelope` and never starts a stream.
- SSE consumption in `apps/web/src/lib/chat/sse.ts` + `sendTurn.ts`: incremental frame parsing (split frames, multibyte UTF-8 across chunks), only `accepted` / `progress` / `done` / `interrupted` consumed, all other event names (including deltas) ignored, transport metadata dropped. Events are fenced to conversation, `clientTurnKey`, and attempt. On `done`, EOF, timeout, or an inconsistent event the client reconciles with an uncached GET of the conversation detail and renders a saved answer only when the detail carries `answer` with status `answered` | `abstained` | `conflict_flagged`. Reconnect never replays the POST. Detail-fetch failure shows `Couldn't check the answer` with `Check again` (refetch only, no re-POST). No fabricated answer, mock chat service, or demo citations ship; if the messages route is absent (404/501) the send fails truthfully with draft and scope intact.
- Turn UX: create-on-first-valid-send (not on New chat); URL stores only the conversation id; Send disabled on empty draft or zero scope with Choose documents reachable; Cmd/Ctrl+Enter sends through the same function as the Send click, Enter inserts a newline, IME composition never submits; no Stop control. Retry reuses the in-session stored ready scope for that `clientTurnKey` (intersected with currently askable ids) and replaces the same assistant slot without a new user bubble; after reload the old scope is unknown and the user must choose documents in the composer before retry. Interrupted copy is `Answer interrupted` / `Retry question`. A 401 clears conversation, draft, selection, and inspector and follows the signed-out redirect.
- Markdown in `apps/web/src/components/chat/MessageMarkdown.tsx` + `MessageInline.tsx`: allowlisted paragraphs, lists, pipe tables (horizontal scroll region, `tabular-nums`, keyboard-scroll accessible name), fenced code, and emphasis only. No raw HTML, images, links, or `dangerouslySetInnerHTML`. Citation pills render only for markers 1..8 in eligible positions matching a validated citation on the same message, using the web mirror of `apps/api/src/rag/markers.ts` in `apps/web/src/lib/chat/markers.ts` (fenced/inline code, escapes, images, reference lines, and complete link spans are skipped). Pills are buttons with filename/version/location accessible names; a deleted citation opens the tombstone inspector. Abstained answers render saved content with a clear abstained label and zero pills.
- Inspector mounting in `apps/web/src/components/chat/InspectorHost.tsx` + `WorkspaceInspector.tsx`: the verified `SourceInspector` mounts once — non-modal pane (`inspector-panel--pane`, 440–520px) at >=1280px, one `OverlayDialog` drawer at 768–1279px, full-height sheet below 768px. Opening it replaces vault/scope/brief/delete surfaces; closing restores focus to the invoking citation control and the captured center-column scroll. Currency label comes from the live catalog active version id threaded through `WorkspaceDocument.activeVersionId` (`Active` / `Superseded`; omitted when unknown so the badge stays `vN`). `onExactSourceMissing` revalidates conversation detail uncached. Successful document delete immediately tombstones matching citations in the open conversation (no quote) and then reconciles from authoritative detail.
- Selection disappearance: ids dropped from the explicit selection by a catalog sync are flagged (`selectionReviewIds`), shown as a review banner over the remaining explicit ids, and block Send until the user reviews via Choose documents. Search still never changes selection.

Presenter slice (unchanged): `SourceInspector` renders one citation, or an explicit opposing pair; pure helpers format location/version, build the exact-version file URL, decide tombstone/unavailable/excerpt, and match quotes; `PdfViewer` is client-only lazy pdf.js 4.10.38 and is not re-exported from the inspector barrel.

## Boundary (wiring slice)

Edit only:

- `apps/web/src/components/chat/**`
- `apps/web/src/lib/chat/**`
- `apps/web/src/lib/api/conversations.ts` and `apps/web/src/lib/api/index.ts`
- `apps/web/src/components/workspace/**` (composition, `activeVersionId`, selection-review state)
- `apps/web/src/app/workspace/page.tsx` (conversation search param only)
- chat/inspector classes in `apps/web/src/app/globals.css`
- `apps/web/package.json` and `pnpm-lock.yaml` (`zod` direct dependency for SSE event schemas; `pdfjs-dist` pin unchanged)
- this spec and `context/progress-tracker.md`

Do not edit `packages/shared` or `apps/api`. Do not add `apps/web/src/app/api/**`. Vitest stays on `environment: "node"`.

`pdfjs-dist` is exactly `4.10.38`, the same pin as `apps/api`. `react-pdf` 9.2.1 depends on pdfjs 4.8.69 and react-pdf 11 depends on pdfjs 6.x, so neither is used.

## Export interface

From `apps/web/src/components/inspector/index.ts`:

```ts
export type InspectorSource = {
  citation: CitationSnapshot;
  /** Authoritative. Omitted or blank means the badge is `vN` only. */
  currencyLabel?: string;
};

export type SourceInspectorProps = {
  source: InspectorSource;
  /** Present only when the parent already chose this opposing pair. */
  opposingSource?: InspectorSource;
  /** Required to open the viewer when `opposingSource` is set. */
  selectedVersionId?: string;
  onSelectSource?: (versionId: string) => void;
  /** Fired once for an HTTP 404 on that exact version. Parent revalidates. */
  onExactSourceMissing?: (versionId: string) => void;
  onClose?: () => void;
};

export function SourceInspector(props: SourceInspectorProps): JSX.Element;
export function exactVersionFileUrl(documentId: string, versionId: string): string;
export function openSourceUrl(documentId: string, versionId: string, location: SourceLocation): string;
export function formatSourceLocation(location: SourceLocation): string;
export function formatVersionLabel(versionNumber: number, currencyLabel?: string): string;
export function normalizeForMatch(text: string): string;
export function matchQuoteInTextLayer(quote: string, items: readonly TextLayerItem[], options?: MatchQuoteOptions): QuoteBounds[];
export function getCitationHighlightBounds(citation: { location: SourceLocation; extractionSource: ExtractionSource; verbatimQuote?: string }, items: readonly TextLayerItem[]): QuoteBounds[];
export function deriveInspectorView(citation: CitationSnapshot, options?: { currencyLabel?: string; missingVersionId?: string | null }): InspectorSourceView;
export function classifyPdfLoadError(error: unknown): "exact-missing" | "preview-unavailable";
export function startLoad(state: InspectorLoadState, versionId: string): InspectorLoadState;
export function completeLoad(state: InspectorLoadState, versionId: string, generation: number, outcome: "ready" | "preview-unavailable" | "exact-missing"): InspectorLoadState;
export function isCurrentLoad(state: InspectorLoadState, versionId: string, generation: number): boolean;
```

`formatVersionLabel(2, "Active")` is `v2 Active`. `formatVersionLabel(2)` is `v2`.

`formatSourceLocation` never appends a document page count:

- PDF `p. 14` or `pp. 6–7`
- Markdown `{heading} · lines 112–118`, `{heading} · line 112`, or the line wording alone
- Text uses the same line wording
- CSV `row 128` or `rows 3–5`

The viewer readout `page {current} of {numPages}` comes from pdf.js and stays separate from that string.

## Presenter behavior

- One `source` renders filename, version, location, the excerpt, and Open source. A PDF also gets one viewer.
- `opposingSource` renders the heading `Inspect both sources`, two cards, and one viewer. Each card calls `onSelectSource(versionId)`. The viewer opens only when `selectedVersionId` equals one of those two version ids. The component does not treat an array of citations as a conflict.
- `verbatimQuote` keeps its line breaks (`white-space: pre-wrap`). `verbatim` is labelled `Verbatim excerpt`. `vision_extracted` is labelled `Extracted text`.
- `sourceDeleted` shows filename, version, optional currency, location, and `Source deleted`. It shows no excerpt, viewer, page controls, or Open source.
- An exact-version HTTP `404` latches that `versionId` as unavailable, hides the excerpt and Open source, and calls `onExactSourceMissing` once. pdfjs-dist 4.10.38 maps that `404` to `MissingPDFException` (name `MissingPDFException`, no `status` property; errors crossing the worker boundary are restored by name), so detection is by that name, with a raw `status === 404` fallback. The copy is `This exact source version is unavailable.` It is not `Source deleted`. A 404 for another version does not clear the selected source. The presenter does not confirm deletion.
- Any other load or render failure leaves the excerpt in place and shows `Preview unavailable` with `The PDF preview couldn't load. The excerpt above is the verified evidence for this citation.`
- Markdown, text, and CSV show the excerpt and Open source only. They do not fetch the file.
- Optional `onClose` shows `Back to answer`. This slice does not trap focus or restore scroll.
- The panel is `width: 100%` until a later shell adds `inspector-panel--pane` (440–520px, viewport ≥1280), `inspector-panel--drawer` (768–1279), or `inspector-panel--sheet` (<768). Targets are at least 40px. Loading, preview failure, and exact-source unavailable use `aria-live="polite"`.

## File URL and PDF viewer

`exactVersionFileUrl` is `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(versionId)}/file`. Open source uses that URL. PDF adds `#page=${pageStart}` only. There is no active-file URL, no SAS URL, and no HEAD check.

`getDocument` receives that URL with `withCredentials: true`, `isEvalSupported: false`, `disableAutoFetch: true`, and `disableStream: true`. pdf.js 4.10 documents `disableStream` as required for `disableAutoFetch` to stop prefetch. `disableRange` is left unset so range reads stay enabled. The worker is `new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url)`. The bytes are not copied into a blob and no worker file is copied under `public/`.

The viewer opens `pageStart` when it is inside `1..numPages`. Otherwise it shows preview unavailable and does not enable paging onto a different page. Previous and next stay inside `1..numPages`. Switching source or unmounting destroys the loading task and cancels the render task. Highlighting runs only while the current page is inside `pageStart..pageEnd`.

`cMapUrl` and `standardFontDataUrl` are unset. A file that needs those packs can fail into preview unavailable.

## Quote highlight

`matchQuoteInTextLayer` normalizes with NFKC, unified newlines, collapsed whitespace, and trim. Matching is case-sensitive. Zero matches or more than one match returns `[]`. `vision_extracted` and non-PDF citations return `[]`.

A drawn box is the text item's own transform rectangle, and only when every non-space character of that item is inside the single match. Partial items are not sliced. Right-to-left items extend to the left of the origin. If a fully covered item has no finite transform box, the whole highlight is dropped.

## Tests

`apps/web/src/lib/inspector/inspector.test.ts` covers location formatting, currency omitted versus supplied, deleted and exact-missing view flags, a stale 404, a `MissingPDFException`-shaped error (real `Error` with the constructor-assigned name and no `status`) plus non-404 failures keeping the quote, unique versus ambiguous versus mismatched quotes, vision and non-PDF highlights, full-item versus partial-item boxes, and exact-version URLs. The generation helpers ignore a stale load completion. The React viewer is not rendered in Vitest. Frontend inspector imports are extensionless, matching the rest of `apps/web`, so a production `next build` can mount the presenter (verified with an ephemeral harness route, removed after verification; no resolver alias).

## Wiring behavior (as shipped)

- After SSE completes (or ends inconsistently), pass the saved `CitationSnapshot` from authoritative detail as `source`. Pass `currencyLabel` only when the live catalog's active version id is known. If it is absent, the badge stays `vN`.
- Conflict `Inspect both` requires a canonical pair `{ issue, left: { marker, value }, right: { marker, value } }` on the authenticated detail for that message whose markers both exist on its validated citations (`apps/web/src/lib/chat/conflict.ts`). The current shared `ConversationDetailSchema` does not include this field, parsed detail therefore never carries it, and the button is not shown. The pair is never inferred from the first two markers. This is a documented limit until the shared contract gains the field.
- On confirmed deletion, matching citations in the open conversation become `sourceDeleted: true` with no `verbatimQuote` immediately (answer body kept), then the conversation reconciles from authoritative detail with the tombstone re-applied.
- On `onExactSourceMissing`, the parent revalidates conversation detail uncached. The presenter's unavailable latch stays for that version.
- Desktop ≥1280px: one non-modal right pane, class `inspector-panel--pane`, 440–520px, no second overlay. Below that, one `OverlayDialog` drawer, and below 768px a full sheet. Closing restores focus to the invoking citation and the captured center-column scroll position; the draft is preserved throughout.
- The file request stays on the exact version URL above via the existing `PdfViewer`.
- Request ownership follows the session epoch (`apps/web/src/lib/chat/sessionEpoch.ts`): `sendMessage` and `retryTurn` claim a single slot keyed by the captured epoch and release it in `finally` only when still the holder. Bumping the epoch (New chat / 401) does not clear the slot, so a fresh conversation can send while the stale request settles in the background (no transport abort; its state writes stay fenced by `isEpochCurrent`), and a stale `finally` cannot drop the new epoch's ownership. A second claim in the same epoch fails. A canonical conflict pair is still pending server authority and must not be inferred from the first two citations; no mock answers are shipped.

## Tests (wiring slice)

- `apps/web/src/lib/chat/sse.test.ts` — frame splitting across chunks, CRLF, dropped metadata, ignored delta/unknown events, malformed payloads, multibyte UTF-8 split across stream chunks, conversation/key/attempt fencing, and reconcile decisions (saved vs interrupted vs couldn't-check) through an in-memory stream fixture only. No path fabricates answer markdown when detail has no saved answer.
- `apps/web/src/lib/chat/composer.test.ts` — send blocked at empty scope/draft/review, retry-after-reload does not invent scope, Cmd/Ctrl+Enter vs Enter vs IME.
- `apps/web/src/lib/chat/markers.test.ts` — eligibility boundaries mirroring `apps/api/src/rag/markers.ts`.
- `apps/web/src/components/chat/MessageMarkdown.test.ts` — server-rendered markdown: link-label markers are not pills, table-cell markers are, abstained has zero pills, deleted citations render tombstone data with no quote, interrupted/couldn't-check chrome, conflict without a pair offers no Inspect both.
- `apps/web/src/lib/chat/conflict-focus.test.ts` — conflict-pair extraction limits, currency labels, inspector presentation breakpoints, close-focus target, scroll capture, delete tombstoning.
- `workspace-model.test.ts` extended for the selection-disappearance review flag.
- `apps/web/src/lib/chat/sessionEpoch.test.ts` — epoch guard plus deferred-promise ownership sequences for both send and retry: epoch 0 left unsettled, bump to epoch 1, fresh claim succeeds while epoch 0 is gated, settling epoch 0 first writes nothing and does not release epoch 1, a second epoch-1 claim fails while held, and the epoch-1 turn then completes. No timers.

## Acceptance

Presenter slice: accepted for helper tests and web typecheck/test/build on `t3/add-source-inspector-pdf-viewer` (ephemeral harness, removed).

Wiring slice: web typecheck, full test suite, and production build pass on `t3/unit07-chat-inspector-wire`. End-to-end chat acceptance is **not** claimed: at the parent commit `cb01189` the send/retry/cancel HTTP routes are not mounted (`packages/shared/src/conversations.ts` notes they are repository-only until the next slice), so the ask → cite journey could not be verified against a real messages endpoint. HTTP smoke against production `next start` (web `127.0.0.1:3027`, api `127.0.0.1:4027`, disposable database `rag_why_u07_smoke1`) verified sign-up/session through the web origin, conversation create/list/detail-by-url-id/delete, workspace rendering of upload/brief/New chat/scope/composer controls, and POST messages returning 404 `Route not found`. Visual browser checks (light/dark, tablet, 320px) were not performed: no browser was attached to the session. The absent messages route is recorded as a limit, not faked.

## Follow-up on this branch (epoch ownership)

Branch `t3/unit07-epoch-ownership` in worktree `t3-8092c181`, base `da9f2e5b8363ca7970a248a7aa321269380a072d`. Setup cherry-picks (originals `7a8279df4d80d278c2b5525774a4e881351a56ab`, `dd54c41b0c748e7885fcce49e9f50c91420fb2ae`) landed as `38b80948ef7862088d3f041f48599e7b4d526c1c` and `c7505169ec7c8e3d051841df8b043d0fd61b2183` (only `context/progress-tracker.md` conflicted; both histories kept). The follow-up fix then replaces the shared `inFlightRef` boolean with epoch-keyed claim/release in `sessionEpoch.ts` + `useConversationChat.ts`, removes the blank line at EOF in `MessageInline.tsx`, and splits the preflight helpers out of `workspace-model.ts` (520 → 471 lines; new `workspace-preflight.ts`, 60 lines; re-exported, no behavior change). Verified on this branch: `pnpm --filter @rag/web exec vitest run src/lib/chat/sessionEpoch.test.ts` exit 0 (6 tests); `pnpm --filter @rag/web test` exit 0 (186 tests, after `pnpm --filter @rag/shared build` exit 0 on the fresh worktree); `pnpm --filter @rag/web typecheck` exit 0; `pnpm --filter @rag/web build` exit 0; `pnpm typecheck` exit 0; `pnpm test` exit 0 (shared 16, web 186, api 148); `git diff --check` exit 0. Browser (T3 preview, disposable DB `rag_why_u07_epoch`, web `:3029`, api `:4029`): signed-out `GET /workspace` → 307 `/sign-in`; signed-in scope dialog focus/Tab trap/Escape/focus-return/draft-retention exercised via preview evaluate/click/press at the measured 1280px viewport. `preview_snapshot` timed out (15000ms, twice) and `preview_resize` (900px freeform and ipad-mini preset) left `innerWidth` at 1280, so 900px and 320px-at-200% measurements were not taken; inspector Back was not browser-exercised because no citation exists without the Unit 04 send route. No live send is claimed.

## Limits

- POST `/api/conversations/:id/messages` and `/retry` may 404/501 until the runtime slice lands; the UI then shows a truthful failure and keeps draft/scope. The Unit 04 send route is still absent, so main does not mount this chat and this branch does not prove a live send.
- Cancel/Stop is not offered: cancel endpoint semantics are unverified.
- Conflict `Inspect both` cannot appear until the shared detail contract supplies the canonical pair.
- Full upload → ready brief → ask → cite → inspect journey depends on the Unit 04 send runtime and the ingest worker.

# Unit 05 · Web Theme System and Auth Screens

## Boundary

`apps/web` only, plus the context notes this spec already required (`context/ui-context.md` `--border-input`, `context/architecture.md` web session read). Do not add vault, upload, chat, inspector, or API schema work. Do not add `apps/web/src/app/api/**` — a route handler there would shadow the existing `/api` rewrite.

Depends on the public Better Auth contract below. The Express auth server is Unit 01 and is not in this checkout. Do not fake that server inside the shipped app.

## Contract sources

Confirmed against Better Auth docs (package **1.7.30**, docs current 2026-12-12):

- [Client](https://www.better-auth.com/docs/concepts/client): `createAuthClient` from `better-auth/react`. Omit `baseURL` when the auth server is the same origin.
- [Email and password](https://www.better-auth.com/docs/authentication/email-password): `signUp.email` requires `name`, `email`, and `password`. `signIn.email` requires `email` and `password`. `signOut()` posts to `/sign-out`. Default password length is 8–128 (`minPasswordLength` / `maxPasswordLength`). Do not send `callbackURL` (it is for post-verification redirects this product does not implement).
- [Next.js integration](https://www.better-auth.com/docs/integrations/next): session reads that cannot call `auth.api` go to `GET /api/auth/get-session` with the request cookie.
- Maintainer contract on [get-session returning null](https://github.com/better-auth/better-auth/issues/801), still reflected in the route: no session, invalid session, and expired session are HTTP **200** with JSON `null`. A signed-in body is `{ session, user }`. `user.email` and `user.name` are strings. `session.token` is a secret and must not be logged, returned from the probe, or rendered.
- Sign-in failure code used by the client error object: `INVALID_EMAIL_OR_PASSWORD` (HTTP 401), including unknown emails. Duplicate signup with default `autoSignIn` is `USER_ALREADY_EXISTS` (HTTP 422). Password rejects use `PASSWORD_TOO_SHORT` and `PASSWORD_TOO_LONG`.

Pin `better-auth` to **exactly `1.7.30`** in `apps/web/package.json`. Record that version in the tracker when implementation lands. The parent regenerates the combined lockfile after Unit 01; still commit the lockfile change this install produces so this branch installs.

## Routes

| Path | Authenticated | Anonymous (`200` + `null`) | Auth service failure |
| --- | --- | --- | --- |
| `/` | Redirect `/workspace` | Redirect `/sign-in` | Render the session-failure panel. Do not redirect. |
| `/sign-in` | Redirect `/workspace` | Render sign-in | Render the session-failure panel instead of the form. |
| `/sign-up` | Redirect `/workspace` | Render create-account | Render the session-failure panel instead of the form. |
| `/workspace` | Render the placeholder | Redirect `/sign-in` | Render the session-failure panel. Do not redirect to sign-in. |

Redirects are fixed strings. No `callbackURL`, `next`, or `redirect` query. Use `redirect()` from `next/navigation` in the server component.

Export the decision table as pure functions and unit-test it. Suggested module: `apps/web/src/lib/auth/routing.ts`.

## Browser client

`apps/web/src/lib/auth/client.ts`:

```ts
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
```

Call only from client components:

- `authClient.signIn.email({ email, password })`
- `authClient.signUp.email({ name: "Vault owner", email, password })`
- `authClient.signOut()`

`name` is required by the API and is not a form field. The constant display name is `Vault owner`. Do not collect a name, image, or remember-me checkbox.

There is no in-app password reset, magic link, or OAuth control. Do not render a reset link.

Same-origin requests rely on the rewrite in `apps/web/next.config.ts` (`/api/:path*` → `API_INTERNAL_URL`). Do not point the browser at `API_INTERNAL_URL` or `localhost:4000`.

## Server session probe

`apps/web/src/lib/auth/session.ts` (server-only):

1. Call `cookies()` from `next/headers` so the render is dynamic.
2. `GET ${process.env.API_INTERNAL_URL ?? "http://localhost:4000"}/api/auth/get-session`
3. Forward the raw `Cookie` header when one exists. Do not parse out a token.
4. `cache: "no-store"`, `AbortSignal.timeout(5000)`.
5. Interpret:
   - HTTP 200 and JSON `null` → `{ status: "anonymous" }`
   - HTTP 200 and an object whose `user.id` and `session.id` are non-empty strings → `{ status: "authenticated", email }` where `email` is `user.email` when it is a string, otherwise `null`
   - Anything else (throw, abort, non-200, non-JSON, `{}`, missing ids) → `{ status: "unavailable" }`
6. Return only `status` and, when authenticated, `email`. Drop `session.token` before the value leaves the function. Do not `console.log` the body or the cookie.

A 401 from `get-session` is **unavailable**, not anonymous. Official anonymous is `200` + `null`. Treating 401 as signed-out would hide an auth-service failure.

Do not copy `Set-Cookie` from this GET back onto the browser response in this unit. Sign-in and sign-up set the session cookie through the browser's own response.

Layouts that read the probe set `export const dynamic = "force-dynamic"`.

## Forms

Separate pages, reciprocal links:

- Sign-in links to `/sign-up` with visible text `Create an account` (lead-in `New here?`).
- Sign-up links to `/sign-in` with visible text `Sign in` (lead-in `Already have an account?`).

Labels are **Email**, **Password**, and on sign-up **Confirm password**. Confirm password is client-only and is never sent.

Autocomplete:

- email fields: `autoComplete="email"`
- sign-in password: `autoComplete="current-password"`
- both sign-up password fields: `autoComplete="new-password"`

Client checks before any request, focused as a submit error (not on first paint):

- Email empty or not a single `@` address with a dot in the domain → field error `Enter a valid email address.`
- Password shorter than 8 or longer than 128 → `Use 8 to 128 characters.`
- Confirm password differs → `Passwords do not match.`
- Several failures at once list in one summary.

The hint under the sign-up password label is `At least 8 characters.` That matches Better Auth's default, not the 12-character placeholder drawn on `12a.png`.

Submit states:

- Sign-in pending label `Signing in…`
- Sign-up pending label `Creating account…`
- Sign-out pending label `Signing out…`
- The pressed control is `disabled` and `aria-busy="true"` while pending. Other fields stay editable only if that does not allow a second submit; disable the submit control and ignore a second submit.

After a **successful** sign-in or sign-up (the call returns no `error`): `router.refresh()` then `router.push("/workspace")`. After a **successful** sign-out: `router.refresh()` then `router.push("/sign-in")`. These are the only navigations the buttons perform.

Failed sign-out stays on `/workspace`, re-enables the button, and shows `Couldn't sign out. Try again.`

## Errors and accessibility

On a failed submit, move focus to one error summary (`tabIndex={-1}`, `role="alert"`) at the top of the card. Do not move focus on a successful submit.

Summary copy:

| Case | Summary |
| --- | --- |
| Sign-in `error.code === "INVALID_EMAIL_OR_PASSWORD"` or sign-in HTTP 401 | `Email or password is incorrect.` Optional next line: `Check the address and try again.` |
| Sign-up `USER_ALREADY_EXISTS` or HTTP 422 with that code | `An account with this email already exists.` |
| `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, or client length failure | `Use 8 to 128 characters.` on the password field |
| Fetch throw or HTTP status ≥ 500 | `The auth service is unavailable. Try again.` |
| Any other failure | `The request was rejected. Check the fields and try again.` |

Never render `error.message` from the server. Never mention attempt counts, lockouts, or which of email vs password was wrong. Never put a password value into the DOM from the response. Leave the characters the user typed in the fields.

Wire `aria-invalid` and `aria-describedby` from each invalid field to its message. The credentials summary also describes the password field.

Session-failure panel:

- Heading `We couldn't check your session`
- Body `The auth service didn't respond. Nothing was signed out.`
- Control `Try again` that reloads the current path (`router.refresh()` or a same-path link). It is not a link to sign-in.

Targets are at least 40×40 CSS pixels (inputs, buttons, the theme control, text links' hit area). `:focus-visible` uses a 2px `--accent-text` outline with `outline-offset: 2px`. Links use `--accent-text` and an underline. Do not remove the outline.

## Theme

Light is the default (`:root` already holds the light tokens). Dark is `data-theme="dark"` on `<html>`.

Cookie name `rag_theme`, value `light` or `dark` only. `Path=/; SameSite=Lax; Max-Age=31536000`. Not `HttpOnly` (the boot script and the toggle both read it). Add `Secure` when `location.protocol === "https:"`.

First paint:

1. The root layout reads the cookie on the server and sets `data-theme="dark"` only when the value is `dark`. Missing or unknown values render light and do not write a cookie.
2. A blocking script in the root layout (Next `next/script` `strategy="beforeInteractive"`, or an equivalent inline script in the initial HTML) sets or removes `data-theme` from that same cookie before paint. The script may only compare the cookie to `dark` / `light`. It must not inject the cookie into HTML.

The toggle is a `<button type="button">` on the auth shell and on the workspace, with an accessible name `Switch to dark theme` or `Switch to light theme` that matches the next value. Minimum 40×40. It sets the cookie, updates `document.documentElement`, and does not navigate. Both themes share the same components.

Add to `apps/web/src/app/globals.css`:

- Light `--border-input: #82807A`
- Dark `--border-input: #8B8776`
- `color-scheme: light` on `:root` and `color-scheme: dark` on `[data-theme="dark"]`

Inputs use `border: 1px solid var(--border-input)`. Buttons that are the primary action use `--accent-primary` with light text `#FFFFFF` (existing light accent already carries white text; dark `--accent-primary #35619E` was measured with white label text). Secondary actions use the surface, `--text-primary`, and `--border-input`. No raw hex in JSX class strings. Geist Sans and Geist Mono stay as loaded in the root layout.

## Layout

Reference images (read only, they are not in this worktree):

- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/s01.png` — light split
- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/08a.png` — dark split
- `/Users/devakumarnm/code/rag-why/rag-why/design/penpot/exports/12a.png` — create-account fields and where the error summary sits

Semantic HTML and CSS, not an absolutely positioned copy of the PNG.

Desktop, from 900px up:

- Two columns, about 44% editorial and 56% form.
- 64px padding on both columns.
- The form card is at most 560px wide, with 36–48px padding, on `--bg-surface`, hairline `--border-default`, radius `rounded-xl`.
- Page background `--bg-base`.

Below 900px, stack editorial then form. Padding may drop to 16px so a 320px width does not overflow. The document scrolls vertically. Do not lock the page with `overflow: hidden` or a fixed `100dvh` that clips the form. `min-height: 100dvh` is fine.

At 320 CSS pixels and at 200% text, the auth pages and the workspace wrap without a horizontal page scrollbar. Headings wrap. The card is `width: 100%` inside the padding.

### Copy that ships

Editorial:

- Wordmark `ViralLens`, label `Document Chat`
- Heading `Answers you can verify, page by page.`
- Lead `Ask plain-language questions over contracts, policies, and financial tables. Every claim carries a citation to the page, or the answer says the documents do not support it.`
- Three items only: `Every factual claim cites a verified passage.` / `Your vault is yours alone.` / `No evidence? No guessing.`

Sign-in card title `Sign in`. Subtitle `Welcome back to your private document vault.`

Create-account card title `Create account`. Subtitle `Your vault is private to this email. Nobody else can see your documents.`

Workspace title `Document workspace`. Body `You are signed in. Document upload and chat are not on this screen.` Show the email when the probe has one. One `Sign out` button. No vault list and no composer.

### Copy that does not ship

Drop mock annotations and anything that fights the product docs:

- `Forgot password`, `contact support`, attempt counts, and any reset affordance
- `Email + password only in v1`, `httpOnly`, rate-limit footnotes
- `Try: upload Refund_Policy…`
- `Dark theme follows the same tokens`
- `v2 supersedes v1` on this screen (version management is not this unit, and the latest handoff does not advertise it here)
- `At least 12 characters` and `stored only as a one-way hash`
- `By creating an account you agree…` (the upload disclosure belongs to a later unit)
- Boilerplate string `rag-why · boilerplate ready`

## Packages and tests

Runtime dependency added: `better-auth@1.7.30` only.

Dev dependency: `vitest` aligned with `apps/api` (`^3.0.7`). Change `apps/web` `test` script to `vitest run`. Environment `node`. No jsdom and no React Testing Library. Tests cover pure functions plus source guards:

- `interpretGetSession` for `200 null`, a valid `{ user, session }`, a user with no email string, `{}`, HTTP 500, HTTP 401, and invalid JSON
- The probe's returned object has no `token` property (pass a fixture through the interpreter; the interpreter must not copy `session`)
- Routing decisions for `/`, `/sign-in`, `/sign-up`, and `/workspace` across the three session states
- Error mapping, including that a 401 never returns the raw `message`, and a 500 is not the credentials sentence
- Password 7 / 8 / 128 / 129 and confirm mismatch
- Theme cookie parser: missing, `dark`, `light`, `DARK`, and `dark; ` all resolve safely (`dark` only for an exact `dark` value)
- `globals.css` contains both `--border-input` hex values
- Shipped `apps/web/src` does not contain `Forgot password`, `createAuthClient` from any package other than `better-auth/react`, or a fake session module

Do not mock Better Auth in application code. Tests may pass plain objects into the pure mappers.

## Verification in this unit

Run and record exit status:

- `pnpm --filter @rag/web typecheck`
- `pnpm --filter @rag/web test`
- `pnpm --filter @rag/web build`

Layout and theme toggle are checked in a browser after the code lands. That check does not require the API.

## Deferred until a real Unit 01 server is on `API_INTERNAL_URL`

These are acceptance checks, not things to simulate:

- Create account persists a session cookie and `/workspace` renders the email
- Invalid credentials show `Email or password is incorrect.` and do not create a session
- Reload keeps the session
- Sign-out returns to `/sign-in`, and `/workspace` redirects there
- With the API stopped, `/workspace` shows the failure panel instead of redirecting to sign-in

Do not start cloud services. A locally running Unit 01 that is already committed may be used only if it does not collide with ports this repo already chose (web `3000`, api `4000`). If that server is not available, ship the web app anyway and say the live checks were not run.

## Out of scope

Vault UI, chat, uploads, password reset email, OAuth, email verification, rate-limit UI, and editing Unit 01.

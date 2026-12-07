# Project Memory

Last updated: 2026-12-05

This file is the current product-state index. Training milestones, evidence limits, and the next
training action belong in [`training/project-memory.md`](training/project-memory.md); detailed
verification records belong in the linked issue artifacts. Implementation and test results take
precedence over stale documentation. Deployment statements below summarize recorded evidence, not
a fresh inspection of the live services.

## Review dialogue content (#130, 2026-12-04)

Owned English review uses AI-generated turns or sentences with target spans on the front
when they are available. The `dialogue-v3` API omits generated translations and accepts
optional film or TV credit on each generated scene or example, shown below the scene
and in the front status row. The review client accepts older payloads that carry a
stray `translation` key and ignores that key on both faces. See
[Review dialogues](architecture.md#review-dialogues).

## PWA v1 (#120, 2026-11-18)

On 2026-11-19, the supplied IconKitchen web export replaced the PWA icons, Apple touch icon,
and favicon. The manifest includes standard and maskable PNGs at 192 and 512 px.

Implemented on `issue-120-pwa-shell`, not yet deployed: relative manifest/icons, manually registered
production worker, network-first shell navigations and a separate network-first saved public guest
snapshot. No API cache or offline owner review. Offline refresh rejection retains refresh/profile;
`authOffline` redirects owner routes and `/review` home, guest entry keeps the token by default
while offline, and guest exit/expiry reinitializes it. This qualifies the normal guest token-drop
behavior described below. Part 2 adds option B: a blue avatar update dot (amber expiry wins),
"Reload to update" first in all account menus, a home offline card with pending answer count and
explicit token-preserving public practice, and a dated guest caption only offline. Updates stay
passive during review; reconnection silently removes the offline card. Targeted component tests
cover these cues; browser specs are written for operator execution. Prior phase handoffs record
targeted Vitest/check and root/subpath build passes; browser
specs and real-origin install/OIDC/offline checks remain unrun. See
[architecture](architecture.md#pwa-v1-shell-and-offline-session-flow-120-part-1),
[development/release](development.md#pwa-v1-development-and-release-120) and
[e2e follow-ups](e2e-todo.md). Roll forward with `PWA_ENABLED=false` rather than a worker-less rollback.

## Branded startup and Google redirect (#138, 2026-12-04)

The prerendered shell displays the app icon and startup status during session restoration
or a Google OIDC callback. The 10-second deadline starts in the root layout load after
the entry bundle loads. A separate 15-second bootstrap watchdog shows a static retry
if the shell is still present. A refresh can finish after the deadline and recover from
the offline card. A callback fenced at the deadline cannot start a session exchange,
or accept a late response. The handler strips the fragment when it
runs after the entry bundle loads and checks state and nonce before exchange.
Signed-out users can continue as guests or use the shared Google redirect button.
An outage after navigation to `accounts.google.com` shows the browser or provider
page, and the user returns via Back or by reopening the app. Installed iPhone PWA
return and the transition from the iOS splash still require device verification.

## App-issued header sessions and explicit guest recovery (#45, 2026-11-17)

The browser submits Google's ID token only to `/v1/auth/session`; Google ID tokens
are rejected as product bearers and never persisted. App access (`ela_`) stays in module memory.
Rotating refresh (`elr_`) uses `el_auth_refresh_v1`; non-secret id/email/name/picture display cache
uses `el_auth_profile_v1`. First load removes `gid_id_token`/`gid_exp` and shows Session ended
once for a legacy session. Internal numeric user id keys pending work and activity.

Access defaults to 15 minutes; refresh idle is 7 days and absolute 30 days, with 10-second reuse
grace. PostgreSQL holds only SHA-256 hashes. Access checks the session/principal before owner/RLS
binding; humans are rechecked against the allowlist on every access and refresh. Smoke instead
requires its configured synthetic identity. Refresh locks/rotates atomically; within-grace reuse
returns a no-change 409, outside-grace reuse revokes the family and deletes access hashes.

Startup refresh restores sign-in. Per-tab single-flight plus Web Locks and storage reread coordinate
tabs, with a guarded fallback and one 409 retry. API access-expiry retry is bounded and preserves
body/Idempotency-Key. A late same-session expired 401 reuses newer valid access once without
another refresh; logout/account/guest transitions block that retry. SSE refreshes before opening; mid-stream expiry does not interrupt it.
Stale old-account results cannot overwrite or sign out a new account.

Option C has no healthy/silent-refresh bar. Expiry keeps pages/drafts viewable, disables writes,
and offers Sign in again / Continue as guest. The choice also exists after exchange/allowlist
failure (with rejected email), sign-out and other-tab sign-out. Notices do not auto-dismiss.
Sign-out warns when pending answers exist and keeps them on this device.
Google sign-in discards pending answers once the browser persists the new credentials
and shows the discarded count (#137). An intact session can still retry the same command after
reload or silent refresh. Refresh to a different internal id clears the former owner's command
and reports the count. The original 24-hour pending deadline is never extended.

Explicit guest entry drops app tokens, keeps pending/profile, uses the existing fixed 30-minute
sessionStorage choice and `/review` static cards. Guest code does not read/write pending answer
bodies or call owner APIs. The guest header has a visible Sign in pill and menu-only time/Leave
action. Leaving guest practice and guest expiry retain pending. Unsent expiry is announced once.
Guest answers remain temporary and are never sent.

Release smoke now uses a dedicated WIF SA and its own audience, exchanges for normal app tokens,
uses one persistent synthetic deck and archives each run's card while retaining review events.
There is no human-token workflow input or Vertex request. The [runbook](training/issues/issue-26/runbook.md)
covers migration first, candidate smoke, strict API/Pages cutover and paired rollback.

CSP is **deferred under Q6**, not shipped: runtime `ajv.compile` in the JSON editor uses
`new Function`. The installed validator/schema compiles normally and fails under Node's
no-string-code-generation flag. No unsafe script or style allowance was added. The
[CSP follow-up](issues/issue-45-csp-followup.md) must remove runtime compilation before enforcing
and testing the strict meta policy. Memory-only access does not protect refresh storage from XSS.

Operator-reported PostgreSQL and Phase 4 Playwright results are green. The local unit/stub checks
establish application behavior, not live Google/WIF, production promotion, real-browser timing or
CSP compatibility. These remain [e2e items 23-27](e2e-todo.md). No live cloud/model call occurred
in implementation. The [architecture](architecture.md#app-session-authentication-and-threat-model-45-2026-11-17)
and [API README](../apps/api/README.md#application-sessions) own the detailed contracts.

## Structured clarification, phase 1 (2026-11-13)

Issue #101 extends `parts.v1` with structured questions and stream-history answers.
`ask_clarification` asks about ambiguous terms or scope with up to four options;
server ids correlate questions and options without authorizing writes. A terminal
`needs_deck` now produces a server-built deck question with up to twenty owned
active decks. A later omitted proposal deck id can use the latest answer only
after rechecking ownership and active status. Titles remain labels, never ids.
Three prior non-deck questions cause `clarification_limit`; deck questions do not
count, and a rejected ask leaves room for a best editable proposal. History is
browser-held, bounded and untrusted, with no conversation table or migration.

Phase 2 implements owner-selected option A with English chrome: tap-to-send
term chips, optional in-card descriptions plus composer answers, and a scrollable
server-listed deck picker with explicit confirmation. Deck composer text stays an
ordinary message, with no title lookup. Answers repeat the label or text in a You
bubble and lock the original question from in-memory user answer parts. Only the
latest unanswered question is interactive. There is no skip control or transcript
persistence; refreshing still clears the conversation. At the non-deck limit the
UI renders the server reply and existing draft card without a new banner.
Component/page tests cover these paths and remount locks. Operator Playwright
covers chips, free-text, deck confirmation, keyboard, locked history, the limit
state, and existing scroll containment.
Assistant-only overflow containment and flex sizing reserve the composer and
confine chat scrolling to `.message-list`, including short-window test scenarios.
Deck-list scroll is contained too. The #98 confirm-card visual and explicit REST
write path remain unchanged.

Deploy API before Pages. Older APIs reject `clarification_answer` with 422 and
the client does not retry it. This is inferred compatibility, not a deployment
test. The [#99 evaluation set](training/issues/99/README.md) now includes ask,
no-ask and limit scripts, including the flipped ambiguous-bank expectation.
Replay proves scripted orchestration only; no Vertex run was performed. Written
browser and PostgreSQL/RLS tests require operator execution; real keyboards and
real-backend SSE parser/page receipt remain open in [e2e items 21 and 22](e2e-todo.md).
Item 19 remains open too. No production action, workflow or migration is included.

## Write-proposal evaluation (2026-11-13)

Issue #99 originally added 21 provisional synthetic cases: 12 write,
3 no-write and 6 injection cases. [The evaluation README](training/issues/99/README.md)
records the current counts after #101. Replay uses the real orchestrator, validation,
proposal helper and part builder over fresh in-memory corpora. Scripts match expectations
by construction; this is not model-quality or safety evidence. Cases await maintainer
review, and nonempty meanings do not establish correctness. New PostgreSQL evidence tests
fill injection and tampered-proposal-id SQL gaps; their execution remains for the operator.
No Vertex run was performed and no Vertex result exists. Product/API contracts are unchanged;
[e2e gaps](e2e-todo.md), including item 14, remain open. See the evaluation README for
scoring limits, opt-in gates, shipped authorization citations and verification evidence.

## Browser-confirmed assistant proposals (2026-11-12)

Issue #98 implements the selected Option A confirmation UI: compact selectable drafts,
local Drawer/CardForm edits, undoable removal and explicit REST confirmation. One card
uses single create; 2-20 use one atomic bulk request. Keys are minted at first Confirm
and reused on retries. Unknown outcomes lock content until replay confirms the result.
Unfinished commands are stored independently for 24 hours under
`pending_assistant_proposal_v2:<encoded-owner>:<proposal-id>`; legacy v1 recovery is
retained. Reload restores every command for the signed-in owner and requires explicit
Retry. Storage reservation must succeed before any write. The transcript clears.
Success shows created-card links; dismiss sends no write. `card_list` remains unrendered
and `needs_deck` originally stayed assistant text only; #101 phase 1 now emits
a structured question, with option A controls added in #101 phase 2.

As of the 2026-11-12 PR #114 review fixes, restored components are keyed by owner and
proposal. Proposal-bearing turns survive interrupted answer streams, including before
any text arrives, and send pending/committed/dismissed `proposal_state` on the next
stream request with honest nonempty interrupted-reply content when needed. The API
validates before consent, re-reads created ids together with card refs under existing
owner RLS, and supplies compact data-only state text to the model.
The JSON route stays text-only. Deploy API before Pages; pre-#98 APIs reject new states
with 422, which the client does not retry. This compatibility statement is inferred.

Input Option A reserves a rounded, growing composer below scrollable messages. Enter
sends, Shift+Enter inserts a newline, and IME composition blocks submission. No Stop
control is added. Consent Option A uses compact inline disclosure instead of the composer
or meaning-search form until explicit grant, followed by a heading Manage chip and inline
withdrawal confirmation. Search retains its own copy and consent-free keyword mode.
Grant never auto-sends or auto-searches; only successful withdrawal clears turns/results.

Scripted unit and mocked browser coverage do not establish real-backend browser flows,
Vertex acceptance, deployment, mobile keyboards or real IME behavior. See
[e2e gaps](e2e-todo.md) and the #98 implementation report supplied to the operator.
The #94-#97 descriptions below record their original scope; #98 supersedes their
no-render/no-inbound-proposal-state limitations.

## Stateless assistant with proposals and no writes (2026-11-12)

Issue #70 adds a non-streaming `POST /v1/assistant/messages` with consent,
text-only JSON history limits and a configurable model-call cap, default 3 and
allowed range 1-5 as of #100. [Replay comparisons](training/issues/100/README.md)
cover caps 3/4/5; Vertex was not run for #100 and the default stays 3. As of #97,
three owner-bound read tools are followed by the first propose tool, `propose_cards`.
All tool SQL stays readonly and rolls back. Tool summaries omit card results;
no conversation persists. Search/due
queries are shared with existing endpoints; statistics reuses the same due predicate.
Model and assistant query-embedding waits release database transactions; new transactions
retain existing RLS binding. Settings bound turns, time, output, history and tool batches.
The signed-in `/assistant` page streams replies in a single column with expandable tool
summaries. It shares the AI consent panel with Search and keeps conversation history in
page memory. Partial replies stay visible after an interruption. Only completed turns are
sent as context for later questions. As of #96 (2026-11-12), the stream route uses
`StreamMessage` with optional ids-only `card_refs`; the JSON route stays text-only.
The page opts into `parts.v1`, remembers emitted card ids without rendering parts,
and keeps all history in page memory. The server re-reads active cards in active
decks under the existing owner-bound RLS session in one readonly query, rolls back,
and adds resolved id/deck_id/term data as a second text part on the same model
content. Foreign and nonexistent refs are silently dropped identically. Ref totals
(default 40, range 0..200) and content plus compact serialized parts are bounded
before consent. API #96 must deploy before Pages; there is no client 422 retry.
Real backend/browser round trips and real Vertex second-text-part acceptance remain
unverified; scripted and mocked coverage does not establish those outcomes.
Issue #97 adds propose-without-write for 1-20 validated `CardFields` drafts.
An explicit deck must be owned and active; without an id only exactly one active
owned deck is selected. Otherwise `needs_deck` asks the user through the final
tools-disabled answer. Duplicate terms produce warnings, never writes. One
successful proposal emits a `card_proposal` part under `parts.v1`, with an unsigned
correlation-only `proposal_id`, deck summary, allow-listed drafts and warnings.
The parser accepts this part while the page does not render or retain it; only
`card_list` updates card refs. Parser and page narrowing must ship together.
No inbound `proposal_state` or request-body change is added, so no new 422 risk is
inferred; cross-version deployment remains unverified. Deploy the API before #98's
confirmation UI. #98 must generate and retain separate `crypto.randomUUID()` write
idempotency keys for retries; `proposal_id` is not such a key. Real Vertex function
declaration acceptance and the full proposal/confirmation browser flow remain
unverified; see [e2e gaps](e2e-todo.md).
The PR #86 follow-up checks the shared deadline before sending content to Vertex and
replays signed function calls with their IDs. The provisional live evaluation exercised
eight synthetic cases on Gemini 3.5 Flash-Lite. Seven produced a reply and one reached
the step cap. The same PR adds an authenticated SSE route with incremental final
answer text, shared tool limits and a disconnect-aware Vertex stream. Production and
Neon pooled behavior remain unverified.
See [verification](issues/issue-70-verification.md) and the
[dated evaluation](training/issues/70/README.md#live-result-on-2026-11-07).

## Stateless card extraction (2026-11-05)

Issue #72 adds a backend-only, consent-gated extraction/adjustment preview endpoint with strict
`CardDrafts` validation. Deck languages come from owned rows; external generation runs after
releasing the transaction/consent lock. No cards or drafts are persisted and hand-pasted JSON
remains unchanged. Generation is disabled until an explicit model and project are configured.
REST/schema compatibility, model/IAM and real quality are unverified; eight AI-drafted synthetic
cases await maintainer review. Local evidence is in
[Issue #72 verification](issues/issue-72-verification.md); evaluation tooling is in
[the evaluation README](training/issues/72/README.md). No live model or production call occurred.

## Owner isolation through RLS (2026-11-05)

Issue #75 adds fail-closed RLS for 11 owner-bearing tables. Authentication binds the internal
owner to every request transaction; embedding and backfill bind explicit owners. Guest export
uses only its configured public deck UUID in a separate read-only transaction. Owner connections
intentionally bypass policies. Retired import tools are disabled under runtime RLS; `import_items`
remains a known gap. Deploy identity-binding code before migration 0008; disable RLS before
rolling back to older code. Existing release automation does not implement this exception.
Local evidence and production/Neon limits are in [Issue #75 verification](issues/issue-75-verification.md).
No production deployment or external model call was performed.

## Guest review implementation (2026-10-22)

Visitors explicitly choose Continue as guest on the signed-out homepage or a session recovery bar, then use the shared
`/review` route to practice a random batch of up to ten published English cards.
The guest choice stores a fixed 30-minute absolute deadline in tab-scoped `sessionStorage`.
Reload retains that deadline but starts a fresh batch; activity never extends it. Expiry or tab
closure ends the choice. Expiry clears the guest controller and returns to signed-out home.
Guest answers remain in memory and are not saved.
Flip-before-answer, grading buttons, swipes and keyboard controls share the private presentation.
As of 2026-10-23, guest review omits the extra heading, progress notice and home/sign-in link;
the shared header provides navigation and account actions.
Completion offers an explicit Practice again action. Guest activity never reads, writes or clears
private pending review commands or account-scoped practice activity markers, and never submits answers.
Authenticated users always receive private review at `/review`. The legacy `/review/guest`
redirects to that shared entry and does not select guest mode. Fresh signed-out review entry
without an explicit, unexpired choice returns home. Primary navigation is hidden during
initialization and while signed out; the account avatar remains available. Guest and authenticated
sessions show their existing navigation. Decks, card details, search and authoring retain auth.

The top-right account avatar opens a sign-in/sign-out menu. Signing in discards the guest batch
and initializes private review. Explicit sign-out clears the guest choice and returns home.
Private token expiry or API 401 retains the exact pending command without silently entering
guest mode. Same-owner refresh recovery keeps the command for Retry. Successful Google sign-in
discards it. Account changes discard the old controller and reject stale responses. Browser guest
state never grants backend access.

As of 2026-10-23, the implemented guest controller loads a static snapshot once and samples
Practice again locally. It never calls the backend. The manual-only Export guest cards Action
exports up to 50 distinct English cards from approved deck
`e3fa16a8-698b-445f-af1f-920c6758b377` through the machine-authenticated exporter and proposes
`static/guest/cards.json` in a PR. Approved public content is intentionally retained in Git.
The separate manual-only Pages workflow validates and builds that committed file without BE
access. Neither export nor merge publishes automatically. The initial snapshot is intentionally
empty until the first approved export PR merges and Pages is manually published. Failed export
leaves the committed and deployed snapshots unchanged. Edits/archive take effect after export,
PR review/merge and manual Pages publication. See the
[follow-up plan](product/2026-10-23-separate-guest-export-plan.md) and
[follow-up verification](product/2026-10-23-separate-guest-export-verification.md).

Pages can first publish the empty static seed with the existing backend unchanged. After verifying
zero guest API calls, deploy the final protected-export backend and configure the separate manual
export workflow. Supporting backend commit `34c7560` is an optional compatibility path when real
cards are required before the first static publication, not a dependency of ordinary Pages builds.
Production WIF/IAM, protected environment setup and publication remain unverified and were
not performed. See the [design](product/2026-10-23-static-guest-cards-design.md),
[verification](product/2026-10-23-static-guest-cards-verification.md), and
[development setup](development.md#guest-review-development-and-release-gate).

## Product

This is Joseph's personal English learning/review app. The primary workflow is:

1. User lands on the home page.
2. User signs in with Google if not already authenticated.
3. User starts a daily review.
4. App fetches due words from the authenticated FastAPI/PostgreSQL API.
5. User reviews swipe cards, marking remembered cards to the right and forgotten cards to the left.
6. App submits one idempotent decision batch to FastAPI; the backend derives and commits scheduling
   transitions in PostgreSQL.

The app is optimized for a small, personal learning flow rather than a public multi-user product.

An independently runnable FastAPI service exists under `apps/api/`, with liveness, typed and
secret-safe startup configuration, a lazy SQLAlchemy engine lifecycle, and database-aware readiness.
The English review flow and shared English/Japanese deck/card reads and writes now use it.
Authenticated multilingual keyword search and English-only semantic card search are implemented
through the same API and PostgreSQL ownership boundary. Keyword search does not call Vertex AI.
AI-assisted authoring and a grounded tutor are not active product capabilities; AI authoring must
create validated, editable drafts rather than directly confirming cards.

The first production provider boundary is Cloud Run in Singapore plus Neon PostgreSQL in AWS
Singapore. Neon remains the only writable source of truth; deployment does not add a database
switch, dual write, or Cloud SQL replica. The checked-in release contract uses separate
version-pinned runtime and migration database secrets, requires secure production PostgreSQL
transport, migrates before a zero-traffic candidate, and keeps traffic promotion and compatible
application rollback explicit. Cloud Run, Neon, and the GitHub Pages frontend are deployed according
to operator reports. Authenticated owned reads, a controlled review write and exact replay, candidate
smoke, promotion, and compatible rollback were also operator-reported; see
[`Issue #26`](training/issues/issue-26/README.md). A recorded read-only Cloud Run/Logging inspection
independently established production traffic allocation and application-event ingestion at that
checkpoint; see [`Issue #27 candidate verification`](training/issues/issue-27/candidate-verification.md).
These records do not establish current live health or verify every authenticated smoke outcome.

Future schema upgrades use a protected manual GitHub workflow that authenticates to GCP with OIDC
and invokes the Secret Manager-backed Cloud Run migration job. GitHub never receives the Neon URL;
data restore and traffic promotion remain separate. The initial `pg_dump`/`pg_restore` transfer was
operator-reported; restored-data reconciliation remains deferred. Runtime database-role and GCP
secret-access restrictions also retain operator-reported evidence limits in Issue #26.

English semantic search was promoted and exercised through the stable API URL and deployed search
page according to operator reports in [`Issue #40`](training/issues/issue-40/README.md).
[`Issue #41`](training/issues/issue-41/README.md) records the broader operator-reported deployed
evaluation and an **iterate** decision: retain limited search, but gate tutor use on a measured
relevance/no-answer boundary. The newer default multilingual keyword-search mode is implemented
locally; its deployment remains unverified. Neither semantic-search evidence nor readiness checks
establish deployment of that later keyword-search change.

Persistence foundations are implemented locally: application-scoped SQLAlchemy session factories,
explicit short-lived transaction ownership, an empty reversible Alembic baseline, PostgreSQL-only
integration patterns, stable safe API errors, and independent frontend/backend CI definitions. The
first production domain migration now adds database-constrained users, owned English/Japanese
learning decks, confirmed language-aware cards with optional embedded learning content, and reusable
owned tags with same-owner card associations. It also adds one database-constrained current review
state per card, owned idempotent review batches, and retained before/after review events. The
complete synthetic integration fixture exercises English and Japanese through that same relational
model. Authenticated deck/card/due-review reads now expose deterministic shared English/Japanese
contracts. The backend verifies Google identity at exchange, resolves app access to an internal user, enforces
owned SQL scope, and provides owner-derived, idempotent deck/card create plus optimistic edit and
archive APIs. Review writes
now commit idempotent batches, immutable events, and current-state transitions atomically with
deterministic concurrency control. Review and management reads are connected to the user experience;
management writes are now connected through failure-safe shared forms.

A local one-time CSV dry-run boundary validates the legacy 21-field Sheet snapshot and persists only
safe import audit hashes and diagnostic codes. It does not create cards or review data.

A separate local confirmed-import CLI now requires and reproduces one eligible dry run before
atomically creating cards, normalized tags, associations, fresh review states, and durable
source-to-card mappings in an existing owned deck. Exact and concurrent replay return the completed
result without new mutations. Post-commit reconciliation persists only safe counts, hashes,
booleans, row numbers, and diagnostic codes. After the three Issue #22 source diagnostics were
corrected, the final zero-rejection 596-row snapshot was applied locally and reconciliation passed:
596 cards, mappings, and fresh review states; 184 tags; 885 card/tag associations; zero archived
cards; and no review batches or events. The private CSV and operational reports remain untracked.
The English due-review and review-write flow now uses FastAPI/PostgreSQL exclusively. It has no
automatic Apps Script fallback or dual write. Local tests verify the cutover boundary; the recorded
deployment outcomes and their evidence limits are summarized above.

Deck/card management uses the same authenticated FastAPI boundary for English and Japanese.
`/decks` canonicalizes a missing language to English, `/decks?language=ja` selects
Japanese, and detail pages display language-relevant fields without a separate application. The
checked-in OpenAPI schema generates the shared TypeScript contracts while runtime guards still
validate network JSON. Browser evidence covers normal review and management navigation without an
Apps Script call. CI and deployment no longer provide an Apps Script URL. The unused legacy wrapper
and sanitized snapshot remain as evidence, but the wrapper requires deliberate endpoint injection.

## Current User Experience

- `/` shows today's date, a welcome message, and either a Google sign-in button or a `Start` button.
- `/review` loads up to 10 authenticated English due cards from FastAPI, shuffles them, and renders
  `SwipeCards`. Owned cards can prompt with a generated scene, the saved example, or the term.
  The contextual back shows the saved meaning and study details. Guest cards still prompt with the term.
- `/decks?language=en|ja` lists the authenticated user's active or archived decks through one shared
  route and component boundary; missing language defaults to English.
- `/decks/[deckId]` lists owned cards in one deck, and `/cards/[cardId]` shows the owned card detail.
- `/search` defaults to normalized keyword matching over active owned English and Japanese cards.
  Users can switch to English-only semantic search, which reports complete, partial, or empty
  embedding coverage without treating provider failure as an empty result.
- Japanese management views conditionally show reading and romanization; English shows pronunciation.
- Users create/edit decks in drawers, create and edit cards in a wide responsive dialog, and archive
  through an explicit confirmation. The shared overlay wrappers use Bits UI Dialog and repository-owned
  shadcn-svelte Sheet and Alert Dialog components for modal focus, keyboard,
  portal, and ARIA behavior. New cards default `learned_on` to browser-local today.
- Unclear creates retain an account-scoped exact request/key; stale edits keep entered values until
  the user explicitly reloads and discards them; unclear archives refetch before claiming success.
- Cards show an English-to-Chinese direction by default.
- A card starts on the front face. The user clicks to flip it, then can drag/swipe or use action buttons on the back face.
- Answer completion shows a `Submit Results` button. Only a validated FastAPI result confirms that
  batch was saved; retryable/authentication failures remain explicitly unconfirmed. A saved batch
  records a best-effort browser-local `YYYY-MM-DD` activity hint scoped to the internal user id.
  The homepage says "You've practiced today" for that account and date, including after an account
  switch on the mounted page. This does not establish that all due cards were reviewed. The legacy
  shared month/day marker is ignored, and unavailable marker storage cannot undo confirmed success.

## Important Behavior To Preserve

- Use `$app/paths.resolve()` for route navigation so GitHub Pages base paths keep working.
- OIDC sign-in exchanges the credential once and never persists it. Access stays in memory;
  only refresh and non-secret display profile use their versioned localStorage keys.
- API requests use app access from `getTokenIfValid()`/`ensureAccessToken()` in the bearer header;
  refresh/retry is bounded and preserves the exact body and Idempotency-Key.
- Human production API access requires the verified Google email to be on the backend-configured
  allowlist at exchange, refresh and every access request. The existing browser
  `PUBLIC_EMAIL_WHITE_LIST` UX precheck rejects locally without granting backend access.
- Browser API access is restricted to exact backend-configured origins; bearer and idempotency
  headers are allowed while credentialed cookies remain disabled.
- `SwipeCards` emits decisions and observed state versions; review stages, ease, and dates are now
  backend-owned.
- One logical submission retains the same key and body across ambiguous retries for up to 24 hours.

## Repo Memory Maintenance

Update this file when product behavior or its recorded deployment status changes. Keep one concise
product-state summary here and link to issue artifacts for verification detail; preserve the
distinction between repository-verified, operator-reported, and unverified outcomes. Update
`training/project-memory.md` for training progress and the next action, referencing this file rather
than maintaining a second product-state summary. Update `architecture.md` when data flow, routes,
module ownership, or integration contracts change. Update `decisions.md` when a durable decision or
known issue is added/resolved.

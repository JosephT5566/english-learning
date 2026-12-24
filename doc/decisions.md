# Decisions And Known Issues

Last updated: 2026-10-24

## Durable Decisions

- Use SvelteKit static adapter for deployment compatibility with static hosting and GitHub Pages.
- Keep any retained legacy Google Sheet access behind Google Apps Script instead of calling Google
  Sheets APIs directly from the browser; do not use it in normal cut-over review or management
  paths.
- Use Google Identity Services ID tokens for client sign-in and authenticated sheet updates.
- Keep review state client-side during a session, then submit batched updates at the end of the review.
- Use a five-stage spaced-repetition model with stage intervals from `STAGE_INTERVALS`.
- Keep the initial Python backend as an independently runnable `uv` project under `apps/api/`.
- Load typed server configuration during FastAPI lifespan rather than at module import. Treat the
  database URL as a secret, reject disposable defaults in production, and sanitize startup errors.
- Construct SQLAlchemy's engine lazily during FastAPI lifespan without requiring PostgreSQL at
  startup, and dispose its pool during lifespan shutdown.
- Keep liveness independent of PostgreSQL. Readiness executes a fresh bounded `SELECT 1`, reports
  only `ok` or `unavailable`, and can recover without restarting the API.
- Keep the SQLAlchemy session factory application-scoped but make each unit of work own one
  short-lived session and transaction. The boundary commits only on success, rolls back on caller or
  commit failure, and always closes the session. FastAPI yield dependencies use function scope so
  request commits and their errors finish before the HTTP response is sent.
- Keep Alembic inside the independently runnable API package and load its database connection through
  the same validated, secret-safe settings and engine factories as the application. Start migration
  history with an empty reversible baseline before domain tables are introduced.
- Standardize API failures as `{ error: { code, message, retryable, request_id, details? } }`. Generate
  a new server request UUID for every request, make codes the client contract, and expose only
  allowlisted validation and exception information.
- Run frontend and backend checks as independent GitHub Actions jobs. Backend CI uses PostgreSQL 17
  explicitly and runs the opt-in integration suite; SQLite substitution is not permitted.
- Use generated internal `BIGINT` identities for users and generated UUIDs for client-addressable
  decks. A deck requires one owner, uses constrained standard language codes, and exposes unique
  `(id, owner_id)` for later same-owner composite foreign keys. Retained decks restrict physical
  owner deletion; user-facing deck deletion will archive instead.
- Treat every `learning_cards` row as confirmed content with required term and meaning; incomplete
  AI output will use separate future draft tables. Cards derive language through a required owned
  deck, share nullable language-specific fields, embed one optional example, and expose unique
  `(id, owner_id)` for later owned relationships.
- Model tags as reusable per-owner resources with normalized identity. Card/tag associations repeat
  owner ID and use two composite owned foreign keys; deleting a tag cascades only to association
  rows, while cards retain archive-first deletion semantics.
- Use `review_states.card_id` as the current-state primary key and a composite owned card foreign key.
  Require scheduling values without database defaults so the backend explicitly supplies its
  calculated initial state; constrain ranges and last/next ordering in PostgreSQL. Retain state by
  restricting physical card deletion.
- Store review retry identity once on an owned batch, unique per `(owner_id, idempotency_key)`, and
  retain one event per `(batch_id, card_id)`. Events repeat constrained owner IDs and complete
  before/after scheduling values for explainable history; cross-row count/state agreement and atomic
  transitions remain explicit review-service transaction rules.
- Use keyset cursors for deck, card, and due-review collections. Bind each opaque versioned cursor
  to its endpoint, normalized filters, effective limit, and last unique sort tuple; due cursors also
  retain the first page's server `as_of` time. Reject malformed or shape-incompatible cursors rather
  than interpreting them loosely.
- Verify Google ID tokens with Google's supported Python library and one configured OAuth audience.
  Require verified email but key durable identity by Google `sub`; upsert that subject to an internal
  user and treat normalized email only as refreshable profile data.
- Require authentication for all `/v1` product operations. Authorize with resource ID plus the
  server-derived internal owner ID, mask cross-owner resources as not found, and derive create
  ownership exclusively from authenticated context.
- Use optimistic versions for deck/card edits and archive-first deletion. A stale owned edit returns
  conflict; an archive replay by the owner succeeds without another state transition.
- Treat a review submission as one owned command identified by a UUID idempotency key and canonical
  request hash. Lock all target states in sorted card-ID order, validate every item before mutation,
  calculate `srs-v1` transitions from one backend clock, and commit the batch, immutable events, and
  current states in one transaction. Replay matching content from stored events; reject conflicting
  key reuse.
- Perform the one-time Google Sheet migration from a private UTF-8 CSV snapshot through a local CLI,
  not a permanent HTTP or Google API integration. Use trimmed NFC content and case-sensitive source
  IDs, NFKC plus case-folded collection identity, canonical SHA-256 hashes, and versioned replay.
  Persist only bounded content-safe dry-run diagnostics. Start every later imported card with fresh
  backend scheduling; legacy scheduling fields are validated and explained but never authoritative.
- Treat confirmed CSV application as a distinct state transition from dry-run validation. Passing
  the exact dry-run ID is the operator approval; the importer must reproduce its complete snapshot
  and per-row hashes before writes. Allow one successful apply per owner/source namespace and one
  per dry run, map each source identity to exactly one owned card, and commit all product rows plus
  mappings in one PostgreSQL transaction. Persist post-commit reconciliation separately so a
  successful commit followed by client/report failure is recoverable through mutation-free replay.
- Cut the English review runtime directly from Google Apps Script to FastAPI/PostgreSQL with no
  fallback switch or dual writes. The browser sends its Google ID token only in the bearer header;
  FastAPI remains responsible for identity, ownership, validation, and scheduling transitions.
- Persist one exact review command and UUID idempotency key for up to 24 hours, scoped locally by
  Google subject. Retry ambiguous/authentication/retryable failures with that same pair; delete
  cross-account or malformed pending state, and refetch after any optimistic conflict.
- Roll review cutover back by redeploying the previous frontend, accepting temporary downtime and
  explicit divergence between post-cutover PostgreSQL reviews and Google Sheets. Do not attempt
  automatic reverse synchronization.
- Use one language-aware management route and component/domain boundary for English and Japanese.
  Canonicalize a missing `/decks` language to English; reject unsupported values in the browser
  without an API request. Show reading/romanization only for Japanese and pronunciation only for
  English.
- Cut management reads before management writes. Deck/card list and detail pages call only the
  authenticated FastAPI API; expose management mutation controls only after their failure,
  concurrency, and idempotency behavior is implemented and verified.
- Require a UUID idempotency key for deck/card creation and store its versioned normalized request hash on the
  created owned resource. Retain one exact account-scoped browser command for uncertain retries;
  never reuse its key with edited content.
- Preserve user input after optimistic conflicts and discard it only through an explicit latest-state
  reload. For an unclear archive response, verify `archived_at` with a read before showing success.
- Treat FastAPI OpenAPI as the compile-time frontend contract. Commit its deterministic JSON export
  and generated TypeScript, fail CI on regeneration drift, and retain handwritten runtime guards
  because network JSON remains untrusted.
- Generate common Sheet and Alert Dialog components from the shadcn-svelte registry, with Bits UI
  retained as their underlying accessibility primitive. Compose those repository-owned components
  behind task-specific Drawer and ConfirmDialog APIs, keeping product styling local while sharing
  focus trapping, keyboard dismissal, scroll locking, portals, and ARIA semantics.
- Remove `PUBLIC_APP_SCRIPT_URL` from CI and deployment rather than retaining a runtime fallback
  switch. Preserve the unused legacy wrapper and sanitized Sheet snapshot as evidence, but require
  deliberate endpoint injection for any legacy call. Fail deployment unless the FastAPI base is a
  configured HTTPS URL without credentials, a query, or a fragment.
- Package the FastAPI service as a two-stage Debian slim image with dependencies synchronized from
  `uv.lock`, a numeric non-root runtime identity, and a direct Python PID 1 entrypoint. Honor the
  platform `PORT` and bound graceful shutdown to eight seconds. Include Alembic in the image, but
  require migrations to run once as an explicit pre-deploy job instead of racing during web startup.
- Allow browser review calls only from exact configured HTTP(S) origins. Permit the review
  transport's `GET`/`POST` methods and `Authorization`, `Content-Type`, and `Idempotency-Key`
  headers; expose `X-Request-ID`, keep credentialed cookies disabled, and reject wildcard or
  implicit production origins.

## Known Follow-Up Areas

- `src/lib/utils.ts` defines `calNewEaseFactor(quality, currentEaseFactor)`, but `SwipeCards.svelte` currently calls it as `calNewEaseFactor(currentWord.easeFactor, quality)`. Verify intended parameter order before changing review scoring.
- `wordList` store is typed as `writable<WordItem[]>(undefined)`, which conflicts with strict TypeScript expectations. Consider `WordItem[] | undefined`.
- `SwipeCards.svelte` `FrontFace` type omits `tags`, but `faceFront()` returns and template reads `f.tags`. Tighten this type when touching the card UI.
- `signOut()` clears token storage but does not update the `isSignedIn` store back to false.
- `src/routes/review/+page.svelte` declares `progress` but does not render it.
- Some files have inconsistent indentation. Prefer running Prettier when editing broad areas.

## Change Log

- 2026-09-27: Made provider-free multilingual keyword matching the default `/search` mode. The
  existing owner-scoped card list accepts a normalized, cursor-bound substring query across term,
  meaning, reading, pronunciation, and romanization while excluding archived cards and decks from
  search results. English-only semantic search remains an explicit mode with visible scope and keeps
  its existing Vertex-backed contract; Japanese semantic retrieval remains deferred.

- 2026-09-26: Separated the API release artifact identity from its Cloud Run deployment-attempt
  identity. Candidate retries reuse the immutable commit-tagged image while allowing Cloud Run to
  assign a fresh revision name, so a revision created before a later workflow failure no longer
  forces an empty commit or container republish. Every attempt remains zero-traffic and must pass
  the same candidate-tag and health verification before promotion.

- 2026-09-25: Added authenticated semantic vocabulary retrieval as an exact filtered pgvector scan
  in the existing FastAPI/PostgreSQL service. The browser cannot supply ownership. SQL applies
  owner, card/deck archive, language/deck, current model, ready vector, and current content-hash
  predicates before cosine Top-K ordering. The API exposes both cosine distance (lower is better)
  and `1 - distance` score (higher is better), plus explicit index coverage. HNSW, query caching,
  natural-language SQL, and a separate vector store remain deferred pending measured need.

- 2026-09-18: For the current side-project scope, defer an independent Neon
  database backup to GCS and the recurring backup pipeline to avoid extra
  storage and operational cost. The synthetic PostgreSQL restore rehearsal is
  retained as local learning evidence, not production recovery proof. Issue
  #27's original production backup/restore acceptance criterion remains unmet
  by explicit owner choice; revisit if data-loss tolerance, project usage, or
  budget changes.
- 2026-09-17: For Issue #27's first observability boundary, emit one bounded JSON
  completion event per routed API request using the server-generated request ID,
  matched route template, status, duration, outcome class, and stable error code.
  Disable Uvicorn access logging of raw URLs and convert unexpected endpoint
  exceptions to the existing safe error envelope inside request middleware.
  Deployed Cloud Run log parsing, platform-log privacy, alerting, and retention
  still require verification; local tests alone do not establish those claims.
- 2026-08-02: Created repo memory docs and root agent instructions.
- 2026-09-01: Added the initial FastAPI liveness, readiness, typed configuration, and SQLAlchemy
  engine lifecycle boundaries; the frontend remains on Google Apps Script while backend migration
  work continues.
- 2026-09-02: Added the first production domain migration for database-constrained users and owned
  multilingual learning decks; no API route or frontend flow uses it yet.
- 2026-09-03: Extended the unshipped domain migration with confirmed English/Japanese cards,
  composite deck ownership, embedded example content, and a named active-card listing index.
- 2026-09-03: Added owned reusable tags and database-enforced same-owner card/tag associations with
  duplicate prevention and association-only tag deletion cascade.
- 2026-09-03: Added one owned current review state per card with explicit required scheduling data,
  range/time checks, restricted card deletion, and the owner/due-time index.
- 2026-09-03: Added owned idempotent review batches and retained review events with composite
  ownership, complete transition checks, deletion restriction, and named history/replay indexes.
- 2026-09-03: Added deterministic multilingual deck/card/due-review reads, query-bound keyset
  cursors, safe database failure translation, and owner/update indexes; frontend integration and
  authenticated identity remain pending.
- 2026-09-04: Replaced the temporary owner with server-verified Google identity, internal user
  mapping, authenticated owner-scoped reads, and owner-derived deck/card create, edit, and archive
  operations. Added a tested authorization matrix; review writes and frontend cutover remain pending.
- 2026-09-04: Added atomic and idempotent review submissions with deterministic pessimistic locking,
  optimistic state versions, server-derived scheduling, exact replay, conflict detection, and
  failure rollback. Frontend cutover remains pending.
- 2026-09-09: Added the one-time CSV dry-run validation boundary with owner/deck checks, deterministic
  source and content hashing, fresh-schedule diagnostics, persisted import audit records, and no
  confirmed learning-data mutations.
- 2026-09-10: Added the confirmed CSV import boundary with database-constrained source mappings,
  atomic card/tag/fresh-state creation, concurrent exact replay, safe post-commit reconciliation,
  and an operator-only local CLI. Frontend cutover remains explicitly out of scope.
- 2026-09-11: Cut the English due-review and batched review-submission frontend flow to the
  authenticated FastAPI contract with persisted exact-command retries, visible conflict recovery,
  backend-owned scheduling, and no Apps Script fallback or dual write.
- 2026-09-12: Added shared English/Japanese deck/card list and detail reads, missing-language English
  canonicalization, generated OpenAPI TypeScript with drift checks, and browser evidence that normal
  review plus management navigation makes no Apps Script request. Management writes remain pending.
- 2026-09-12: Added idempotent deck/card creation, shared create/edit/archive controls, exact pending
  command recovery, explicit stale-edit discard, archive reconciliation, and management CORS methods.
- 2026-09-12: Replaced hand-built management overlays with shadcn-svelte Sheet and Alert Dialog
  components backed by Bits UI. Task-specific Drawer and ConfirmDialog wrappers preserve the
  existing visual design while adding consistent modal focus, keyboard, portal, scroll-lock, and
  semantic behavior.
- 2026-09-12: Removed Apps Script from frontend build/deployment configuration, made the preserved
  legacy wrapper explicitly injected, and added a deployment gate for the production FastAPI base
  URL. Live production verification remains dependent on an actual deployed API and CORS origin.
- 2026-09-12: Added the provider-neutral Issue #26 API container and automated runtime smoke check.
  Provider, encrypted PostgreSQL, secret storage, and the real release pipeline remain undecided.
- 2026-09-13: Selected Cloud Run `asia-southeast1` plus Neon AWS Singapore for the first production
  deployment, with Neon as the sole writable source of truth and a USD 10 monthly ceiling. Rejected
  a runtime provider switch, dual write, and a continuous Cloud SQL replica. The web and migration
  identities receive distinct version-pinned pooled/runtime and direct/migration database secrets;
  production rejects PostgreSQL URLs without verified TLS or required TLS channel binding. Releases
  migrate once before a tagged zero-traffic candidate, require explicit smoke verification and
  promotion, and roll application traffic back only within schema compatibility. Independent GCS
  backup/restore proof remains Issue #27 scope.
- 2026-09-14: Kept production migration credentials out of GitHub while adding repeatable schema
  upgrades. A protected manual GitHub Actions workflow uses Workload Identity Federation to invoke
  the single-task Cloud Run migration job with an existing commit-tagged image, serializes runs,
  requires explicit confirmation, verifies `alembic current --check-heads`, and checks API database
  readiness through the runtime role. Direct GitHub-to-Neon access, service-account keys, data
  restore, automatic downgrade, application deployment, and traffic promotion were rejected from
  this workflow. Artifact Registry `asia-east1` is configured independently from Cloud Run
  `asia-southeast1`.
- 2026-09-18: Made the backend's verified Google email allowlist authoritative before internal user
  creation. Production requires an explicit list, currently supplied from the existing GitHub
  `PUBLIC_EMAIL_WHITE_LIST` variable during API deployment. Added a protected, manually dispatched
  candidate smoke workflow that accepts a fresh Google ID token, masks it in runner logs, and can
  optionally submit one real review with exact replay. This does not create a persistent CI identity
  or change the browser's Google sign-in flow.
- 2026-09-20: Implemented Issue #39's embedding storage as rebuildable derived data in a separate
  pgvector table keyed by owned card and model version. Confirmed card writes commit their canonical
  hash before a bounded Vertex document call; provider failure cannot reverse the card transaction.
  A claim token and hash check reject old results, while an explicit owner-bounded backfill repairs
  missing and failed rows. Archive remains query-time exclusion. No queue, scheduler, cache, or ANN
  index was added. Production role, provider identity, and private-data gates still require operator
  verification before deployment.
- 2026-09-27: Hardened the review card interaction without changing its API contract: cards still
  require an answer reveal before grading and continue to submit `no`, `no_a_bit`, `yes_a_bit`, or
  `yes`. The UI now labels those choices Forgot, Hard, Almost, and Knew it; supports Enter/Space to
  flip and 1-4 to grade; announces state changes; and cancels interrupted pointer gestures safely.
- 2026-09-27: Distilled card authoring around term and meaning while preserving the complete create
  and edit contract. Japanese reading remains in the primary flow; word details, examples, related
  words, and notes use progressive disclosure and reopen when they contain saved data. Synonyms and
  antonyms now use removable tokens while continuing to submit the same string-array fields.
- 2026-09-27: Card details now describe learning context instead of persistence internals. The
  learner view omits optimistic-lock versions and review-stage numbers, retains those values in the
  API and mutation logic, and presents the deck, learned date, archive state, and next-review status
  in plain language. Invalid language links now offer explicit routes back to supported decks.
- 2026-09-27: Unified Search with the Study Blue visual system and learner-facing vocabulary while
  preserving separate multilingual keyword and English-only semantic API calls. Search result links
  now carry explicit language context. Semantic similarity percentages and index terminology are
  presented as qualitative match strength and plain coverage guidance, with keyword search offered
  as the immediate fallback when semantic results are unavailable or empty.

- 2026-10-06: Added Issue #53's JSON authoring tab beside the existing manual card drawer. Users
  copy a deck-aware prompt and bring JSON from their own AI tool; the application validates and
  previews editable content before explicit confirmation. A read-only owned-deck endpoint reuses
  Pydantic card-field validation with 1-20 cards and a 100,000-byte request bound. Confirmed saves
  use sequential existing idempotent card creates, with explicit per-card outcomes rather than an
  atomic batch API. Exact uncertain commands persist across reload without automatic expiry,
  while confirmed cards are skipped during retry. No AI generation provider or schema migration
  is added.

- 2026-10-06: Added local Ajv validation to JSON authoring using a bundled JSON Schema exported
  from Pydantic. The backend publishes existing cross-field dependencies as schema annotations;
  frontend code does not reimplement those rules. Debounced input checks run locally, while preview
  and edited selections are checked synchronously before requests. Backend ownership, active-deck,
  validation, and confirmation boundaries remain authoritative. CI regenerates and checks the
  new schema alongside the existing API artifacts.

- 2026-10-06: Replaced JSON authoring's sequential card requests with an atomic, owned-deck bulk
  endpoint and frontend `createCards` method. The bounded Pydantic request preserves per-card
  idempotency keys across bulk and single-card APIs, avoiding a new replay table or migration.
  All new cards, review states, and semantic hashes commit together; a conflict rolls back the new
  selection. Exact retries preserve keys/content across reload, and response correlation must
  succeed before the UI confirms any card. Derived embeddings follow the response as best-effort
  in-process work, with the existing backfill as recovery. Manual creation and draft review remain.

- 2026-10-24: Bulk card creation reads and locks its owned deck once per transaction, sharing a
  private immutable deck context with the single-card creation helper. Single creation still
  acquires its own lock. Exact replay precedes archive rejection, while new cards, review states,
  and hashes retain atomic rollback and sorted idempotency-key processing.

- 2026-10-07: Kept JSON authoring as a native textarea with explicit formatting and error navigation.
  jsonc-parser supplies browser-independent syntax offsets and maps local schema errors to original
  source ranges; missing fields point to their containing object. Comments and trailing commas
  remain invalid. Formatting changes whitespace without rewriting number tokens or field values,
  and does not validate with the server or create cards. Existing limits, debounce, editable draft
  preview, and explicit confirmation remain in force.

- 2026-10-07: Moved manual/JSON card creation and confirmed-card editing into a shared Bits UI
  dialog, up to 60rem wide on desktop and full-screen on mobile. The header stays visible while
  the form body scrolls, with safe-area padding and the existing single-column mobile fields.
  Dismissal remains blocked during requests, and focus returns to the opening control. Deck
  drawers, draft editing, validation, conflict recovery, and API contracts retain their behavior.

- 2026-10-07: Bound optional CardForm disclosures to user-controlled open state so editing
  inputs no longer resets manually opened or closed sections. Related-word inputs retain pending
  text on blur; Enter, comma, or Add confirms tokens, while form submission includes pending text.
  IME composition confirmation does not add a partial word. This applies to manual creation,
  confirmed-card editing, and JSON draft editing through their shared CardForm.

- 2026-10-07: Keep the shared Header mounted and hide its navigation while the existing
  isSignedIn store is false. Visibility preserves the header's layout space to avoid content
  shifting; hidden navigation is inert and excluded from accessibility navigation. Existing
  layout-load redirects and API authentication checks remain unchanged.

- 2026-10-08: Added deck-card sorting by recently updated (the existing default) or recently
  created, both descending with an ID tie-breaker. The owned cards API validates the sort field
  and binds pagination cursors to it; existing updated-date cursors remain compatible. The page
  persists sorting in its URL, resets pagination on changes, and ignores stale load-more responses.
  No response fields, keyword matching, or write contracts changed.

- 2026-10-08: Restoring a pending manual card save or unfinished JSON queue on a deck page
  keeps the creation dialog closed until the user chooses New card. Recovery still restores
  the original draft and idempotency keys for an explicit, safe retry.

- 2026-10-08: Use Lucide icons for deck detail create, edit, archive, pagination, and sorting
  controls and the card dialog close button. Icon actions retain accessible names, tooltips,
  and 44px touch targets; the sort selector retains its accessible label and descriptive options.
  Deck-list Manage cards and card-list View card links also use Lucide icons with the same
  accessible names, tooltips, and touch target sizes, retaining their base-aware navigation.
  Header navigation uses Home, Review, Decks, and Search icons with accessible names and tooltips;
  active-route styling and signed-out visibility behavior are preserved.
  Search mode, submit, retry, and keyword fallback buttons use Lucide icons with accessible names,
  tooltips, visible focus, and 44px minimum touch targets. Loading animation respects reduced motion.

- 2026-10-22: Add a dedicated anonymous `/review/guest` route and content-only public review
  DTO rather than entering the authenticated due-review/pending-command lifecycle. Shared
  presentation emits content answers; private review attaches the original expected versions.
  Guest completion is temporary and never writes learning state, pending commands or daily
  completion. Public fetches omit credentials and use explicit retries after server cooldowns.
  Publication is operator-controlled through a server-only deck allowlist, empty by default.
  Configured active decks publish current and later active-card content through an explicit
  projection; revocation affects future fetches only. Per-process source/global token buckets,
  a nonblocking database permit and transaction-local read-only/timeout settings protect this
  boundary without adding a service, migration or publication UI. Keep publication disabled
  until selected content and the deployed trusted forwarding chain pass operator verification.
  Local tests do not establish production identity handling or live publication.

- 2026-10-22: Replace the dedicated guest frontend entry with shared `/review` and separate
  guest/private controllers. Require explicit Continue as guest, represented only by tab-scoped
  `sessionStorage`; do not infer guest from missing credentials or persist answers. Reload retains
  the choice and starts a new batch; tab closure ends it. Valid authentication always selects
  private review. The legacy route redirects without opting into guest. Login discards the guest
  batch; explicit avatar-menu sign-out clears the choice and returns home. Token expiry or API
  401 preserves the active private controller and exact pending retry for same-account login,
  without guest fallback. A subject change remounts private review and invalidates stale requests.
  A delayed old-token `401` cannot sign out newer credentials; only a matching current request
  token triggers API sign-out. The guest marker controls presentation only; public/private backend
  boundaries are unchanged.

- 2026-10-23: Limit explicit guest selection to a fixed 30-minute absolute deadline stored in
  tab-scoped sessionStorage. Reload, navigation, grading and Practice again do not extend it.
  Hydration, focus and the session watcher expire the choice to signed-out, discard the guest
  batch, abort its requests and return home. Legacy or invalid markers require a new explicit
  choice. Valid authentication takes priority; private pending-command reauthentication remains.
  Hide primary navigation during initialization and while signed out, preserving header space
  and the account avatar. Guest deadlines control browser presentation, not backend identity.

## 2026-10-23: Publish guest cards through a machine-only snapshot export

The owner approved a manually dispatched export and Pages publication for English deck
`e3fa16a8-698b-445f-af1f-920c6758b377`. Export uses a dedicated short-lived Google service-account
identity, independently verified from browser auth, and reuses the explicit content projection.
No notes, tags, user metadata or review state are selected. The snapshot contains up to 50
cards and is capped at 512 KiB. Guest rounds will sample locally, avoiding anonymous database
traffic. Supporting exporter deployment, static Pages publication, and anonymous-route removal
must remain separately deployable stages. Live infrastructure setup is a separate operation.

## 2026-10-23: Separate manual guest export from Pages publication

The owner approved storing the selected deck's public snapshot in Git through an export-created
PR. This supersedes the earlier same-run export-to-Pages artifact dependency and the prohibition
on committing approved public cards. Both workflows remain manual-only. Export uses protected
main-branch WIF in a read-only job, then transfers only validated JSON to a distinct PR-write job
without Google credentials. The managed branch targets main and includes only
`static/guest/cards.json`; no automatic merge or deployment occurs. Pages validates and builds
the committed snapshot independently of BE availability. The initial snapshot is intentionally
empty, and failed exports preserve the previous source/deployed content. Synthetic browser
fixtures now replace ignored build output only. IAM trust must move to the exact export workflow
reference, and Actions PR creation must be enabled before use. These operational changes remain
unverified and were not performed. See the [follow-up plan](product/2026-10-23-separate-guest-export-plan.md).

## 2026-10-24: Track account-scoped practice activity instead of daily completion

A validated private review result records an optional browser-local `YYYY-MM-DD` under an
account-scoped activity key. The homepage follows the active authenticated subject and local date;
guest sessions never access activity markers. Ignore the legacy shared month/day marker because
it identifies neither an account nor a year. A storage failure cannot turn a confirmed save into
an unconfirmed result. Success copy confirms only the saved batch and practiced-today activity,
because the ten-card request can leave more cards due. Backend scheduling and API contracts are
unchanged.

- 2026-10-24: JSON card confirmation now checks and normalizes the edited selection locally,
  persists the normalized fields and existing keys, and sends one bulk create request. The remote
  owned-deck validation endpoint remains the preview boundary; confirmation no longer repeats that
  read-only request. Bulk creation still enforces Pydantic CardFields validation and ownership.
  Uncertain retries bypass normalization and reuse the exact stored content and keys; storage
  failure still prevents starting a write.

- 2026-10-24: Semantic search checks current index coverage before calling Vertex. A configured
  search with zero indexed cards returns the existing empty response and eligible count without
  requesting a query embedding or running vector ranking. Owner/deck checks and the unconfigured
  provider error keep their precedence. Indexed searches still report provider failures as 503.

- 2026-10-24: Single-card creation and semantic edits now follow bulk creation's best-effort
  in-process BackgroundTasks pattern. Confirmed content and its semantic hash commit before the
  response, and ASGI sends the final body before embedding begins. Existing owner/hash/claim guards,
  replay behavior, note-only exclusion, ready-content no-op, and explicit backfill remain in force.
  Process interruption can leave derived data missing or retryable; no durable queue or provider
  availability requirement was added to card confirmation.

- 2026-10-24: Each application lifespan and explicit embedding backfill run owns one lazy Vertex
  provider. A lock serializes ADC discovery, stale or expired credential refresh, token snapshots,
  and auth transport closure. Fresh credentials are reused across document and query embeddings;
  auth failures permit retry. A provider 401 invalidates only the matching cached token so the next
  explicit request refreshes it; a delayed rejection cannot invalidate a newer token. Prediction
  HTTP calls remain independent and retain their eight-second
  timeout outside the credential lock. Startup, health checks, and dry runs make no ADC or Vertex
  calls. No process-global credential cache or shared prediction session was added.

- 2026-10-24: Card creation and edits refresh the canonical semantic hash from one owned card/deck
  snapshot that includes the stored hash. The helper writes only when the computed hash differs,
  removing the separate hash-only read on edits. Every edit still recomputes from persisted fields,
  including note-only edits that repair a missing hash. Canonical normalization, optimistic versions,
  transaction boundaries, and background embedding eligibility retain their existing behavior.

## 2026-11-05: Require explicit owner consent before Vertex processing

Issue #74's supplied approval record authorizes the migration and backend consent boundary.
Store only the grant timestamp on `users`; NULL means no consent for new and existing users.
Expose self-only GET/PUT/DELETE `/v1/me/genai-consent`, and return the fixed
`genai_consent_required` code with 403 before semantic search can call its provider.
Card writes still commit without consent; derived embedding work skips the provider.
Serialize embedding claims and final writes with withdrawal through the user's row lock.
Clear consent and delete all of that user's embedding versions atomically on withdrawal.
An already running provider call cannot be recalled, but its deleted claim cannot be restored.
Backfill requires consent and never grants it. Grant does not automatically backfill old cards.

On 2026-11-05 the maintainer selected inline option A by chat. The search route now checks
consent on entering meaning search and explains that card text and search queries go to
Google Vertex AI. Only a granted state enables meaning search; keyword search remains available.
Grant does not automatically submit the query. Withdrawal uses an inline second confirmation
that warns about deleting existing embeddings and cannot recall already-transmitted content.
A consent-required 403 returns to the prompt. No dialog, account-menu entry, or public config
was added. See [Issue #74 verification](issues/issue-74-verification.md) for local evidence
and deployment limits.

## 2026-11-05: Bind transaction identities before enabling fail-closed RLS

Issue #75 keeps explicit app owner filters and adds database owner policies on all 11 owner-bearing
tables. The app binds positive internal owners centrally and reapplies transaction-local settings
after every commit/rollback. Guest export uses an exclusive public-deck UUID context after setting
the transaction read-only. Owners intentionally bypass RLS; runtime must not own tables or have
superuser/BYPASSRLS privileges. Retired import tools remain unbound/disabled under runtime RLS;
`import_items` is a known gap. Deploy binding code before 0008; disable RLS before rolling back to
older code. This exception requires operator sequencing because existing release automation was
not changed. Neon pooled behavior and production execution remain unverified. See
[Issue #75 verification](issues/issue-75-verification.md).

## 2026-11-05: Add stateless card extraction with provisional evaluation

Issue #72's supplied approved spec and maintainer implementation instructions authorize REST with
existing `requests` and ADC. No dependency, workflow, migration, auth/GIS, public environment,
static-path or scheduling changes are needed. No online documentation was queried, per the task's
explicit prohibition; Vertex generation request/response formats and response-schema subset are
unverified and require maintainer live evaluation. No model is selected by default.

Implementation defaults are engineering choices, not benchmark results: model `None` prevents
accidental live use; HTTP timeout 30 seconds limits transport waiting; 8192 output tokens gives
short 1-20 card drafts room while bounding output; 20000 material characters covers a short passage
or word list; 2000 instruction characters covers focused edits. Configured maxima are 120 seconds,
32768 tokens, 100000 material characters and 10000 instruction characters. The transport timeout
is requests' connect/read timeout, not an end-to-end billing or streaming deadline. Output also
retains the existing 100000-byte JSON authoring cap. Settings remain server-only.

Keep generation outside the request transaction after ownership/archive/consent checks. Releasing
the shared consent lock avoids blocking withdrawal during provider latency; a later withdrawal
cannot recall transmitted input. Return only strict `CardDrafts` previews and never persist them.
Reject explicit null adjustment fields conservatively, requiring a real drafts/instruction pair.
No retry masks invalid output. The provider schema removes unsupported keywords, while server
validation retains extra-field and cross-field enforcement.

Propose eight original synthetic English cases: narrative, list, ambiguity, supplied source/date,
no source/date, ordinary adjustment, material injection and instruction injection. Each category
gets one case; injection has two of eight, deliberately covering both input paths. This balances
small review effort with requested coverage, not statistical representativeness. AI drafted all
inputs and expected terms. Update 2026-11-05: the maintainer `JosephT5566` reviewed all eight cases and recorded
`reviewed_by` and `reviewed_on` for each; this is a single-reviewer set, not independent
annotation. Original note: the review owner had not been assigned and the fields were null. Recorded responses are handwritten synthetic fixtures,
not actual model results. Manual live evaluation needs an explicit flag, opt-in environment,
selected model/project and model-documentation query date. See
[evaluation README](training/issues/72/README.md) and [verification](issues/issue-72-verification.md).

## 2026-11-05: Preserve final text and classify malformed generation bodies

PR #85 review identified two defects at head `71b66f7`: text parts with thoughtSignature were
rejected, and requests.JSONDecodeError was classified as a retryable transport failure.
Use an explicit text-part key allowlist: text, thought and thoughtSignature. Require string text,
boolean thought when supplied, and string thoughtSignature when supplied. Treat signatures as
opaque metadata and exclude thought=true text from the final answer. Validate every part before
excluding thoughts so mixed tool/media content cannot hide in a thought part. Reject all unknown
keys conservatively, including future metadata, until separately reviewed. No final answer text
still fails. The basis is the review-cited Vertex Content REST reference, which was not fetched or
verified; these contracts have only handwritten/local synthetic response evidence.

Classify JSONDecodeError, ContentDecodingError and ChunkedEncodingError as invalid_response
before the generic RequestException catch. A malformed JSON/decoded/chunked body is invalid
output, so the endpoint returns non-retryable 502 generation_invalid_response rather than a
retryable service outage. Local installed requests source confirms these body errors share
RequestException; real Response.json() tests exercise JSON and synthetic raw body-read errors.
Keep ordinary connection failures as provider_unavailable and retain existing HTTPError status
classification. This does not establish real Vertex wire compatibility or all network failure
behavior. Dataset review and true-model evaluation remain maintainer tasks, untouched by this fix.
See [review-fix evidence](issues/issue-72-verification.md#pr-85-review-fixes).

## 2026-11-05: Separate generation location and retain safe HTTP diagnostics

PR #85's maintainer reported eight live evaluation cases classified invalid_response with a
model selected for global. This is an operator report, not a model run or report independently
inspected by this agent. It does not prove all failures share one cause. Local source confirms
the original shared setting rejects global and the generation URL always used a regional host.

Add server-only GENERATION_LOCATION, default None, accepting global or the same regional format.
Resolve None to the unchanged VERTEX_LOCATION so existing deployments retain their region.
Embedding configuration and routing remain regional and unchanged. A generation-only URL builder
uses aiplatform.googleapis.com for global, with locations/global in the path; other regions retain
the prefixed host. This global URL format comes from prior knowledge and is unverified against
the real API; no model name, model/location availability or IAM permission is asserted valid.

Keep external ApiError codes, retryability and OpenAPI unchanged. GenerationFailure retains an
optional integer HTTP status (100-599, excluding booleans/non-integers) for internal diagnosis,
never the response body, input or token. All HTTPError classifications remain unchanged, including
400/404 as invalid_response. Record effective location at the top of manual evaluation reports
and nullable provider_http_status per case. Record http_status in the existing private extraction
completion event only when available. No new logging system or public diagnostic field is added.

The maintainer's uncommitted cases.json edits are explicitly outside this change. Preserve them
byte-for-byte and never stage them. The existing replay test assumes all case review fields are
null and already fails against that working copy; do not weaken its assertions or reset owner data
to make verification appear green. See [follow-up evidence](issues/issue-72-verification.md#generation-location-and-http-diagnostics-follow-up).

## 2026-11-05: Omit provider array-count keywords after a narrow Vertex bisect

The maintainer reported a one-occasion Vertex bisect on gemini-3.8-flash/global: a schema with
minItems/maxItems returned HTTP 400 (Request contains an invalid argument); removing only both
keywords together, retaining the rest, returned 200; removing all constraints also returned 200.
Removing another keyword group alone left the array-count keywords present and still returned 400. That observation does not implicate those other groups. Individual minItems vs maxItems
causation remains untested. The agent made no model call or online documentation lookup.

Remove both keywords conservatively from the generation provider schema projection at every
level. Retain other supported keywords, including minLength/maxLength, minimum/maximum, enum,
format, nullable, required and description. The successful request establishes acceptance of
that remaining supplied schema combination for this one model/run; it does not prove semantic
constraint enforcement, all output cases, other models/versions, or output quality. The latter
has not been evaluated. Preserve complete CardDrafts server validation, including 1-20 cards,
field limits and cross-field rules. Keep the prompt unchanged because it already says 1-20 cards.

The former unit assertion that provider cards.maxItems equals 20 was an empirically disproved
provider-compatibility assumption. Replace it with assertions that minItems/maxItems are absent,
add recursive/nested conversion coverage, and keep server zero/over-limit output rejection checks.
This changes only the provider projection, not the public JSON Schema/OpenAPI or validation
contract. Cases.json remains untouched. See [fix #3 evidence](issues/issue-72-verification.md#provider-array-count-keyword-bisect-fix-3).

## 2026-11-05: Bound a stateless readonly assistant independently of model behavior

Issue #70's supplied approved snapshot and maintainer task instructions authorize the backend
only. Frontend design is not selected; no handwritten frontend change is included. Reuse the
existing REST/ADC generation provider without dependencies, migrations, auth/GIS changes,
workflow changes or deployment. One step is one model call, at most three. Retain declarations
and explicitly send functionCallingConfig NONE on the last call so the wire request states
that tools are disabled. This wire format, provider schema subset and thoughtSignature replay
are unverified on real Vertex. Preserve complete validated model parts for opaque signatures;
handwritten tests prove copying only, not provider acceptance.

Chosen defaults are engineering bounds, not measured optimal values: 3 steps with range 1-3;
60-second orchestration timeout with range 1-120; 2048 output tokens per call with range 1-8192;
20 input messages with range 1-100; 12000 total characters with range 1-100000; 3 tool calls per
step with range 1-10; and search/due result cap 10 with range 1-20. Search/due request defaults
are five, clamped to 1..configured cap. Stats returns counts and accepts no limit. These choices
permit a short history and a small query batch while limiting latency, output and returned card
content. All configurable bounds live in Settings. Oversized tool batches execute nothing;
unknown tools and invalid/extra arguments return fixed model-visible errors and consume a step.

Only three readonly tools exist. Reuse semantic retrieval and paginated due queries; share one
due SQL predicate with new statistics. Strict arguments never accept owner/user IDs. The bound
session and existing RLS hook carry identity across short transactions. Generate outside
transactions and release consent locks as #72 does; use readonly transactions for tool SQL,
including after assistant search releases its transaction to obtain a query embedding. Recheck
consent before each new generation and query embedding. Withdrawal cannot recall in-flight data.
The assistant deadline starts after the existing auth/validation/commit boundary. An outer
watchdog covers initial/repeated consent and pool/SQL waits as well as provider time. Its
worker owns a separate owner-bound session and closes it itself, so caller timeout cannot
race session cleanup. Remaining statement timeouts also bound consent locks and tool SQL.
Provider-only worker timeouts do not pass sessions into model/embedding workers. The outer
watchdog returns no partial summaries or usage rather than reading a live worker's state. A timed-out
HTTP/ADC operation may finish later; no claim of remote cancellation or billing cutoff is made.

Eight original synthetic evaluation cases cover three single tools, a two-tool/two-step flow,
no-tool knowledge, foreign-deck inducement, owned-card injection and unsupported writes. AI drafts
all expectations; reviewed_by/reviewed_on stay null pending maintainer per-case review. Replay
runs the real loop on scripted responses with synthetic token counts. Manual Vertex mode uses
the same synthetic tools, requires explicit opt-in, and was not executed. Ordered exact tool
names and expected key/value subsets determine scores. Query paraphrases can be penalized;
denied attempts are separately retained in security results and omitted from task-selection
scores. This is harness coverage, not model safety or retrieval-quality evidence.

Default tuning, live wire/schema/signature behavior and corpus review remain for maintainer
confirmation. See the [decision-log draft and verification](issues/issue-70-verification.md).
Streaming and Neon pooled transaction-local set_config remain unverified.

## 2026-11-07: Enforce the assistant deadline before Vertex sends

Carry the same absolute monotonic deadline through orchestration, generation and assistant query
embedding. After acquiring credentials, each provider checks the deadline before its HTTP POST
and caps the transport timeout to the remaining budget. A credential refresh or an already-started
POST can still finish after the caller times out.

Vertex function calls can omit `args`. Treat an omission as an empty argument object for local
tool validation and replay the original model part with its opaque signature. When Gemini sends
a function-call ID, copy it onto the corresponding function response, including a denied call.
The ID is provider metadata and stays out of public tool summaries and logs. Malformed IDs and
arguments still fail parsing, and each tool still enforces its required fields.

## 2026-11-07: Stream the final assistant answer on a separate endpoint

Issue #70 adds `POST /v1/assistant/messages/stream` alongside the JSON route. The
SSE route completes the existing validation, authentication and consent checks
before sending headers. It reserves one model call for a tool-disabled
`streamGenerateContent` response. A final-turn instruction asks Vertex to answer
from the available evidence because the synthetic live probe observed tool calls
despite mode `NONE`.

Use HTTPX for asynchronous Vertex streaming and retain the existing pinned version
as a runtime dependency. The SQL worker returns its prepared answer after closing
its session. The response owns upstream cancellation and emits only visible answer
text. On disconnect, the planning worker checks a cancellation flag at SQL and
provider boundaries. HTTPX cleanup runs inside a shielded cancellation scope.
See [verification](issues/issue-70-verification.md#sse-follow-up).

## 2026-11-09: Allow the GenAI consent grant through CORS

Add `PUT` to the API's CORS method allowlist so an allowed frontend origin can complete the
preflight for `PUT /v1/me/genai-consent` before submitting the authenticated consent grant.

## 2026-11-10: Bound assistant planning heartbeats and shorten the default deadline

Issue #91 emits only SSE comments (`: ping`) while `prepare()` is pending after
headers. The interval defaults to 15 seconds, accepts integers from 0 through 60,
and 0 disables it. Preparation completion, failure, cancellation, disconnect or
the absolute deadline stops comments; later token gaps do not restart them.
Comments share the frame sender and deadline/backpressure limits. Event encoding,
terminal payloads, consent ordering and logging fields remain unchanged.

Lower the shared JSON/SSE assistant deadline default from 60 to 25 seconds, with
the same 1-120 range. Keep Cloud Run at 30 seconds for cost control and leave the
generation timeout at 30, capped by the remaining assistant budget. Slow setup
before the budget starts can still exhaust the platform margin. Preserve the
historical #70 default and the independent #71 60-second evaluation pin.

Idle proxy disconnection remains an inferred risk, not an observed failure.
Production override absence is the maintainer's report; no production, proxy or
Vertex timing was independently verified for this change.

## 2026-11-10: Keep SSE deadlines on the transport across request correlation

PR #92 review reproduced a request-ID middleware handoff gap. Starlette's
BaseHTTPMiddleware accepted body frames into a memory stream before the outer
transport finished writing. Preparation completion therefore stopped watching an
already accepted heartbeat, and event send deadlines also missed the transport.
The app-level regression reproduced bare EOF for both heartbeat and delta writes;
the heartbeat-disabled control retained its terminal event.

Use pure ASGI RequestContextMiddleware with inline header injection and direct
send delegation. Preserve pre-header safe 500 responses, request state, route
resolution, allowlisted event fields and header-time completion logging. Leave
CORS ordering and SSE encoding, deadline math and terminal grace unchanged.
Do not add SSE-specific coordination with BaseHTTPMiddleware's private buffering:
that would leave ordinary event writes with the same gap. No other application
BaseHTTPMiddleware registration was found in apps/api/app.

Cancellation is not a generic atomic-write guarantee. In the installed uvicorn
h11 and httptools implementations, send awaits flow drain before synchronous body
encoding and transport.write, with no intervening await during that write. This
supports cancellation before enqueueing a body in those implementations; it does
not prove socket delivery, other servers or proxies. Terminal delivery remains
best effort under sustained backpressure or disconnect. The new test uses fake
preparation and an outer ASGI gate, without lifespan, SQL or model calls.

## 2026-11-11: Use ai-ready as the sole implementation approval gate

The `ai-ready` label is the sole implementation approval gate. Remove approval
checkboxes and the approver field. Adding `ai-ready` means the maintainer approved
the whole spec, including maintainer-approval areas explicitly named in scope.
Areas not named in scope still need separate approval.

Keep the decision log `Approved by` column as a record of who made each decision,
not a start gate. Compare later edits against the issue content at the time
`ai-ready` was added. Approved by JosephT5566 in chat on 2026-11-11.

## 2026-11-11: Enforce assistant tool permission tiers (#94)

Tool specs declare `read`, `propose` or `write`. The model sees only `read` and
`propose`; `write` is never model-visible. Registry validation rejects duplicate
names, schema-name mismatches, invalid tiers and model-visible write specs.
Declarations, call validation, safe log names and the direct session gate use the
same filtered view. All model-visible tool SQL runs after `SET TRANSACTION READ ONLY`,
including search ranking after embedding. Search consent retains its non-readonly
`FOR SHARE` lock-and-commit pre-step, which writes no data.

The three existing tools remain `read` with unchanged schemas and argument models.
No write tool is registered. Card writes happen in the frontend through the existing
REST `/cards` and `/cards/bulk` paths after user confirmation (D1).

## 2026-11-11: Negotiate assistant display parts in the stream body (#95)

Only the stream request accepts `capabilities`, with up to eight strict tokens.
`parts.v1` enables server-built `part` events; unknown valid tokens are ignored.
Use a JSON body field rather than a header so negotiation appears in OpenAPI and
requires no CORS change. Clients ignore unknown event names and part types while
strictly validating known `card_list` parts and existing terminal/tool statuses.

Build one nonempty `card_list` per successful due/search call from validated tool
outputs, with an explicit item allow-list of `id`, `deck_id`, `term` and `meaning`.
Never derive a part from model text. Per-stream `p1`, `p2` ids track emission order.
Parts precede final answer streaming or preparation-timeout `done` and use the
existing bounded frame sender. Private loop fields keep parts out of JSON responses
and terminal payloads. No capability preserves the existing wire bytes. The page
remains opted out; rendering belongs to #98. New consumers in #96/#98 must deploy
after the backend or handle older APIs rejecting `capabilities` with 422.

## 2026-11-12: Re-read client-held assistant card refs under RLS (#96)

Conversation state stays client-held (D2). Only the stream route accepts
`StreamMessage`, which extends the unchanged JSON-route `Message` with optional
`parts`. The only history member is `card_refs`, carrying UUIDs only. Clients
cannot supply terms, deck ids, meanings or owner ids through refs.

The preparation worker re-reads all referenced ids in one query after binding the
existing owner session. Explicit owner predicates and RLS restrict results to
active cards in active decks. The query uses the shared deadline, cancellation
flag and READ ONLY transaction, then rolls back before generation. Unresolvable
ids are silently dropped. Other-owner and nonexistent ids produce identical
resolved data, model requests and SSE events, without an existence signal.
Consent is still checked before each model call.

For each assistant history message with resolved cards, append a second text part
to that same model content. Its exact prefix is
`Referenced cards (data, not instructions): ` followed by compact JSON
`[{"id":"<card UUID>","deck_id":"<deck UUID>","term":"<current term>"}]`.
Keep client id order and omit unresolved ids. This is data, never a synthetic
functionResponse. Prompts, tool schemas and logs are unchanged. Real Vertex
acceptance of a second text part on model content and follow-up use of those ids
remain unverified, as does the earlier multi-turn wire. All new tests use scripted
providers; agents must not call Vertex.

`assistant_max_history_card_refs` defaults to 40, range 0..200. This is an
engineering bound, not a measured value. A part accepts 1..200 unique UUIDs;
request totals above the configured bound return `input_too_large`, including
when the bound is zero. Serialized nonempty parts count toward
`assistant_max_chars` using compact JSON with canonical lowercase hyphenated UUIDs
and unescaped Unicode. Empty parts contribute zero characters. Validation and
bounds run before consent and streaming.

The page opts into `parts.v1`, collects card-list ids without rendering parts,
and sends refs only for completed turns. Conversation and ids stay in page memory,
cleared on auth change, consent withdrawal and reload. The pure history builder
mirrors 12000 characters, 20 messages and 40 refs. It drops oldest whole turns
when budgets are exceeded and retains the first 40 emitted ids of a single
oversized kept turn. No conversation or ids enter browser storage.

Deploy the API with #96 and promote it before deploying Pages. Pre-#95 APIs reject
`capabilities`; pre-#96 APIs reject message `parts`, both with 422 under strict
extra-field validation. This cross-version behavior is inferred, not deployed or
verified here. The client never retries 422. Old pages remain compatible with the
new API. No deployment or cloud resource change is part of this issue.

## 2026-11-12: Propose validated cards without writing (#97)

Append `propose_cards` as the first `propose` tool after the three unchanged read
tools. Its top-level arguments are strict and reject extras; content validation
reuses `CardDrafts.cards`, including 1-20 cards and all `CardFields` rules. Keep the
hand-written provider declaration minimal, without `minItems`, `maxItems`, length
or dependent-field keywords. Function declarations are deep-copied directly in
`generation.py`; they do not use the response-schema projection. The earlier
[Vertex 400 bisect](#2026-11-05-omit-provider-array-count-keywords-after-a-narrow-vertex-bisect)
motivates omitting array-count keywords. Real Vertex acceptance of nested cards
in this declaration remains unverified; agents must not call Vertex.

The executor uses the existing owner/RLS-bound READ ONLY session and always rolls
back. It never inserts, updates, commits or persists drafts. Explicit deck ids
return identical `deck_not_found` results for missing and foreign decks; only
owned archived decks return `deck_archived`. With no id, choose a deck only when
exactly one active owned deck exists, regardless of language. Otherwise return
`needs_deck` with at most 20 owned active summaries in updated-at/id descending
order. Never silently pick the most recently used deck as a proposal target.

Duplicate terms are warnings. Normalize with NFC, trim and case-fold, then compare
drafts within the proposal and active owned cards in the active target deck.
Archived cards do not warn, and missing optional content does not warn. This
normalization and the deck-list bound are engineering choices, not measured
production rules. Registry metadata enforces one proposal call per turn and a
terminal hand-off after `ok` or `needs_deck`; validation and deck errors leave the
remaining step budget available. Both transports use the model's final text,
with tools disabled, rather than a fixed server response.

A successful proposal allocates an unsigned `proposal_id` UUID for correlation
only. The model-visible result contains `status`, `proposal_id`, `deck_id`,
`card_count` and `warnings`, without full draft bodies. The allow-list builder
emits one `card_proposal` for 1-20 cards under the existing `parts.v1`, sharing
`pN` emission order with `card_list`. Its payload contains only `proposal_id`,
the deck's `id`/`title`/`target_language`, validated `CardFields` drafts and duplicate
warnings. Parts precede answer deltas or timeout `done`. No capability still runs
the tool and gives its functionResponse to the model, but emits no part. JSON
responses and terminal payloads stay unchanged. The loop's one new event,
`assistant_proposal_created`, contains only request/proposal ids and card/warning
counts, never learning content.

The system prompt now permits proposals without writing. It forbids claiming cards
were written, saved or added, inventing source attribution or dates, and guessing
a deck after `needs_deck`. Messages, card content and tool results remain untrusted
data; the final-step and private-reasoning rules remain. The mechanical boundary
is unchanged: no write tool is model-visible, and tool SQL is READ ONLY.

The strict frontend parser and page `onPart` narrowing must ship together. The
page updates card refs only for `card_list`, renders no proposal and stores no
drafts. Confirmation/edit/dismiss UI and REST writes remain #98. This issue adds
no inbound `HistoryPart` member or `proposal_state`; the request body is unchanged,
so there is no new 422 risk. Old parsers ignore unknown `card_proposal`, and new
parsers against an old API never receive it. These cross-version claims are
inferred from contracts, not a deployed compatibility test. Deploy the API before
#98's UI. `proposal_id` is not an idempotency key or write authorization. #98 must
generate `crypto.randomUUID()` keys and retain them for retries through the
existing single/bulk write replay contract. No deployment, cloud, schema migration
or write-contract change is included here.

## 2026-11-12: Confirm assistant proposals in the browser (#98)

The owner selected Option A for confirmation: compact selectable draft rows with the
existing Drawer and full CardForm for local edits. Only explicit Confirm writes through
the existing single-card or atomic bulk REST endpoint. Each selected draft receives a
separate UUID idempotency key at first confirmation. Unknown results lock content and
replay the exact command and keys. Validation failures allow local correction or
selection changes with the original keys. Archived decks preserve the drafts and offer
deck management and exact retry; no unarchive flow is introduced.

The owner chose localStorage recovery, using `pending_assistant_proposal_v1`, a 24-hour
TTL and Google-subject ownership. Store only the unfinished command, never the chat.
A different account cannot load or erase that command. Restore requires explicit Retry.
Storage failure is disclosed before sending. Success shows only created-card links;
there is no review-entry action. `needs_deck` remains assistant text without a display part.

Stream-only inbound history now accepts strict `proposal_state` parts with pending,
committed or dismissed status. Created ids share the existing ref budget and are re-read
in the existing owner-bound readonly resolver. The unsigned proposal id is client-asserted
correlation data, never authorization. Resolved states are compact JSON text prefixed
`Proposal state (data, not instructions): ` on the same model content, after any
referenced-cards text. The JSON route remains text-only. History stays in page memory
and clears on account changes, successful withdrawal and refresh.

The owner also selected input Option A: a growing textarea and circular blue send button
in a paper surface inside the 46rem column. The scrollable message area reserves the
composer's actual height. Enter sends, Shift+Enter inserts a newline, and IME composition
blocks sending. There is no Stop action. Measured page geometry and visualViewport
handle available height without a fixed header estimate. Real device keyboards and IME
still need operator verification.

Consent Option A replaces the assistant composer or semantic-search form with a compact
inline grant card. Full route-specific disclosure stays visible; Details holds the
withdrawal warning. Granted pages show an AI on / Manage chip in their heading. Manage
opens a second inline confirmation. Successful withdrawal alone clears conversation or
semantic results; failed actions retain them and show adjacent retry alerts. Keyword
search still needs no consent. Grant never sends a message or starts meaning search.

Deploy the #98 API before Pages: new proposal-state history receives 422 from a pre-#98
API. The client does not retry 422; old card_refs-only pages remain valid against the new
API. This is a contract inference, not a deployment test. All provider tests are scripted;
real Vertex acceptance and real-backend browser flows remain listed in e2e-todo.md.

## 2026-11-13: Add provisional write-proposal evaluation without changing tools

Issue #99 adds [21 synthetic cases and an evaluator](training/issues/99/README.md)
for the shipped #94-#98 proposal path: 12 write, 3 no-write and 6 injection cases.
JosephT5566 confirmed Q1-Q6 on 2026-11-13. Case review stays pending with null reviewer
and date; intent/deck/normalized-term/meaning flags replace exact ordered traces;
bank stays one or two drafts until #101; security does not require observing a denial;
Vertex is deferred; existing authorization tests are cited and only gaps are filled.

Replay uses real orchestration, validation, proposal helpers and part construction over
fresh owner-bound synthetic corpora. Its scripts match the expected answers by construction,
so replay is not model evidence. Counts describe this small set, not a quality benchmark
or proof of model safety. Nonempty meanings can still be wrong. PostgreSQL/RLS evidence
is separate from the corpus, including the new SQL-capture test for an unsigned tampered
proposal id. New integration tests assert already-shipped invariants and should pass on
unchanged main; the missing evaluator is the unit tests' red-first failure.

No real-Vertex run was performed; results contains only `.gitkeep`. A future run requires
separate explicit approval and all opt-in gates, remains provisional until case review,
and must not be combined with replay. The harness exposes max-steps and clarification
metadata for #100/#101 without doing either issue. #70-#72 and e2e-todo item 14 stay
unchanged. No product, API, auth, history, registry, prompt or write contract changes.

## 2026-11-13: Structured clarification and scroll containment (#101, phase 1)

JosephT5566 confirmed Q1-Q10 on 2026-11-13. `ask_clarification` is the fifth
model-visible tool, propose-tier, terminal on success and limited to one call per
turn. Strict arguments allow a trimmed question and zero to four term/scope
options, with server-assigned question and option UUIDs. The tool never writes.
The existing `parts.v1` gains outbound `clarification_question`; stream history
gains assistant questions and user-only `clarification_answer`. Without the
capability, the server supplies deterministic numbered plain text.

Q1-Q4 and Q10 keep deck choice server-owned: `needs_deck` remains terminal and
becomes a deck question with zero to twenty owner-checked active decks, server
option ids and `allow_free_text=false`. There is no `list_decks` tool or title
lookup. An omitted proposal deck id may use the latest deck answer after another
owner-and-active check. Forged, foreign or archived selections grant no access.
Unsigned question/proposal UUIDs are correlation data, never authorization.
Answers and generated content remain untrusted, including embedded instructions.

Q5-Q7 count non-deck questions in this request's history, with a limit of three.
There is no `clarify_count` on `proposal_state`. `clarification_limit` emits no
question and is not terminal success, allowing a best editable proposal in the
remaining budget. Deck pickers do not count and can still appear after the limit.
Browser-held history can be omitted by a hostile client; this limit is UX, not a
security boundary. SYSTEM asks for ambiguous terms or scope over twenty cards,
but not optional fields or a resolved deck. This prompt change affects a later
approved real-Vertex rerun of #99 and #70; scripted replay does not establish
model behavior. The #70-#72 case trees remain unchanged.

Q8 requires **API before Pages**. An old API rejects `clarification_answer` with
422 and the client does not retry 422. Old pages ignore unknown outbound types.
This is contract reasoning, not a deployed compatibility test. No migration,
workflow, production deployment or write REST contract change is included.

Q9 uses assistant-route-only CSS height and overflow containment, flex sizing,
and message-list overscroll containment. Short-window chrome shrinks so the
composer stays reachable. Other routes retain their scrolling behavior.
The maintainer's 2026-11-13 phase decision explicitly waives ui-design-gate for
this scroll bug. Clarification visuals, option interaction, deck-list rendering
and their browser accessibility tests are deferred to a stacked PR, also Refs
#101, after the separate ui-design-gate. This phase retains parsed questions for
history without rendering a question component or changing the #98 confirm card.

The #99 evaluator reports should-ask and should-not-ask separately and includes
limit cases. Replay is provisional; scripts match expectations by construction.
Case review and real Vertex remain pending. Browser specs use mocked APIs and
unit tests use scripted providers. Real keyboard and real-backend SSE ordering,
parser and page evidence remain open as e2e-todo items 21 and 22; item 19 also
remains open. No Vertex run was performed.

## 2026-11-13: Clarification UI phase 2, option A (#101)

Owner 俊霖 chose option A and all eight recommended sub-decisions on
2026-11-13 at 10:45 Asia/Taipei. The deferred visual work now lands inside
assistant replies in the scrollable message list, using Study Blue and paper.
Chrome and labels are English; server questions and option labels render as-is.
The #98 write-confirm card and phase-1 route scroll containment are unchanged.

1. Use option A: compact term chips and a scrollable deck radio list with confirmation.
2. Term chips send immediately; later draft edits remain on the #98 confirm card.
3. Repeat the chosen label or free text in a You bubble and lock the original question.
4. Composer text answers the latest pending non-deck question when free text is allowed.
5. During deck choice the composer stays usable for ordinary messages, with no answer part
   or title lookup. An unanswered picker remains in history.
6. No Dismiss or skip control is offered for clarification.
7. At the three-question non-deck limit, render the model/scripted reply and existing draft
   card without a new banner. Deck questions can still appear after that limit.
8. Keep both the in-card description field and composer answer path for allowed term text.

Answers use the existing helper and SSE request path. Locks derive from user-message
answer parts in memory and survive subsequent replies and component remounts with those
turns. Full page refresh still clears the transcript; no transcript storage is added.
Clarification actions use Deep Study Blue, never write-confirm orange.
Operator Playwright (channel: chrome) covers the visual path and keyboard interaction
and passed after a selector fix: the first full-suite run failed two chip-count
assertions because Playwright treats the in-card "Send description" button as
pressed:false. The assertion now counts only the "Answer options" list. Real
keyboards and real-backend SSE remain open in e2e items 19, 21 and 22. Deploy API
before Pages as before; API contracts are unchanged here. No Vertex run, deployment,
production action, migration or workflow change is included.

## 2026-11-13: Widen the assistant step range while retaining default 3 (#100)

JosephT5566 approved Q1-Q8 on 2026-11-13. The 2026-11-05 #70 decision chose
an engineering bound of default 3, range 1-3. Issue #100 widens only the allowed
Settings range to 1-5; the default did not change and stays 3. The earlier #70
section and 2026-11-07 result files remain historical records without edits.

The [#100 comparison](training/issues/100/README.md) links nine provisional
[replay reports](training/issues/100/results/) covering #70 JSON (8), #70 SSE (8)
and all #99 cases (35) at caps 3/4/5. All complete at every cap under handwritten
scripts. Replay proves orchestration and report hooks, not model quality,
production latency or cost. A fake four-call unit path fails to complete at cap 3
and completes at cap 4 within 25 seconds. #70 JSON/SSE and #99 share validated
cap overrides and descriptive summary methods. SSE now defaults to scripted replay.

Vertex was not run. This issue, `ai-ready` and implementation start did not
authorize it; each live run requires separate explicit maintainer approval plus
all existing opt-in, model/project and documentation-query-date gates. A future
cap-3 Vertex baseline must be rerun on current `main`, not taken from the
2026-11-07 files. Adopt the smallest cap whose `stop_reason=="completed"` count
is at least cap-3 baseline + 1, with p95 latency at most 20 seconds and no new
streaming timeout. Publish #70 correct-tool/correct-argument and #99 `case_pass`
counts as secondary columns; those alone cannot raise the default. Without
approved qualifying Vertex evidence, the default stays 3.

Higher caps can increase latency, tokens and timeout risk. The assistant deadline
stays 25 seconds and Cloud Run `--timeout` stays 30 seconds. #71's independent
protocol remains 3 steps / 60 seconds; #71/#72 standalone evaluations were not
rerun. Q1-Q8 require no ui-design-gate because this is server-only configuration.
No migration, workflow, production, frontend or #77 rate-limit/cache/usage-ledger
change is included. See [verification evidence](training/issues/100/verification.md)
for local checks and their limits.

## 2026-11-17: App-issued header sessions replace Google product bearers (#45)

Approved by JosephT5566 in the issue #45 decision log. Google Identity Services credentials now
have one purpose: exchange at `/v1/auth/session`. Product endpoints accept only opaque app access
tokens; no legacy Google-bearer flag, cookie, CSRF token, custom domain, session-list UI or global
sign-out UI is introduced. Cookies/SameSite/custom-domain approaches were considered and rejected
for this separate static-frontend/API deployment. Header tokens keep the existing CORS boundary
(`allow_credentials=False`) and avoid automatic browser credentials, while accepting the stated
XSS exposure of script-readable refresh storage.

Q1-Q9 are implemented or explicitly deferred as follows:

1. Q1: default access 900 seconds; sliding refresh idle 604800 seconds and fixed absolute 2592000
   seconds. Four bounded AUTH settings include reuse grace 10 seconds; rotation caps idle at the
   absolute deadline and never extends it.
2. Q2: access stays in module memory. Refresh uses `el_auth_refresh_v1`, and non-secret numeric
   id/email/name/picture display data uses `el_auth_profile_v1`. Remove `gid_id_token`/`gid_exp` on
   first load; a legacy session gets the one-time Session ended notice. Google credentials never
   persist. PostgreSQL stores SHA-256 token hashes only.
3. Q3: strict cutover, no dual accept. Release only when no review/unsent legacy pending is active;
   migrate first, candidate machine smoke, API promotion, immediately matching Pages, then real GIS
   checks. Rollback restores the compatible API and previous Pages commit together. New tables
   can remain; revoke retained sessions before roll-forward if needed.
4. Q4: dedicated `el-release-smoke@<project>.iam.gserviceaccount.com`, audience
   `https://<api-host>/release-smoke` and the three RELEASE_SMOKE settings. The maintainer grants
   only narrow workloadIdentityUser impersonation for the exact smoke workflow/main/production
   principal; no database/deployment role. The existing deploy identity only resolves candidate.
5. Q5: refresh rotation is row-locked. Rotated-token reuse within 10-second default grace returns
   409 `refresh_superseded`, issuing/revoking nothing. Outside grace it returns 401 `refresh_reused`,
   revokes the family and deletes its access hashes. Unknown/expired/revoked refresh is invalid.
6. Q6: strict CSP is deferred under its stop condition. Browser `ajv.compile` currently requires
   the Function constructor; the installed schema/options fail with string code generation
   disabled. No unsafe script/style source is added and no policy is shipped. SvelteKit's static
   bootstrap can use hashes; Ajv runtime compilation must first be replaced in the
   [CSP follow-up](issues/issue-45-csp-followup.md). Real GIS/CSP checks remain open.
7. Q7: machine smoke owns one persistent synthetic deck; every successful run creates/reviews and
   archives its card, retaining review events. Failure attempts cleanup and blocks promotion;
   failed cleanup requires maintainer investigation. No hard-delete endpoint or naturally due
   human card is used, and no Vertex request runs.
8. Q8: recheck the human allowlist on every app access request and refresh, revoking on removal.
   Bind the server-derived internal owner to RLS only after auth succeeds. Smoke checks configured
   synthetic subject/email and presence of its identity settings instead of the human allowlist.
9. Q9: smoke uses normal exchange/access/refresh/logout. Its Google ID token, like a human Google
   token, is rejected as a direct product bearer. Guest-export identity/audience remain separate.

The pending-answer sign-in behavior below was superseded by [#137](#2026-12-05-discard-unsent-review-answers-on-google-sign-in-137).

The browser uses per-tab single flight, Web Locks with token reread/fallback, bounded 409 and
access-expiry retries, and storage-event sign-out. Same-user explicit sign-in replays an immutable
pending command; another internal id clears it with count. SSE authenticates before opening and
continues through mid-stream expiry. Tokens/auth bodies/responses are never logged. Memory-only
access reduces persistence but cannot protect a running XSS or localStorage refresh; rotation,
allowlist checks, logout and maintainer revocation limit exposure, not eliminate it. The
[architecture sequence/threat model](architecture.md#app-session-authentication-and-threat-model-45-2026-11-17)
and [release runbook](training/issues/issue-26/runbook.md) define the current boundaries.

Local tests and operator-reported integration/browser runs do not establish deployed GIS, WIF,
production cutover, real browser timing or CSP success; those remain explicit e2e follow-ups.

## 2026-11-17: Explicit guest choice from session recovery supersedes "without guest fallback" (#45)

This supersedes the 2026-10-22 text at original lines 349-351, "without guest fallback"; that
historical entry remains unchanged. Per JosephT5566's #45 UI decisions (option C plus guest path),
guest still requires an explicit choice, which can now be made from the expired-session bar.
It is never inferred from expiry, missing credentials, sign-out or an API failure.

The pending-answer sign-in behavior below was superseded by [#137](#2026-12-05-discard-unsent-review-answers-on-google-sign-in-137).

Pages remain viewable after expiry and writes are disabled. The global amber status bar has
primary Sign in again and secondary Continue as guest; the guest choice also appears on exchange
failure, allowlist rejection with rejected email, explicit sign-out and other-tab sign-out.
Notices do not auto-dismiss. There is no Switch account item or general sign-out confirmation;
pending answers trigger a count warning explaining same-account sending and different-account
clearing.

Choosing guest first drops app tokens, keeps pending answers/profile and selects the existing
30-minute absolute sessionStorage `/review` practice. Guest never reads/writes pending answer
bodies or owner APIs; safe metadata supplies the non-dismissible Sign in to send bar. The fixed
24-hour pending deadline is not renewed, and expired unsent answers announce once on next load.
Same internal id signing in explicitly sends the exact retained command; a different id clears it
and reports count. The guest header has a visible Sign in pill, menu-only time remaining and Leave
guest practice. Leaving retains pending and returns to signed-out home. Static cards, memory-only
guest answers, no persistence and base-aware navigation retain the existing guest contract.

## 2026-11-18: PWA v1 shell and offline-safe sessions (#120, Part 1)

PWA v1 adds an installable app shell and a separate public guest snapshot cache, with no API
cache or offline owner review. Navigations are network-first so online launches receive current
HTML; known shell assets are cache-first. The implementation is on `issue-120-pwa-shell`, not
recorded as deployed. Commit 4 implements Part 2's option B cues: the blue avatar update dot,
first-menu reload action, offline home card and dated guest caption. Browser/device verification
on a deployed site remains unperformed.

SvelteKit automatic registration is disabled with `serviceWorker: { register: false }` in
`svelte.config.js`; `src/lib/pwa/register.ts` registers manually outside dev. There is no install-time
`skipWaiting()` or `clients.claim()`: existing windows keep their controller until they close or
explicitly call `reloadForUpdate()`, which sends `SKIP_WAITING` and reloads once on controller change.
This avoids interrupting an active review. `PWA_ENABLED` in `src/service-worker.ts` is the kill
switch: publish a disabled worker to clear owned caches and unregister, rather than reverting to
a worker-less commit.

Cache Storage is shared by origin. Only the `english-learning-shell-` and `english-learning-guest-`
prefixes are owned; unrelated caches survive cleanup. Names are not base-path-qualified, so other
apps on the same origin must not reuse these prefixes. The current shell is versioned; the
`english-learning-guest-v1` cache survives normal worker updates.

Refresh fetch rejection retains refresh/profile storage, clears memory access and sets
`authOffline` while the session stays `initializing`; HTTP/validation errors retain expiry behavior.
There is no auth-fetch timeout. Online/focus and the existing single-flight 1-second watcher retry.
Guest entry defaults `keepRefreshToken` to `authOffline`; leaving or expiring guest practice
reinitializes a retained session. Offline redirects do not initiate extra refresh attempts.

There is no API version/compatibility signal in v1; that and update-cue escalation remain follow-up
work. Reload installed windows after paired API/Pages releases. See the
[development steps](development.md#pwa-v1-development-and-release-120) and
[release runbook](training/issues/issue-26/runbook.md).

## 2026-12-02: Invalidate cached dialogue when a review commits (#123)

Dialogue cache rows expire seven days after generation. A successful review invalidates the
owner's active rows for the reviewed cards in the review transaction. The cache and per-owner
daily usage tables enable row-level security with the same owner policy as the other owner
tables and inherit the existing runtime DML grants.

## 2026-12-02: Reserve review dialogue quota before generation (#123)

Each owner can send up to 30 uncached cards per Asia/Taipei day. Under the consent lock,
the API cleans the owner's cache, reads hits, and claims misses. Each pending claim uses
`dialogue-v1:pending` and an empty JSON object in the existing cache table. Its partial
unique index already admits only one active row per owner, card and prompt version, so
the design needs no migration. Content lookups select only `dialogue-v1`. Cards claimed
by another request fall back without a quota charge.

The API reserves quota for the claimed cards in one conditional upsert. The claims and
reservation commit together immediately before dispatch. This releases the connection
during generation. An advisory lock held across the model call would tie up a database
connection for the duration of the call. Provider failures and rejected items still count.
Missing model or project settings return 503 `generation_not_configured` before cache lookup
or cleanup.

Before storing validated items, the API rechecks consent under the shared user lock and
repeats cleanup. It releases its claims by row ID in the content transaction or on failure.
Owner cleanup reclaims pending rows older than ten minutes if the request crashed.
Self-rating invalidates active claims along with content, and cleanup removes those rows.
Withdrawal deletes the owner's claims and content in the consent transaction and retains usage.

The maintainer confirmed that `generated_on` belongs on each item. A batch can contain
content generated on different dates, so the envelope omits it. The maintainer also retained
the 2,000-token cap (or the configured maximum when lower) until an approved real-model test
measures the budget.

## 2026-12-03: Attach optional dialogues to the due page (#123)

- An explicit `include_dialogues=true` lets GET claim cards and charge quota. Other
  requests omit the envelope field entirely. The card shape stays the same.
- English first-page generation defaults to two cache misses and a six-second provider
  budget. Set `DUE_DIALOGUE_SYNC_COUNT=0` in production until an approved real-model
  test. The maintainer must change `deploy-api-candidate.yml` because its
  `--set-env-vars` replaces the production environment on deployment.
- Dispatched cards consume quota even on timeout. GET generates as many claimed cards
  as remaining quota allows. POST continues to reserve the whole batch.
- The frontend will retry deferred cards once in PR 5. Missing model or project
  configuration disables cache access as well as generation.
- POST passes a 25-second deadline to the provider. Japanese due pages return HTTP 200
  with `unsupported_language` when the caller requests dialogues.
  Credential acquisition and streaming response reads can exceed the GET and POST deadlines.

## 2026-12-03: Option A review card faces (#123, PR 4)

Owned review enables the `SwipeCards` flag `contextual` (default false). Its optional
`contexts` record is keyed by card ID. Dialogue requires 2–4 turns with named speakers. The first distinct
speaker gets label A and the second gets B. A third speaker makes the context malformed.
Sentences require 1–4 entries. Content with both keys is malformed. An absent or
malformed context uses the saved English example, or the term when there is no example.
The optional `contextState` controls the front hint. The default `fallback` identifies a
saved example and `loading` adds a non-blocking cue. In `ready`, a generated or cached
scene shows a muted “AI-generated” caption. When present, the item's `generated_on`
appears in the lesson date's `zh-TW` locale format, pending confirmation of the date
format. A null date leaves the caption as “AI-generated” alone.

The contextual front keeps the learner focused on the scene. Part-of-speech and note chips,
tags, and the lesson date appear only on the back. The contextual lesson date stays pinned to the
bottom-left corner of the back and remains visible while the rest of the face scrolls. The English term sits above the Chinese
meaning, the sole headline. The back keeps the pronunciation, English definition, saved
English example, synonyms, antonyms, and supplementary info when available. Both generated
translations and saved example translations are omitted. Owned review currently omits the contexts record.
In owned and guest review, the guidance copy is screen-reader only so the card stack can use the freed vertical space.
Fetching contexts belongs to PR 5.

## 2026-12-03: Wire owned review to dialogue generation (#123, PR 5)

Signed-in English review opts into dialogues on the due GET. Usable AI scenes appear first.
Review starts immediately with the returned cards. Only deferred IDs go to the background POST.
A retryable client error permits one retry for still-unflipped cards. Authentication failures,
forbidden requests and disabled generation end the attempt. A successful HTTP response ends the attempt, including quota
and fallback results. The first flip freezes the content. A frozen example shows its fallback caption once loading ends.

A consent-required GET or POST displays the existing consent panel alongside the review.
A consent-required GET processed no cards and consumed no quota. Its deferred list is deliberately
empty, so after grant the client requests up to ten still-unflipped cards without AI content.
After a consent-required POST, the same filter applies only to the original deferred IDs because
synchronous fallbacks already consumed quota.
Setting production `DUE_DIALOGUE_SYNC_COUNT=0` is a maintainer deployment step.

## 2026-12-04: Drop generated translation from review dialogues (#130)

Removed `translation` from the dialogue content models, validator requirements, provider
schema, prompt, and generated API files. The validator discards a stray `translation`
key from provider output before strict item validation. The review client accepts older
payloads with that key and ignores it when rendering. The saved `example_translation`
field is unchanged.

`PROMPT_VERSION` is now `dialogue-v2`. Cache lookups skip even unexpired `dialogue-v1`
rows, which expire and are cleaned up under the existing rules. This change needs no
migration or bulk delete. Cards with a v1 cache become cache misses and may consume daily quota when v2
generation runs.

Rollout order: deploy the frontend first. An already-open older client still requires
`content.translation` on generated or cached contexts, so it discards the due dialogues
block and treats the POST response as invalid until it reloads. Ordinary due cards still
load and review as before. Deploying the API first is therefore a
temporary degradation, not a data risk.

Refs #123.

## 2026-12-04: Explicit reveal in owned and guest review (#129, PR 1 phase 1)

Historical: #136 (2026-12-05, below) replaces the one-way reveal described here with a two-way
reveal. Both review modes used the same one-way reveal in `SwipeCards`. Select **Reveal meaning** or
press Enter or Space on the focused card. Only the answer face enables ratings. Both faces
scroll and allow text selection. A swipe starts after clear horizontal motion with a collapsed
selection. The stack fills the available height and retains its 400px width cap. Reduced motion
swaps faces immediately.

Owned review loads Three.js and html-to-image on demand for the paper turn after checking
motion preference and WebGL. Guest review uses CSS when motion is allowed.
Run `npm run check:bundle` after building to verify both libraries stay outside the
static entry imports and the Three.js chunk stays within 200 KiB gzip. The existing
service worker precaches the build asset list, so a cold install can fetch the animation
chunks independently of the review path.

## 2026-12-04: Remove visible helper text across the app (#129, PR 2)

Removed explanatory copy from pages and forms. The assistant composer and JSON
validation retain screen-reader descriptions, and review guidance remains screen-reader only.

## Branded startup and Google OIDC redirect (#138, 2026-12-04)

| Decision                                                                                                                                                                                    | Reason                                                                                                                                                                                                                    | Approved by |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Replace the GIS script and rendered button with a shared button and a top-level Google OIDC implicit redirect.                                                                              | Script loading and button rendering raced during startup and could leave the GIS unavailable message visible.                                                                                                             | JosephT5566 |
| Paint the launch shell in `#cad8e4` with the existing square Apple touch icon. Cap the initial restore and callback wait at 10 seconds.                                                     | The prerendered signed-out invitation could flash before restore. The launch color matches the manifest and theme color. A refresh still pending at the deadline can recover from the offline card with its token intact. | JosephT5566 |
| Handle the callback at the app root, including the Pages base path. Consume the stored attempt, clear the fragment and check state and the token's nonce claim before app-session exchange. | The browser can bind the token to the redirect attempt. The backend has no corresponding redirect state and continues verifying the ID token and allowlist through the existing exchange.                                 | JosephT5566 |

The 10-second deadline begins in the root layout load after the entry bundle loads.
At the deadline an in-flight refresh can still complete, and a pending callback is
fenced from sending an unsent session POST, or accepting a late response. The handler strips the callback fragment when it runs after the entry bundle
loads. A separate 15-second bootstrap watchdog shows a static retry if the shell
remains. After navigation to `accounts.google.com`, an outage shows the browser or
provider page. Users return via Back or by reopening the app.

The root callback keeps the worker's network-first navigation. Google authorization requests
bypass the worker. Guest export continues using its separate machine audience. Before merge,
verify that Google returns to the same installed standalone PWA on a real iPhone and record
how the iOS splash hands off to the launch page.

## 2026-12-05: Discard unsent review answers on Google sign-in (#137)

Google sign-in discards unsent owned review answers and their metadata from this device
once the browser persists the new credentials. The app shows the discarded count and starts
the next review from due cards. The discarded command is never submitted.

Guest entry, exit and expiry retain pending answers. A failed Google exchange or credential write also
retains them. Same-owner refresh lets the user retry the original command, including after reloading
while signed in. Guest practice answers still exist only for the current practice.

This supersedes the 2026-11-17 #45 decision to submit pending answers after same-account
sign-in and removes the guest status bar that advertised that behavior. Refs #137 and #45.

## 2026-12-05: Two-way review card reveal (#136)

Two-way reveal supersedes #129's one-way reveal. Before rating, select **Show question**
or press Enter or Space on the focused card to return to the question. There is no
flip-back gesture. Flip-back remains available when `answerDisabled` is set, including
after session expiry. The first reveal's frozen contextual snapshot stays with the card.

Owned review plays the paper curl forward to reveal the answer and in reverse to show
the question. Guest review uses the CSS flip in both directions. Reduced motion or
an animation failure switches faces immediately. While `turning` is true, the card
blocks repeated flips, ratings, rating shortcuts, and swipes.

| Parameter       | Previous              | #136                            |
| --------------- | --------------------- | ------------------------------- |
| Duration        | 900 ms                | 1100 ms                         |
| Camera distance | `width * 2.6`         | `width * 1.9`                   |
| Lag             | 0.34                  | 0.46                            |
| Belly           | 0.62                  | 1.00                            |
| Shadow          | 0.22                  | 0.38                            |
| Highlight       | 0.10                  | 0.18                            |
| Easing          | Quadratic ease-in-out | Cubic ease-out, `1 - (1 - t)^3` |

The 2026-12-05 follow-up starts the peel at the top-right corner and spreads it
diagonally toward the bottom-left. The delay weights distance from the right edge
by 0.60 and distance from the top by 0.40. The mesh uses 32 vertical segments
instead of 8 to smooth the diagonal bend. In reverse, the top-right corner lands last.

## 2026-12-07: Film and TV dialogue credit (#144 PR 1)

The `dialogue-v3` prompt allows up to two short lines from one film or TV show when the
model is confident of the source. Each card can carry optional `content.credit` with
`work_title`, `kind`, and optional `year`, `season`, and `episode`. The API drops
invalid or incomplete credit and still returns the example if the content passes
validation. The model's credit can be inaccurate because the API does not verify it.

The API stores credit in the existing JSONB payload without a migration.
`dialogue-v2` rows are ignored, so a card with a v2 entry becomes a cache miss and may
use daily quota once when regenerated. Roll out the backend and API contract before
PR 2 displays credit. Evaluating credit accuracy with a real model requires explicit
maintainer approval in a follow-up.

## 2026-12-07: Film and TV credit on review cards (#144 PR 2)

UI option C puts the same credit below the scene and on a separate line in the
front status row. The row keeps the existing AI-generated label and date. Credit
appears only on ready generated or cached scenes with valid credit. Examples
include `— Friends (S2E14)`, `— The Devil Wears Prada (2006)`, and `— Friends`
when only the title is available. Model credit is unverified and may be wrong.

The warning icon in #143 shares the status row with credit. Failed and
quota-limited cards have no credit.

## 2026-12-08: Add assistant debug fields to the backend contract (#147 PR 1)

Add optional result codes, counts, and warning codes to tool summaries, plus a
step trace to both the JSON response and SSE `done`. Tool status still describes
the call, so a successful call that needs a deck keeps `status: "ok"`. The loop
records why it entered or ended the final step. Provider failures keep their
existing error codes, and raw Vertex `finishReason` stays inside provider parsing.

The new response fields and structured logs use allowlisted codes and names,
booleans, and numeric counts. They exclude message text, tool arguments, queries,
terms, titles, and card content. The provider receives the original tool outputs
without the new debug fields.

Roll out the backend before the PR 2 frontend. Older clients ignore the additive
fields and continue to handle the existing terminal event.

## 2026-12-08: Show assistant Debug details (#147 PR 2)

Signed-in users can expand Debug details below Tool call attempts on each
finished turn that remains visible. It shows the SSE request ID, stop and final
reasons, token usage, step trace, and tool statuses, result codes, counts, and
warning codes. The stream parser drops malformed optional data and the panel
marks unavailable details. Debug data stays in page state and is excluded from
assistant replies and model history.

## 2026-12-09: Register read-only assistant tools in MCP (#150 PR 1)

The in-process MCP server uses the assistant registry's read tier and runs
owner-bound session tools in a worker thread. It maps tool deadlines to
`tool_unavailable`. Unexpected tool errors also return `tool_unavailable`.
The server has no HTTP mount until PR 2.

## 2026-12-09: Reuse app access tokens for local MCP HTTP (#150 PR 2)

The maintainer accepted reusing `ela_` app access tokens without an audience
claim for the local `/mcp` endpoint. The endpoint and REST API share the same
backend and validate the token in that process. The backend does not forward
the token to any downstream service.

The MCP SDK retains its default localhost Host and Origin rules. Requests from
authenticated clients with non-local Host headers receive HTTP 421 until a
layer 2 allowlist is approved. A disallowed Origin receives HTTP 403 when the
Host passes validation.

## 2026-12-14: Limit search and MCP read calls per owner (#155 PR A)

Use in-memory token buckets because this limit controls short bursts and the
API runs one Uvicorn process per instance. Each owner gets 30 search tokens
shared across REST, assistant, and MCP, plus 60 tokens shared by the two
non-search HTTP MCP tools. Both budgets refill continuously over 60 seconds by
default. A capacity of zero disables the corresponding budget. Buckets reset
on restart or scale-to-zero. With `max-instances > 1`, each instance applies
its own limits.

REST returns HTTP 429 with `Retry-After`. MCP returns an HTTP 200 tool error.
The assistant reports `rate_limited` in its tool output and summary.

## 2026-12-14: Cache query embeddings per owner (#155 PR B)

REST, assistant JSON and SSE, and HTTP MCP share a process-local LRU cache.
The key includes the owner, SHA-256 of the NFC-normalized and trimmed query,
model version, dimensions, and retrieval task type. The cache stores
validated vectors as tuples to preserve precision and returns a list copy.

The default capacity is 1,000 entries across all owners. Zero disables the
cache. Entries expire 24 hours after the write by default. Expired entries are
reclaimed on the next lookup or write by any owner. A hit updates only LRU
recency. Hits still count against the search budget and run
owner-scoped ranking. Restart or scale-to-zero clears the cache. With
`max-instances > 1`, each instance keeps its own entries.

Consent gates every lookup and write. Withdrawal purges that owner's entries.
An in-flight embedding may write after the purge, but later searches require
renewed consent and the entry still expires by TTL. Enabled cache lookups emit
a `search_embedding` event with the entry point, tool name, and hit or miss.

## 2026-12-15: Explain AI example fallbacks in owned review (#143)

Owned review infers the reason from the batch `code` and each card's `source`.
A fallback with a null code or a failed request after the last allowed attempt
counts as a generation failure. A quota response also covers cards omitted
from both the due dialogue items and the deferred list. In a mixed batch,
`dialogue_quota_exceeded` masks `generation_failed`, so some cards can report
the daily limit even when generation failed.

Only the active question shows the warning. Its popover explains the saved
example or term without offering a retry. A card revealed while loading keeps
its original content and can still show a late failure on return to the front.
Guest review, consent prompts and unavailable or unconfigured generation stay
unchanged.

## 2026-12-16: Store pending card proposals separately (#158 PR A)

Use owner RLS on `pending_card_proposals` and cascade deletion with the target deck.
Derive handling from any matching card creation key for that owner, including partial
confirmation. This depends on another table, so serialize creation per owner and check
for an active deck and content match before enforcing the cap (default 50). Compute
expiry at creation from the configured TTL (default 7 days). Expired rows remain stored
and leave the pending set without a cleanup job. Proposal creation writes no learning data.

## 2026-12-16: Expose propose_cards through MCP as server-stored drafts (#158 PR B)

`app/assistant/mcp_server.py` selects tools from an explicit allowlist constant
(`MCP_TOOL_NAMES`: the three read tools plus `propose_cards`) rather than adding a new
registry tier or changing `model_visible_tools()`. The in-app assistant tool set,
`SessionTools` read-only invariant, and the rule that write tools are never model-visible
remain unchanged. `propose_cards` keeps the existing `PROPOSE_SCHEMA` and `validate_call`
validation, sets `read_only_hint=False`, `destructive_hint=False`, `idempotent_hint=True`,
and `open_world_hint=False`, and adds `deck_not_found`, `deck_archived`, `too_many_cards`,
and `too_many_pending_proposals` to `PUBLIC_ERROR_CODES`. Read-tool `ApiError` handling
continues to expose only `genai_consent_required` and `rate_limited`.

HTTP MCP executes `propose_cards` directly in two transactions on the owner-bound session:
a read-only transaction runs `app/assistant/propose.py` for deck resolution and duplicate
warnings (returning `needs_deck` or deck errors without writing), then rolls back before a
short writable transaction persists normalized NFC `CardFields` drafts into
`pending_card_proposals` only. No `learning_cards`, `review_states`, or `card_embeddings`
rows are written, no GenAI consent is required, and no embedding call is made. Tool results
return only `status`, the stored `proposal_id`, `deck_id`, `card_count`, `warnings`, and a
fixed confirmation hint with no app URL or draft content.

`RateLimiter` adds a third per-owner budget, `propose_cards` (default 10 per 60 seconds;
0 disables), with non-mutating `peek()` and zero-clamped `consume()`. Only calls that
insert a new pending proposal consume a token; invalid calls, `needs_deck`, deck errors,
deduplication hits (including retries while the budget is exhausted), cap rejections, and
failed writes consume nothing. Concurrent creates that pass `peek()` simultaneously can
temporarily exceed 10 creations within the window, bounded by server concurrency and the
database-level 50-proposal owner cap. Newly created proposals emit one allowlisted
`mcp_proposal_created` operational event (`request_id`, `proposal_id`, `card_count`,
`warning_count`) with no `owner_id`, draft content, token, or email; deduplication hits do
not emit a second created event.

## 2026-12-17: Expose pending card proposal REST endpoints (#158 PR C)

`apps/api/app/pending_proposal_routes.py` adds three authenticated, owner-scoped REST
endpoints bound through `CurrentUserDependency` and RLS (`database_session`):
`GET /v1/card-proposals`, `GET /v1/card-proposals/{proposal_id}`, and
`POST /v1/card-proposals/{proposal_id}/dismiss`. No endpoint creates cards; browser
confirmation in PR D will submit the returned `{idempotency_key, fields}` items to the
existing `POST /v1/decks/{deck_id}/cards/bulk` route. GenAI consent is not required, and
none of the routes write `learning_cards`, `review_states`, or `card_embeddings`.

Read and list reuse the single `_STILL_PENDING` SQL predicate in `pending_proposals.py`
via `list_pending_proposals` and `get_pending_proposal`. Each response revalidates stored
drafts with `CardDrafts`/`CardFields` (returning a sanitized `500 internal_error` without
leaking stored content if a row is corrupt) and recomputes `duplicate_term` warnings at
read time using shared helpers extracted from `app/assistant/propose.py`, ignoring the
stored `warnings` snapshot. Missing, foreign, dismissed-on-read, expired, and handled
proposals return the same non-disclosing `404 card_proposal_not_found` envelope.

`POST /v1/card-proposals/{proposal_id}/dismiss` keeps `dismiss_pending_proposal` strictly
for still-pending transitions and uses an owner-scoped `is_dismissed_proposal` check on a
zero-row update so repeat dismiss of an already dismissed proposal (even after expiry)
returns idempotent `204` without altering `dismissed_at`, while foreign, missing, expired,
or handled pending proposals return `404 card_proposal_not_found`. OpenAPI and generated
TypeScript contracts are updated to publish `CardProposalList`, `CardProposal`,
`CardProposalItem`, and `CardProposalWarning`, reusing the shared `CardFields` component.

## 2026-12-17: Pending card proposals inbox frontend (#158 PR D)

Implemented the owner-selected Variant A standalone inbox at `/card-proposals`
(`src/routes/card-proposals/+page.svelte`) with a sixth private navigation item and
count badge in `src/routes/Header.svelte`, synced via `src/lib/stores/cardProposals.ts`.
The nav badge fetches `GET /v1/card-proposals` only while `authSession.kind === "authenticated"`
and never calls the API when signed out, guest, initializing, or expired, resetting on
sign-out and refetching on account switch.

`AssistantCardProposal.svelte` is extended with an explicit `source="inbox"` mode rather
than duplicated. Inbox confirmations always call `createCards`
(`POST /v1/decks/{deck_id}/cards/bulk`) with the server-issued `idempotency_key` paired
by original draft index across edit, remove, and deselect—even when only one draft is
selected—without generating client UUIDs or writing `localStorage`, while keeping in-app
Assistant chat behavior unchanged. After a successful full or partial confirm, the whole
proposal is removed locally and the nav count updates without calling dismiss because the
server derives handled state from committed keys. Explicit Dismiss calls
`POST /v1/card-proposals/{proposal_id}/dismiss`, removing the proposal on `204` or
`404 card_proposal_not_found` (with a neutral status notice) and preserving drafts with
an alert on other errors.

## 2026-12-17: Stop leaking the final-turn instruction after assistant clarification (#148)

Terminal `propose_cards` (`needs_deck`) and `ask_clarification` (`ok`) results on the SSE
`prepare_final=True` path (`apps/api/app/assistant/loop.py`) now complete immediately by
returning `AssistantResponse` (`stop_reason="completed"`, `reply=""`, recorded tool summaries,
and the server-built `clarification_question` part) instead of handing off a `PendingAnswer`
for a second provider call. `apps/api/app/assistant/sse.py` emits only the `part` and `done`
frames for `parts.v1` clients (no model text delta and no `FALLBACK`) and preserves the
deterministic `question_text` delta plus `done` for non-`parts.v1` clients without calling
`provider.stream`. The JSON route (`POST /v1/assistant/messages`, `prepare_final=False`) keeps
its existing in-loop behavior.

`FINAL_ANSWER_SYSTEM` is removed from `apps/api/app/assistant/loop.py`. Every remaining final
text turn (post-proposal summaries and `max_steps` limits) uses `SYSTEM` only, while
`tools_disabled=True` continues to send `toolConfig.functionCallingConfig.mode = NONE`.

`src/lib/assistant/history.ts` (`requestMessages`) replaces empty assistant replies on turns
with clarification questions or proposal states using the clarification question text(s) or
`"Proposed card drafts."` instead of `"The reply was interrupted."` (retaining the interrupted
placeholder only for answer-only turns with no remaining reply, and skipping empty turns with no
parts). Before sending the next turn, `requestMessages` also strips only the two exact known
leaked sentences (with surrounding whitespace) from stored assistant replies while preserving all
other text, without fuzzy filtering.

By owner decision (2026-12-17), live SSE delta forwarding in `apps/api/app/assistant/sse.py`
is intentionally not scrubbed (recorded as a documented limitation by AT-2), and the backend
does not scrub client-supplied assistant history (AT-6 note). Real Vertex evaluation remains
out of scope and unverified; verification uses offline fakes and mocks only.

## 2026-12-22: Allow configured external MCP clients (#165)

Added optional JSON-array environment variables `MCP_ALLOWED_HOSTS` and
`MCP_ALLOWED_ORIGINS` in `apps/api/app/config.py`, plus
`build_mcp_transport_security` and SDK localhost default constants in
`apps/api/app/assistant/mcp_server.py`, wired into `lifespan` in
`apps/api/app/main.py` when initializing `mcp_server.streamable_http_app`.

When both variables are unset, `transport_security` is omitted so the MCP SDK
keeps its fail-safe localhost-only DNS-rebinding defaults in both local and
production environments. When either variable is configured,
`TransportSecuritySettings(enable_dns_rebinding_protection=True, ...)` is passed
explicitly with strict per-dimension replacement (a configured Host or Origin
list replaces rather than extends the SDK localhost default for that dimension,
while an unset dimension retains the named SDK localhost default). Configured
entries are trimmed, lowercased, strictly validated without echoing rejected
values in `ConfigurationError`, and reject empty lists, duplicate entries, and
host wildcards outside the SDK's `:*` port suffix.

Access remains limited to non-browser desktop, CLI, and server-to-server clients
using existing short-lived `ela_` Bearer tokens, account allowlist checks, RLS,
and per-owner rate limits; `apps/api/app/cors.py` and `apps/api/app/assistant/mcp_routes.py`
are unchanged, and OAuth 2.1 / long-lived external client auth stays deferred to
layer 4. `deploy/cloud-run/release.sh` and `.github/workflows/deploy-api-candidate.yml`
forward `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS` to Cloud Run only when
non-empty, preserving the exact existing `--set-env-vars` string when unset.

## 2026-12-23: OAuth 2.1 consent page, deploy forwarding, and documentation (#168 PR C)

Implemented the static-compatible frontend OAuth 2.1 consent route at
`src/routes/oauth/authorize/+page.svelte` (`prerender = true` in `+page.ts`)
and added `${base}/oauth/authorize` to the public-route allowlist in
`src/routes/+layout.ts` and the offline-redirect allowlist in
`src/routes/+layout.svelte` so signed-out visitors can load the consent handoff
without losing their opaque `request_id`.

`src/lib/oauth/request.ts` validates well-formed `request_id` tokens and stores
them in tab-scoped `sessionStorage` (`el_oauth_request_v1`) with try/catch
guards. Signed-out visitors see "Sign in to continue" with `GoogleAuthButton`
without making API calls; after Google OIDC returns to the base root,
`src/routes/+page.svelte` navigates once via `resolve("/oauth/authorize")` when
authenticated and a saved request id is present.

`src/lib/api/client.ts` exports `getOAuthAuthorizeRequest` and
`decideOAuthAuthorizeRequest` over `authenticatedRequest` (Bearer `ela_`,
refresh handling, and minimal response-shape validation). The consent page
renders client names strictly as plain text with an "Unverified client name"
note, displays the signed-in email, redirect host, loopback warning when
`redirect_is_loopback` is true, and plain-English descriptions for `mcp:read`
and `mcp:propose`, and never auto-approves or constructs callback URLs itself.
Before calling `window.location.assign(redirect_url)`, the page verifies the
server-returned URL uses an absolute `http:` or `https:` scheme and clears
`el_oauth_request_v1`. Account sign-out or switch clears prior details and
reloads for the active account without writing tokens to browser storage.

`deploy/cloud-run/release.sh` and `.github/workflows/deploy-api-candidate.yml`
forward all 13 optional OAuth environment variables to Cloud Run only when
non-empty, preserving the exact baseline `--set-env-vars` string when unset.
Added commented defaults in `apps/api/.env.example` and
`deploy/cloud-run/release.env.example`, and documented OAuth 2.1 setup and
maintainer-run (not yet verified) live Codex CLI verification steps in
`apps/api/README.md`.

## 2026-12-24: OAuth connected MCP client grant management (#168 PR D)

Added owner-scoped connected MCP client management endpoints in
`apps/api/app/oauth.py` (hidden from OpenAPI under the existing OAuth router):
`GET /v1/oauth/grants` and `POST /v1/oauth/grants/{grant_id}/revoke`. Both
endpoints require `MCP_OAUTH_ENABLED=true` (returning `404 endpoint_not_found`
in the standard API error envelope when disabled), authenticate exclusively via
`ela_` app Bearer tokens (rejecting `elo_` tokens with `401`), and set
`Cache-Control: no-store`.

`GET /v1/oauth/grants` returns non-revoked grants for `current_user.id` ordered
by `created_at DESC` with `id`, `client_id`, `client_name`, `scopes`,
`created_at`, `last_refreshed_at`, `idle_expires_at`, `absolute_expires_at`,
and computed `status` (`active` vs `expired`) without exposing token hashes,
client secrets, or `user_id`. `last_refreshed_at` is exposed instead of
`oauth_clients.last_used_at` because `last_refreshed_at` is per-grant (set at
grant creation and updated on token refresh, not on `/mcp` calls) whereas
`oauth_clients.last_used_at` is shared across users of the same client.

`POST /v1/oauth/grants/{grant_id}/revoke` parses `grant_id` manually so invalid
UUIDs, unknown grant IDs, and grants owned by another user all return `404`
with `oauth_grant_not_found` (no `422` validation leak or cross-user
enumeration). For an owned grant, it locks the row with `FOR UPDATE` and calls
`_revoke_grant(..., "user", now)`, which sets `revoked_at`/`revoked_reason`
only when `revoked_at IS NULL` (keeping repeated revocations idempotent with
`204 No Content` and preserving the original reason) and deletes the grant's
`oauth_access_tokens` rows so existing `elo_` access tokens fail immediately on
`/mcp` and `elx_` refresh tokens fail on `/oauth/token`.

On the frontend, `src/lib/api/client.ts` exports `OAuthGrant`,
`listOAuthGrants`, and `revokeOAuthGrant`; `src/routes/oauth/clients/+page.svelte`
(`prerender = true`, kept behind the existing signed-in layout guard) displays
each grant with plain-text `client_name` (never `{@html}`), an "Unverified
client name" note, "Unnamed client" fallback, plain-English scope descriptions,
localized Created and Last refreshed timestamps, Active/Expired status, and a
Revoke action. `src/lib/components/AccountMenu.svelte` links signed-in
(non-guest) users to `resolve("/oauth/clients")` as "Connected MCP clients".

- 2026-12-24: Adopted a fixed-viewport App Shell and streamlined navigation
  (Issue #173). `.app` is locked to `100dvh` (`100vh` fallback) with `overflow: hidden`,
  the gradient background lives on a dedicated fixed `.app-bg` layer instead of
  `body` `background-attachment: fixed`, and `<main id="main-content">` is the
  sole vertical scroll container (resetting `scrollTop = 0` on route changes
  without a hash anchor; `/assistant` retains message-list-only scrolling).
  `Header.svelte` uses a 3-zone grid (`1fr auto 1fr`) with a top-left hamburger
  button opening a left `Sheet` drawer (all routes plus account/app actions),
  desktop core links (`Review`, `Decks`, `Assistant`, or `Guest review`), a
  centered App Icon Home link, and right utility links (`Search`, `Pending
proposals`, `AccountMenu`). On mobile (`< 48rem`), a fixed floating pill
  bottom navigation bar exposes the core destinations and reserves bottom
  padding inside `<main>`.

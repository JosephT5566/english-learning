# Architecture Memory

Last updated: 2026-11-18

## Stack

- SvelteKit 2 with Svelte 5.
- Vite 7.
- TypeScript with strict mode.
- Tailwind CSS v4 through `@tailwindcss/vite`.
- Static adapter (`@sveltejs/adapter-static`) configured for static hosting/GitHub Pages-style base paths.
- Google OpenID Connect (OIDC) for browser sign-in.
- Legacy Google Apps Script/Sheet modules remain in the repository for rollback evidence, but normal
  review and deck/card management reads no longer import or call them.
- Independently runnable FastAPI/PostgreSQL API under `apps/api/`; review plus English/Japanese
  management reads and writes now use it exclusively.

## Source Map

- `src/routes/+layout.svelte`: imports global CSS and wraps route content.
- `src/routes/+page.svelte`: home/sign-in/start page.
- `src/routes/review/+page.svelte`: guest/private session controller; `OwnedReview.svelte` fetches due cards from FastAPI and passes them to
  the existing card UI.
- `src/routes/decks/+page.svelte`: shared language-aware deck list with active/archive filtering.
- `src/routes/decks/[deckId]/+page.svelte`: owned deck detail and card list.
- `src/routes/cards/[cardId]/+page.svelte`: owned card detail with language-relevant fields.
- `src/routes/search/+page.svelte`: authenticated multilingual keyword search plus an explicit
  English-only semantic mode with coverage and retry states; card navigation remains base-path aware.
- `src/routes/card-proposals/+page.svelte`: standalone pending card proposals inbox for reviewing,
  editing, confirming (bulk-only with server keys), and dismissing external assistant proposals.
- `src/routes/Header.svelte`: base-path-aware primary navigation used by the shared layout, including
  the private pending-proposals inbox link and authenticated-only count badge.
- `src/lib/stores/cardProposals.ts`: shared pending-proposal count store synced between `Header.svelte`
  and the inbox route and cleared on sign-out or account switches.
- `src/lib/auth.ts`: OIDC callback and exchange, memory-only app access, rotating refresh, cached display profile, cross-tab coordination and sign-out.
- `src/lib/api/client.ts`: authenticated FastAPI transport, bearer-header handling, response
  validation, and typed errors.
- `src/lib/api/generated.ts`: checked-in TypeScript generated from FastAPI's checked-in OpenAPI
  document.
- `src/lib/api/contracts.ts`: generated schema aliases plus handwritten runtime boundary guards and
  the custom error-envelope types that OpenAPI does not yet describe.
- `src/lib/api/sheet.ts`: legacy Apps Script wrapper; no review runtime module imports it after
  cutover.
- `src/lib/management/`: language/query parsing and management read-error presentation policy.
- `src/lib/management/pending.ts`: account-scoped, 24-hour exact deck/card creation recovery.
- `src/lib/management/mutations.ts`: mutation failure and optimistic-conflict presentation policy.
- `src/lib/api/mock.ts`: local mock word data.
- `src/lib/stores/auth.ts`: sign-in store.
- `src/lib/review/pending.ts`: account-scoped, 24-hour exact-command/idempotency-key recovery.
- `src/lib/review/interaction.ts`: presentation-independent flip-before-answer guard.
- `src/lib/stores/review.ts`: legacy Sheet-oriented review store, no longer used by the review route.
- `src/lib/types.ts`: shared app data contracts.
- `src/lib/utils.ts`: spaced-repetition intervals and ease-factor calculation.
- `src/lib/components/SwipeCards.svelte`: main review card interaction.
- `src/lib/components/ui/`: repository-owned Sheet, Alert Dialog, and Button components generated
  from the shadcn-svelte registry. They use Bits UI underneath and are configured by
  `components.json`.
- `src/lib/components/Drawer.svelte` and `ConfirmDialog.svelte`: task-specific management wrappers
  over the shared shadcn-svelte components, retaining local styling and feature-facing APIs.
- `src/lib/components/DeckForm.svelte`, `CardForm.svelte`, and `MutationNotice.svelte`: shared
  management mutation forms and failure presentation.
- `src/lib/components/AsyncButton.svelte`, `Modal.svelte`, `QuestionCard.svelte`, `QWordToMeaning.svelte`: reusable or older UI pieces.
- `src/app.css`: global CSS, Tailwind import, and base layout styling.
- `apps/api/app/main.py`: FastAPI application factory, lifespan boundary, and router composition.
- `apps/api/app/serve.py`: production process entrypoint with platform-port validation and bounded
  graceful shutdown.
- `apps/api/app/config.py`: typed, secret-safe environment configuration loaded during lifespan.
- `apps/api/app/cors.py`: exact-origin browser policy initialized from validated lifespan settings.
- `apps/api/app/database.py`: lazy SQLAlchemy engine construction, application-scoped session factory,
  explicit transaction ownership, readiness queries, and pool disposal.
- `apps/api/app/errors.py`: stable safe API error models and application/framework exception handlers.
- `apps/api/app/request_context.py`: per-request UUID generation and bounded JSON completion
  events for HTTP requests and committed/replayed review submissions.
- `apps/api/app/health.py`: database-independent liveness and database-aware readiness contracts.
- `apps/api/app/auth.py`: Google verification at exchange, human/smoke principal checks, hashed app sessions, refresh rotation/reuse and the owner-binding access-token dependency.
- `apps/api/app/reads.py`: authenticated owner-scoped deck/card/due-review routes, response models,
  normalized multilingual card substring filtering, stable tuple ordering, and safe database-failure
  translation.
- `apps/api/app/writes.py`: server-owned deck/card create, optimistic edit, and archive operations.
- `apps/api/app/reviews.py`: authenticated atomic review submissions, scheduling transitions,
  idempotent replay, and deterministic row-lock concurrency control.
- `apps/api/app/genai_consent.py`: authenticated `GET`, `PUT`, and `DELETE`
  `/v1/me/genai-consent` routes and reusable fresh consent checks. Only the authenticated
  owner is addressable. Responses contain nullable `genai_consent_at`; PUT retains an existing
  grant time. DELETE clears consent and deletes every owned embedding in one transaction.
  Semantic search returns `403 genai_consent_required` before coverage or provider work when
  consent is absent. Its shared user-row lock lasts through the request transaction.
  Card embedding claim and final-result transactions acquire the same shared user-row lock
  before card locks. Withdrawal's user update serializes with both. Provider document calls
  stay outside transactions; a running call cannot restore deleted claims, even after regrant.
  Backfill scans only consented owners and processing rechecks consent independently.
  Revision `20261105_0007` adds nullable `users.genai_consent_at` with no default or inferred
  grants and drops it on downgrade. The inline consent prompt in
  `src/routes/search/+page.svelte` names card text and search queries as content sent to
  Google Vertex AI. Semantic search is blocked until consent is granted. Withdrawal requires
  a second inline confirmation and warns that it deletes existing embeddings and cannot recall
  content already sent. A `403 genai_consent_required` returns the page to the consent prompt.

  Known limit: `process_card` checks consent in the claim transaction
  ([embeddings.py:179](../apps/api/app/embeddings.py#L179)); its shared user-row lock is released
  when that transaction ends. The provider call runs outside any transaction
  ([embeddings.py:260](../apps/api/app/embeddings.py#L260)). Withdrawal between claim commit and
  provider call start can therefore still send that one card's text to the provider. The final
  write recheck ([embeddings.py:268](../apps/api/app/embeddings.py#L268)) prevents storing the
  result. The maintainer accepted this limit and rejected holding a database lock across a
  network call.

- `apps/api/app/semantic_search.py`: bounded query validation and owner-scoped index coverage before
  one Vertex query embedding and exact pgvector ranking. Zero current embeddings skip both provider
  and ranking work after deck and provider-configuration checks. Coverage and ranking apply
  owner/archive/language/deck/model/state/hash SQL predicates.
- `apps/api/app/imports.py`: bounded CSV reading, validation, canonicalization, hashing, dry-run
  audit persistence, and private in-memory confirmed-import candidates.
- `apps/api/app/import_events.py`: bounded local import-command outcome events without source
  content, identities, hashes, or file paths.
- `apps/api/app/confirmed_imports.py`: approved-snapshot verification, atomic confirmed import,
  exact replay, post-commit reconciliation, safe reports, and the local operator CLI.
- `apps/api/app/semantic_text.py`: versioned NFC canonical card text and SHA-256 semantic hash.
- `apps/api/app/embeddings.py`: an application-lifespan-owned lazy Vertex embedding provider,
  vector validation, and owner/hash/model-guarded derived-data transactions after confirmed card
  commits. One lock protects ADC discovery, credential refresh, token snapshots, and auth transport
  shutdown. Fresh credentials serve both document and query calls; near-expired or expired tokens
  refresh before use. Discovery and refresh failures remain retryable. Prediction calls use
  independent `requests.post` operations with the existing eight-second timeout outside the lock.
  Startup and health checks do not discover credentials or contact Vertex.
- `apps/api/app/embedding_backfill.py`: explicit owner-bounded, keyset-paged retry and backfill CLI.
  Each invocation owns and closes one lazy embedding provider. Dry runs never discover credentials
  or call the provider. Application shutdown closes its provider's auth transport independently of
  database disposal.
- `apps/api/openapi.json`: committed deterministic API schema used for frontend type generation and
  contract-drift checks.
- `apps/api/scripts/export_openapi.py`: deterministic OpenAPI export from the FastAPI application.
- `apps/api/Dockerfile`: locked two-stage API build with a UID/GID `10001:10001` runtime and no
  development dependencies or `uv` binary in the final image.
- `apps/api/scripts/verify_container.sh`: disposable container check for effective identity,
  liveness, SIGTERM handling, and a clean exit.
- `apps/api/app/pagination.py`: versioned opaque cursor encoding, strict parsing, and normalized
  query-shape binding.
- `apps/api/migrations/`: Alembic environment and reversible migration history; the empty baseline
  is followed by the first production domain revision for users, decks, confirmed cards, tags,
  current review state, and review history.
  Revision `20260920_0006` enables pgvector, adds the nullable card semantic hash for existing
  rows, and stores versioned 512-dimensional derived vectors separately from confirmed cards.
- `apps/api/tests/unit/`: API configuration, lifecycle, probe, and HTTP contract tests.
- `apps/api/tests/integration/`: opt-in real PostgreSQL readiness, migration lifecycle, transaction,
  domain-constraint, fixture, and representative query-plan tests.
- `apps/api/tests/fixtures/multilingual_learning_domain.sql`: deterministic synthetic English and
  Japanese data spanning the complete Issue #8 schema for isolated PostgreSQL tests.
- `compose.yaml`: verified local `postgres:17-alpine` service with persistent development volume and
  health check, run through OrbStack's Docker-compatible engine.
- `.github/workflows/ci.yml`: independent frontend and PostgreSQL-backed backend verification jobs.
- `.github/workflows/ai-agent.yml`: checked-in Codex workflow. The automatic `issues` labeled
  trigger is disabled. `ai-ready` currently only means an issue is approved for an agent to read
  and implement. It does not automatically trigger this workflow. Manual `workflow_dispatch`
  remains, and the file still prepares disposable full-stack test dependencies, guards workflow
  and HEAD changes, and requires candidate verification before draft PR publication. See
  [`development.md`](development.md#automated-issue-verification).
- `.github/workflows/publish-api-image.yml`: protected manual WIF workflow that builds and publishes
  an immutable commit-tagged API image through an Artifact-Registry-only identity.
- `.github/workflows/migrate-production.yml`: protected manual OIDC workflow that serializes Neon
  upgrades through the Secret Manager-backed Cloud Run migration job and verifies every Alembic head.
- `.github/workflows/deploy-api-candidate.yml`: protected manual WIF workflow that deploys the same
  immutable commit-tagged image as a verified zero-traffic Cloud Run candidate; Cloud Run assigns a
  fresh revision name per deployment attempt so a failed attempt can be retried without rebuilding.
- `.github/workflows/smoke-api-candidate.yml`: protected manual WIF workflow that resolves the tagged
  zero-traffic candidate with the deploy SA, then mints a separate WIF smoke-SA ID token and exchanges it for app tokens; no operator credential input.
- `deploy/cloud-run/release.sh`: clean-commit Cloud Build, single-task migration, and tagged
  zero-traffic Cloud Run candidate release boundary.
- `deploy/cloud-run/smoke.sh`: health, Google-bearer rejection, exchange, synthetic owned reads/writes, exact review replay, archival, rotation/reuse and logout; safe summaries only.
- `deploy/cloud-run/release.env.example`: non-secret Cloud Run/Neon resource-name and public runtime
  configuration contract. Database URLs remain version-pinned Secret Manager values.
- `doc/training/issues/issue-26/github-gcp-neon-maintenance.zh-TW.md`: centralized GitHub variable,
  WIF, IAM identity, Secret Manager, and Neon role relationship map for production maintenance.

## Backend Foundation Flow

1. Uvicorn imports `app.main` and calls `create_app()` through its factory mode.
2. FastAPI lifespan calls `load_settings()` during startup; configuration is not read at module
   import or application construction time.
3. Invalid configuration stops startup through a sanitized `ConfigurationError` without exposing
   raw values or database credentials.
4. Valid settings construct a lazy SQLAlchemy engine without opening a connection; settings and the
   engine are stored in application state.
5. Lifespan shutdown disposes the engine pool in a `finally` block.
6. Lifespan creates one session factory from the engine. Each future unit of work will create a
   short-lived session that commits on success, rolls back on failure, and always closes.
7. `GET /health/live` remains independent of PostgreSQL connectivity.
8. `GET /health/ready` performs a fresh `SELECT 1` probe and returns a safe `503` when PostgreSQL is
   unavailable, allowing recovery without an API restart.
9. Alembic loads the same validated settings and engine options as the API. Migration commands own
   and dispose their engine, while each revision runs in Alembic's transaction boundary.
10. HTTP middleware assigns a new request UUID. Expected, validation, framework, and unexpected
    failures return one stable envelope and never serialize internal exception details.
11. The outer CORS middleware permits only configured HTTP(S) frontend origins, the product's
    `GET`/`POST`/`PUT`/`PATCH`/`DELETE` methods, and its bearer/content/idempotency headers. It
    exposes `X-Request-ID` for browser-visible support diagnostics without enabling credentialed
    cookies.
12. The production container starts `app.serve` directly as PID 1. Uvicorn owns SIGTERM handling,
    stops accepting work, completes FastAPI lifespan cleanup within its bounded drain window, and
    exits. Schema migrations use the same image but run as a separate pre-deploy command; web
    startup never mutates the schema.
13. Production uses Cloud Run in `asia-southeast1` and Neon PostgreSQL in AWS Singapore. Neon is the
    only writable source of truth; there is no runtime provider switch, dual write, or replica.
14. The Cloud Run web identity receives only the pooled runtime database secret. A separate job
    identity receives only the direct migration secret. Both use the standard `DATABASE_URL`
    setting, with explicit production TLS validation.
15. A release builds one commit-tagged image, runs a single zero-retry Alembic job, then creates a
    tagged candidate revision with zero traffic. Health, owner scope, and one controlled idempotent
    write must pass before explicit traffic promotion. Rollback moves traffic only to a
    schema-compatible application revision and never automatically downgrades PostgreSQL.
16. GitHub Actions never connects directly to Neon. Three protected manual workflows use Workload
    Identity Federation to publish an immutable commit-tagged image, update and execute the Cloud
    Run migration job, and deploy a zero-traffic candidate. Separate Cloud Run migration and API
    identities read only their matching version-pinned database secrets. A second migration-job
    execution runs `alembic current --check-heads`; data restore, authenticated candidate smoke,
    promotion, and traffic rollback remain separate operations.

The English review frontend and English/Japanese management read pages now target this FastAPI
service. Normal review and management navigation makes no Apps Script call. Review and management
writes have no fallback or dual-write path.

## Backend Read Flow

1. Product routes accept only app access tokens. An indexed SHA-256 lookup joins the access token,
   session and user; expiry/revocation and the current principal configuration are checked before
   binding the internal owner. Google signature/claim verification occurs at exchange, never on
   a product bearer request. The separate machine guest-export dependency is unchanged.
2. Request validation rejects unsupported languages, invalid resource IDs, unsupported filters,
   and malformed or query-incompatible cursors before running the list query.
3. Every SQL statement scopes by the resolved owner. Explicit deck, card, and tag lookups return the
   same not-found result for missing and cross-owner resources.
4. Deck lists seek after `(updated_at, id)` in descending order. Card lists use the validated
   `sort=updated_at|created_at` (default `updated_at`) with descending `(date, id)` ordering.
   Due reviews seek after
   `(next_review_at, card_id)` in ascending order and retain one server `as_of` time in the cursor.
5. Queries fetch `limit + 1`, return only `limit`, and emit a next cursor only when another record
   exists. Empty collections return `items: []` and `next_cursor: null`.
6. SQLAlchemy failures become retryable `503 database_unavailable` errors through the common safe
   envelope; internal database details are never serialized.

## Backend Write And Authorization Flow

1. Exchange maps the verified external subject to `users`; the reusable current-user dependency
   resolves an app access token to that internal owner and binds the transaction-local RLS context.
2. Reads and mutations combine client-addressable resource IDs with the server-derived internal
   owner ID. Missing and cross-owner details both return the same non-disclosing `404`.
3. Deck and card creates bind ownership from authenticated context. Extra request fields are
   forbidden, so a body-supplied owner ID or email is rejected before SQL.
4. Edits use an owner predicate plus the last-seen version and increment the version atomically;
   stale owned writes return `409 version_conflict`.
5. Deletes archive rather than physically removing decks or cards. Card creation also creates the
   required initial review state in the same transaction.
6. Deck/card creates require a UUID idempotency key. Versioned normalized validated request content is hashed
   and stored with the resource under a partial owner/key unique index. Exact retries return that
   resource; different content under the key returns `409 idempotency_key_reused`.
7. Single-card create and semantic edits explicitly commit confirmed content before scheduling
   the existing hash-guarded embedding operation as a best-effort in-process background task.
   ASGI sends the final response body before that task runs. Note-only edits skip embedding work;
   unchanged semantic content skips the provider when its current embedding is already ready.
   Missing or failed derived data remains recoverable through explicit backfill, including when
   the process stops after confirmation and before the task finishes.

## Review dialogues

`POST /v1/reviews/dialogues` accepts one to ten unique `card_ids` for an authenticated
owner's due English cards. Missing or foreign cards return 404. Archived, non-English or
non-due cards return 409. Consent is required (403), followed by a configured model and
Vertex project (503). The API claims seven-day cache misses before reserving quota and
sends the claimed cards in one generation request. Cards already in flight fall back
without a quota charge. A refresh can use the cached content once generation commits.

The response returns `prompt_version`, a nullable `code` and `items` in request order.
Each item carries its own `generated_on` (Asia/Taipei date, null for fallback), since a
batch can mix generation dates. The maintainer confirmed that the envelope omits
`generated_on`. Valid items carry `kind` and `content` with English turns or sentences
and target spans, with optional film or TV `content.credit`. The API uses `dialogue-v3`
for cache lookups and discards invalid credit and any stray
`translation` key in provider output before validating the item. The frontend ignores
the extra key in older payloads. Rejected items
fall back to the saved example and translation, or to the term when no example exists.
Quota exhaustion and whole-batch generation failures return 200 with
`dialogue_quota_exceeded` or `generation_failed` and preserve cache hits.

`GET /v1/reviews/due?include_dialogues=true` first materializes the ordinary due page.
It then attaches an optional `dialogues` envelope. English pages require consent and
configured generation before cache access. Every cache hit is free. On the first page
the server claims at most `DUE_DIALOGUE_SYNC_COUNT` misses in due order and dispatches
one batch under the `DUE_DIALOGUE_BUDGET_SECONDS` deadline. Later pages only serve
cache hits and deferred IDs. The cursor applies to the card query across both modes.

GET can reserve part of the remaining Taipei-day quota. Both endpoints commit claims
and quota before dispatch, recheck consent before storage and release claims after the
call. GET returns fallback items for processed misses that could not be generated and
suppresses deferred IDs once quota is exhausted. If the dialogue transaction fails,
GET rolls it back and returns the materialized cards with `dialogue_unavailable`.
POST uses a 25-second provider deadline from route entry.

## Backend Review Write Flow

1. `POST /v1/reviews` requires the authenticated owner and a UUID `Idempotency-Key`; one to ten
   unique items carry only card ID, decision, and expected state version.
2. The API hashes the canonical validated item sequence and inserts an owned batch under the
   database unique key. A matching conflict replays stored events; different content returns a
   conflict.
3. A new batch locks every owned card, deck, and current-state row in sorted card-ID order. It then
   verifies active status and optimistic versions for the complete request before writing an event.
4. The backend uses one UTC review instant and `srs-v1` to derive every transition, inserts immutable
   before/after events in request order, and updates current states with previous-version predicates.
5. The request transaction commits the batch, all events, and all states together. Any exception or
   item failure rolls the complete request back.

English and Japanese travel through the same routes, response models, ownership checks, tables, and
management components. The review UI currently requests English while retaining the shared
language-aware API contract.

## Initial Domain Schema

The complete implemented relationship view is documented in the
[Issue #8 entity-relationship diagram](training/issues/issue-8/erd.md). The local PostgreSQL planner
evidence is recorded in the [Issue #8 query-plan report](training/issues/issue-8/query-plans.md).

- `users` uses an internal generated `BIGINT` identity. Google subject is the unique external
  identity; normalized email is required but is not an ownership key.
- `learning_decks` uses a generated UUID, requires an owner, and supports target languages `en` and
  `ja` with explanation languages `en`, `ja`, and `zh-TW`.
- Unique `(learning_decks.id, owner_id)` is available for later composite owned foreign keys. A
  user with retained decks cannot be physically deleted.
- Deck creation replay fields are paired and unique per owner when present. Deck title, version,
  timestamp ordering, and archive ordering are database constrained.
- `(owner_id, target_language, archived_at)` supports the named owner/language filtering pattern.
- `learning_cards` uses generated UUIDs and a composite `(deck_id, owner_id)` foreign key, so a
  separately valid deck and owner cannot be combined across ownership boundaries.
- Every card is confirmed content with required nonblank term and meaning. Optional reading,
  pronunciation, romanization, definition, notes, related-word arrays, and one embedded example use
  the same table for English and Japanese.
- Unique `(learning_cards.id, owner_id)` supports later owned tag and review relationships. Physical
  deck deletion is restricted while a card exists; user-facing deletion will archive cards/decks.
- The partial `(deck_id, created_at DESC, id DESC)` active-card index matches the defined stable
  deck-list ordering and is selected for the representative query.
- `tags` uses normalized per-owner identity through unique `(owner_id, normalized_name)` and exposes
  unique `(id, owner_id)` for owned associations.
- `learning_card_tags` uses `(card_id, tag_id)` as its primary key and validates the repeated owner
  through composite foreign keys to both parent rows. Tag deletion cascades only to associations;
  physical card deletion is restricted while an association remains.
- `(tag_id, card_id)` supports filtering cards by tag because the association primary key begins
  with `card_id`; PostgreSQL selects it for the representative reverse traversal.
- `review_states` uses `card_id` as its primary key, directly enforcing at most one current row per
  card. Its composite `(card_id, owner_id)` foreign key rejects cross-owner state.
- Review scheduling fields are required without database defaults, so the backend writes
  the initial stage, ease, interval, next-review time, and version explicitly. Checks enforce stage
  1-5, ease 1.30-2.50, nonnegative intervals, positive versions, and next review not before a present
  last review.
- `(owner_id, next_review_at, card_id)` supports stable owner-scoped due retrieval and is selected
  for the representative due query even with archived-card/deck joins.
- `review_batches` owns the client idempotency key through unique `(owner_id, idempotency_key)` and
  stores one backend review time, algorithm version, request hash, and bounded item count. Unique
  `(id, owner_id)` supports owned event relationships.
- `review_events` retains required before/after scheduling snapshots. Composite batch/card foreign
  keys reject both forms of cross-owner history; local checks enforce decision/quality mapping,
  scheduling ranges, version progression, and timestamp relationships.
- Review-event indexes support owner history, card history, and batch response reconstruction. Their
  definitions and representative PostgreSQL planner use are tested.
- A local one-time CSV dry-run CLI feeds a pure bounded validator, verifies an existing target deck
  through `(deck_id, owner_id)`, and persists only `import_runs` plus `import_items`. Canonical
  snapshot/content hashes and validator version make unchanged replay deterministic. Diagnostic
  JSON contains safe codes and field names rather than raw legacy learning content. This path has no
  HTTP route and cannot write cards, tags, review state, batches, or events.
- A separate confirmed-import CLI rereads the private CSV and locks the approved dry run and target
  deck before comparing all metadata, snapshot hashes, source identities, content hashes, and row
  outcomes. A single transaction creates cards in the existing deck, reuses or creates normalized
  owned tags, creates associations and deterministic fresh review states, persists source-to-card
  mappings, and records the completed apply. Unique owner/namespace and dry-run constraints make
  exact and concurrent replay return one committed result without new mutations.
- Reconciliation runs only after the apply commits. It verifies approved/applied counts, ownership,
  deck membership, canonical content hashes, tags, associations, archived state, fresh scheduling,
  deterministic content-free samples, and the absence of review history for imported cards. Its
  passed or failed result is persisted as counts, hashes, booleans, row numbers, and safe codes, so
  retry can recover after a post-commit CLI interruption without retaining duplicate card content.
- Event-count agreement with a batch, consistency with current state, atomic state/event writes,
  request-hash replay handling, and the no-mutation application contract are enforced by the review
  service transaction and its PostgreSQL integration tests.
- The checked-in bilingual fixture uses one owner with English and Japanese decks/cards, shared
  reusable tags, current states, and one two-card review batch. It is test evidence, not a production
  seed or import path.
- Authenticated `/v1` routes read and write these tables. Review and deck/card management are
  integrated; final production cutover verification remains pending.
- Query-plan evidence comes from a deterministic local dataset with 40,000 cards, states, tag links,
  and events. It verifies planner selection, not production latency, throughput, or future planner
  behavior.

## API Error Contract

Failures use `{ "error": { "code", "message", "retryable", "request_id", "details"? } }`.
Machine-readable `code` values are the client contract; messages are human-readable fallbacks.
`request_id` also appears in `X-Request-ID`. Validation details contain only safe field paths,
field-level codes, and fallback messages. The readiness endpoint retains its purpose-specific health
contract rather than masquerading dependency unavailability as an application exception.

The API also emits one JSON `http_request_completed` event for each request
that reaches its request middleware. It joins the browser-visible server
`request_id` to a matched route template, status, duration, bounded outcome,
and optional stable error code. It excludes request values and user identity.
The web process disables Uvicorn access logging of raw URLs. CORS preflights
are answered by outer middleware and are not included in this event stream.
Cloud Run platform request logs remain a separate privacy and retention audit
boundary; deployed JSON ingestion and lookup are pending Issue #27 verification.

## Legacy Sheet data contracts (historical)

`WordItem` is the historical Sheet model, retained for rollback context. Important fields:

- `id`: sheet row/item identifier used for updates.
- `content`: English word or phrase.
- `chineseExplain`: Chinese meaning.
- `lessonDate`: date displayed on cards.
- `type`, `tags`, `note`: card chips/labels.
- `phonics`, `engExplain`, `example`, `synonyms`, `antonyms`, `supplementary`: optional learning details.
- `reviewStage`, `easeFactor`, `intervalDays`, `lastReview`, `nextReview`: spaced-repetition fields.

Apps Script responses use:

- `{ ok: true, result: T }`
- `{ ok: false, error?: string }`

Review update payload shape is:

```ts
{
  op: 'updateRows',
  id_token: string,
  fields: Record<string, {
    reviewStage: number;
    lastReview: Date;
    nextReview: Date;
    easeFactor: number;
  }>
}
```

## Data Flow

1. `/review` selects `OwnedReview.svelte` for an authenticated internal user id. That component asks the typed client for up to ten English due cards.
2. The client sends `GET /v1/reviews/due` with the memory-only app access token in `Authorization` and
   validates the successful page contract before returning it.
3. Owned review requests `include_dialogues=true` and shuffles within two groups, showing cards with
   usable AI scenes first. It posts deferred IDs to `/v1/reviews/dialogues` in the background.
   The first flip fixes the displayed scene and caption for that card. Absent or invalid dialogue
   data leaves the saved example or term available. The guest path reads the public snapshot.
4. Each answered back face emits only `card_id`, `decision`, and the due response's
   `review_state.version`; no scheduling value is calculated in the browser.
5. Authenticated answers are saved locally under the internal user id as they are graded, keeping
   the original 24-hour deadline. Submission locks the exact body/key against further edits.
   The client sends it to `POST /v1/reviews` with the same `Idempotency-Key` on retry.
6. Network, authentication, retryable provider/database, and ambiguous response failures do not
   produce success. Eligible manual retries reuse the persisted body/key pair.
7. A conflict retires the old command and refetches due state; a validated `ReviewResult` clears it
   and produces the completed UI.

## Management Read Flow

1. `/decks` treats a missing `language` query as English and replaces the URL with
   `?language=en`; unsupported values show a validation state without making an API request.
2. English and Japanese tabs reuse the same route, client methods, domain contracts, and list
   components. Active/archive filtering is expressed through the API `status` query.
3. The client sends bearer-authenticated deck/card list and detail requests to `/v1`, then validates
   each successful JSON boundary before displaying it.
4. Deck and card IDs remain owner-scoped on the backend. A missing or cross-owner detail produces
   the same non-disclosing not-found UI.
5. Japanese cards show reading and romanization when present; English cards show pronunciation.
   Both languages share meaning, definition, example, relation, tag, note, and review-state fields.
6. Loading, empty, authentication, not-found, retryable, server, and malformed-response states are
   distinct. A failed or unclear read never renders stale data as a successful response.

## OpenAPI Type Flow

1. FastAPI's application schema is exported deterministically to `apps/api/openapi.json`.
2. `openapi-typescript` generates `src/lib/api/generated.ts`; both artifacts are committed.
3. `src/lib/api/contracts.ts` selects the product types and retains runtime guards because generated
   TypeScript alone cannot validate untrusted network JSON.
4. Frontend CI regenerates both artifacts and fails on a diff, so a backend contract change cannot
   silently leave the checked-in frontend types stale.

## Management Mutation Flow

1. Deck create/edit uses a compact drawer. Card create/edit shares `CardDialog.svelte`, a
   centered Bits UI dialog up to 60rem wide on desktop and full-screen at 640px or narrower.
   Its header stays visible while the body scrolls; the existing mobile single-column form remains.
   Language-specific fields remain conditional within the shared form.
2. Before create, the browser stores one exact body/UUID key for the current internal user id. An
   unclear, retryable, or authentication result keeps and locks that command; an exact manual retry
   sends the same pair. Confirmation or definite rejection clears it.
3. Edits submit the last-read resource version. A `409 version_conflict` keeps the user's values and
   only discards them after the explicit latest-state reload action.
4. Archives require confirmation. If the response is unclear, the page reads the resource again and
   only navigates to Archived after observing `archived_at`; otherwise it shows an unconfirmed state.

## JSON Card Authoring

- The add-card drawer defaults to Manual and offers a JSON tab with a copyable prompt derived from
  the owned deck's target and explanation languages. Users generate JSON in their own AI tool;
  the application does not call an AI generation provider.
- Pasted input is a content-only object with a `cards` array. Deck IDs, ownership, languages, and
  review scheduling are excluded from card entries. The browser enforces a 100,000-byte input
  bound and sends the object to `POST /v1/decks/{deck_id}/card-drafts/validate`.
- The input runs local Ajv JSON Schema validation 350 ms after typing or pasting, without an
  API call. Invalid content disables preview and shows card/field errors. Constrained strings are
  trimmed before validation to match Pydantic; enums and dates are left unchanged. Calendar dates
  use `ajv-formats`. Preview and edited selections are also checked synchronously before requests;
  uncertain save commands still replay unchanged.
- `npm run api:generate` exports `src/lib/api/card-drafts.schema.json` directly from the Pydantic
  draft model. The model's JSON Schema annotations publish its existing example and part-of-speech
  dependencies. CI checks this artifact alongside OpenAPI and generated TypeScript to catch drift.
- This authenticated, owner-scoped, active-deck endpoint reuses Pydantic `CardFields`, forbids
  extra fields, requires 1-20 cards, limits valid request bodies to 100,000 bytes, and returns
  normalized drafts. It creates no cards or review states. Invalid fields use the existing safe
  validation envelope, including card indices.
- Users edit, deselect, and explicitly confirm drafts. The complete selected set is checked and
  normalized synchronously against the local schema after edits, without another remote validation
  request. The normalized typed fields and keys are persisted before one `POST /v1/decks/{deck_id}/cards/bulk` request. Its Pydantic
  envelope contains 1-20 `{idempotency_key, fields}` entries and is bounded to 100,000 bytes.
  The bulk endpoint still validates every card with Pydantic `CardFields`.
  Deck context stays in the route. All new cards, fresh review states, and semantic hashes commit
  in one transaction; any rejection rolls back every new card in the selection.
- Bulk and single-card creation share the same per-card idempotency keys and normalized request
  hashes. Keys must be distinct within a selection. The response returns key/card pairs in input
  order. An owned deck row lock serializes creation against archival; sorted keys prevent overlapping
  batches from acquiring unique-key conflicts in different orders. Exact existing-card replay is
  allowed after archival, but new cards are rejected. Existing single-card clients remain supported.
- The browser persists the entire account-scoped selected content/keys before sending the request.
  Uncertain commands have no automatic expiry, lock the selection against editing, and replay
  unchanged after reload. Previously confirmed cards are skipped, including older individual-save
  queues. A definite rejection permits correction; keys stay stable until a draft is edited.
  Storage failure prevents starting the write. Bulk response guards require matching keys, deck,
  count, and distinct card IDs before marking any entry confirmed.
- Bulk embeddings run as best-effort in-process background tasks after the confirmed response,
  using the existing hash-guarded embedding operation. They do not hold the card transaction or
  delay confirmation; process interruption and provider failure use the existing explicit backfill.

## App-session authentication and threat model (#45, 2026-11-17)

`src/lib/auth.ts`, `src/lib/api/client.ts` and `apps/api/app/auth.py` own this boundary.
Google proves identity only at exchange. Product requests use opaque app tokens, with no legacy
Google-bearer compatibility flag, cookie, CSRF token, refresh cache or scheduler.

```mermaid
sequenceDiagram
    participant Google as Google OIDC
    participant Browser
    participant API as FastAPI
    participant DB as PostgreSQL
    Browser->>Google: Top-level authorize redirect with state and nonce
    Google-->>Browser: App root with ID token in fragment
    Browser->>Browser: Consume attempt, clear fragment, validate state and nonce
    Browser->>API: POST /v1/auth/session {credential}
    API->>API: Verify Google signature/claims and principal
    API->>DB: Resolve user; create session and token hashes
    API-->>Browser: App access + refresh, expiries, user/profile (no-store)
    Note over Browser: Access in module memory; refresh and display profile in separate storage keys
    Browser->>API: Product request with Authorization: Bearer app-access
    API->>DB: Hash lookup; validate session/principal; bind owner
    API-->>Browser: Owner-scoped result
    Browser->>API: POST /v1/auth/refresh {refresh_token}
    API->>DB: Lock session; rotate refresh; cap idle by absolute expiry
    API-->>Browser: New access + refresh (no-store)
    Browser->>API: POST /v1/auth/logout (refresh and/or access)
    API->>DB: Revoke session; delete its access hashes
    API-->>Browser: 204 (idempotent)
```

### Identity, persistence and expiry

- Human exchange verifies signature, issuer, browser audience, expiry, nonblank subject/email and
  `email_verified`, then enforces the server allowlist. The browser preserves the
  `PUBLIC_EMAIL_WHITE_LIST` sign-in UX precheck; it cannot authorize a request. Backend exchange,
  refresh and access remain authoritative. Google subject maps to a
  stable internal numeric user id; email is mutable data.
- Exchange tries the human verifier first. Only invalid human credentials may try the separately
  configured smoke verifier. A service-account email cannot pass as a human even if allowlisted.
  Smoke must match its exact issuer/audience/subject/email/verified-email claims and maps to
  `service-account:<numeric sub>`, with no GenAI consent by default. Guest export remains a
  separate machine audience/dependency and creates no product session.
- Access uses `ela_` and refresh uses `elr_`, each from at least 32 random bytes. PostgreSQL stores
  only 32-byte SHA-256 hashes, not credentials or raw tokens. `auth_sessions` and its access/refresh
  tables are outside product RLS like `users`; runtime grants follow existing default privileges.
  They are not exposed by product routes. Expired rows are cleaned opportunistically for the
  exchanging/refreshing user, with no background job.
- Defaults: access 900 seconds, sliding refresh idle 604800 seconds, absolute refresh 2592000
  seconds, reuse grace 10 seconds. Rotation never extends the absolute deadline; effective idle
  expiry is its minimum with the configured idle TTL. The four bounded `AUTH_*` settings are
  documented in the [API README](../apps/api/README.md#configuration).
- Every access request rechecks session deadlines/revocation and the human allowlist, then calls
  `bind_owner`. A newly detected removed human account receives 403 `account_not_allowed` and its
  session is revoked with access hashes deleted. Refresh also rechecks and revokes. Smoke instead
  rechecks that all three settings remain configured and its stored synthetic subject/email match;
  removal or identity mismatch revokes it. Audience matching is an exchange check, not a stored
  per-session audience snapshot.
- Refresh locks the session before inspecting/rotating a token, so concurrent current-token uses
  cannot both rotate. Reusing a rotated token at or within grace returns 409 `refresh_superseded`,
  issues nothing and revokes nothing. Outside grace it revokes the family (`reuse`), deletes all
  its access hashes and returns 401 `refresh_reused`. Unknown, expired or otherwise revoked
  refresh credentials return 401 `refresh_invalid` (allowlist rejection remains 403).

### Browser, account changes and SSE

- Root layout initializes auth before protected routing. State includes initializing, signed-out,
  guest, authenticated and expired. `gid_id_token`/`gid_exp` are removed on first load; a legacy
  session shows the one-time Session ended notice. No Google credential is persisted.
- Access and its expiry live only in module variables. `el_auth_refresh_v1` stores refresh;
  `el_auth_profile_v1` stores non-secret display id/email and optional string name/picture.
  API refresh profile fields may be null; a same-user cached display value is retained. Profile
  data is never an authorization source. Startup exchanges the stored refresh for new access.
- Refresh is single-flight per tab and uses `navigator.locks.request` across tabs, with a guarded
  fallback if unavailable. The token is reread after lock acquisition and after a superseded 409;
  only one 409 retry occurs. Same-owner storage rotation keeps valid existing access, avoiding
  reciprocal rotation. Refresh-key removal in another tab drops access and shows a recovery bar.
- Known-expired access or 401 `access_token_expired` permits one refresh and one request retry,
  retaining the exact body and Idempotency-Key. Other current-token 401s expire the session;
  stale old-token responses cannot expire new credentials or update a different owner's page.
  Terminal refresh contention is retryable without discarding the exact pending write.
- Explicit sign-out attempts logout, clears local memory/refresh/profile and returns home. Another tab stays on its current page with the signed-out-elsewhere
  bar. Pending answers remain. Only sign-out with pending answers warns first, including count
  and the effect of the next Google sign-in. There is no general confirmation.
- Account change means sign out then sign in, with no Switch account item. If an exchange arrives
  while an old refresh exists, it logs out that session first. Generation/owner guards isolate
  asynchronous completions. Successful Google sign-in clears the pending command and metadata
  locally after persisting the new credentials, before the review UI updates. The client shows
  the discarded count and starts the next review from due cards. Ordinary silent refresh
  retains pending work for manual Retry.
  Refresh to a different internal id clears the former owner's command and reports the count.
  Old subject-keyed pending format is discarded once.
- SSE authenticates through the normal dependency before opening. The browser refreshes access
  within a 30-second margin before starting, and retries one pre-open 401 once after refresh.
  Expiry mid-stream does not terminate an already authenticated stream; owner change/unmount
  aborts it. Conversation history remains memory-only.
- After expiry, pages remain viewable and writes are disabled. Option C's global polite status
  bar offers Sign in again and explicit Continue as guest, including exchange/allowlist failures,
  sign-out and other-tab sign-out. Rejected email is shown. Notices never auto-dismiss.
- Guest entry first drops app credentials, retains profile/pending, selects the existing fixed
  30-minute sessionStorage marker and navigates base-aware to `/review`. Re-entering after failed
  sign-in does not renew a live deadline. Guest code never reads/writes pending answer bodies or
  owner APIs. Count metadata supplies the Google sign-in warning. The 24-hour pending deadline
  is not extended. Expired unsent answers announce once on the next load. Guest header has a visible
  Sign in pill, menu-only time and Leave guest practice. Guest exit and expiry retain pending.

### Threats, mitigations and limits

- Forged JWTs, frontend owner fields and profile cache edits cannot grant backend access. Google
  verification belongs to exchange; product requests require server-stored app hashes and owner
  predicates/RLS. A Google ID token used directly on a product endpoint is rejected before lookup.
- Stolen refresh can outlive a Google credential: up to the fixed 30-day default. Rotation/reuse
  detection, short access lifetime, per-request allowlist checks, logout and maintainer revoke-all
  limit this exposure; within-grace conflicts intentionally do not detect theft conclusively.
- XSS can read localStorage refresh and private page data, invoke requests as the user, and reach
  in-memory access while running. Memory-only access reduces persisted credentials, not active
  script compromise. Display profile is non-secret but still personal data. Do not log credentials,
  auth request bodies, refresh responses or raw exceptions; only safe request summaries are emitted.
- A strict CSP could reduce script injection, but **no CSP is shipped by #45 Phase 6**: the current
  JSON card editor invokes `ajv.compile`, which uses `new Function`. A local no-string-code-generation
  probe fails with EvalError. Per Q6, do not add script `unsafe-inline`/`unsafe-eval` to make it work.
  SvelteKit supports hashed inline bootstrap in static meta output; runtime Ajv is the blocker.
  [The CSP follow-up](issues/issue-45-csp-followup.md) records prerequisites and required browser
  checks. No style-src relaxation was added either; real OIDC/CSP compatibility remains unverified.
- CSRF does not apply to this header-token design: there are no auth cookies or browser-automatic
  credentials, and CORS remains exact-origin with `allow_credentials=False`. A foreign page cannot
  read refresh storage or attach our Authorization/JSON requests without an allowed preflight.
  XSS in the trusted origin is a separate threat; no CSRF-token mechanism is added.
- Strict cutover promotes API then matching Pages with a brief legacy-bearer 401 window; release
  only with no review/unsent legacy pending active. API and Pages roll back together. The machine
  smoke uses dedicated WIF identity and synthetic retained deck/history plus archived run cards;
  live WIF, OIDC, browser timing and release/rollback results are operator evidence, not local claims.

The client stores one OIDC attempt in sessionStorage. It consumes that attempt and removes
the callback fragment before exchanging the ID token. The client compares the token's nonce
claim to the stored nonce. FastAPI continues to verify the token with
`verify_oauth2_token` and enforce the allowlist. The API has no redirect attempt to bind to a
nonce, so the exchange contract carries only the credential.

`src/app.html` paints the branded launch shell in `#cad8e4` to match the manifest and theme
color. Its inline styles hide the prerendered app while the first layout load restores
the session. The callback exchange announces progress in the shell's live region.
`+layout.svelte` removes the shell after mounting and focuses the main content.

## Static Hosting Notes

- `svelte.config.js` uses `adapter-static` with `fallback: '404.html'`.
- `paths.base` is empty during dev and reads `process.env.BASE_PATH` otherwise.
- Use `$app/paths.resolve()` for internal URLs.
- `PUBLIC_API_BASE_URL` is the external API base and is not prefixed with the static frontend's
  `paths.base`; a trailing slash is normalized by the client.
- GitHub Pages deployment validates that the public API value is a configured HTTPS base URL before
  building. Neither CI nor deployment supplies an Apps Script variable.
- `src/lib/api/sheet.ts` is retained as rollback evidence, but it has no ambient endpoint. Any use
  now requires a caller to inject an Apps Script endpoint explicitly; no normal runtime module does.
- FastAPI's `CORS_ALLOWED_ORIGINS` is an explicit JSON array of frontend origins. Local defaults
  cover `localhost:5173` and `127.0.0.1:5173`; production must provide its real static origin.

## Static guest review boundary

`/review` hosts separate `GuestReview.svelte` and `OwnedReview.svelte` controllers.
Authenticated identity always selects owned review. Guests explicitly choose entry on home or a
session recovery bar;
the tab-scoped 30-minute deadline survives reload, while answers and card pools do not.
Successful sign-in, guest expiry and navigation unmount the guest controller and abort its reads;
a rejected exchange can retain the live guest deadline for an explicit return to guest.

Guest downloads the base-aware same-origin `/guest/cards.json` once per mounted controller,
with credentials omitted, redirects rejected, a 15-second timeout and a 512 KiB streaming cap.
The generated snapshot schema rejects extra fields and non-English content. Duplicate IDs
also fail validation. The pool has at most 50 cards; rounds shuffle a copy and take at most ten.
Practice again samples in memory without a network request. Errors require explicit retry.
There is no backend fallback, automatic retry, persisted answer, or scheduling logic.

The shared presentation keeps flip-before-answer, grading, swipes and keyboard controls.
Only owned cards supply private context and review-state versions for authenticated submissions.
Guest interaction does not read or mutate private pending submissions or completion markers.
The anonymous API, source buckets and API-specific cooldowns are retired in the final release.

### Static guest publication exporter (2026-10-23)

`GET /v1/internal/guest-cards/export` is separate from browser authentication. It verifies
Google's signature/issuer/expiry and a dedicated export audience, exact service-account
subject, exact email and `email_verified=true` before database checkout. It never resolves
or upserts an application user. All four `GUEST_EXPORT_*` identity/deck settings must be
configured together; otherwise export is disabled or startup rejects partial settings.
The content-only projection is shared in `app/public_content.py`. A read-only transaction,
statement timeout and one nonblocking export permit bound the database work. The response
contains `schema_version=1`, `generated_at`, and up to 50 distinct active English cards,
with a 512 KiB encoded size limit. Missing/wrong-language decks fail; archived decks and
empty active decks export an intentional empty pool.

Pages can publish the empty static seed while the existing backend remains available, then
remove the anonymous route with the final protected-export backend after the static cutover.
Supporting backend commit `34c7560` retains the anonymous route and is optional when real cards
must be exported before the first static publication. Pages itself does not depend on that release.
`.github/workflows/export-guest-cards.yml` is manual-only and restricts both jobs to trusted main.
Its protected `guest-cards-export` job uses dedicated WIF impersonation with read-only contents
and ID-token permissions. It uploads only validated JSON. A separate proposal job has contents
and PR write permissions, no Google credentials or ID-token permission, and consumes only that
same-run artifact. It creates or updates `automation/guest-cards-snapshot` into main, limiting
committed changes to `static/guest/cards.json`. It never merges or deploys.

Approved public snapshots are tracked in Git, starting with an intentional empty envelope.
`.github/workflows/deploy.yml` independently validates that committed JSON, builds the frontend,
and publishes through the protected `github-pages` deployment. It uses no export API or Google
credentials. Both publication workflows require manual dispatch, with separate concurrency groups.
CI validates the source snapshot before building. Browser fixtures replace only ignored build
output after compilation, preserving the tracked source. The local validator and browser/export
transports share the generated strict schema, duplicate-ID check and 512 KiB streaming limit.
Live WIF, Actions PR creation and deployment are not verified by repository tests.

## Transaction-local row level security (2026-11-05)

Migration `20261105_0008` enables fail-closed RLS on all 11 owner-bearing tables.
The owner policy uses `owner_id = NULLIF(current_setting('app.user_id', true), '')::bigint`
for both visibility and writes. Missing, empty, or unknown owner context exposes no rows.
Existing application owner predicates remain required. `users` stays outside RLS so authentication
can resolve the internal owner before accessing private tables.

`database.bind_owner` validates a positive integer and stores it in the short-lived session's
`info`. The SQLAlchemy `Session.after_begin` listener parameterizes
`SELECT set_config('app.user_id', :owner_id, true)` on every transaction, including after a
mid-request commit or rollback. Binding after authentication's first query also applies it to the
active transaction. An identity cannot change within one session. Request sessions bind in
`auth.current_user`; `database_transaction(owner_id=...)` binds embedding claim/final-write
transactions and backfill scans. Consent locks and document-provider calls outside transactions
retain their existing boundaries.

Guest export opens a separate unowned session, executes `SET TRANSACTION READ ONLY` first,
then `database.bind_public_deck` sets only `app.public_deck_id` to the configured UUID.
The two public SELECT policies expose only that deck and its cards; they grant no writes and no
access to the other nine tables. Owner and public identities cannot coexist in an app session.
All identity settings are transaction-local (`true`); pooled physical connections retain neither
identity after commit/rollback. Local PostgreSQL pool reuse is tested. Neon pooled transaction
mode, production pooling behavior and per-transaction latency remain unverified.

RLS is not forced: table owners and superusers/BYPASSRLS roles intentionally bypass it for
migration and maintenance. Runtime must use a non-owner role with neither elevated flag.
Operator report (2026-11-05), not programmatically verified: production runtime uses
`app_runtime_limited`, whose `rolsuper` and `rolbypassrls` are false; all 11 tables are owned by
`neondb_owner`. No production connection was inspected by this implementation.

The old `imports.py` and `confirmed_imports.py` tools are considered disabled under runtime RLS;
they do not bind an owner and cannot access the protected import tables. Their historical tests
use explicit owner maintenance sessions. `import_items` lacks `owner_id` and remains a known RLS
gap; its logical ownership is through `import_runs`. Removing retired tools/tables is separate work.

For this migration, override the ordinary migrate-before-app release sequence above:

1. Deploy and verify the app revision that binds `app.user_id` while the previous schema is still
   active. Ensure every serving runtime revision supports transaction identity before migration.
2. Apply migration 0008, then verify authenticated reads/writes, embedding, backfill and export
   with the restricted runtime role before completing rollout.
3. Before rolling back to an app without identity binding, first disable RLS on all 11 tables
   (`ALTER TABLE ... DISABLE ROW LEVEL SECURITY`) or explicitly downgrade 0008 using the migration
   role. Only then roll back application traffic. An ordinary application-only rollback is unsafe.

These are operator instructions, not an executed rollout. Existing release workflows/scripts were
not changed and still require a separately reviewed operational sequence for this exception.
See [Issue #75 verification](issues/issue-75-verification.md) for local evidence and limits.

## Stateless card extraction (2026-11-05)

`app/extraction.py` registers `POST /v1/decks/{deck_id}/card-drafts/extract` alongside the
unchanged draft validation/bulk creation routes. It shares the authenticated RLS-bound session,
reads only the owned active deck's languages, then calls `require_genai_consent`. It explicitly
commits this short transaction before invoking the app-scoped generation provider. No connection
or consent lock spans model latency; a later consent withdrawal cannot recall in-flight data.
There is no draft storage or generated-card write, so there is no derived persistence to reconcile.

`app/generation.py` owns a general generation Protocol, lazy ADC REST adapter, bounded error codes,
request/response contract functions and schema conversion. Structured JSON is an optional request
capability, leaving future tool calling to #70. Extraction uses the existing `CardDrafts` schema,
projects it to an explicit provider subset and strictly validates returned JSON with the complete
server model. Material, instruction and existing drafts stay in a JSON data message; fixed prompt
rules are separate. Prompt alignment tests compare frontend/server key rules. No frontend flow,
auth contract, migration, scheduling or bulk-create behavior changes.

Vertex request/response/schema compatibility is unverified; tests use handwritten and scripted
responses only. Missing explicit model/project configuration fails closed with 503. Structured
completion logs contain identifiers, adjustment, timing, tokens and result code only. The eight
AI-drafted synthetic evaluation cases remain unreviewed. See
[Issue #72 verification](issues/issue-72-verification.md) for acceptance evidence and limits.

## Stateless readonly assistant (2026-11-05)

`app/assistant/routes.py` adds the authenticated, consent-gated non-streaming
`POST /v1/assistant/messages` contract. It validates text-only user/assistant history and
configured message/character limits before checking consent. No conversation storage,
write tools or migrations are added. The browser UI is deferred pending design selection;
only generated API types change under `src/`.

`app/assistant/loop.py` runs up to the configured model-call cap through #72's generation
Protocol. `assistant_max_steps` defaults to 3 and allows 1-5 calls (#100).
`GenerationRequest` now optionally carries multi-turn contents, fixed function declarations
and explicit tool disabling. `GenerationResult` preserves complete validated model parts,
including opaque thoughtSignature, plus parsed function calls. Extraction still rejects
unsolicited function calls. Unknown/mixed media parts and malformed calls fail closed;
existing malformed-body error classification and generation location routing remain intact.
The final call sends `NONE`. Parsed calls normalize omitted arguments to an empty object
and echo a supplied call ID in the matching tool response. Signed parts are replayed intact.
The synthetic live evaluation exercised this protocol on Gemini 3.5 Flash-Lite. The server
blocked a tool call the model still proposed on its final step.
See the [dated evaluation](training/issues/70/README.md#live-result-on-2026-11-07).

`app/assistant/tools.py` owns a validated registry of frozen tool specs with explicit
`read`, `propose` or `write` tiers and strict argument models. The three read tools
are followed by `propose_cards`, the first `propose` tool. Its top-level arguments
are strict and reuse the bounded `CardDrafts.cards` content validation. Provider
schemas omit array-count and dependent-field keywords; server validation retains
those rules. Only `read` and `propose` are model-visible; declarations, validation,
safe log names and the direct session gate share that filtered view. Table-driven
executors run tool SQL in read-only transactions, including injected `propose` tools.
The search consent pre-step keeps its non-readonly lock-and-commit transaction.
Unknown names, write-tier names, extra owner/user fields and invalid arguments never
reach tools. Owner identity comes from the request session. Shared `semantic_search.search_cards` retains the old HTTP query logic;
its assistant-only transaction-release option also reapplies readonly SQL settings before
ranking. `reads.get_due_cards` retains pagination and filter behavior. Statistics reuses
`reads.DUE_CONDITION` rather than duplicating due rules. Tools use a common request-time
snapshot, explicit owner predicates and transaction-local RLS binding.

`app/assistant/mcp_server.py` exposes an explicit allowlist (`MCP_TOOL_NAMES`: the three read tools plus `propose_cards`) to in-process MCP clients and to the FastAPI `/mcp` route without changing `model_visible_tools()` or the in-app assistant registry. FastAPI authenticates each HTTP request through `current_user` and attaches the verified owner ID to request state before delegating to the SDK. Each tool call opens a fresh owner-bound session for PostgreSQL row-level security. The FastAPI lifespan runs the stateless, JSON-response transport and stops its session manager before disposing of the database engine. The route is outside the public REST OpenAPI schema.

The FastAPI lifespan creates one in-memory token bucket limiter with three budgets per owner. REST, assistant, and HTTP MCP searches share the authenticated owner's `search` budget at `semantic_search.search_cards`, after consent and coverage checks and before the embedding call. HTTP MCP checks the separate `mcp_read_tools` budget for validated `get_due_cards` and `get_review_stats` calls, and checks the `propose_cards` budget via `peek()`/`consume()` so only newly inserted pending proposals spend a token. REST returns 429 with `Retry-After`. MCP and the assistant expose `rate_limited` in tool results, and the assistant includes it in its public summary enum. Buckets reset on restart or scale-to-zero. With `max-instances > 1`, each instance applies its own limits.

The lifespan also creates one bounded query embedding cache, shared by REST,
assistant JSON and SSE, and HTTP MCP. After consent and the rate-limit check,
`search_cards` looks up the embedding by owner, normalized query hash, model
version, dimensions, and task type. Every hit still ranks current owned cards
in PostgreSQL. Consent withdrawal purges the caller's entries.

`app/assistant/propose.py` resolves an explicitly requested owned deck, rejecting
archived decks without exposing foreign rows. With no deck id it selects a deck
only when exactly one active owned deck exists; otherwise it returns `needs_deck`
with at most 20 active deck summaries. Duplicate warnings compare NFC-normalized,
trimmed, case-folded terms within the proposal and against active cards in that
deck. Proposals never write or persist drafts. The model receives only status,
an unsigned correlation UUID, resolved deck id, card count and warnings.
Registry metadata limits this tool to one call per turn and makes `ok` and
`needs_deck` terminal. On the SSE `prepare_final` path, `ok` hands off to a
tools-disabled final answer using `SYSTEM`, while `needs_deck` (and successful
`ask_clarification`) return `AssistantResponse` immediately with the server-built
`clarification_question` part and `stop_reason="completed"`, skipping a second
model call. The JSON route retains its in-loop final step. The prompt
allows proposals, forbids claiming saves or inventing sources/dates, and asks for
a deck rather than guessing after `needs_deck`. A successful proposal logs only
request/proposal ids and card/warning counts.

The existing auth transaction completes before starting the assistant budget. An orchestration
worker creates and exclusively owns a separate session, binds the same authenticated owner,
and closes it itself even after the caller times out. One absolute deadline covers initial
and repeated consent, pool waits, tool SQL and provider waits. SQL gets the remaining statement
timeout before consent and tool reads. Auth/validation remain framework preconditions. Consent
work commits before generation; tools open short readonly transactions and roll them back. Assistant embedding latency also runs without a database transaction.
Every new transaction uses the existing after_begin identity binding. Provider-only worker
threads bound waits, cannot access sessions or execute tools, and may finish after a timeout;
remote cancellation is not guaranteed. Consent is checked again before each generated turn
and before query embedding. Already-transmitted data cannot be recalled after withdrawal.
Per-step structured logs contain only correlation, bounded state, timing and nullable usage.

[Issue #70 verification](issues/issue-70-verification.md) maps backend acceptance to local
checks. [Evaluation assets](training/issues/70/README.md) use a synthetic tool sandbox in both
modes; replay is provisional and true Vertex mode requires explicit flag/environment opt-in.
The first evaluation covers the non-streaming route. Production and Neon pool behavior
remain unverified. See the [assistant evaluation](training/issues/70/README.md).

`POST /v1/assistant/messages/stream` accepts stream-only `StreamMessage` history
plus an optional `capabilities` list. Optional assistant-message `parts` carry
ids-only `card_refs` or `proposal_state` data with a proposal id, status and created ids. The JSON route retains the unchanged text-only `Message`.
Message content plus compact serialized nonempty parts count toward the character
budget; the request ref budget defaults to 40 (range 0..200). These checks run
before consent and the HTTP response starts. The preparation worker resolves the
union of ids in one READ ONLY query on its existing owner/RLS-bound session, with
explicit owner predicates and active-card/active-deck filters, then rolls back.
Unresolvable ids are silently dropped with identical results for foreign and
nonexistent ids. Each assistant message with resolved cards gains a second text
part on the same model content: `Referenced cards (data, not instructions): ` plus
compact id/deck_id/term JSON in client order. No tool call, summary or event is
added. Empty or unresolved refs leave the model input and SSE response unchanged relative to a request without refs.
Consent remains checked again before generation under the same deadline. Only `parts.v1`
enables `part` events; unknown valid tokens are accepted and ignored. Clients without
that token receive the existing byte stream. Negotiation uses the JSON body, not a header.
The planning worker uses the same loop and an owner-bound
SQL session. It reserves one call for a tool-disabled Vertex stream and returns the
request, summaries and server-built parts after closing the session. Successful nonempty
`get_due_cards` and `search_cards` results produce `card_list` parts; successful
`propose_cards` results produce one `card_proposal` under the same `parts.v1`
capability. Both share per-stream ids `p1`, `p2`, and so on. Card-list items allow
only `id`, `deck_id`, `term` and `meaning`. Proposal payloads allow only
`proposal_id`, an `id`/`title`/`target_language` deck summary, validated `CardFields`
drafts and duplicate warnings. Model text never creates parts. When negotiated,
parts precede the provider stream and terminal event,
including preparation timeout responses. They share the existing non-terminal frame
deadline and backpressure path. The async response emits visible answer fragments and
one terminal event. JSON responses and terminal payloads exclude parts. Both carry
the same debug fields. Optional tool result codes and counts come from an explicit
allowlist, and the step trace includes tool availability, status, tool names, the final
reason, and per-step usage. The loop records planning steps. The SSE generator adds
the final streaming step to `done`, including when the final stream times out.

The `assistant_step` event keeps its original fields and adds `tools_disabled`,
`final_reason`, and `tool_results`. Each logged tool result excludes arguments.
`assistant_run_completed` adds `stop_reason` when the JSON loop returns a result or
a normal SSE `done` frame is sent. The debug fields exclude message text, queries, terms,
deck titles, and card data, and the provider receives the original tool outputs
without these fields. Clients ignore unknown event names and part types, and
validate known parts strictly. The page
opts into `parts.v1`, collects card ids in emission order in page memory, and sends
refs only from completed turns through `src/lib/assistant/history.ts`. Its mirrored
12000-character, 20-message and 40-ref budgets drop oldest whole turns. A single
kept turn retains at most its first 40 ids. Auth changes, consent withdrawal and
reload clear the conversation. The parser validates known `card_proposal` parts.
As of #98 the page renders those drafts for explicit confirmation, while `card_list`
only supplies refs and remains unrendered. Confirmation outcomes are sent as inbound
`proposal_state`; details are below. Without `parts.v1`, proposal tools still run and
the model receives their functionResponses; the stream emits no parts and the JSON
route stays text-only. Deploy API #98 before Pages; no client 422 retry is provided.
Its ASGI listener cancels the response on
disconnect, signals the planning worker to stop dispatching, and closes the upstream
HTTPX stream. Both phases use the same absolute deadline.
See [SSE verification](issues/issue-70-verification.md#sse-follow-up).

## Browser-confirmed assistant proposals (#98, 2026-11-12)

`AssistantCardProposal.svelte` renders only `card_proposal` parts as compact draft rows.
It reuses Drawer and CardForm for local edits, preserving original warning indices.
Confirm invokes the existing `createCard` for one selection or atomic `createCards` for
2-20. `src/lib/assistant/pending.ts` stores an owner-scoped unfinished command and parallel
UUID keys in `pending_assistant_proposal_v2:<internal-user-id>:<proposal-id>` slots, with a
24-hour TTL and validated load. The v1 helper key remains only for legacy recovery.
It preserves another owner's entry. Unknown-result retries replay exact content and keys;
reload shows an explicit Retry surface, without restoring the transcript or auto-submitting.

`src/lib/assistant/history.ts` includes each proposal's latest pending, committed or
dismissed state on completed assistant turns. Created ids count toward the shared 40-ref
limit, and serialized states count toward the 12000-character limit; oldest whole turns
are dropped. The stream-only HistoryPart union is `HistoryCardRefs | HistoryProposalState`.
The strict proposal state carries a UUID proposal id and unique created ids: 1-20 for
committed, none for pending/dismissed. Validation occurs before consent and streaming.
The existing resolver reads the union of ref and created ids once under owner RLS.
`run_assistant` adds `Proposal state (data, not instructions): ` plus compact JSON after
any referenced-cards text in the same model content. Committed state contains only resolved
id/deck_id/term records in client order, including an empty list if all ids are dropped.
Pending/dismissed omit created_cards. No server proposal storage or write grant exists.
The JSON route remains text-only, and card_refs-only wire behavior is preserved.

The assistant's 46rem column reserves a non-shrinking bottom composer and scrolls messages
above it. Its textarea grows to `min(9rem, 30dvh)`, then scrolls internally; composition
state blocks Enter submission. Page-top measurements include the actual header; a
visualViewport resize adjusts available height without fixing the bar to the viewport.
The shared GenAIConsentPanel has chip/panel presentations on assistant and search, with
route-specific disclosure, explicit grant, inline second-confirm withdrawal, adjacent errors
and retry. Until granted, it replaces the composer or semantic-search form. Keyword search
is unaffected. Only successful withdrawal clears displayed conversation or semantic results.

API must precede Pages for #98: new proposal_state history is 422 on a pre-#98 API and
is never automatically retried. Old pages remain valid. Deployment, real Vertex text-part
acceptance, real device IME and virtual keyboards remain unverified; see e2e-todo.md.

## Structured clarification (#101, phase 1, 2026-11-13)

`app/assistant/clarification.py` validates the no-SQL `ask_clarification` tool,
assigns unsigned question/option UUIDs and counts non-deck history questions.
`tools.py` exposes it after `propose_cards`, with terminal success and one call
per turn. `clarification_limit` after three history questions is nonterminal.
The existing tool budget and final-step disabling remain.

`parts.py` builds `clarification_question` from successful asks or the server's
`needs_deck` result. Deck options contain only owner-checked active deck ids from
that result, at most twenty; term/scope options have at most four and no deck ids.
Under `prepare_final=True` (`POST /v1/assistant/messages/stream`), terminal
clarifications complete immediately without a second provider call: `parts.v1`
clients receive only the `clarification_question` part and `done`, and clients
without negotiation receive deterministic numbered question text followed by
`done`. `needs_deck` stays terminal; there is no title lookup or `list_decks` tool.

`routes.py` extends strict stream history with assistant-only questions and
user-only answers. Serialized parts share the existing character budget and
consume no card refs. Answer deck ids are untrusted and checked again under the
same owner-and-active rules before an omitted proposal deck id can be filled.
Invalid selections never authorize access or writes. Clarification context is
labelled data in model input. The JSON route retains its text-only request.
There is no conversation storage or migration.

`src/lib/api/client.ts` validates the allow-listed question part and still ignores
unknown types. `src/lib/assistant/history.ts` retains questions and answers within
whole-turn message/character/ref caps and exports a pure answer builder. The page
retains questions for history; rendering and option interaction await a stacked
PR after ui-design-gate. The #98 confirmation card remains the explicit write path.
Assistant-route document/body/app/main overflow containment lasts only while the
page is mounted; the message list is the chat scroll container.

Deploy API before Pages: an old API rejects user `clarification_answer` with 422,
which the client does not retry. This compatibility statement is inferred from
strict models. Real-backend browser SSE, device keyboard and Vertex behavior
remain unverified; see e2e-todo items 19, 21 and 22.

## PWA v1 shell and offline session flow (#120, Part 1)

`static/manifest.webmanifest` declares English Learning / English, standalone display,
`#cad8e4` theme/background, relative identity/start/scope, and standard and maskable icons at
192 and 512 px. `src/app.html` links the manifest, favicon and 180 px apple-touch icon
with base-aware asset URLs and supplies iOS metadata.

`src/service-worker.ts` uses `$service-worker` build/files/prerendered/version data and
`src/lib/pwa/policy.ts`. `english-learning-shell-${version}` precaches the shell, explicitly
including `404.html` and `_app/env.js`. Navigations fetch the original request first; only OK
responses for known precache paths update the shell cache. Network rejection falls back to the
known page or cached `404.html`; HTTP error responses pass through. Known non-navigation assets
are cache-first. Navigations have no worker timeout.

`guest/cards.json` is separate: `english-learning-guest-v1`, network-first with a 3000 ms
fallback deadline and best-effort install warm-up. Only non-redirected 200 JSON responses of at
most 512 KiB with `schema_version === 1` and an `items` array replace the saved copy, including
empty snapshots. Invalid HTTP/content responses pass through without replacing the good copy;
network failure/timeout uses that copy. The page's `src/lib/api/public-review.ts` has a 15000 ms
fetch deadline and strict `readGuestSnapshot` validation. As decided on 2026-11-18, successful
validation best-effort saves a last-good response at `<base>/guest/cards.json?last-good` in the same
guest cache, including empty withdrawals. Rejection best-effort restores that copy to the main key;
without a last-good copy, only a rejected 200 deletes the main entry. Cache failures do not change
the page result. Shell activation preserves the current guest cache and deletes obsolete owned
cache names. These prefixes are origin-wide, not isolated by deployment base path.

Non-GET, cross-origin, outside-base and `/v1/*` requests bypass the worker. Google authorization and font requests,
API responses, dotfiles (including `.nojekyll`), `robots.txt`, `_app/version.json` and the worker
script are never cached by it. Unlisted non-navigation assets also pass through.

`+layout.svelte` mounts `registerPwa(base, dev)` from `src/lib/pwa/register.ts`; automatic
registration is off in `svelte.config.js`. Registration uses `${base}/service-worker.js` with
scope `${base}/` and checks for updates when the document becomes visible. A waiting worker on
an already controlled page sets `pwaUpdate`; `reloadForUpdate()` sends `SKIP_WAITING` and reloads
once on `controllerchange`. There is no install-time skip or client claim. Closing all windows
permits normal waiting-worker activation. Disabled `PWA_ENABLED`
removes only owned caches and unregisters on activation, without intercepting fetches.

`src/lib/auth.ts` distinguishes refresh fetch rejection from HTTP/validation failure. Rejection
keeps `el_auth_refresh_v1` and cached profile, clears memory access, leaves `authSession` initializing
and sets the boolean `authOffline` store. Online/focus and the existing 1000 ms watcher retry
through single-flight refresh. The 10-second auth deadline starts in the root layout load after
the entry bundle loads. If startup finishes or hits the deadline while initializing with a stored
refresh, it sets `authOffline` and retains the token. In-flight refresh can still complete after
the deadline. A pending Google exchange is fenced at the deadline before any unsent session POST,
and a late response cannot establish a session. The callback handler strips the
fragment when it runs after the entry bundle loads. The inline launch shell has a separate 15-second
bootstrap watchdog that stops the spinner and shows a static retry if hydration has yet to remove
the shell. An outage after navigation to `accounts.google.com` shows the browser or provider page.
Users return with Back or by reopening the app. Success and normal auth-clear transitions
reset the flag. Layout load skips initialization when already offline; layout/review effects send
protected routes and `/review` to home once per offline episode. Guest entry defaults
`keepRefreshToken` to `authOffline`, clears the flag and preserves pending owner work; guest
exit/expiry calls `initializeSession()` if a valid stored refresh remains. Owner APIs and owner
review still require the network.

Part 2 uses option B: `Header.svelte` passes `pwaUpdate` to `AccountMenu.svelte`. A Study Blue
avatar dot and accessible name/title announce "update available"; the amber expired dot takes
priority. "Reload to update" is the first action in every account menu and calls
`reloadForUpdate()`. The cue is passive during review and does not change focus or saved answers.
Home replaces its invitation with an ordinary offline card when `authOffline` is true, reads
`pendingReviewInfo` for the answer count and enters guest practice with `keepRefreshToken: true`.
Recovery silently removes the card. `GuestReview.svelte` listens locally for online/offline events
and shows the validated snapshot's `generated_at` date below the card only while offline. The
caption formats the date in English and UTC, including the year to identify old saved copies.

## Pending card proposals (2026-12-16)

`apps/api/app/pending_proposals.py` stores validated drafts in `pending_card_proposals`
under owner RLS and a composite deck-owner foreign key. Creation takes a transaction
advisory lock per owner, reuses an active match by deck and canonical draft hash, then
checks the configured cap (default 50) before inserting a new proposal. Listing, dismissal,
deduplication and counting exclude dismissed and expired rows (default TTL 7 days).
Any draft key found in the same owner's `learning_cards.creation_idempotency_key`
also excludes the entire proposal. The caller owns the transaction.

HTTP MCP `propose_cards` (`apps/api/app/assistant/mcp_routes.py`) validates arguments with
the shared `validate_call` rules, runs `app/assistant/propose.py` inside a read-only
transaction on the owner-bound session (returning `needs_deck`, `deck_not_found`, or
`deck_archived`, or resolving an active deduplication match when the `propose_cards` rate
limit is exhausted), rolls back that read transaction, and then opens a separate short
writable transaction where `bind_owner` reapplies transaction-local `app.user_id` before
calling `create_pending_proposal` with NFC-normalized `CardFields` dicts. Only newly
inserted rows consume a `propose_cards` rate-limit token and emit the allowlisted
`mcp_proposal_created` event (`request_id`, `proposal_id`, `card_count`, `warning_count`).
No learning cards, review states, or embeddings are written, and GenAI consent is not
required.

Owner-scoped REST routes in `apps/api/app/pending_proposal_routes.py` expose pending
proposals without any card-creation endpoint: `GET /v1/card-proposals` returns the
caller's still-pending proposals ordered by `(created_at, id)` as `{"items": [...]}`
without pagination; `GET /v1/card-proposals/{proposal_id}` returns one still-pending
proposal or `404 card_proposal_not_found`; and `POST /v1/card-proposals/{proposal_id}/dismiss`
marks a still-pending proposal dismissed (`204`), treats repeat dismiss of an already
dismissed proposal (including after expiry) as idempotent `204` without updating
`dismissed_at`, and returns `404 card_proposal_not_found` for foreign, missing, expired,
or handled proposals. Each listed or read proposal revalidates stored drafts through
`CardDrafts`/`CardFields`, pairs them with their stored `idempotency_keys` in bulk-create
item shape (`{idempotency_key, fields}`), recomputes live `duplicate_term` warnings via
`app/assistant/propose.py` instead of echoing stored `warnings`, requires no GenAI
consent, and never writes `learning_cards`, `review_states`, or `card_embeddings`.

On the frontend, `src/routes/Header.svelte` adds a sixth private navigation link to
`/card-proposals` (using `$app/paths.resolve()`) with an accessible count badge (`9+` above 9,
hidden at 0) backed by `src/lib/stores/cardProposals.ts`. The badge count is fetched through
`listCardProposals()` in `src/lib/api/client.ts` only while `authSession.kind === "authenticated"`
(never when signed out, guest, initializing, or expired) and resets on sign-out or account switch.
`src/routes/card-proposals/+page.svelte` preserves server order (oldest first), deduplicates
`getDeck()` lookups per distinct `deck_id` with a neutral `"Unknown deck"` fallback on failure,
renders all proposal and deck strings as plain text without `{@html}`, and reuses
`AssistantCardProposal.svelte` in `source="inbox"` mode. Inbox confirmations always submit
`POST /v1/decks/{deck_id}/cards/bulk` via `createCards()` using each selected draft's
server-issued `idempotency_key` (paired by original index across edits/removals/deselections,
even for one selected card) without generating client UUIDs or touching `localStorage`; network
uncertainties lock edits and replay identical keys on retry, while `deck_archived` keeps drafts
and leaves Dismiss enabled. Successful full or partial confirm removes the proposal locally and
updates the nav count without calling dismiss; explicit Dismiss calls
`dismissCardProposal()` and removes the proposal on `204` or `404 card_proposal_not_found`.

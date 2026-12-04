# Development Memory

Last updated: 2026-11-04

## Instruction Ownership

Maintain each instruction in its owning source and link to it from task entry points:

| Concern                                                                                               | Owning source                                                                       |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Repository-wide product constraints, trust boundaries, task routing, and change-to-check requirements | [`AGENTS.md`](../AGENTS.md)                                                         |
| Current product behavior and recorded deployment status                                               | [`project-memory.md`](project-memory.md)                                            |
| Source layout, data flow, and integration boundaries                                                  | [`architecture.md`](architecture.md)                                                |
| Durable technical decisions and known follow-up areas                                                 | [`decisions.md`](decisions.md)                                                      |
| Setup, environment variables, command usage, and CI behavior                                          | This file; [`apps/api/README.md`](../apps/api/README.md) for API command details    |
| Training context loading, coaching modes, and task closure                                            | [`full-stack-training-coach`](../.agents/skills/full-stack-training-coach/SKILL.md) |
| Issue-first rule, untrusted issue and PR text, maintainer-approval list, and merge authorization      | [`AGENTS.md`](../AGENTS.md#issue-first)                                             |
| Agent stage order from an idea through maintainer merge                                               | [`agent-workflow.md`](agent-workflow.md)                                            |
| Rewriting an idea and adding `ai-ready` only after maintainer confirmation                            | [`issue-enhance`](../.agents/skills/issue-enhance/SKILL.md)                         |
| GitHub pull-request review comments                                                                   | [`review-pr`](../.agents/skills/review-pr/SKILL.md)                                 |
| Implementing one approved issue, including red-first tests and stop conditions                        | [`implement-from-issue`](../.agents/skills/implement-from-issue/SKILL.md)           |
| Design options before a visible UI change                                                             | [`ui-design-gate`](../.agents/skills/ui-design-gate/SKILL.md)                       |
| Commands from package.json and CI, plus how to report them                                            | [`verify`](../.agents/skills/verify/SKILL.md)                                       |
| Codex planner, worker, and reviewer handoffs and PASS/FAIL verdicts                                   | [`codex-subagents.md`](codex-subagents.md)                                          |
| Active training milestone, evidence limits, and next action                                           | [`training/project-memory.md`](training/project-memory.md)                          |
| Detailed verification evidence and historical checkpoints                                             | Linked training issue artifacts and relevant weekly-log excerpts                    |

Root instructions apply across tasks. The training skill is loaded for training, coaching,
roadmap, milestone, retrospective, or project-evidence work; ordinary coding does not require
that workflow. Keep its detailed closure procedure in the skill rather than duplicating it
in root instructions. Issue stage order lives in [`agent-workflow.md`](agent-workflow.md).
Link to the owning source in the table above instead of copying the merge rule or the
GitHub review-comment procedure.

Add a directory-local `AGENTS.md` when a source subtree needs additional conventions. Create a
skill when a recurring task needs a reusable method and observed agent failures justify that
guidance. Do not create skills merely to categorize frontend/backend files or list commands.
Enforce mechanically checkable requirements through scripts and CI. When authoring or changing
a skill, use baseline and guided scenarios as required by `superpowers:writing-skills`.

## Commands

### Frontend

- Install dependencies: `npm install`
- Start dev server: `npm run dev`
- Build static output: `npm run build`
- Preview build: `npm run preview`
- Type/Svelte validation: `npm run check`
- Frontend contract/component tests: `npm run test:frontend`
- Critical local browser tests: `npm run test:browser`
- Export FastAPI OpenAPI, card-draft JSON Schema, and frontend TypeScript: `npm run api:generate`
- Regenerate and fail if committed API artifacts drift: `npm run api:check`
- Format all files: `npm run format`
- Lint and formatting check: `npm run lint`
- Check changed-file formatting and ESLint: `npm run lint:changed -- <base-ref>` (defaults to `HEAD`,
  includes staged/unstaged changes and untracked files).

### API

Run API commands from `apps/api/`. See [`apps/api/README.md`](../apps/api/README.md) for the
canonical verified command reference.

- Synchronize locked dependencies: `uv sync --locked`
- Start development server: `uv run uvicorn app.main:create_app --factory --reload`
- Run unit tests: `uv run pytest tests/unit -q`
- Run PostgreSQL integration tests when a local database is available:
  `RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration -q`
- Upgrade the development database: `uv run alembic upgrade head`
- Inspect the current migration: `uv run alembic current`
- Revert the latest development migration: `uv run alembic downgrade -1`
- Lint: `uv run ruff check .`
- Check formatting: `uv run ruff format --check .`
- Inspect eligible embedding work without a provider call:
  `uv run python -m app.embedding_backfill --owner-id OWNER_ID --limit 100 --dry-run`
- After setting `VERTEX_PROJECT_ID` and (if needed) `VERTEX_LOCATION`, run one bounded owner
  page: `uv run python -m app.embedding_backfill --owner-id OWNER_ID --limit 100`.
  Pass the returned `next_cursor` to `--cursor` to continue. When it becomes null, restart
  without a cursor after retry delays; `--retry-exhausted` explicitly revisits exhausted rows.
  One invocation processes at most 500 cards or 30 minutes. Only safe outcome counts and a
  resume cursor are printed. Never run against private cards until the deployment provider
  identity and data-handling gate in Issue #38 is approved.
- Build the locked non-root API image from the repository root:
  `docker build --tag english-learning-api:local apps/api`
- Verify its user, liveness, and graceful shutdown from the repository root:
  `bash apps/api/scripts/verify_container.sh english-learning-api:local`

Start the local PostgreSQL 17 plus pgvector 0.8.6 service from the repository root with
`docker compose up -d --wait postgres`. Inspect it with `docker compose ps` and stop it with
`docker compose stop postgres`.

Migration downgrades are exercised for local development and recovery verification. A production
deployment must use a separately reviewed forward/backward-compatible rollout and rollback plan.
PostgreSQL integration tests are explicitly opt-in and never fall back to SQLite.
The API image contains Alembic, but the web process never runs migrations implicitly. Deployment
must run `alembic upgrade head` once as an explicit pre-deploy job and stop before shifting traffic
if that command fails.

## Environment Variables

Public SvelteKit/deployment configuration uses these variables:

- `PUBLIC_API_BASE_URL`: FastAPI origin/base URL used by review and deck/card management. It is
  independent of the static frontend's `paths.base`; omit the trailing slash (a trailing slash is
  normalized).
- `PUBLIC_GOOGLE_AUTH_CLIENT_ID`: Google OAuth web client ID for OIDC sign-in.
- `PUBLIC_EMAIL_WHITE_LIST`: comma-separated allowlist used by the existing browser sign-in UX
  precheck and passed to the production API as `GOOGLE_ALLOWED_EMAILS`. The precheck can reject
  a sign-in locally; it cannot authorize a caller. The backend independently enforces its allowlist
  at human exchange, refresh and every access request.

Because these are `PUBLIC_` vars, they are bundled into browser code. Do not store secrets in them.
Copy `.env.example` to an ignored `.env` for local frontend development and replace its placeholders.

Production static builds may also need:

- `BASE_PATH`: base path for GitHub Pages-style deployments, consumed by `svelte.config.js`.

The deployment workflow rejects a missing public variable and requires `PUBLIC_API_BASE_URL` to be
an HTTPS URL without credentials, a query, or a fragment. Google Apps Script is no longer a frontend
build variable. The unused legacy wrapper remains source evidence only and requires callers to
inject an endpoint explicitly; normal runtime code does not import it.

The API accepts these server-side variables:

- `APP_ENV`: `local`, `test`, or `production`; defaults to `local`.
- `LOG_LEVEL`: supported Python log level; defaults to `INFO`.
- `DATABASE_URL`: secret SQLAlchemy URL using the `postgresql+psycopg` driver. The local default is
  disposable and rejected in production.
- `DATABASE_CONNECT_TIMEOUT_SECONDS`: integer from 1 through 10; defaults to `2`.
- `GOOGLE_OAUTH_CLIENT_ID`: server-side audience used to verify Google ID tokens. It must match the
  frontend's Google web client ID.
- `GOOGLE_ALLOWED_EMAILS`: comma-separated allowlist enforced after Google verifies the token email;
  empty is allowed locally and production requires an explicit list.
- `VERTEX_PROJECT_ID`: optional Google Cloud project ID. When absent, provider-backed embedding work
  is disabled and semantic search reports that it is not configured.
- `VERTEX_LOCATION`: Vertex AI region for embedding requests; defaults to `us-central1`.
- `CORS_ALLOWED_ORIGINS`: JSON array of exact browser origins, for example
  `["http://localhost:5173","http://127.0.0.1:5173"]`. Wildcards, paths, credentials, duplicates,
  and an empty list are rejected; production must set an explicit value.

These API values are server-side and must never use the SvelteKit `PUBLIC_` prefix. A local
`apps/api/.env` is optional and ignored by Git; `.env.example` contains only disposable defaults.

## Production Candidate Release

Issue #26 targets Cloud Run in `asia-southeast1` with Neon PostgreSQL in AWS Singapore. Use
`deploy/cloud-run/release.env.example` for nonsecret release configuration and follow
`doc/training/issues/issue-26/runbook.md` for provisioning, migration, candidate smoke checks,
promotion, and rollback. Database URLs belong only in their separate, version-pinned Secret
Manager secrets; do not add them to the release environment file.

Use `doc/training/issues/issue-26/github-gcp-neon-maintenance.zh-TW.md` when changing GitHub
Environment Variables, WIF, service accounts, IAM bindings, Secret Manager resources, or Neon
roles. It maps each identity and variable to the publish, migration, and candidate workflows.

The release script runs migrations through a single-task Cloud Run job, then creates a tagged
candidate revision with zero production traffic. The smoke script checks `/health/ready` before
promotion because Cloud Run supports startup and liveness probes but has no readiness-probe deploy
setting.

Three protected manual workflows publish the immutable commit-tagged image, migrate production, and
deploy a zero-traffic candidate. They share a concurrency group and must use the same selected ref.
They require OIDC-based Google authentication and a protected `production` GitHub environment. The
GitHub runner never receives `DATABASE_URL`; the migration job and API revision read separate direct
and pooled Neon URLs from Secret Manager through their own runtime identities.

To enable Vertex-backed generation on the API candidate, set `VERTEX_PROJECT_ID` and
`GENERATION_MODEL` as nonsecret variables in the protected GitHub `production` environment.
Set `GENERATION_LOCATION` if the model uses a separate endpoint such as `global`. The workflow
passes configured generation values to the revision. Without a generation location override,
the API uses `VERTEX_LOCATION`, which also controls embedding requests.

### App-session release smoke (issue #45)

**Smoke API candidate** uses two WIF identities: the existing deploy SA resolves the zero-traffic
candidate; a dedicated `el-release-smoke@<project>.iam.gserviceaccount.com` mints the smoke ID
token. The maintainer sets `RELEASE_SMOKE_AUDIENCE` (`https://<api-host>/release-smoke`),
`RELEASE_SMOKE_SUBJECT` (the SA's numeric unique ID), and `RELEASE_SMOKE_EMAIL` (that SA email)
in the protected `production` environment. All three must be configured together; the audience
must differ from `GOOGLE_OAUTH_CLIENT_ID` and `GUEST_EXPORT_AUDIENCE`. Only placeholders belong
in documentation. The deploy workflow passes these settings to the candidate.

Grant only `roles/iam.workloadIdentityUser` impersonation on this smoke SA to the exact trusted
WIF principal. Restrict mappings/conditions and the binding to the numeric repository/owner IDs,
`ref=refs/heads/main`, `.github/workflows/smoke-api-candidate.yml@refs/heads/main`, and the
`production` environment subject. An environment subject alone does not prove main. Reuse the
existing `GCP_WORKLOAD_IDENTITY_PROVIDER` only if it supports these restrictions without
broadening deployment trust. The smoke SA has no database, Secret Manager, deployment or
project-wide role. Do not use a key, a human token, the export SA or the deployment SA for smoke.
The maintainer performs any IAM changes; repository checks do not provision resources.

The workflow has no token input. It masks its freshly minted ID token, exchanges it for app
tokens, checks owned reads, creates/reviews/replays/archives its own synthetic card, checks
refresh rotation/reuse and logout, and proves direct Google bearer rejection. The fixed
`Release smoke (synthetic)` deck and its review events persist; each run's card is archived.
No GenAI consent is granted and no Vertex request runs. Do not paste an operator token or rely
on a naturally due human card. Script output contains only safe statuses, booleans and counts.
A failed run must be investigated before promotion, including failed best-effort archival.

Optional `AUTH_ACCESS_TTL_SECONDS`, `AUTH_REFRESH_IDLE_TTL_SECONDS`,
`AUTH_REFRESH_ABSOLUTE_TTL_SECONDS` and `AUTH_REFRESH_REUSE_GRACE_SECONDS` production variables
are appended to the deploy environment string only when nonempty. Otherwise the app defaults
apply: 900, 604800, 2592000 and 10 seconds respectively. Removing a variable omits that setting
from the next candidate; no empty numeric value is sent. API settings validation remains the
bounds check.

Release when no review is in progress and no old pending answer remains: publish the image,
run the additive migration first, deploy the zero-traffic candidate, run machine smoke, promote
API, immediately deploy Pages for the same commit, then manually verify real OIDC sign-in,
reload/refresh, assistant reply, one review, sign-out and account change if available. This is a
strict cutover: old Pages gets 401 until the matching new Pages build is live/reloaded; there is
no dual-bearer flag. Machine smoke does not replace the interactive Google check. Release is
complete only after both have passed on the actual release.

Rollback moves API traffic to the recorded compatible revision and redeploys Pages from the
previous commit together. The old API ignores auth tables; retained refresh sessions can be
revoked before rolling forward again. The maintainer-only transaction is:

```sql
BEGIN;
UPDATE auth_sessions
SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'operator'
WHERE revoked_at IS NULL;
DELETE FROM auth_access_tokens;
COMMIT;
```

Run it with the maintenance database role in a quiet window; it does not cancel in-flight
requests. Never roll back one side alone or automatically downgrade the tables. The full
[release runbook](training/issues/issue-26/runbook.md#machine-identity-candidate-verification)
distinguishes machine smoke from the interactive check. Record release identifiers, timestamps
and safe results only, never tokens, emails, card text/IDs or bodies. Local stub/unit results do
not establish deployed WIF, production smoke or rollback success.

## Validation Expectations

Use the change-to-check table in [`AGENTS.md`](../AGENTS.md#verification) for required local checks.
CI runs frontend type, contract/component, browser, and static-build checks plus Ruff,
PostgreSQL-backed backend tests, and container verification. Regenerate API artifacts with
`npm run api:generate` when models change; `npm run api:check` enforces committed contract consistency.

CI runs `npm run lint:changed` against the PR base commit or the commit before a push, with full Git
history available. The command checks current file contents, including staged, unstaged, and
untracked changes locally; deleted files are skipped. Prettier checks supported file types and
ESLint checks files covered by its configuration. Generated OpenAPI, TypeScript, and card-draft JSON
Schema artifacts retain generator formatting and are verified separately by `api:check`.

Repository-wide `npm run lint` currently fails on existing formatting drift and ESLint errors.
Clean that baseline in a separate task before making the full command a CI gate. Changed files
must pass their checks now; unrelated baseline failures do not exempt newly changed files.

## Automated Issue Verification

`.github/workflows/ai-agent.yml` is checked in. Its automatic `issues` labeled trigger is
disabled. `ai-ready` currently only means the issue is approved for an agent to read and implement.
Adding the label does not automatically trigger any workflow. The maintainer reports that
`OPENAI_API_KEY` is not configured. Manual `workflow_dispatch` remains, and the job guards stay in
the file. This section describes that remaining file. `ai-ready` is the approval label in
[`AGENTS.md`](../AGENTS.md#issue-first).

The file no longer starts from an issue label. Its job `if` still accepts `workflow_dispatch` and
still names `ai-ready`, so restoring the commented `issues` trigger is a small edit. A manual
issue-number dispatch checks out the default branch and prepares Node 22, Python 3.12, locked
npm/uv dependencies, Chrome, and disposable PostgreSQL 17 with pgvector. Public frontend values
are placeholders; backend configuration uses test mode and local database credentials, with no
production provider configuration. Browser/system dependencies are installed before Codex removes
sudo access.

The `ai-ready` label is the sole implementation approval gate in
[`AGENTS.md`](../AGENTS.md#issue-first). The decision log records who made each decision; it is
not a start gate. A mechanical check inside the workflow remains a separate change that needs
maintainer approval.

Codex follows `AGENTS.md` and leaves changes for the workflow. It must not modify workflows or Git
HEAD, publish, or deploy. The workflow guards those outputs, then creates a local candidate commit
so `api:check` compares generated artifacts with the proposed version rather than the starting
commit. It refreshes locked candidate dependencies and requires changed-file lint, contract drift,
frontend types/tests/subpath build/browser flows, backend Ruff and full PostgreSQL tests, and API
container verification. The verified commit and working tree must remain unchanged before push.

Only a passing candidate is pushed and opened as a draft PR with a verification summary and run
link. Failure or cancellation is reported in the Actions summary; an empty diff creates no PR and
makes no completion claim. The job is bounded to 60 minutes, with 30 minutes for Codex itself. The
workflow does not automatically retry failed verification or declare acceptance criteria met.

Draft PRs require human acceptance review. Merging is defined in
[`AGENTS.md`](../AGENTS.md#issue-first). PR workflows started by `GITHUB_TOKEN` may await a
maintainer's approval; the maintainer approves those checks in GitHub before merging. See
[GitHub's workflow-triggering rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
Changing the workflow requires maintainer approval and local verification first; do not trigger an
API-backed agent run merely to validate YAML or shell syntax.

## Style Notes

- Svelte files in this repo may use Svelte 5 runes (`$state`, `$derived`, `$effect`, `$props`).
- Use existing `$lib/...` aliases.
- Tailwind utility classes are the dominant styling approach, with component-local CSS for interaction-heavy UI.
- Keep route navigation base-path aware with `$app/paths.resolve()`.
- Icons use `@iconify/svelte`.
- The codebase currently has some Chinese comments. Preserve them when they clarify existing behavior and match the nearby style for new comments.

## Google OIDC sign-in

Set the following values on the OAuth web client in Google Cloud Console. Match each
redirect URI exactly, including its trailing slash.

| Environment | Authorized JavaScript origin    | Authorized redirect URI                           |
| ----------- | ------------------------------- | ------------------------------------------------- |
| Production  | `https://josepht5566.github.io` | `https://josepht5566.github.io/english-learning/` |
| Localhost   | `http://localhost:5173`         | `http://localhost:5173/`                          |
| Local IPv4  | `http://127.0.0.1:5173`         | `http://127.0.0.1:5173/`                          |

The shared sign-in button opens Google's OIDC authorization endpoint in the current tab.
The app processes the returned fragment at its root. It loads no GIS script.
`tests/browser/auth-fixture.ts` intercepts the authorize redirect and supplies a synthetic
fragment to exercise the exchange against the browser test API. Run
`npm run test:browser -- tests/browser/auth-session.spec.ts` for the redirect and launch
coverage. Verify production sign-in separately in an installed standalone PWA on an iPhone.

## Known Local Setup Assumptions

- The legacy Sheet wrapper still documents the Apps Script `{ ok, result/error }` shape, but it has
  no ambient endpoint configuration and is not part of normal review or management navigation.
- Root layout initializes app sessions before routing; startup refresh restores access from the rotating refresh key. See the [auth sequence](architecture.md#app-session-authentication-and-threat-model-45-2026-11-17).
- CSP is deferred under issue #45 Q6 because the JSON editor compiles Ajv at runtime. Do not add unsafe script sources; see the [CSP follow-up](issues/issue-45-csp-followup.md).

## Guest review development and release gate

The shared entry remains `/review`. Continue as guest sets a tab-scoped absolute 30-minute
deadline; reload does not renew it. Authenticated users always use private review. Guest card
reads use `${base}/guest/cards.json` with no backend fallback. Each mount downloads once;
Practice again samples at most ten distinct cards locally from a pool of at most 50.

The reusable command is `node scripts/export-guest-cards.mjs <output-path>`. Supply
`GUEST_EXPORT_API_ORIGIN` (HTTPS origin only) and `GUEST_EXPORT_TOKEN` (short-lived Google
service-account ID token) through the process environment. Never put tokens in arguments,
files, GitHub variables, logs or artifacts. The script rejects redirects, invalid snapshots,
responses over 512 KiB and requests/streams exceeding 30 seconds. It replaces output atomically
only after validation. Empty success intentionally withdraws cards; failure preserves output.
The approved public snapshot is tracked at `static/guest/cards.json`. Its initial empty envelope
is intentional; it displays the guest empty state until a real export is reviewed and published.
Only this deck's approved public fields belong in Git. Anyone can download the full snapshot,
and removal cannot recall copies or erase Git history. Temporary `exported-guest/` remains ignored.
Validate local content with `node scripts/validate-guest-snapshot.mjs static/guest/cards.json`.
The validator uses the shared strict schema and size limit, printing only counts/bytes or a fixed
failure message. CI and Pages run it before building the committed snapshot.

### Manual Pages setup (operational prerequisites, not yet verified)

Both `.github/workflows/deploy.yml` and `.github/workflows/export-guest-cards.yml` have only
`workflow_dispatch`. Run **Export guest cards** on main to propose an update. Its protected
`guest-cards-export` job mints the dedicated short-lived Google identity, validates the response,
and uploads only `cards.json` as a one-day same-run artifact. A separate proposal job has
contents/PR write permissions but no Google credentials or ID-token permission. It downloads
validates that file, formats it with the repository Prettier configuration, and revalidates
the formatted bytes against the 512 KiB cap. It then uses the repository `GITHUB_TOKEN` to create or update
`automation/guest-cards-snapshot` into main with only `static/guest/cards.json` in `add-paths`.
Do not edit this managed branch manually. Export never auto-merges or deploys.

Enable **Allow GitHub Actions to create and approve pull requests** in repository Settings >
Actions > General > Workflow permissions, subject to organization policy. The workflow does not
approve its PRs. It uses the official
[create-pull-request action](https://github.com/peter-evans/create-pull-request), pinned to v8 commit
`5f6978faf089d4d20b00c7766989d076bb2fc7f1`. No PAT or persistent Google key is required.
According to GitHub's [workflow trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow),
PR events created with `GITHUB_TOKEN` can require maintainer approval before CI runs. Inspect the
PR's Actions/checks, approve pending runs when required, and verify CI before merging. Do not
bypass checks or add a PAT to avoid that review.

Review the JSON as public content, merge the PR, then manually run **Deploy to GitHub Pages**
on main. Pages validates and builds the committed snapshot without contacting BE, reading an
export artifact or obtaining Google credentials. It can republish the last committed snapshot
even when BE or WIF is unavailable. A merged export PR does not deploy automatically. Retain
required reviewers and restrict the `guest-cards-export` and `github-pages` environments to
trusted main. The workflows have separate concurrency groups. Failed export leaves main and
Pages unchanged; failed deployment retains the deployed site. An intentional empty export can
withdraw cards only after review, merge and manual Pages publication.

Configure these `guest-cards-export` environment variables:

| Variable                         | Value                                                           |
| -------------------------------- | --------------------------------------------------------------- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Existing or dedicated narrowly scoped WIF provider resource     |
| `GUEST_EXPORT_EMAIL`             | Dedicated export service-account email                          |
| `GUEST_EXPORT_AUDIENCE`          | Dedicated HTTPS audience, distinct from browser OAuth client ID |
| `GUEST_EXPORT_API_ORIGIN`        | HTTPS origin of the supporting API                              |

The protected API `production` environment supplies `GUEST_EXPORT_DECK_ID` with
`e3fa16a8-698b-445f-af1f-920c6758b377`, the same `GUEST_EXPORT_AUDIENCE` and
`GUEST_EXPORT_EMAIL`, and `GUEST_EXPORT_SUBJECT` with the service account's numeric unique ID.
All four API settings must be supplied together. They are separate from browser OAuth settings.
The optional `GUEST_EXPORT_QUERY_TIMEOUT_MS` defaults to 2000. No database secret goes to the
export or frontend build runner.

Grant only `roles/iam.workloadIdentityUser` impersonation on the dedicated export service
account to the exact trusted WIF principal. Restrict provider mappings/conditions and that
binding to the numeric repository/owner IDs, `ref=refs/heads/main`, this exact
`.github/workflows/export-guest-cards.yml@refs/heads/main` workflow and the `guest-cards-export` environment
subject. Environment subjects alone do not prove main. Reuse a provider only if its existing
conditions support these restrictions without broadening deployment trust; otherwise provision
a separate provider. The export account needs no database, Secret Manager, deployment or
project-wide role. Do not use the deployment service account, service-account keys or user tokens.
The token must contain the exact verified service-account email, numeric subject and audience.
Update any previous `deploy.yml` WIF trust to that exact export workflow reference before the
first export run. Do not grant the proposal job or Pages build the Google export identity.
Actual IAM changes require separate operational authorization.

### Release and rollback order

1. Put the static frontend and independent workflows on trusted main. Manually publish Pages
   with the intentional empty snapshot while the existing backend remains available. Verify
   guest entry, answering and Practice again make no `/v1/` requests using local fixtures;
   production shows an empty state until public cards are reviewed and published.
2. After the static cutover succeeds, deploy/configure the final protected-export backend,
   which removes the unused anonymous route.
3. Configure the export workflow's WIF trust and repository PR setting. Manually export,
   review and merge its snapshot PR, then manually publish Pages again to display real cards.

Pages can build and deploy without the exporter, WIF or BE availability. If real cards are
required at the first static publication, optionally deploy supporting backend commit `34c7560`
first, configure export, and review/merge a snapshot before publishing static Pages. That historical
support release retains the anonymous route for the old frontend. Remove the route only after
the static cutover. If Pages fails, retain the previous frontend/backend pairing and retry.

After anonymous-route removal, rolling Pages back to the old API-dependent frontend requires
restoring compatible backend support first. Archiving/removing cards cannot recall downloaded
snapshots; the next successful reviewed export and manual publication replaces them. No cloud
setup, deployment, promotion or real export was run locally.

### Local verification and reviewer setup

`npm run test:browser -- tests/browser/guest-review-flow.spec.ts tests/browser/review-flow.spec.ts`
builds the tracked snapshot, then installs a clearly synthetic two-card fixture only in ignored
`build/guest/cards.json`, with a mock API for private review. The preparer never writes the tracked
`static/guest/cards.json`; synthetic cards are never a production fallback.
For subpaths, prefix that command with `BASE_PATH=/english-learning`.

For interactive review, after Playwright stops, run `PUBLIC_GOOGLE_AUTH_CLIENT_ID=browser-contract-test PUBLIC_EMAIL_WHITE_LIST=browser-test@example.com PUBLIC_API_BASE_URL=http://127.0.0.1:8001 BASE_PATH=/english-learning npm run build`,
then `node tests/browser/prepare-guest-fixture.mjs`.
Start `BASE_PATH=/english-learning node tests/browser/static-test-server.mjs` and separately
`MOCK_REVIEW_MODE=by-subject MOCK_REVIEW_PORT=8001 node tests/browser/mock-review-api.mjs`.
Open `http://127.0.0.1:4173/english-learning/` and choose Continue as guest. Use desktop and
390px widths. Inspect one static download and zero `/v1/` requests through repeated rounds.
Private fixture sign-in is `http://127.0.0.1:4173/__test__/auth/success`. Repeat with empty
`BASE_PATH` for root hosting. Do not run simultaneous builds or share review tabs with Playwright.

## PWA v1 development and release (#120)

The worker is not registered in dev (`registerPwa` guards `dev`); use built artifacts for PWA
checks. `svelte.config.js` disables SvelteKit automatic registration. Existing registrations can
persist in a browser profile: use an isolated test profile or unregister/clear site data when
returning to dev.

Operator browser commands from the repository root (the Playwright fixture builds and starts
its static/mock servers):

```bash
npm run test:browser -- tests/browser/pwa.spec.ts tests/browser/pwa-ui.spec.ts
BASE_PATH=/english-learning npm run test:browser -- tests/browser/pwa.spec.ts tests/browser/pwa-ui.spec.ts
npm run test:browser -- tests/browser/auth-offline.spec.ts tests/browser/auth-session.spec.ts tests/browser/auth-recovery.spec.ts tests/browser/account-menu.spec.ts tests/browser/guest-review-flow.spec.ts
```

`pwa.spec.ts` covers manifest/base links, registration/precache boundaries, offline redirects,
live navigations/API bypass, waiting updates/one reload, cleanup/kill switch and guest snapshot
replacement/fallback/last-good restoration after strict rejection. Strict page validation saves a
last-good copy (including empty withdrawals); rejection restores it, or removes only a rejected 200
when no good copy exists. `auth-offline.spec.ts` covers startup retention, online/focus
recovery and guest exit restoration independently of the worker. The subpath variant is a local
operator check, not added to CI. Part 2's `pwa-ui.spec.ts` independently covers the blue avatar
dot, first menu action and one reload into the alternate worker, passive review focus/pending
storage, real offline launch, silent online recovery and token-preserving saved guest practice.
The offline home card replaces the signed-out invitation; the guest caption includes the
snapshot date only offline. Installed-app and real-device checks remain in `e2e-todo.md`.
Prior phase handoffs report targeted Vitest and `npm run check`
passes, and root/subpath builds; browser specs remain unrun in those handoffs. Final recorded
precache reports (after explicitly adding `_app/env.js`): root **85 entries / 1,137,143 bytes**;
`/english-learning` **85 entries / 1,137,641 bytes**. These are build-specific, not a size budget.

To update the app icons, export the IconKitchen web bundle and copy the 192/512 px standard and
maskable PNGs and the 180 px Apple touch icon to `static/icons/`. Copy the ICO to
`static/favicon.ico`. Review the favicon at 16 px and check the maskable artwork on a launcher.

Release/rollback (maintainer operations; not performed by this documentation change):

1. Complete the #45 API/Pages cutover before a PWA Pages build. Merge auth, shell and docs before
   Part 2; preferably dispatch Pages once after Part 2 is ready. Merge alone does not deploy;
   Pages uses manual `workflow_dispatch`. Part 1 may ship alone without visible update/offline cues.
2. Dispatch Pages from trusted `main`, without an API promotion in the same deployment. Check
   installability, second-load control, offline `/review`, real sign-in, one review, sign-out and
   guest using the [runbook](training/issues/issue-26/runbook.md#manual-interactive-google-sign-in-check).
   Record pass/fail and commit only. Part 1 online reloads fetch current HTML; a waiting worker
   normally activates after all windows close. Part 2 adds "Reload to update" in every account menu.
3. For the kill switch, set `PWA_ENABLED = false` in `src/service-worker.ts`, build and redeploy
   Pages with the worker still present. On its next update check the browser installs that worker;
   activation clears only `english-learning-shell-` / `english-learning-guest-` caches and
   unregisters. Without forced activation, close all installed windows/tabs to let it activate.
   Verify unregister and cache cleanup. Never roll Pages back to a worker-less commit while
   registrations may exist; roll forward with the disabled worker. Emergency user recovery is
   DevTools Application: Unregister, Clear site data, then uninstall the app.
4. After a paired API+Pages release, reload installed windows. No API compatibility/version signal
   is implemented. Real-origin install/OIDC/offline/launcher checks remain in [e2e-todo](e2e-todo.md).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const OAUTH_ENV_VARS = [
  "MCP_OAUTH_ENABLED",
  "MCP_OAUTH_ISSUER_URL",
  "OAUTH_CONSENT_FRONTEND_ORIGIN",
  "OAUTH_CONSENT_FRONTEND_BASE_PATH",
  "OAUTH_ACCESS_TTL_SECONDS",
  "OAUTH_REFRESH_IDLE_TTL_SECONDS",
  "OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS",
  "OAUTH_REFRESH_REUSE_GRACE_SECONDS",
  "OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS",
  "OAUTH_AUTHORIZATION_CODE_TTL_SECONDS",
  "OAUTH_DCR_MAX_CLIENTS",
  "OAUTH_DCR_REGISTRATIONS_PER_HOUR",
  "OAUTH_DCR_STALE_CLIENT_DAYS",
];

const BASE_ENV_LINE =
  'environment_variables="^|^APP_ENV=production|LOG_LEVEL=INFO|DATABASE_CONNECT_TIMEOUT_SECONDS=5|GOOGLE_OAUTH_CLIENT_ID=${GOOGLE_OAUTH_CLIENT_ID}|GOOGLE_ALLOWED_EMAILS=${GOOGLE_ALLOWED_EMAILS}|CORS_ALLOWED_ORIGINS=${CORS_ALLOWED_ORIGINS}"';

const readRepoFile = (relativePath) =>
  readFile(new URL(`../../${relativePath}`, import.meta.url), "utf8");

test("release.sh preserves base environment_variables and guards every OAuth env var", async () => {
  const script = await readRepoFile("deploy/cloud-run/release.sh");
  assert.ok(
    script.includes(BASE_ENV_LINE),
    "Expected deploy/cloud-run/release.sh to keep the baseline environment_variables string unchanged",
  );

  for (const name of OAUTH_ENV_VARS) {
    const guardPattern = new RegExp(
      `if \\[\\[ -n "\\$\\{${name}:-\\}" \\]\\]; then\\s+environment_variables\\+="\\|${name}=\\$\\{${name}\\}"\\s+fi`,
    );
    assert.match(
      script,
      guardPattern,
      `Expected deploy/cloud-run/release.sh to forward ${name} only inside a non-empty guard`,
    );
  }
});

test("deploy-api-candidate.yml maps and guards every OAuth env var and preserves base environment_variables", async () => {
  const workflow = await readRepoFile(
    ".github/workflows/deploy-api-candidate.yml",
  );
  assert.ok(
    workflow.includes(BASE_ENV_LINE),
    "Expected deploy-api-candidate.yml to keep the baseline environment_variables string unchanged",
  );

  for (const name of OAUTH_ENV_VARS) {
    const envMappingPattern = new RegExp(
      `^\\s+${name}: \\$\\{\\{ vars\\.${name} \\}\\}$`,
      "m",
    );
    assert.match(
      workflow,
      envMappingPattern,
      `Expected deploy-api-candidate.yml env block to map ${name} from vars.${name}`,
    );

    const guardPattern = new RegExp(
      `if \\[\\[ -n "\\$\\{${name}(?::-)?\\}" \\]\\]; then\\s+environment_variables\\+="\\|${name}=\\$\\{${name}\\}"\\s+fi`,
    );
    assert.match(
      workflow,
      guardPattern,
      `Expected deploy-api-candidate.yml to forward ${name} only inside a non-empty guard`,
    );
  }
});

test("release.sh environment_variables block matches baseline when OAuth vars are unset and appends them when set", async () => {
  const script = await readRepoFile("deploy/cloud-run/release.sh");
  const start = script.indexOf(BASE_ENV_LINE);
  const end = script.indexOf("readonly environment_variables");
  assert.ok(
    start !== -1 && end > start,
    "Could not locate environment_variables block in deploy/cloud-run/release.sh",
  );

  const block = script.slice(start, end);
  const harness = `
set -euo pipefail
image="stub-image"
${block}
printf '%s' "\${environment_variables}"
`;

  const baseEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    GOOGLE_OAUTH_CLIENT_ID: "test-client-id",
    GOOGLE_ALLOWED_EMAILS: "learner@example.test",
    CORS_ALLOWED_ORIGINS: "https://josepht5566.github.io",
  };
  const expectedBaseline =
    "^|^APP_ENV=production|LOG_LEVEL=INFO|DATABASE_CONNECT_TIMEOUT_SECONDS=5|GOOGLE_OAUTH_CLIENT_ID=test-client-id|GOOGLE_ALLOWED_EMAILS=learner@example.test|CORS_ALLOWED_ORIGINS=https://josepht5566.github.io";

  const unsetOutput = execFileSync("bash", ["-c", harness], {
    env: baseEnv,
    encoding: "utf8",
  });
  const unsetLines = unsetOutput.trim().split("\n");
  assert.equal(unsetLines[unsetLines.length - 1], expectedBaseline);

  const oauthValues = {
    MCP_OAUTH_ENABLED: "true",
    MCP_OAUTH_ISSUER_URL: "https://api.example.test",
    OAUTH_CONSENT_FRONTEND_ORIGIN: "https://josepht5566.github.io",
    OAUTH_CONSENT_FRONTEND_BASE_PATH: "/english-learning",
    OAUTH_ACCESS_TTL_SECONDS: "900",
    OAUTH_REFRESH_IDLE_TTL_SECONDS: "2592000",
    OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS: "7776000",
    OAUTH_REFRESH_REUSE_GRACE_SECONDS: "10",
    OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS: "600",
    OAUTH_AUTHORIZATION_CODE_TTL_SECONDS: "60",
    OAUTH_DCR_MAX_CLIENTS: "200",
    OAUTH_DCR_REGISTRATIONS_PER_HOUR: "30",
    OAUTH_DCR_STALE_CLIENT_DAYS: "30",
  };

  const setOutput = execFileSync("bash", ["-c", harness], {
    env: { ...baseEnv, ...oauthValues },
    encoding: "utf8",
  });
  const setLines = setOutput.trim().split("\n");
  const finalEnvString = setLines[setLines.length - 1];
  assert.ok(finalEnvString.startsWith(expectedBaseline));
  for (const [name, value] of Object.entries(oauthValues)) {
    assert.ok(
      finalEnvString.includes(`|${name}=${value}`),
      `Expected environment_variables to include |${name}=${value}`,
    );
  }
});

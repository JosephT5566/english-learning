import { seedSignedIn, signInAs, fixtureUserId } from "./auth-fixture";
import { expect, test, type Page } from "@playwright/test";

let root = "";
let guest = "/review";
test.beforeEach(({ page, baseURL }, testInfo) => {
  root = new URL(
    baseURL ?? testInfo.project.use.baseURL ?? "http://127.0.0.1:4173/",
  ).pathname.replace(/\/$/, "");
  guest = `${root}/review`;
  page.on("pageerror", (error) => {
    throw error;
  });
});
const pendingCreatedAt = Date.now();
const pending = JSON.stringify({
  version: 2,
  ownerId: fixtureUserId("private-account"),
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
  payload: {
    items: [
      {
        card_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        decision: "yes",
        expected_version: 1,
      },
    ],
  },
  createdAt: pendingCreatedAt,
  expiresAt: pendingCreatedAt + 86_400_000,
});
const daily = "private-daily-sentinel";
const activityKey = "review_practiced_on_v1:private-account";
const publicPath = "**/guest/cards.json";
const emptySnapshot = {
  schema_version: 1,
  generated_at: "2026-10-23T00:00:00Z",
  items: [],
};

async function seed(page: Page, signedIn = false) {
  if (signedIn) await seedSignedIn(page, "empty");
  await page.addInitScript(
    ({ pending, daily, activityKey }) => {
      localStorage.setItem("pending_review_submission_v2", pending);
      const command = JSON.parse(pending);
      localStorage.setItem(
        "el_review_pending_meta_v1",
        JSON.stringify({
          count: 1,
          ownerId: command.ownerId,
          email: "private-account@example.invalid",
          expiresAt: command.expiresAt,
        }),
      );
      localStorage.setItem("isTestedToday", daily);
      localStorage.setItem(activityKey, daily);
    },
    { pending, daily, signedIn, activityKey },
  );
}

async function enterGuest(page: Page) {
  await page.goto(`${root}/`);
  await page
    .locator(".review-invitation")
    .getByRole("button", { name: "Continue as guest", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${root}/review$`));
}

async function answerBatch(page: Page) {
  for (let i = 0; i < 2; i++) {
    const answer = page.getByRole("button", { name: "Knew it", exact: true });
    const reveal = page.locator("#reveal-meaning");
    await expect(reveal).toBeVisible();
    await expect(
      page.getByRole("button", { name: "AI example warning" }),
    ).toHaveCount(0);
    await expect(answer).toHaveCount(0);
    await reveal.click();
    const active = page.locator('.swipe--card[aria-hidden="false"]');
    await expect(active).toHaveAttribute("data-reveal", "css");
    await expect(answer).toBeVisible();
    await expect(answer).toBeEnabled();
    await answer.click();
  }
  await expect(
    page.getByRole("button", { name: "Practice again" }),
  ).toBeVisible();
}

test("guest flips back with Show question and Enter, then reveals and rates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterGuest(page);
  const active = page.locator('.swipe--card[aria-hidden="false"]');
  const reveal = page.locator("#reveal-meaning");
  const showQuestion = page.locator("#show-question");
  const answer = page.getByRole("button", { name: "Knew it", exact: true });

  for (const control of ["button", "Enter"]) {
    await reveal.click();
    await expect(answer).toBeEnabled();
    await expect(active).toHaveAttribute("data-reveal", "css");
    if (control === "button") {
      await showQuestion.click();
    } else {
      await expect(active).toBeFocused();
      await active.press("Enter");
    }
    await expect(active).toHaveAccessibleName(/^Question card for /);
    await expect(active).toHaveAttribute("data-reveal", "css");
    await expect(reveal).toBeEnabled();
    await expect(answer).toHaveCount(0);
    await expect(showQuestion).toHaveCount(0);
  }

  await reveal.click();
  await answer.click();
  await expect(page.locator(".swipe--card").first()).toHaveAttribute(
    "data-removed",
    "1",
  );
  await expect(reveal).toBeEnabled();
});

for (const width of [1280, 390]) {
  test(`guest temporary batch preserves private state and uses a single static GET at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await seed(page);
    await page.context().addCookies([
      {
        name: "private_cookie",
        value: "do-not-send",
        url: "http://127.0.0.1:8001",
      },
    ]);
    const requests: import("@playwright/test").Request[] = [];
    const downloads: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/guest/cards.json"))
        downloads.push(request.url());
    });
    page.on("request", (request) => {
      if (
        request.url().includes("/v1/") ||
        request.url().includes("script.google.com")
      )
        requests.push(request);
    });
    await enterGuest(page);
    await expect(
      page.getByText("Progress is not saved.", { exact: false }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Guest review", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Decks", exact: true }),
    ).toHaveCount(0);
    await answerBatch(page);
    await page.waitForTimeout(1100);
    expect(requests).toHaveLength(0);
    await page.getByRole("button", { name: "Practice again" }).dblclick();
    // The second click can land on Reveal, which now sits where Practice again was.
    await expect(
      page
        .locator("#reveal-meaning")
        .or(page.getByRole("button", { name: "Knew it", exact: true })),
    ).toBeVisible();
    expect(requests).toHaveLength(0);
    expect(downloads).toHaveLength(1);
    expect(new URL(downloads[0]).searchParams.has("include_dialogues")).toBe(
      false,
    );
    expect(new URL(downloads[0]).pathname).toBe(`${root}/guest/cards.json`);
    expect(
      await page.evaluate(
        (activityKey) => [
          localStorage.getItem("pending_review_submission_v2"),
          localStorage.getItem("isTestedToday"),
          localStorage.getItem(activityKey),
        ],
        activityKey,
      ),
    ).toEqual([pending, daily, daily]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("failed download requires explicit retry and never falls back to API", async ({
  page,
}) => {
  let calls = 0;
  await page.route(publicPath, (route) => {
    calls++;
    return route.fulfill({ status: 503, body: "unavailable" });
  });
  await enterGuest(page);
  await expect(
    page.getByRole("button", { name: "Try again", exact: true }),
  ).toBeEnabled();
  await page.waitForTimeout(300);
  expect(calls).toBe(1);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.poll(() => calls).toBe(2);
});

test("empty and network errors have distinct manual recovery", async ({
  page,
}) => {
  await page.route(publicPath, (route) => route.abort());
  await enterGuest(page);
  await expect(
    page.getByRole("heading", { name: "Review unavailable" }),
  ).toBeVisible();
  await page.unroute(publicPath);
  await page.route(publicPath, (route) =>
    route.fulfill({ json: emptySnapshot }),
  );
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No public cards available" }),
  ).toBeVisible();
  await expect(
    page.getByText("Come back when a collection is available."),
  ).toHaveCount(0);
});

test("legacy guest route requires explicit choice and signed-in users get private review", async ({
  page,
}) => {
  await page.goto(`${root}/review/guest`);
  await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
  await seed(page, true);
  const publicCalls: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/guest/cards.json"))
      publicCalls.push(request.url());
  });
  await page.goto(`${root}/review/guest`);
  await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/review`);
  await expect(
    page.getByRole("heading", {
      name: "We don't have any cards for you today.",
    }),
  ).toBeVisible();
  expect(publicCalls).toEqual([]);
});

test("private direct routes remain protected and do not fetch private APIs", async ({
  page,
}) => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/v1/")) reads.push(request.url());
  });
  for (const route of [
    "/review",
    "/review/other",
    "/decks",
    "/decks/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "/cards/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "/search",
  ]) {
    await page.goto(`${root}${route}`);
    await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
  }
  expect(reads).toEqual([]);
});

test("guest completion is not restored into a later private review", async ({
  page,
}) => {
  await enterGuest(page);
  await answerBatch(page);
  await signInAs(page, "empty");
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && !request.url().includes("/v1/auth/"))
      mutations.push(request.url());
  });
  await page.goto(`${root}/review`);
  await expect(
    page.getByRole("heading", {
      name: "We don't have any cards for you today.",
    }),
  ).toBeVisible();
  expect(mutations).toEqual([]);
  expect(
    await page.evaluate(() => localStorage.getItem("isTestedToday")),
  ).toBeNull();
});

test("navigating away cancels the pending guest session", async ({ page }) => {
  let calls = 0;
  await page.route(publicPath, async (route) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fulfill({ json: emptySnapshot }).catch(() => {});
  });
  await enterGuest(page);
  await expect(page.getByText("Loading cards...")).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(
    page
      .locator(".review-invitation")
      .getByRole("button", { name: "Continue as guest", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(600);
  expect(calls).toBe(1);
  await expect(page.getByText("No public cards available")).toHaveCount(0);
});

test("a later authenticated submission contains only its newly answered owned card", async ({
  page,
}) => {
  await enterGuest(page);
  await answerBatch(page);
  await signInAs(page, "success");
  await page.goto(`${root}/review`);
  await expect(page.getByText("resilient", { exact: true })).toBeVisible();
  const answer = page.getByRole("button", { name: "Forgot", exact: true });
  await expect(answer).toHaveCount(0);
  await page.locator("#reveal-meaning").click();
  await expect(
    page.locator('.swipe--card[aria-hidden="false"]'),
  ).toHaveAttribute("data-reveal", /.+/);
  await expect(answer).toBeVisible();
  await answer.click();
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/v1/reviews",
  );
  await page
    .getByRole("button", { name: "Submit Results", exact: true })
    .click();
  expect((await submitted).postDataJSON()).toEqual({
    items: [
      {
        card_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        decision: "no",
        expected_version: 1,
      },
    ],
  });
  await expect(
    page.getByRole("heading", { name: "Your review batch is saved!" }),
  ).toBeVisible();
});

test("explicit guest choice survives reload, but is isolated from a fresh tab", async ({
  page,
  context,
}) => {
  await page.goto(guest);
  await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
  await enterGuest(page);
  await answerBatch(page);
  await page.reload();
  await expect(page.locator("#reveal-meaning")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Knew it", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Practice again" }),
  ).toHaveCount(0);
  const otherTab = await context.newPage();
  await otherTab.goto(guest);
  await expect(otherTab).toHaveURL(`http://127.0.0.1:4173${root}/`);
  await otherTab.close();
  await page.close();
  const laterTab = await context.newPage();
  await laterTab.goto(guest);
  await expect(laterTab).toHaveURL(`http://127.0.0.1:4173${root}/`);
  await laterTab.close();
});

test("corrupted stored credentials do not block explicit guest choice", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("gid_id_token", "not-a-jwt");
    localStorage.setItem(
      "gid_exp",
      String(Math.floor(Date.now() / 1000) + 3600),
    );
  });
  await enterGuest(page);
  await expect(page).toHaveTitle("Guest review - English Learning");
  await expect(page.locator("#reveal-meaning")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Knew it", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        Number(sessionStorage.getItem("learning_guest_session")) > Date.now(),
    ),
  ).toBe(true);
});

for (const width of [1280, 390]) {
  test(`guest expires after 30 minutes without extending on activity at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await seed(page);
    await page.clock.install();
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/v1/")) requests.push(request.url());
    });
    await enterGuest(page);
    const deadline = await page.evaluate(() =>
      sessionStorage.getItem("learning_guest_session"),
    );
    await answerBatch(page);
    await page.getByRole("button", { name: "Practice again" }).click();
    await expect(page.locator("#reveal-meaning")).toBeVisible();
    await page.clock.setSystemTime(Number(deadline) - 60_000);
    await page.reload();
    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("learning_guest_session"),
      ),
    ).toBe(deadline);
    await expect(page.locator("#reveal-meaning")).toBeVisible();
    const count = requests.length;
    await page.clock.setSystemTime(Number(deadline));
    await page.clock.runFor(1000);
    await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
    await expect(page.locator(".swipe--card")).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Guest account menu" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("learning_guest_session"),
      ),
    ).toBeNull();
    expect(
      await page.evaluate(() => [
        localStorage.getItem("pending_review_submission_v2"),
        localStorage.getItem("isTestedToday"),
      ]),
    ).toEqual([pending, daily]);
    await page.goto(guest);
    await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
    expect(requests.length).toBe(count);
    await enterGuest(page);
    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        Number(sessionStorage.getItem("learning_guest_session")),
      ),
    ).toBeGreaterThan(Number(deadline));
  });
}

test("expired guest focus cancels an in-flight public request without another API call", async ({
  page,
}) => {
  await seed(page);
  await page.clock.install();
  let calls = 0;
  let cancelled = false;
  page.on("requestfailed", (request) => {
    if (request.url().includes("/guest/cards.json")) cancelled = true;
  });
  await page.route(publicPath, async (route) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ json: emptySnapshot }).catch(() => {});
  });
  await enterGuest(page);
  await expect(page.getByText("Loading cards...")).toBeVisible();
  const deadline = await page.evaluate(() =>
    Number(sessionStorage.getItem("learning_guest_session")),
  );
  await page.clock.setSystemTime(deadline);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
  await expect.poll(() => cancelled).toBe(true);
  expect(calls).toBe(1);
  await expect(page.getByText("No public cards available")).toHaveCount(0);
});

for (const marker of ["1", "bad-deadline", "expired"]) {
  test(`invalid guest marker ${marker} cannot hydrate review`, async ({
    page,
  }) => {
    await page.addInitScript(
      (marker) =>
        sessionStorage.setItem(
          "learning_guest_session",
          marker === "expired" ? String(Date.now() - 1) : marker,
        ),
      marker,
    );
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/v1/")) requests.push(request.url());
    });
    await page.goto(guest);
    await expect(page).toHaveURL(`http://127.0.0.1:4173${root}/`);
    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Guest account menu" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("learning_guest_session"),
      ),
    ).toBeNull();
    expect(requests).toEqual([]);
  });
}

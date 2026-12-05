import { expect, test, type Page, type Request } from "@playwright/test";

test.use({
  viewport: { width: 390, height: 844 },
  // The service worker precaches the build independently of the review route.
  serviceWorkers: "block",
  launchOptions: {
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
    ],
  },
});

const topCard = '.swipe--card[aria-hidden="false"]';
const canvas = "canvas.page-turn-canvas";
const ratings = ".swipe--buttons button:not(#reveal-meaning, #show-question)";
const threeMarker = "THREE.WebGLRenderer:";

function trackThree(page: Page) {
  let revealStarted = false;
  const beforeReveal = new WeakSet<Request>();
  const scripts: Promise<{ url: string; beforeReveal: boolean } | null>[] = [];
  page.on("request", (request) => {
    if (!revealStarted) beforeReveal.add(request);
  });
  page.on("response", (response) => {
    const url = response.url();
    if (!new URL(url).pathname.endsWith(".js") || !response.ok()) return;
    scripts.push(
      response
        .text()
        .then((body) =>
          body.includes(threeMarker)
            ? { url, beforeReveal: beforeReveal.has(response.request()) }
            : null,
        ),
    );
  });
  return {
    startReveal: () => {
      revealStarted = true;
    },
    matches: async () =>
      (await Promise.all(scripts)).filter((match) => match !== null),
  };
}

async function openOwnedReview(page: Page) {
  await page.goto("/__test__/auth/success");
  await expect(page.locator("#reveal-meaning")).toBeEnabled();
}

async function expectRatings(page: Page) {
  const buttons = page.locator(ratings);
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
  }
}

async function watchForCanvas(page: Page) {
  await page.addInitScript((selector) => {
    let attachments = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            attachments += Number(node.matches(selector));
            attachments += node.querySelectorAll(selector).length;
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener("review-canvas-count", () => {
      document.documentElement.dataset.reviewCanvasCount = String(attachments);
    });
  }, canvas);
}

async function expectNoCanvas(page: Page) {
  await expect(page.locator(canvas)).toHaveCount(0);
  const attachments = await page.evaluate(() => {
    document.dispatchEvent(new Event("review-canvas-count"));
    return document.documentElement.dataset.reviewCanvasCount;
  });
  expect(attachments).toBe("0");
}

test("owned reveal fetches Three.js after Reveal and unlocks ratings after the page turn", async ({
  page,
}) => {
  const three = trackThree(page);
  await openOwnedReview(page);
  await page.waitForLoadState("networkidle");
  expect(await three.matches()).toEqual([]);

  const active = page.locator(topCard);
  await expect(page.locator(ratings)).toHaveCount(0);
  three.startReveal();
  await page.locator("#reveal-meaning").click();
  await expect(active).toHaveAttribute("data-turning", "true");
  const overlay = active.locator(canvas);
  await expect(overlay).toBeAttached();
  await expect(overlay).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator(ratings)).toHaveCount(0);

  await expect(active).toHaveAttribute("data-reveal", "page-turn");
  await expect(active).not.toHaveAttribute("data-turning", "true");
  await expect(overlay).toHaveCount(0);
  await expect(active.locator(".card-back h2")).toBeVisible();
  await expectRatings(page);
  expect(await three.matches()).toEqual([
    { url: expect.any(String), beforeReveal: false },
  ]);
  await active.press("4");
  await expect(
    page.getByRole("button", { name: "Submit Results" }),
  ).toBeVisible();
});

test("owned reverse curl restores the question by button and Enter before rating", async ({
  page,
}) => {
  await openOwnedReview(page);
  const active = page.locator(topCard);
  const overlay = active.locator(canvas);
  const reveal = page.locator("#reveal-meaning");
  const showQuestion = page.locator("#show-question");

  async function revealAnswer() {
    await reveal.click();
    await expectRatings(page);
    await expect(active).toHaveAttribute("data-reveal", "page-turn");
    await expect(overlay).toHaveCount(0);
  }

  async function expectReverseTurn() {
    const turning = page.locator(`${topCard}.is-back[data-turning="true"]`);
    await expect(turning.locator(canvas)).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(page.locator(`${ratings}:enabled`)).toHaveCount(0);
    await expect(reveal).toBeEnabled();
    await expect(active).not.toHaveClass(/\bis-back\b/);
    await expect(active).not.toHaveAttribute("data-turning", "true");
    await expect(active).toHaveAttribute("data-reveal", "page-turn");
    await expect(overlay).toHaveCount(0);
    await expect(active.locator(".card-front strong")).toBeVisible();
    await expect(active).toHaveAccessibleName("Question card for resilient");
    await expect(page.locator(ratings)).toHaveCount(0);
    await expect(showQuestion).toHaveCount(0);
  }

  await revealAnswer();
  await showQuestion.click();
  await expectReverseTurn();
  await revealAnswer();
  await expect(active).toBeFocused();
  await active.press("Enter");
  await expectReverseTurn();
  await revealAnswer();
  await active.press("4");
  await expect(
    page.getByRole("button", { name: "Submit Results" }),
  ).toBeVisible();
});

for (const fallback of ["reduced motion", "no WebGL"]) {
  test(`owned flips are instant in both directions with ${fallback} and skip Three.js`, async ({
    page,
  }) => {
    const three = trackThree(page);
    await watchForCanvas(page);
    if (fallback === "reduced motion") {
      await page.emulateMedia({ reducedMotion: "reduce" });
    } else {
      await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (
          this: HTMLCanvasElement,
          type: string,
          options?: unknown,
        ) {
          if (["webgl", "webgl2", "experimental-webgl"].includes(type))
            return null;
          return getContext.call(this, type, options);
        } as typeof getContext;
      });
    }

    await openOwnedReview(page);
    await page.locator("#reveal-meaning").click();
    await expect(page.locator(topCard)).toHaveAttribute(
      "data-reveal",
      "instant",
    );
    await expectRatings(page);
    await page.locator("#show-question").click();
    await expect(page.locator(topCard)).toHaveAccessibleName(
      "Question card for resilient",
    );
    await expect(page.locator(topCard)).toHaveAttribute(
      "data-reveal",
      "instant",
    );
    await expect(page.locator("#reveal-meaning")).toBeEnabled();
    await expect(page.locator(ratings)).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await expectNoCanvas(page);
    expect(await three.matches()).toEqual([]);
  });
}

test("rating keys and horizontal drag stay locked until reveal", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openOwnedReview(page);
  const active = page.locator(topCard);
  const progress = page.locator(".review-progress");
  await expect(active).toHaveAccessibleName("Question card for resilient");
  await expect(progress).toHaveText("1 / 1");
  await expect(page.locator(ratings)).toHaveCount(0);

  for (const key of ["1", "2", "3", "4"]) await active.press(key);
  await expect(progress).toHaveText("1 / 1");

  async function dragFromRightEdge() {
    const bounds = (await active.boundingBox())!;
    const y = bounds.y + bounds.height - 25;
    await page.mouse.move(bounds.x + bounds.width - 25, y);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 25, y, { steps: 12 });
    await page.mouse.up();
  }

  await dragFromRightEdge();

  await expect(active).toHaveAccessibleName("Question card for resilient");
  await expect(progress).toHaveText("1 / 1");
  await expect(page.locator(ratings)).toHaveCount(0);
  await expect(page.locator("#reveal-meaning")).toBeEnabled();

  await active.press("Space");
  await expect(active).toHaveAttribute("data-reveal", /.+/);
  await expectRatings(page);
  // A mouse drag over revealed text belongs to native selection, so swipe by touch.
  const bounds = (await active.boundingBox())!;
  const y = bounds.y + bounds.height - 25;
  const touch = await page.context().newCDPSession(page);
  const point = (x: number) => [{ x, y }];
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: point(bounds.x + bounds.width - 25),
  });
  for (let step = 1; step <= 12; step++) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: point(
        bounds.x + bounds.width - 25 - ((bounds.width - 50) * step) / 12,
      ),
    });
  }
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(
    page.getByRole("button", { name: "Submit Results" }),
  ).toBeVisible();
});

test("the revealed DOM scrolls and allows text selection without rating", async ({
  page,
}) => {
  await page.route("**/v1/reviews/due?*", async (route) => {
    const response = await route.fetch();
    const due = await response.json();
    await route.fulfill({
      response,
      json: {
        ...due,
        items: [
          {
            ...due.items[0],
            learned_on: "2026-12-03",
            target_language_definition:
              "Able to recover after a setback. ".repeat(100),
          },
        ],
      },
    });
  });
  await openOwnedReview(page);
  const active = page.locator(topCard);
  const progress = page.locator(".review-progress");
  await expect(progress).toHaveText("1 / 1");
  await page.locator("#reveal-meaning").click();
  await expect(active).toHaveAttribute("data-reveal", "page-turn");
  await expectRatings(page);

  const back = active.locator(".card-back");
  const content = back.locator(".back-content");
  await content.hover();
  await page.mouse.wheel(0, 180);
  await expect
    .poll(() => content.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(back.locator("header")).toContainText("resilient");

  const textLine = await back.locator(".subtitle").evaluate((text) => {
    const range = document.createRange();
    range.selectNodeContents(text);
    const scroller = text.closest(".back-content")!.getBoundingClientRect();
    const line = Array.from(range.getClientRects()).find(
      (rect) =>
        rect.top > scroller.top &&
        rect.bottom < scroller.bottom &&
        rect.width > 80,
    );
    if (!line) throw new Error("No visible line of definition text to select");
    return {
      left: line.left,
      right: line.right,
      y: line.top + line.height / 2,
    };
  });
  const start = textLine.left + 2;
  const end = textLine.right - 2;
  await page.mouse.move(start, textLine.y);
  await page.mouse.down();
  // Give native selection time to start before crossing the swipe threshold.
  await page.mouse.move(start + 9, textLine.y, { steps: 9 });
  await page.mouse.move(end, textLine.y, { steps: 15 });
  await page.mouse.up();

  expect(
    await page.evaluate(() => window.getSelection()?.toString().trim()),
  ).toBeTruthy();
  await expect(active).toHaveAccessibleName("Answer card for resilient");
  await expect(back.locator("header")).toContainText("resilient");
  await expect(progress).toHaveText("1 / 1");
  await expectRatings(page);
});

test("guest review uses CSS for the whole batch without a canvas or Three.js", async ({
  page,
  baseURL,
}) => {
  const three = trackThree(page);
  await watchForCanvas(page);
  await page.goto(new URL(".", baseURL).href);
  await page
    .locator(".review-invitation")
    .getByRole("button", {
      name: "Continue as guest",
      exact: true,
    })
    .click();

  for (let index = 0; index < 2; index++) {
    await page.locator("#reveal-meaning").click();
    await expect(page.locator(topCard)).toHaveAttribute("data-reveal", "css");
    await expectRatings(page);
    await page.getByRole("button", { name: "Knew it", exact: true }).click();
  }
  await expect(
    page.getByRole("button", { name: "Practice again" }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expectNoCanvas(page);
  expect(await three.matches()).toEqual([]);
});

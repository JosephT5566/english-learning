import { seedSignedIn } from "./auth-fixture";
import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page) {
  await seedSignedIn(page, "review-layout");
}

async function expectReviewToFitViewport(page: Page) {
  await expect(page.locator(".swipe--card").first()).toBeVisible();
  const bounds = await page.evaluate(() => {
    const header = document.querySelector("header")!.getBoundingClientRect();
    const review = document
      .querySelector(".review-page-container")!
      .getBoundingClientRect();
    const progress = document
      .querySelector(".review-progress")!
      .getBoundingClientRect();
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>(".swipe--card"),
    ).filter((card) => !card.dataset.removed);
    const cardRects = cards.map((card) => card.getBoundingClientRect());
    const card = cardRects[0];
    const controls = document
      .querySelector(".swipe--buttons")!
      .getBoundingClientRect();
    return {
      viewportHeight: window.innerHeight,
      overflow: document.documentElement.scrollWidth - innerWidth,
      headerBottom: header.bottom,
      reviewTop: review.top,
      reviewBottom: review.bottom,
      progressBottom: progress.bottom,
      // The swipe container clips the upward offsets of the cards behind the first.
      cardTop: Math.max(
        cards[0].closest(".swipe")!.getBoundingClientRect().top,
        Math.min(...cardRects.map((rect) => rect.top)),
      ),
      cardBottom: card.bottom,
      stackHeight: document
        .querySelector(".swipe--cards")!
        .getBoundingClientRect().height,
      cardHeight: card.height,
      controlsBottom: controls.bottom,
    };
  });

  expect(bounds.overflow).toBeLessThanOrEqual(0);
  expect(bounds.reviewTop).toBeGreaterThanOrEqual(bounds.headerBottom - 1);
  expect(bounds.reviewBottom).toBeLessThanOrEqual(bounds.viewportHeight + 1);
  expect(bounds.cardTop).toBeGreaterThanOrEqual(bounds.progressBottom + 16);
  expect(bounds.cardBottom).toBeLessThanOrEqual(bounds.viewportHeight + 1);
  expect(bounds.cardHeight).toBeCloseTo(bounds.stackHeight, 0);
  expect(bounds.controlsBottom).toBeLessThanOrEqual(bounds.viewportHeight + 1);
}

test("review card stack uses the shell height on desktop and mobile", async ({
  page,
  baseURL,
}) => {
  await signIn(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  const root = new URL(baseURL ?? "http://127.0.0.1:4173/").pathname.replace(
    /\/$/,
    "",
  );
  await page.goto(`${root}/review`);
  await expectReviewToFitViewport(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectReviewToFitViewport(page);
});

for (const width of [390, 1280]) {
  test(`dense back keeps the lesson date in view at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await seedSignedIn(page, `review-layout-date-${width}`);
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
              meaning: "遇到困難之後能夠恢復的。".repeat(12),
              target_language_definition:
                "Able to recover after a setback. ".repeat(12),
              example_sentence:
                "The resilient team recovered after a difficult season. ".repeat(
                  12,
                ),
              synonyms: ["robust", "strong", "adaptable"],
              antonyms: ["fragile", "vulnerable", "weak"],
              learned_on: "2026-12-03",
            },
          ],
          next_cursor: null,
        },
      });
    });
    await page.goto(new URL("review", baseURL).href);
    await expectReviewToFitViewport(page);
    const card = page.locator(".swipe--card");
    const answer = page.getByRole("button", { name: "Knew it", exact: true });
    await expect(answer).toHaveCount(0);
    await page.locator("#reveal-meaning").click();
    await expect(card).toHaveAttribute("data-reveal", /.+/);
    await expect(answer).toBeVisible();
    if (width === 390) {
      const controls = page.locator(".swipe--buttons");
      const ratings = controls.getByRole("button", {
        name: /^(Forgot|Hard|Almost|Knew it)$/,
      });
      await expect(ratings).toHaveCount(4);
      const showQuestion = controls.getByRole("button", {
        name: "Show question",
      });
      await expect(showQuestion).toBeVisible();
      const row = (await showQuestion.boundingBox())!;
      const wrapper = (await controls.boundingBox())!;
      expect(row.x).toBeCloseTo(wrapper.x, 0);
      expect(row.width).toBeCloseTo(wrapper.width, 0);
      expect(row.height).toBeGreaterThanOrEqual(44);
      for (const rating of await ratings.all()) {
        const box = (await rating.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(row.y).toBeGreaterThanOrEqual(box.y + box.height);
      }
    }
    const back = card.locator(".card-back");
    await back.evaluate(async (face) => {
      await Promise.all(
        face
          .parentElement!.getAnimations()
          .map((animation) => animation.finished),
      );
    });

    const date = back.locator(".lesson-date");
    await expect(date).toBeVisible();
    const faceBox = (await back.boundingBox())!;
    const dateBox = (await date.boundingBox())!;
    expect(dateBox.x - faceBox.x).toBeCloseTo(10, 0);
    expect(faceBox.y + faceBox.height - dateBox.y - dateBox.height).toBeCloseTo(
      10,
      0,
    );
    expect(dateBox.y).toBeGreaterThan(faceBox.y);
    expect(dateBox.x + dateBox.width).toBeLessThan(faceBox.x + faceBox.width);

    const content = back.locator(".back-content");
    const contentBox = (await content.boundingBox())!;
    expect(contentBox.y + contentBox.height).toBeLessThanOrEqual(dateBox.y);
    const heading = back.locator("h2");
    const headingBefore = (await heading.boundingBox())!;
    await content.evaluate((body) => {
      body.scrollTop = body.scrollHeight;
    });
    expect((await heading.boundingBox())!.y).toBeLessThan(headingBefore.y);
    expect(await date.boundingBox()).toEqual(dateBox);
    await expectReviewToFitViewport(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - innerHeight,
      ),
    ).toBeLessThanOrEqual(1);
  });
}

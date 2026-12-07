import { expect, test } from "@playwright/test";
import { card, dialogueFor } from "../frontend/review-fixture";

const second = {
  ...card,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  term: "second",
};
const batch = { prompt_version: "dialogue-v3", code: null };
for (const revealEarly of [true, false]) {
  test(`owned review resolves deferred context with early reveal ${revealEarly}`, async ({
    page,
  }) => {
    const dueUrls: string[] = [];
    await page.route("**/v1/reviews/due?*", (route) => {
      dueUrls.push(route.request().url());
      return route.fulfill({
        json: {
          items: [card, second],
          next_cursor: null,
          dialogues: {
            ...batch,
            items: [
              dialogueFor(second.id, {
                work_title: "Friends",
                kind: "tv",
                season: 2,
                episode: 14,
              }),
            ],
            deferred_card_ids: [card.id],
          },
        },
      });
    });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts: import("@playwright/test").Request[] = [];
    await page.route("**/v1/reviews/dialogues", async (route) => {
      posts.push(route.request());
      await hold;
      await route.fulfill({
        json: { ...batch, items: [dialogueFor(card.id)] },
      });
    });
    await page.goto("/__test__/auth/success");
    const active = page.locator('.swipe--card[aria-hidden="false"]');
    await expect(active).toHaveAccessibleName("Question card for second");
    const front = active.locator(".card-front");
    await expect(front).toContainText("AI-generated");
    await expect(
      front.getByText("— Friends (S2E14)", { exact: true }),
    ).toHaveCount(2);
    const answer = page.getByRole("button", { name: "Knew it" });
    await expect(answer).toHaveCount(0);
    await page.locator("#reveal-meaning").click();
    await expect(active).toHaveAttribute("data-reveal", /.+/);
    await expect(answer).toBeVisible();
    await answer.click();
    await expect(active.locator(".card-front")).toContainText(
      "Preparing a new scene",
    );
    if (revealEarly) {
      const reveal = page.locator("#reveal-meaning");
      await expect(reveal).toBeEnabled();
      await expect(answer).toHaveCount(0);
      await reveal.click();
      await expect(active).toHaveAttribute("data-reveal", /.+/);
      await expect(answer).toBeVisible();
    }
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/v1/reviews/dialogues"),
    );
    release();
    await (await response).finished();
    if (revealEarly) {
      await active.press("Enter");
      await expect(active).toHaveAccessibleName(`Answer card for ${card.term}`);
    }
    await expect(active.locator(".card-front")).toContainText(
      revealEarly ? card.example_sentence! : "AI-generated",
    );
    if (revealEarly) {
      await expect(active.locator(".card-front")).not.toContainText(
        "A new scene.",
      );
    } else {
      await expect(active.locator(".card-front")).toContainText("A new scene.");
    }
    expect(
      dueUrls.map((url) => new URL(url).searchParams.get("include_dialogues")),
    ).toEqual(["true"]);
    expect(posts.map((req) => [req.method(), req.postDataJSON()])).toEqual([
      ["POST", { card_ids: [card.id] }],
    ]);
  });
}
test("consent leaves the card and answer controls usable at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.route("**/v1/reviews/due?*", (route) =>
    route.fulfill({
      json: {
        items: [card],
        next_cursor: null,
        dialogues: {
          ...batch,
          code: "genai_consent_required",
          items: [],
          deferred_card_ids: [],
        },
      },
    }),
  );
  await page.goto("/__test__/auth/success");
  await expect(
    page.getByRole("button", { name: "Grant consent" }),
  ).toBeInViewport();
  const active = page.locator('.swipe--card[aria-hidden="false"]');
  await expect(active).toBeInViewport();
  const answer = page.getByRole("button", { name: "Knew it" });
  await expect(answer).toHaveCount(0);
  await active.press("Enter");
  await expect(active).toHaveAttribute("data-reveal", /.+/);
  await expect(answer).toBeInViewport({ ratio: 1 });
  await answer.click();
  await expect(
    page.getByRole("button", { name: "Submit Results" }),
  ).toBeVisible();
});

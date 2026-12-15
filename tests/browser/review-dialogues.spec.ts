import { expect, test } from "@playwright/test";
import { card, dialogueFor } from "../frontend/review-fixture";

const second = {
  ...card,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  term: "second",
};
const warning = { name: "AI example warning", exact: true };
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
    await expect(active.getByRole("button", warning)).toHaveCount(0);
    const answer = page.getByRole("button", { name: "Knew it" });
    await expect(answer).toHaveCount(0);
    await page.locator("#reveal-meaning").click();
    await expect(active).toHaveAttribute("data-reveal", /.+/);
    await expect(answer).toBeVisible();
    await answer.click();
    await expect(active.locator(".card-front")).toContainText(
      "Preparing a new scene",
    );
    await expect(active.getByRole("button", warning)).toHaveCount(0);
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
    await expect(active.getByRole("button", warning)).toHaveCount(0);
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
  await expect(active.getByRole("button", warning)).toHaveCount(0);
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

for (const code of ["generation_failed", "dialogue_quota_exceeded"]) {
  test(`front warning explains ${code} without turning or rating the card`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 700 });
    const example = card.example_sentence!.repeat(45);
    const message =
      code === "generation_failed"
        ? "Couldn't create an AI example for this card. Showing your saved example instead."
        : "Today's AI example limit has been reached. Showing your saved example instead.";
    await page.route("**/v1/reviews/due?*", (route) =>
      route.fulfill({
        json: {
          items: [{ ...card, example_sentence: example }],
          next_cursor: null,
          dialogues: {
            ...batch,
            code,
            deferred_card_ids: [],
            items:
              code === "generation_failed"
                ? [
                    {
                      card_id: card.id,
                      source: "fallback_example",
                      kind: null,
                      generated_on: null,
                      content: null,
                      fallback: {
                        example_sentence: example,
                        example_translation: null,
                      },
                    },
                  ]
                : [],
          },
        },
      }),
    );
    await page.goto("/__test__/auth/success");
    const active = page.getByRole("group", {
      name: "Question card for resilient",
    });
    const front = active.locator(".card-front");
    await expect(front).toContainText(card.example_sentence!);
    const button = front.getByRole("button", warning);
    const overlay = page.getByRole("dialog").filter({ hasText: message });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(front).toHaveCSS("user-select", "text");
    await button.scrollIntoViewIfNeeded();
    expect(await front.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const box = await button.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await expect(button).toHaveCSS("color", "rgb(180, 107, 57)");
    await expect(page.getByText(message)).toHaveCount(0);
    for (const key of ["Enter", "Space"]) {
      await button.press(key);
      await expect(overlay).toHaveText(message);
      await expect(button).toBeFocused();
      await expect(button).toHaveAccessibleDescription(message);
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(overlay).toBeInViewport({ ratio: 1 });
      await expect(overlay.getByRole("button")).toHaveCount(0);
      await page.keyboard.press(key);
      await expect(overlay).toBeHidden();
      await expect(button).toBeFocused();
      await expect(button).not.toHaveAttribute("aria-describedby");
    }
    await button.click();
    await overlay.click();
    for (const key of ["1", "2", "3", "4"]) await page.keyboard.press(key);
    await expect(overlay).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(overlay).toBeHidden();
    await expect(button).toBeFocused();
    await button.click();
    await page.mouse.click(2, 2);
    await expect(overlay).toBeHidden();
    await expect(active).toBeVisible();
    await expect(page.locator("#reveal-meaning")).toBeEnabled();
    await page.locator("#reveal-meaning").click();
    await expect(page.getByRole("button", { name: "Knew it" })).toBeVisible();
    await expect(page.getByRole("button", warning)).toHaveCount(0);
  });
}

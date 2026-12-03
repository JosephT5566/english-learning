import { expect, test } from "@playwright/test";
import { installMockGis } from "./auth-fixture";
import { card, dialogueFor } from "../frontend/review-fixture";

const second = {
  ...card,
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  term: "second",
};
const batch = { prompt_version: "dialogue-v1", code: null };
for (const flipEarly of [true, false]) {
  test(`owned review resolves deferred context with early flip ${flipEarly}`, async ({
    page,
  }) => {
    await installMockGis(page);
    await page.route("**/v1/reviews/due?*", (route) => {
      expect(
        new URL(route.request().url()).searchParams.get("include_dialogues"),
      ).toBe("true");
      return route.fulfill({
        json: {
          items: [card, second],
          next_cursor: null,
          dialogues: {
            ...batch,
            items: [dialogueFor(second.id)],
            deferred_card_ids: [card.id],
          },
        },
      });
    });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/v1/reviews/dialogues", async (route) => {
      expect(route.request().postDataJSON()).toEqual({ card_ids: [card.id] });
      await hold;
      await route.fulfill({
        json: { ...batch, items: [dialogueFor(card.id)] },
      });
    });
    await page.goto("/__test__/auth/success");
    const active = page.locator('.swipe--card[aria-hidden="false"]');
    await expect(active).toHaveAccessibleName("Question card for second");
    await expect(active.locator(".card-front")).toContainText("AI-generated");
    await active.press("Enter");
    await page.getByRole("button", { name: "Knew it" }).click();
    await expect(active.locator(".card-front")).toContainText(
      "Preparing a new scene",
    );
    if (flipEarly) {
      await expect(async () => {
        await active.press("Enter");
        await expect(active).toHaveAttribute("aria-expanded", "true", {
          timeout: 100,
        });
      }).toPass();
    }
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/v1/reviews/dialogues"),
    );
    release();
    await (await response).finished();
    if (flipEarly) await active.press("Enter");
    await expect(active.locator(".card-front")).toContainText(
      flipEarly ? card.example_sentence! : "AI-generated",
    );
    await expect(active.locator(".card-front")).toContainText(
      flipEarly ? "Preparing a new scene" : "A new scene.",
    );
  });
}
test("consent leaves the card and answer controls usable at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await installMockGis(page);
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
  await active.press("Enter");
  const answer = page.getByRole("button", { name: "Knew it" });
  await expect(answer).toBeInViewport({ ratio: 1 });
  await answer.click();
  await expect(
    page.getByRole("button", { name: "Submit Results" }),
  ).toBeVisible();
});

import { expect, test, type Page } from "@playwright/test";
import { seedSignedIn } from "./auth-fixture";

const deckId = "10000000-0000-4000-8000-000000000173";

const mockDeck = {
  id: deckId,
  title: "App Shell Scroll Deck",
  target_language: "en",
  explanation_language: "zh-TW",
  archived_at: null,
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

let root = "";
test.beforeEach(({ baseURL }) => {
  root = new URL(baseURL ?? "http://127.0.0.1:4173/").pathname.replace(
    /\/$/,
    "",
  );
});

function bottomNavLocator(page: Page) {
  return page.locator(
    "xpath=//nav[not(ancestor::header) and not(ancestor::*[@role='dialog'])]",
  );
}

async function mockLongProposalsPage(page: Page, count = 14) {
  const items = Array.from({ length: count }, (_, i) => ({
    proposal_id: `30000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    deck_id: deckId,
    created_at: "2026-12-10T09:00:00Z",
    expires_at: "2026-12-17T09:00:00Z",
    cards: [
      {
        idempotency_key: `40000000-0000-4000-8000-${String(i * 2 + 1).padStart(12, "0")}`,
        fields: {
          term: `proposal-term-${i}`,
          meaning: `meaning for proposal term ${i}`,
          synonyms: [],
          antonyms: [],
        },
      },
      {
        idempotency_key: `40000000-0000-4000-8000-${String(i * 2 + 2).padStart(12, "0")}`,
        fields: {
          term: `proposal-extra-${i}`,
          meaning: `extra meaning for proposal ${i}`,
          synonyms: [],
          antonyms: [],
        },
      },
    ],
    warnings: [],
  }));

  await page.route("**/v1/card-proposals", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: 200, json: { items } });
  });

  await page.route("**/v1/decks/*", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname === `/v1/decks/${deckId}`) {
      await route.fulfill({ status: 200, json: mockDeck });
      return;
    }
    await route.fallback();
  });
}

async function enterGuest(page: Page) {
  await page.goto(`${root}/`);
  await page
    .locator(".review-invitation")
    .getByRole("button", { name: "Continue as guest", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${root}/review$`));
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  test(`scroll container, fixed header, fixed background, and bottom nav on ${viewport.name} (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await seedSignedIn(page, `app-shell-scroll-${viewport.name}`);
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await mockLongProposalsPage(page);

    await page.goto(`${root}/card-proposals`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Pending proposals" }),
    ).toBeVisible();
    await expect(
      page.getByText("proposal-term-0", { exact: true }),
    ).toBeVisible();

    const scrollMetrics = await page.evaluate(() => {
      const main = document.getElementById("main-content");
      if (!main) throw new Error("Missing #main-content");
      main.scrollTop = main.scrollHeight;
      return {
        scrollTop: main.scrollTop,
        scrollHeight: main.scrollHeight,
        clientHeight: main.clientHeight,
        windowScrollY: window.scrollY,
      };
    });

    expect(scrollMetrics.scrollHeight).toBeGreaterThan(
      scrollMetrics.clientHeight,
    );
    expect(scrollMetrics.scrollTop).toBeGreaterThan(0);
    expect(scrollMetrics.windowScrollY).toBe(0);

    const header = page.getByRole("banner");
    await expect(header).toBeInViewport();
    const headerBox = await header.boundingBox();
    expect(headerBox).not.toBeNull();
    expect(headerBox!.y).toBeGreaterThanOrEqual(-1);
    expect(headerBox!.y).toBeLessThanOrEqual(4);

    const background = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const hasFixedElement = Array.from(document.querySelectorAll("*")).some(
        (el) => {
          const style = getComputedStyle(el);
          if (style.position !== "fixed" || style.backgroundImage === "none") {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return (
            rect.width >= vw - 1 &&
            rect.height >= vh - 1 &&
            rect.left <= 1 &&
            rect.top <= 1
          );
        },
      );

      const hasFixedPseudo = [
        document.body,
        document.querySelector(".app"),
      ].some((el) => {
        if (!el) return false;
        return ["::before", "::after"].some((pseudo) => {
          const style = getComputedStyle(el, pseudo);
          if (
            style.position !== "fixed" ||
            style.content === "none" ||
            style.backgroundImage === "none"
          ) {
            return false;
          }
          const width = parseFloat(style.width);
          const height = parseFloat(style.height);
          return width >= vw - 1 && height >= vh - 1;
        });
      });

      return {
        bodyBackgroundAttachment: bodyStyle.backgroundAttachment,
        hasFixedLayer: hasFixedElement || hasFixedPseudo,
      };
    });

    expect(background.bodyBackgroundAttachment).not.toBe("fixed");
    expect(background.hasFixedLayer).toBe(true);

    const bottomNav = bottomNavLocator(page);
    if (viewport.mobile) {
      await expect(bottomNav).toBeVisible();
      const navBox = await bottomNav.boundingBox();
      expect(navBox).not.toBeNull();
      expect(navBox!.y + navBox!.height).toBeLessThanOrEqual(
        viewport.height + 1,
      );
      expect(navBox!.y).toBeGreaterThanOrEqual(viewport.height / 2);
    } else {
      await expect(bottomNav).not.toBeVisible();
    }
  });
}

test("route navigation resets #main-content scroll to top", async ({
  page,
}) => {
  await seedSignedIn(page, "app-shell-scroll-reset");
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockLongProposalsPage(page);

  await page.goto(`${root}/card-proposals`);
  await expect(
    page.getByText("proposal-term-0", { exact: true }),
  ).toBeVisible();

  const scrolledTop = await page.evaluate(() => {
    const main = document.getElementById("main-content");
    if (!main) throw new Error("Missing #main-content");
    main.scrollTop = main.scrollHeight;
    return main.scrollTop;
  });
  expect(scrolledTop).toBeGreaterThan(0);

  await page
    .getByRole("banner")
    .getByRole("link", { name: "Search", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`${root}/search$`));

  await expect
    .poll(() =>
      page.evaluate(() => document.getElementById("main-content")?.scrollTop),
    )
    .toBe(0);
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  test(`signed-in header and navigation layout on ${viewport.name} (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await seedSignedIn(page, `app-shell-header-${viewport.name}`);
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto(`${root}/review`);

    const header = page.getByRole("banner");
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    expect(headerBox).not.toBeNull();

    const openMenu = header.getByRole("button", { name: "Open menu" });
    await expect(openMenu).toBeVisible();
    const menuBox = await openMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeLessThan(viewport.width / 3);
    expect(menuBox!.y).toBeLessThan(headerBox!.y + headerBox!.height);
    expect(menuBox!.width).toBeGreaterThanOrEqual(44);
    expect(menuBox!.height).toBeGreaterThanOrEqual(44);

    const homeLink = header.getByRole("link", { name: "Home", exact: true });
    await expect(homeLink).toBeVisible();
    await expect(
      homeLink.locator('img[src$="/icons/icon-192.png"]'),
    ).toBeVisible();
    expect(await header.innerText()).not.toContain("English Learning");
    await expect(
      page.getByRole("link", { name: "Home", exact: true }),
    ).toHaveCount(1);

    const homeBox = await homeLink.boundingBox();
    expect(homeBox).not.toBeNull();
    const homeCenter = homeBox!.x + homeBox!.width / 2;
    expect(Math.abs(homeCenter - viewport.width / 2)).toBeLessThanOrEqual(8);

    await expect(
      header.getByRole("link", { name: "Search", exact: true }),
    ).toBeVisible();
    await expect(
      header.getByRole("link", { name: /^Pending proposals/ }),
    ).toBeVisible();
    await expect(
      header.getByRole("button", { name: /Account menu for/ }),
    ).toBeVisible();

    const bottomNav = bottomNavLocator(page);
    if (viewport.mobile) {
      await expect(bottomNav).toBeVisible();
      const reviewLink = bottomNav.getByRole("link", {
        name: "Review",
        exact: true,
      });
      await expect(reviewLink).toBeVisible();
      await expect(reviewLink).toHaveAttribute("aria-current", "page");
      await expect(
        bottomNav.getByRole("link", { name: "Decks", exact: true }),
      ).toBeVisible();
      await expect(
        bottomNav.getByRole("link", { name: "Assistant", exact: true }),
      ).toBeVisible();

      await expect(
        header.getByRole("link", { name: "Review", exact: true }),
      ).not.toBeVisible();
      await expect(
        header.getByRole("link", { name: "Decks", exact: true }),
      ).not.toBeVisible();
      await expect(
        header.getByRole("link", { name: "Assistant", exact: true }),
      ).not.toBeVisible();
    } else {
      const reviewLink = header.getByRole("link", {
        name: "Review",
        exact: true,
      });
      await expect(reviewLink).toBeVisible();
      await expect(reviewLink).toHaveAttribute("aria-current", "page");
      await expect(
        header.getByRole("link", { name: "Decks", exact: true }),
      ).toBeVisible();
      await expect(
        header.getByRole("link", { name: "Assistant", exact: true }),
      ).toBeVisible();
      await expect(bottomNav).not.toBeVisible();
    }
  });
}

test("left drawer opens, lists navigation and account actions, and closes via Escape, link click, and backdrop", async ({
  page,
}) => {
  await seedSignedIn(page, "app-shell-drawer");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${root}/review`);

  const openMenu = page.getByRole("button", { name: "Open menu" });
  await expect(openMenu).toHaveAttribute("aria-expanded", "false");

  await openMenu.click();
  await expect(openMenu).toHaveAttribute("aria-expanded", "true");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeLessThanOrEqual(2);

  for (const name of [
    "Home",
    "Review",
    "Decks",
    "Search",
    "Assistant",
    "Connected MCP clients",
  ]) {
    await expect(dialog.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await expect(
    dialog.getByRole("link", { name: /^Pending proposals/ }),
  ).toBeVisible();
  await expect(
    dialog
      .getByRole("button", { name: "Sign out", exact: true })
      .or(dialog.getByRole("menuitem", { name: "Sign out", exact: true })),
  ).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(openMenu).toHaveAttribute("aria-expanded", "false");
  await expect(openMenu).toBeFocused();

  await openMenu.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("link", { name: "Search", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${root}/search$`));

  await openMenu.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(380, 422);
  await expect(dialog).not.toBeVisible();
});

test("guest mode shows Guest review in mobile bottom nav, desktop header, and guest drawer actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterGuest(page);

  const bottomNav = bottomNavLocator(page);
  await expect(bottomNav).toBeVisible();
  await expect(
    bottomNav.getByRole("link", { name: "Guest review", exact: true }),
  ).toBeVisible();
  await expect(
    bottomNav.getByRole("link", { name: "Decks", exact: true }),
  ).toHaveCount(0);
  await expect(
    bottomNav.getByRole("link", { name: "Assistant", exact: true }),
  ).toHaveCount(0);

  const openMenu = page.getByRole("button", { name: "Open menu" });
  await openMenu.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog
      .getByRole("button", { name: "Sign in", exact: true })
      .or(dialog.getByRole("menuitem", { name: "Sign in", exact: true })),
  ).toBeVisible();
  await expect(
    dialog
      .getByRole("button", { name: "Leave guest practice", exact: true })
      .or(
        dialog.getByRole("menuitem", {
          name: "Leave guest practice",
          exact: true,
        }),
      ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Connected MCP clients", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    page
      .getByRole("banner")
      .getByRole("link", { name: "Guest review", exact: true }),
  ).toBeVisible();
  await expect(bottomNav).not.toBeVisible();
});

test("signed out on home hides bottom nav and private navigation links", async ({
  page,
}) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`${root}/`);

    await expect(bottomNavLocator(page)).not.toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toHaveCount(0);
    for (const name of ["Review", "Decks", "Search", "Assistant"]) {
      await expect(
        page.getByRole("link", { name, exact: true }),
      ).not.toBeVisible();
    }
    await expect(
      page.getByRole("link", { name: /^Pending proposals/ }),
    ).not.toBeVisible();
  }
});

for (const viewport of [
  { name: "mobile", width: 390, height: 844, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
]) {
  test(`/assistant keeps composer in viewport above bottom nav with no overflow on ${viewport.name} (${viewport.width}x${viewport.height})`, async ({
    page,
  }) => {
    await seedSignedIn(page, `app-shell-assistant-${viewport.name}`);
    await page.route("**/v1/me/genai-consent", (route) =>
      route.fulfill({ json: { genai_consent_at: "2026-11-13T00:00:00Z" } }),
    );
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.goto(`${root}/assistant`);

    const composer = page.locator(".composer");
    await expect(composer).toBeVisible();
    await expect(composer).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    if (viewport.mobile) {
      const bottomNav = bottomNavLocator(page);
      await expect(bottomNav).toBeVisible();
      const composerBox = await composer.boundingBox();
      const navBox = await bottomNav.boundingBox();
      expect(composerBox).not.toBeNull();
      expect(navBox).not.toBeNull();
      expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(
        navBox!.y + 1,
      );
    }
  });
}

test("home page has no horizontal overflow at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${root}/`);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

for (const width of [320, 768, 800]) {
  test(`signed-in header zones do not overlap .brand-link at ${width}px width`, async ({
    page,
  }) => {
    await seedSignedIn(page, `app-shell-no-overlap-${width}`);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${root}/review`);

    const header = page.getByRole("banner");
    await expect(header.locator(".brand-link")).toBeVisible();

    const geometry = await page.evaluate(() => {
      const brand = document.querySelector<HTMLElement>("header .brand-link");
      const leftZone = document.querySelector<HTMLElement>(
        "header .header-left",
      );
      const rightZone = document.querySelector<HTMLElement>(
        "header .header-right",
      );
      if (!brand || !leftZone || !rightZone) {
        throw new Error("Missing header zones");
      }

      const visibleRects = (root: HTMLElement) =>
        Array.from(root.querySelectorAll<HTMLElement>("a, button"))
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((el) => el.getBoundingClientRect());

      const brandRect = brand.getBoundingClientRect();
      const leftRects = visibleRects(leftZone);
      const rightRects = visibleRects(rightZone);

      return {
        brandLeft: brandRect.left,
        brandRight: brandRect.right,
        brandCenter: (brandRect.left + brandRect.right) / 2,
        leftZoneRight: Math.max(
          leftZone.getBoundingClientRect().right,
          ...leftRects.map((r) => r.right),
        ),
        rightZoneLeft: Math.min(
          rightZone.getBoundingClientRect().left,
          ...rightRects.map((r) => r.left),
        ),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    expect(geometry.leftZoneRight).toBeLessThanOrEqual(
      geometry.brandLeft + 0.5,
    );
    expect(geometry.rightZoneLeft).toBeGreaterThanOrEqual(
      geometry.brandRight - 0.5,
    );
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.innerWidth);
    if (width >= 768) {
      expect(Math.abs(geometry.brandCenter - width / 2)).toBeLessThanOrEqual(8);
    }
  });
}

import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import AccountMenu from "$lib/components/AccountMenu.svelte";
import type { ComponentProps } from "svelte";

vi.mock("$app/paths", () => ({
  base: "/english-learning",
  resolve: (path: string) => `/english-learning${path}`,
}));

function setup(props: Partial<ComponentProps<typeof AccountMenu>> = {}) {
  const onSignIn = vi.fn();
  const onSignOut = vi.fn();
  const view = render(AccountMenu, { onSignIn, onSignOut, ...props });
  return { ...view, onSignIn, onSignOut };
}

describe("Account menu connected MCP clients link", () => {
  it("shows a Connected MCP clients link to resolve('/oauth/clients') when signed in", async () => {
    setup({
      profile: { name: "Alex Chen", email: "alex@example.test" },
    });

    await fireEvent.click(
      screen.getByRole("button", { name: "Account menu for Alex Chen" }),
    );

    const item = await screen.findByText("Connected MCP clients");
    expect(item).toBeVisible();
    const anchor = item.closest("a");
    expect(anchor).not.toBeNull();
    expect(anchor).toHaveAttribute("href", "/english-learning/oauth/clients");
  });

  it("does not show Connected MCP clients in the guest menu", async () => {
    setup({ guest: true, timeRemaining: 15 * 60_000 });

    await fireEvent.click(
      screen.getByRole("button", { name: "Guest account menu" }),
    );

    await screen.findByRole("menu", { name: "Account" });
    expect(screen.queryByText("Connected MCP clients")).not.toBeInTheDocument();
  });
});

import { render, screen } from "@testing-library/svelte";
import { expect, it, vi } from "vitest";
import GoogleAuthButton from "$lib/components/GoogleAuthButton.svelte";
import { pendingReviewInfo } from "$lib/review/pending";

vi.mock("$lib/auth", () => ({ beginGoogleSignIn: vi.fn() }));

it.each([
  [1, "1 unsent answer on this device will be discarded when you sign in."],
  [3, "3 unsent answers on this device will be discarded when you sign in."],
])(
  "warns before Google sign-in when %i answers are pending",
  (count, message) => {
    pendingReviewInfo.set({
      count,
      ownerId: 1,
      email: null,
      expiresAt: Date.now() + 10000,
    });
    render(GoogleAuthButton);

    expect(
      screen.getByRole("button", { name: "Sign in with Google" }),
    ).toBeEnabled();
    expect(screen.queryByText(message)).toBeInTheDocument();
  },
);

it("omits the warning when there are no pending answers", () => {
  pendingReviewInfo.set({
    count: 0,
    ownerId: null,
    email: null,
    expiresAt: null,
  });
  render(GoogleAuthButton);

  expect(
    screen.queryByText(/will be discarded when you sign in/),
  ).not.toBeInTheDocument();
});

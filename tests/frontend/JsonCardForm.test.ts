import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authSession } from "$lib/stores/auth";
import JsonCardForm from "$lib/components/JsonCardForm.svelte";
import {
  ApiClientError,
  createCards,
  validateCardDrafts,
} from "$lib/api/client";
import { JSON_QUEUE_KEY } from "$lib/management/json-cards";

vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
vi.mock("$lib/auth", async () => {
  const { get } = await import("svelte/store");
  const { authSession } = await import("$lib/stores/auth");
  return {
    getProfile: () => {
      const session = get(authSession);
      return session.kind === "authenticated" || session.kind === "expired"
        ? session.profile
        : null;
    },
    getTokenIfValid: vi.fn(),
    signOut: vi.fn(),
  };
});
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  createCards: vi.fn(),
  validateCardDrafts: vi.fn(),
}));
const deck = {
  id: "deck",
  title: "Words",
  target_language: "en",
  explanation_language: "zh-TW",
  version: 1,
  created_at: "",
  updated_at: "",
  archived_at: null,
} as const;
const drafts = [
  { term: "learn", meaning: "study", synonyms: [], antonyms: [] },
  { term: "practice", meaning: "repeat", synonyms: [], antonyms: [] },
];
function setup() {
  return render(JsonCardForm, {
    props: { deck, onbusy: vi.fn(), onqueue: vi.fn(), oncreated: vi.fn() },
  });
}
async function preview() {
  await fireEvent.input(screen.getByLabelText("Card JSON"), {
    target: { value: JSON.stringify({ cards: drafts }) },
  });
  await fireEvent.click(
    screen.getByRole("button", { name: "Validate and preview" }),
  );
  await screen.findByText("learn", { exact: true });
}

beforeEach(() => {
  authSession.set({
    kind: "authenticated",
    profile: { id: 1, email: "owner@example.test" },
  });
  localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(validateCardDrafts).mockResolvedValue(structuredClone(drafts));
});

describe("JSON card authoring", () => {
  it("retains preview drafts on expiry and disables bulk creation", async () => {
    setup();
    expect(
      screen.queryByText(/Use your own AI to prepare cards/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Start with the deck's prompt"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("One JSON object · 1–20 cards · up to 100,000 bytes"),
    ).not.toBeInTheDocument();
    await preview();
    expect(
      screen.queryByText(/Selected cards are saved together/),
    ).not.toBeInTheDocument();
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner@example.test" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Add selected cards (2)" }),
      ).toBeDisabled(),
    );
    expect(screen.getByText("learn", { exact: true })).toBeVisible();
    expect(createCards).not.toHaveBeenCalled();
  });
  it("does not save a late preview response after the account changes", async () => {
    let finish!: (value: typeof drafts) => void;
    vi.mocked(validateCardDrafts).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    setup();
    await fireEvent.input(screen.getByLabelText("Card JSON"), {
      target: { value: JSON.stringify({ cards: drafts }) },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Validate and preview" }),
    );
    await waitFor(() => expect(validateCardDrafts).toHaveBeenCalledTimes(1));
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "different@example.test" },
    });
    finish(drafts);
    await Promise.resolve();
    await Promise.resolve();
    expect(localStorage.getItem(JSON_QUEUE_KEY)).toBeNull();
    expect(
      screen.queryByText("learn", { exact: true }),
    ).not.toBeInTheDocument();
  });
  it("formats without changing content or sending a request, including large number tokens", async () => {
    setup();
    const input = screen.getByLabelText("Card JSON") as HTMLTextAreaElement;
    await fireEvent.input(input, {
      target: {
        value:
          '{"cards":[{"term":"學習","meaning":"study","unknown":9007199254740993}]}',
      },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Format JSON" }));
    expect(input.value).toContain('\n  "cards": [\n    {');
    expect(input.value).toContain("9007199254740993");
    expect(input.value).toContain("學習");
    expect(
      await screen.findByText(
        "Card 1 · unknown: Remove this unsupported field.",
      ),
    ).toBeVisible();
    expect(validateCardDrafts).not.toHaveBeenCalled();
    expect(createCards).not.toHaveBeenCalled();
  });
  it("keeps malformed input and selects its syntax error, then clears stale locations on edit", async () => {
    setup();
    const input = screen.getByLabelText("Card JSON") as HTMLTextAreaElement;
    const source = '{\n  "cards": @\n}';
    await fireEvent.input(input, { target: { value: source } });
    await fireEvent.click(screen.getByRole("button", { name: "Format JSON" }));
    expect(input.value).toBe(source);
    expect(
      await screen.findByText("Error 1: Line 2, column 12."),
    ).toBeVisible();
    await fireEvent.click(
      screen.getByRole("button", { name: "Jump to error 1" }),
    );
    expect(input).toHaveFocus();
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(
      "@",
    );
    await fireEvent.input(input, {
      target: { value: JSON.stringify({ cards: drafts }) },
    });
    expect(
      screen.queryByRole("button", { name: "Jump to error 1" }),
    ).not.toBeInTheDocument();
    expect(validateCardDrafts).not.toHaveBeenCalled();
  });
  it("locates schema errors in the original text before normalization", async () => {
    setup();
    const input = screen.getByLabelText("Card JSON") as HTMLTextAreaElement;
    await fireEvent.input(input, {
      target: { value: '{\n  "cards": [{"term":"  ","meaning":"study"}]\n}' },
    });
    await fireEvent.click(
      await screen.findByRole("button", { name: "Jump to error 1" }),
    );
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(
      '"  "',
    );
  });
  it("validates pasted card fields after a short delay without calling the backend", async () => {
    setup();
    const input = screen.getByLabelText("Card JSON");
    await fireEvent.input(input, {
      target: { value: '{"cards":[{"term":"learn"}]}' },
    });
    expect(
      await screen.findByText("Card 1 · meaning: This field is required."),
    ).toBeVisible();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByRole("button", { name: "Validate and preview" }),
    ).toBeDisabled();
    expect(validateCardDrafts).not.toHaveBeenCalled();
    await fireEvent.input(input, {
      target: { value: JSON.stringify({ cards: [drafts[0]] }) },
    });
    await waitFor(() =>
      expect(screen.queryByText("Checking JSON…")).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText(
        "JSON format looks valid. Preview to check it with your deck.",
      ),
    ).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-describedby", "json-local-validation");
    const validationStatus = document.getElementById("json-local-validation");
    expect(validationStatus).toHaveAttribute("role", "status");
    expect(screen.getByText("JSON format looks valid.")).toHaveClass("sr-only");
    expect(validationStatus).toContainElement(
      screen.getByText("JSON format looks valid."),
    );
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(
      screen.getByRole("button", { name: "Validate and preview" }),
    ).toBeEnabled();
    expect(validateCardDrafts).not.toHaveBeenCalled();
  });
  it("checks the latest input when typing replaces an invalid paste", async () => {
    setup();
    const input = screen.getByLabelText("Card JSON");
    await fireEvent.input(input, { target: { value: '{"cards":[{}]}' } });
    await fireEvent.input(input, {
      target: { value: JSON.stringify({ cards: [drafts[0]] }) },
    });
    await waitFor(() =>
      expect(screen.queryByText("Checking JSON…")).not.toBeInTheDocument(),
    );
    expect(document.getElementById("json-local-validation")).toContainElement(
      screen.getByText("JSON format looks valid."),
    );
    expect(
      screen.queryByText(
        "JSON format looks valid. Preview to check it with your deck.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Card 1 · meaning: This field is required."),
    ).not.toBeInTheDocument();
    expect(validateCardDrafts).not.toHaveBeenCalled();
  });
  it("rejects invalid draft edits locally before confirmation calls", async () => {
    setup();
    await preview();
    await fireEvent.click(screen.getByRole("button", { name: "Edit card 1" }));
    for (const text of [
      "Start with the two things you need to study. Add detail only when it helps.",
      "Pronunciation, type, definition, and date",
      "Sentence, translation, and source",
      "Synonyms and antonyms",
      "Personal context and supplementary detail",
      "Press Enter or choose Add. Commas separate words.",
    ]) {
      expect(screen.queryAllByText(text)).toHaveLength(0);
    }
    await fireEvent.input(screen.getByLabelText("Meaning"), {
      target: { value: "   " },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Apply draft edits" }),
    );
    await fireEvent.click(
      screen.getByRole("button", { name: "Add selected cards (2)" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Card 1 · meaning: Enter a nonblank value.",
    );
    expect(validateCardDrafts).toHaveBeenCalledOnce();
    expect(createCards).not.toHaveBeenCalled();
  });

  it("does not submit malformed JSON or create cards during preview", async () => {
    setup();
    await fireEvent.input(screen.getByLabelText("Card JSON"), {
      target: { value: "```json" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Validate and preview" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("valid JSON");
    expect(validateCardDrafts).not.toHaveBeenCalled();
    await preview();
    expect(createCards).not.toHaveBeenCalled();
  });
  it("shows backend card and field errors", async () => {
    vi.mocked(validateCardDrafts).mockRejectedValue(
      new ApiClientError(
        "Invalid",
        "api",
        false,
        422,
        "validation_failed",
        undefined,
        {
          fields: [
            {
              path: ["body", "cards", 1, "meaning"],
              message: "This field is required.",
            },
          ],
        },
      ),
    );
    setup();
    await fireEvent.input(screen.getByLabelText("Card JSON"), {
      target: { value: JSON.stringify({ cards: drafts }) },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Validate and preview" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Card 2 · meaning",
    );
  });
  it.each([
    { language: "en", term: "learn", meaning: "edited" },
    { language: "ja", term: "学ぶ", meaning: "學習" },
  ] as const)(
    "normalizes edited $language selection locally and confirms with one bulk request",
    async ({ language, term, meaning }) => {
      render(JsonCardForm, {
        props: {
          deck: { ...deck, target_language: language },
          onbusy: vi.fn(),
          onqueue: vi.fn(),
          oncreated: vi.fn(),
        },
      });
      await preview();
      await fireEvent.click(screen.getByRole("checkbox", { name: "Card 2" }));
      await fireEvent.click(
        screen.getByRole("button", { name: "Edit card 1" }),
      );
      await fireEvent.input(screen.getByLabelText("Term"), {
        target: { value: `  ${term}  ` },
      });
      await fireEvent.input(screen.getByLabelText("Meaning"), {
        target: { value: `  ${meaning}  ` },
      });
      await fireEvent.click(
        screen.getByRole("button", { name: "Apply draft edits" }),
      );
      vi.mocked(createCards).mockImplementationOnce(async (_deck, payload) => {
        const saved = JSON.parse(localStorage.getItem(JSON_QUEUE_KEY)!);
        expect(saved.entries[0].status).toBe("unconfirmed");
        expect(saved.entries[0].fields).toEqual(payload.cards[0].fields);
        expect(saved.entries[0].fields).toMatchObject({ term, meaning });
        return [{ id: "created" }] as never;
      });
      await fireEvent.click(
        screen.getByRole("button", { name: "Add selected cards (1)" }),
      );
      await waitFor(() => expect(createCards).toHaveBeenCalledOnce());
      expect(validateCardDrafts).toHaveBeenCalledOnce();
      const stored = JSON.parse(localStorage.getItem(JSON_QUEUE_KEY)!);
      expect(stored.entries[0].fields).toMatchObject({ term, meaning });
      expect(stored.entries[1].status).toBe("ready");
      expect(createCards).toHaveBeenCalledWith("deck", {
        cards: [
          {
            idempotency_key: expect.any(String),
            fields: expect.objectContaining({ term, meaning }),
          },
        ],
      });
    },
  );
  it("restores the entire uncertain selection and retries the exact keys/body", async () => {
    vi.mocked(createCards).mockRejectedValueOnce(
      new ApiClientError("Offline", "network", true),
    );
    const view = setup();
    await preview();
    await fireEvent.click(
      screen.getByRole("button", { name: "Add selected cards (2)" }),
    );
    await screen.findByRole("button", { name: "Retry unchanged cards" });
    const firstAttempt = vi.mocked(createCards).mock.calls[0];
    const restored = JSON.parse(localStorage.getItem(JSON_QUEUE_KEY)!);
    expect(restored.entries[0].status).toBe("unconfirmed");
    expect(restored.entries[1].status).toBe("unconfirmed");
    expect(screen.getByRole("button", { name: "Edit card 2" })).toBeDisabled();
    view.unmount();
    render(JsonCardForm, {
      props: {
        deck,
        restored,
        onbusy: vi.fn(),
        onqueue: vi.fn(),
        oncreated: vi.fn(),
      },
    });
    vi.mocked(createCards).mockResolvedValueOnce([
      { id: "first" },
      { id: "second" },
    ] as never);
    await fireEvent.click(
      screen.getByRole("button", { name: "Retry unchanged cards" }),
    );
    await waitFor(() => expect(createCards).toHaveBeenCalledTimes(2));
    expect(vi.mocked(createCards).mock.calls[1]).toEqual(firstAttempt);
    expect(validateCardDrafts).toHaveBeenCalledOnce();
  });

  it("blocks writes when the exact command cannot be stored, then retries unchanged", async () => {
    setup();
    await preview();
    const setItem = Storage.prototype.setItem;
    const storage = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(setItem)
      .mockImplementationOnce(() => {
        throw new Error("Storage unavailable");
      });
    await fireEvent.click(
      screen.getByRole("button", { name: "Add selected cards (2)" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Storage unavailable",
    );
    expect(createCards).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Edit card 1" })).toBeDisabled();
    storage.mockRestore();
    vi.mocked(createCards).mockResolvedValueOnce([
      { id: "first" },
      { id: "second" },
    ] as never);
    await fireEvent.click(
      screen.getByRole("button", { name: "Retry unchanged cards" }),
    );
    await waitFor(() => expect(createCards).toHaveBeenCalledOnce());
    expect(validateCardDrafts).toHaveBeenCalledOnce();
  });
  it("skips confirmed entries in a restored legacy queue", async () => {
    const restored = {
      version: 1 as const,
      owner: "1",
      deckId: "deck",
      entries: drafts.map((fields, index) => ({
        fields,
        selected: true,
        key:
          index === 0
            ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
            : "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        status: index === 0 ? ("confirmed" as const) : ("unconfirmed" as const),
      })),
    };
    vi.mocked(createCards).mockResolvedValueOnce([{ id: "second" }] as never);
    render(JsonCardForm, {
      props: {
        deck,
        restored,
        onbusy: vi.fn(),
        onqueue: vi.fn(),
        oncreated: vi.fn(),
      },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: "Retry unchanged cards" }),
    );
    await waitFor(() => expect(createCards).toHaveBeenCalledOnce());
    expect(createCards).toHaveBeenCalledWith("deck", {
      cards: [{ idempotency_key: restored.entries[1].key, fields: drafts[1] }],
    });
    expect(validateCardDrafts).not.toHaveBeenCalled();
  });
});

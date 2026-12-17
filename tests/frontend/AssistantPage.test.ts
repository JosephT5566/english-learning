import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import {
  createPendingAssistantProposal,
  savePendingAssistantProposal,
  PENDING_ASSISTANT_STORAGE_KEY,
} from "$lib/assistant/pending";
import { authSession } from "$lib/stores/auth";
import type { ClarificationQuestion } from "$lib/api/client";
import AssistantPage from "../../src/routes/assistant/+page.svelte";

const api = vi.hoisted(() => ({
  createCard: vi.fn(),
  getGenAIConsent: vi.fn(),
  grantGenAIConsent: vi.fn(),
  withdrawGenAIConsent: vi.fn(),
  streamAssistantReply: vi.fn(),
}));
vi.mock("$env/dynamic/public", () => ({
  env: { PUBLIC_API_BASE_URL: "https://api.example.test" },
}));
vi.mock("$lib/auth", () => ({
  getTokenIfValid: () => "test-token",
  ensureAccessToken: async () => "test-token",
  getSessionGeneration: () => 0,
  getProfile: () => {
    const session = get(authSession);
    return session.kind === "authenticated" || session.kind === "expired"
      ? session.profile
      : null;
  },
}));
vi.mock("$lib/api/client", async (original) => ({
  ...(await original<typeof import("$lib/api/client")>()),
  ...api,
}));

const event = (name: string, body: object) =>
  `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`;

const streamError = event("error", {
  code: "generation_failed",
  message: "Generation failed.",
  retryable: true,
});

async function respondWithSse(
  body: string,
  requestId = "assistant-debug-error",
) {
  const { streamAssistantReply } =
    await vi.importActual<typeof import("$lib/api/client")>("$lib/api/client");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      new Response(body, {
        headers: {
          "Content-Type": "text/event-stream",
          "X-Request-ID": requestId,
        },
      }),
    ),
  );
  api.streamAssistantReply.mockImplementationOnce(streamAssistantReply);
}

const granted = { genai_consent_at: "2026-11-12T00:00:00Z" };
describe("assistant page composer and consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 1, email: "owner-a@example.test" },
    });
    api.getGenAIConsent.mockResolvedValue(granted);
    api.grantGenAIConsent.mockResolvedValue(granted);
    api.withdrawGenAIConsent.mockResolvedValue({ genai_consent_at: null });
    api.streamAssistantReply.mockResolvedValue({
      stop: "completed",
      tools: [],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function sendDebugQuestion() {
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "Make a card" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  }

  it("shows debug details below tool attempts and preserves their text and fold state", async () => {
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, ontext) => {
        ontext("Choose a deck.");
        return {
          stop: "completed",
          requestId: "assistant-debug-123",
          usage: { input_tokens: 30, output_tokens: 9, total_tokens: 39 },
          steps: [
            {
              step: 1,
              tools_disabled: false,
              status: "tools_processed",
              tool_names: ["propose_cards"],
              final_reason: "terminal_tool",
            },
            {
              step: 2,
              tools_disabled: true,
              status: "completed",
              tool_names: [],
              final_reason: null,
              usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
            },
          ],
          tools: [
            {
              name: "propose_cards",
              status: "ok",
              result_code: "needs_deck",
              counts: { deck_option_count: 7 },
            },
          ],
        };
      },
    );

    await sendDebugQuestion();
    expect(
      await screen.findByText("Choose a deck.", { exact: true }),
    ).toBeVisible();
    const attemptsSummary = await screen.findByText("Tool call attempts · 1");
    const attempts = attemptsSummary.closest("details");
    expect(attempts).not.toHaveAttribute("open");
    const debugSummary = await screen.findByText("Debug details", {
      exact: true,
    });
    const debug = debugSummary.closest("details");
    if (!attempts || !debug) throw new Error("Expected two details elements");
    expect(attempts.nextElementSibling).toBe(debug);
    expect(debug).not.toHaveAttribute("open");

    await fireEvent.click(attemptsSummary);
    expect(
      within(attempts).getByText("Propose cards", { exact: true }),
    ).toBeVisible();
    const attemptsText = attempts.textContent;
    await fireEvent.click(debugSummary);
    expect(debug).toHaveAttribute("open");
    expect(attempts).toHaveAttribute("open");
    expect(attempts.textContent).toBe(attemptsText);
    for (const line of [
      "Request ID: assistant-debug-123",
      "Stop reason: completed",
      "Final reason: terminal_tool",
      "Usage: input 30 · output 9 · total 39",
      "Step 1 · tools enabled · tools_processed · final reason terminal_tool",
      "Step 2 · tools disabled · completed · final reason none · usage in 12 / out 4 / total 16",
      "Propose cards · ok · needs_deck · 7 decks",
    ]) {
      expect(within(debug).getByText(line, { exact: true })).toBeVisible();
    }
  });

  it("waits for a tool-free legacy stream to end before showing unavailable debug details", async () => {
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, ontext) => {
        ontext("No tools needed.");
        await gate;
        return { stop: "completed", tools: [] };
      },
    );

    await sendDebugQuestion();
    expect(
      await screen.findByText("No tools needed.", { exact: true }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Replying…" })).toBeDisabled();
    expect(
      screen.queryByText("Debug details", { exact: true }),
    ).not.toBeInTheDocument();
    finish();
    await screen.findByRole("button", { name: "Send message" });
    expect(screen.queryByText(/Tool call attempts/)).not.toBeInTheDocument();
    await fireEvent.click(
      await screen.findByText("Debug details", { exact: true }),
    );
    expect(screen.getByText("Request ID: unavailable")).toBeVisible();
    expect(screen.getByText("Step trace unavailable")).toBeVisible();
    expect(screen.getByText("No tools needed.", { exact: true })).toBeVisible();
  });

  it.each([undefined, null])(
    "shows unavailable for a tool result of %s",
    async (result_code) => {
      await respondWithSse(
        event("delta", { text: "Here are your due cards." }) +
          event("done", {
            stop_reason: "completed",
            tool_calls: [{ name: "get_due_cards", status: "ok", result_code }],
          }),
      );
      await sendDebugQuestion();
      await fireEvent.click(await screen.findByText("Debug details"));
      expect(
        screen.getByText("Get due cards · ok · result unavailable", {
          exact: true,
        }),
      ).toBeVisible();
    },
  );

  it("removes a card-list-only failed turn and restores the draft", async () => {
    await respondWithSse(
      event("part", {
        id: "card-list-part",
        type: "card_list",
        payload: {
          purpose: "due",
          items: [
            { id: "card", deck_id: "deck", term: "harbor", meaning: "port" },
          ],
        },
      }) + streamError,
    );

    await sendDebugQuestion();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Generation failed.",
    );
    expect(screen.getByLabelText("Ask the assistant")).toHaveValue(
      "Make a card",
    );
    expect(
      screen.queryByText("Make a card", { exact: true }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Debug details")).not.toBeInTheDocument();
  });

  it.each([
    ["an SSE error", streamError, "Generation failed."],
    ["EOF", "", "The assistant response was interrupted."],
    [
      "malformed JSON",
      "event: done\ndata: {\n\n",
      "The assistant response was interrupted.",
    ],
  ])(
    "shows debug details for a partial reply followed by %s",
    async (_case, tail, message) => {
      await respondWithSse(event("delta", { text: "Partial reply." }) + tail);
      await sendDebugQuestion();

      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(screen.getByText("Partial reply.", { exact: true })).toBeVisible();
      const summary = await screen.findByText("Debug details");
      expect(summary.closest("details")).not.toHaveAttribute("open");
      await fireEvent.click(summary);
      expect(
        screen.getByText("Request ID: assistant-debug-error"),
      ).toBeVisible();
      expect(screen.getByText("Stop reason: unavailable")).toBeVisible();
      expect(screen.getByText("Step trace unavailable")).toBeVisible();
    },
  );

  it.each(["timeout", "max_steps"])(
    "shows debug details for a tool-free %s with empty steps",
    async (stop_reason) => {
      await respondWithSse(
        event("done", { stop_reason, tool_calls: [], steps: [] }),
      );
      await sendDebugQuestion();

      expect(screen.queryByText(/Tool call attempts/)).not.toBeInTheDocument();
      await fireEvent.click(await screen.findByText("Debug details"));
      expect(screen.getByText(`Stop reason: ${stop_reason}`)).toBeVisible();
      expect(screen.getByText("Step trace unavailable")).toBeVisible();
    },
  );

  it("renders repeated step ordinals and keeps debug data out of the next request", async () => {
    const requestId = "private-request-id";
    const privateTool = "private-tool-name";
    const privateFields = [
      privateTool,
      "private-tool-argument",
      "private-result-code",
      "private-count-key",
      "private-final-reason",
      "private-step-status",
    ];
    await respondWithSse(
      event("delta", { text: "First answer." }) +
        event("done", {
          stop_reason: "completed",
          tool_calls: [
            {
              name: privateTool,
              status: "ok",
              arguments: { term: "private-tool-argument" },
              result_code: "private-result-code",
              counts: { "private-count-key": 7 },
            },
          ],
          steps: [
            {
              step: 1,
              tools_disabled: false,
              status: "tools_processed",
              tool_names: [privateTool],
              final_reason: null,
            },
            {
              step: 1,
              tools_disabled: true,
              status: "completed",
              tool_names: [],
              final_reason: "answer_pending",
            },
            {
              step: 2,
              tools_disabled: true,
              status: "private-step-status",
              tool_names: [],
            },
            {
              step: 3,
              tools_disabled: true,
              status: "completed",
              tool_names: [],
              final_reason: "private-final-reason",
            },
          ],
        }),
      requestId,
    );
    await sendDebugQuestion();
    const summary = await screen.findByText("Debug details");
    await fireEvent.click(summary);
    const debug = summary.closest("details");
    if (!debug) throw new Error("Expected Debug details");
    for (const line of [
      `Request ID: ${requestId}`,
      "Step 1 · tools enabled · tools_processed · final reason none",
      "Step 1 · tools disabled · completed · final reason answer_pending",
      "Unknown tool · ok · result unavailable",
    ]) {
      expect(within(debug).getByText(line, { exact: true })).toBeVisible();
    }
    for (const value of privateFields) {
      expect(debug.textContent).not.toContain(value);
    }

    await fireEvent.input(screen.getByLabelText("Ask the assistant"), {
      target: { value: "Follow up" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[1][0]).toEqual([
      { role: "user", content: "Make a card" },
      { role: "assistant", content: "First answer." },
      { role: "user", content: "Follow up" },
    ]);
  });

  async function askClarification(
    overrides: Partial<ClarificationQuestion> = {},
  ) {
    const question: ClarificationQuestion = {
      question_id: "q1",
      question: "Which bank?",
      purpose: "term",
      allow_free_text: true,
      options: [
        "Financial institution",
        "River bank",
        "A row",
        "Deposit money",
      ].map((label, index) => ({ id: `o${index}`, label })),
      ...overrides,
    };
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, ontext, _signal, options) => {
        ontext("Please choose a meaning.");
        options.onPart({
          id: "part1",
          type: "clarification_question",
          payload: question,
        });
        return { stop: "completed", tools: [] };
      },
    );
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "Make a bank card" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(input).not.toHaveAttribute("readonly"));
    return { input, question };
  }

  it("sends a term chip label and locks it through following replies and history", async () => {
    await askClarification();
    const chip = await screen.findByRole("button", { name: "River bank" });
    await fireEvent.click(chip);
    expect(api.streamAssistantReply.mock.calls[1][0].at(-1)).toEqual({
      role: "user",
      content: "River bank",
      parts: [
        { type: "clarification_answer", question_id: "q1", option_id: "o1" },
      ],
    });
    expect(await screen.findByText("Answered: River bank")).toBeVisible();
    expect(chip).toBeDisabled();
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelectorAll(".question")[1]).toHaveTextContent(
      "River bank",
    );
    const input = screen.getByLabelText("Ask the assistant");
    await waitFor(() => expect(input).not.toHaveAttribute("readonly"));
    await fireEvent.input(input, { target: { value: "Continue" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[2][0][2].parts).toEqual([
      { type: "clarification_answer", question_id: "q1", option_id: "o1" },
    ]);
    expect(chip).toBeDisabled();
  });

  it.each(["card", "composer"])(
    "sends %s free text as the pending term answer",
    async (path) => {
      const { input } = await askClarification();
      await screen.findByRole("button", { name: "River bank" });
      await fireEvent.input(
        path === "card"
          ? screen.getByLabelText("Or describe it yourself")
          : input,
        { target: { value: "  The edge of a river  " } },
      );
      await fireEvent.click(
        screen.getByRole("button", {
          name: path === "card" ? "Send description" : "Send message",
        }),
      );
      expect(api.streamAssistantReply.mock.calls[1][0].at(-1)).toEqual({
        role: "user",
        content: "The edge of a river",
        parts: [
          {
            type: "clarification_answer",
            question_id: "q1",
            text: "The edge of a river",
          },
        ],
      });
      expect(
        await screen.findByText("Answered: The edge of a river"),
      ).toBeVisible();
      expect(input).toHaveValue("");
    },
  );

  it("keeps deck composer messages ordinary and requires explicit deck confirmation", async () => {
    const { input } = await askClarification({
      purpose: "deck",
      allow_free_text: false,
      question: "Which deck?",
      options: Array.from({ length: 20 }, (_, index) => ({
        id: `d${index}`,
        label: `Deck ${index}`,
        deck_id: `deck-id-${index}`,
      })),
    });
    const row = await screen.findByRole("radio", { name: "Deck 12" });
    expect(
      screen.getByRole("radiogroup", { name: "Which deck?" }),
    ).toBeVisible();
    expect(screen.getAllByRole("radio")).toHaveLength(20);
    expect(
      screen.queryByLabelText("Or describe it yourself"),
    ).not.toBeInTheDocument();
    await fireEvent.input(input, { target: { value: "Deck 12" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[1][0].at(-1)).toEqual({
      role: "user",
      content: "Deck 12",
    });
    await waitFor(() => expect(row).toBeEnabled());
    await fireEvent.click(row);
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(2);
    await fireEvent.click(
      screen.getByRole("button", { name: "Use this deck" }),
    );
    expect(api.streamAssistantReply.mock.calls[2][0].at(-1)).toEqual({
      role: "user",
      content: "Deck 12",
      parts: [
        {
          type: "clarification_answer",
          question_id: "q1",
          option_id: "d12",
          deck_id: "deck-id-12",
        },
      ],
    });
    expect(await screen.findByText("Answered: Deck 12")).toBeVisible();
    expect(row).toBeDisabled();
  });

  it("keeps composer text ordinary when term free text is forbidden", async () => {
    const { input } = await askClarification({ allow_free_text: false });
    await screen.findByRole("button", { name: "River bank" });
    expect(
      screen.queryByLabelText("Or describe it yourself"),
    ).not.toBeInTheDocument();
    await fireEvent.input(input, { target: { value: "New request" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[1][0].at(-1)).toEqual({
      role: "user",
      content: "New request",
    });
  });

  it("restores pending choices after a failed answer send and guards duplicate in-flight sends", async () => {
    await askClarification();
    let reject: (cause: Error) => void = () => {};
    api.streamAssistantReply.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    const chip = screen.getByRole("button", { name: "River bank" });
    await fireEvent.click(chip);
    await fireEvent.click(chip);
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(2);
    reject(new Error("offline"));
    await screen.findByRole("alert");
    await waitFor(() => expect(chip).toBeEnabled());
    expect(screen.queryByText("Answered: River bank")).not.toBeInTheDocument();
    await fireEvent.click(chip);
    expect(api.streamAssistantReply.mock.calls[2][0].at(-1).parts).toEqual([
      { type: "clarification_answer", question_id: "q1", option_id: "o1" },
    ]);
  });

  it("disables clarification controls while consent withdrawal is pending", async () => {
    await askClarification();
    await fireEvent.click(
      screen.getByRole("button", {
        name: "AI consent is active. Manage AI consent",
      }),
    );
    expect(screen.getByRole("button", { name: "River bank" })).toBeDisabled();
    await fireEvent.click(screen.getByRole("button", { name: "River bank" }));
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(1);
  });

  it("makes only the latest unanswered question interactive", async () => {
    const { input, question } = await askClarification({
      allow_free_text: false,
    });
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, _ontext, _signal, options) => {
        options.onPart({
          id: "part2",
          type: "clarification_question",
          payload: {
            ...question,
            question_id: "q2",
            question: "Which scope?",
            options: [{ id: "scope", label: "Only bank" }],
          },
        });
        return { stop: "completed", tools: [] };
      },
    );
    await fireEvent.input(input, { target: { value: "Narrow the scope" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(
      await screen.findByRole("button", { name: "Only bank" }),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "River bank" })).toBeDisabled();
    await fireEvent.click(screen.getByRole("button", { name: "River bank" }));
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(2);
  });

  it("replaces the composer until explicit grant without auto-send", async () => {
    api.getGenAIConsent.mockResolvedValue({ genai_consent_at: null });
    render(AssistantPage);
    await screen.findByRole("button", { name: "Grant consent" });
    expect(
      screen.queryByLabelText("Ask the assistant"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Your messages and relevant card information are sent to Google Vertex AI. You can withdraw consent here at any time.",
      ),
    ).toBeVisible();
    await fireEvent.click(
      screen.getByRole("button", { name: "Grant consent" }),
    );
    await screen.findByLabelText("Ask the assistant");
    expect(api.streamAssistantReply).not.toHaveBeenCalled();
  });
  it("guards empty, IME, Shift+Enter and in-flight Enter without a Stop control", async () => {
    let finish: (value: { stop: "completed"; tools: [] }) => void = () => {};
    api.streamAssistantReply.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    expect(input).toHaveAttribute(
      "aria-describedby",
      "assistant-keyboard assistant-input-reason",
    );
    expect(document.getElementById("assistant-keyboard")).toHaveClass(
      "sr-only",
    );
    expect(document.getElementById("assistant-keyboard")).toHaveTextContent(
      /Shift\+Enter/,
    );
    expect(document.getElementById("assistant-input-reason")).toHaveClass(
      "sr-only",
    );
    expect(document.getElementById("assistant-input-reason")).toHaveTextContent(
      "Type a message to enable Send.",
    );
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(api.streamAssistantReply).not.toHaveBeenCalled();
    await fireEvent.input(input, { target: { value: "help me" } });
    await fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    await fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    await fireEvent.compositionStart(input);
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(api.streamAssistantReply).not.toHaveBeenCalled();
    await fireEvent.compositionEnd(input);
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Replying…" })).toBeDisabled();
    expect(input).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: /Stop/ }),
    ).not.toBeInTheDocument();
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(1);
    finish({ stop: "completed", tools: [] });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeInTheDocument(),
    );
    expect(
      screen.queryByText("Refreshing the page clears this conversation."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Ask about your cards or what’s due for review."),
    ).not.toBeInTheDocument();
  });

  it("remounts restored commands when switching directly between two owners", async () => {
    const a = pendingCommand("1", "A private term", "A private meaning");
    const b = pendingCommand("2", "B private term", "B private meaning");
    // Both commands use the legacy shared slot, as if another tab wrote B's command.
    localStorage.setItem(PENDING_ASSISTANT_STORAGE_KEY, JSON.stringify(a));
    render(AssistantPage);
    await screen.findByText("A private term");
    expect(screen.getByText("A private meaning")).toBeVisible();
    localStorage.setItem(PENDING_ASSISTANT_STORAGE_KEY, JSON.stringify(b));
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });
    await screen.findByRole("region", { name: "Card drafts for owner-b deck" });
    expect(screen.getByText("B private term")).toBeVisible();
    expect(screen.getByText("B private meaning")).toBeVisible();
    expect(screen.queryByText("A private term")).not.toBeInTheDocument();
    expect(screen.queryByText("A private meaning")).not.toBeInTheDocument();
    api.createCard.mockResolvedValue({ id: createdId, term: "B private term" });
    await fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.createCard).toHaveBeenCalledTimes(1));
    expect(api.createCard).toHaveBeenCalledWith(
      { ...b.drafts[0], deck_id: b.deck.id },
      b.idempotencyKeys[0],
    );
    await screen.findByRole("link", { name: "B private term" });
    expect(localStorage.getItem(PENDING_ASSISTANT_STORAGE_KEY)).toBeNull();
  });

  it("restores every unresolved command for the current owner", async () => {
    savePendingAssistantProposal(
      pendingCommand("1", "first private", "first meaning"),
    );
    savePendingAssistantProposal({
      ...pendingCommand("1", "second private", "second meaning"),
      proposal_id: createdId,
    });
    render(AssistantPage);
    await screen.findByText("first private");
    expect(screen.getByText("second private")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);
  });

  it.each(["committed", "pending", "dismissed"] as const)(
    "preserves %s proposal state after a stream fails before its first delta",
    async (status) => {
      const command = pendingCommand("1", "stream draft", "stream meaning");
      let rejectStream: (error: Error) => void = () => {};
      api.streamAssistantReply.mockImplementationOnce(
        (_messages, _ontext, _signal, options) => {
          options.onPart({
            id: "proposal-part",
            type: "card_proposal",
            payload: { ...command, warnings: [] },
          });
          return new Promise((_resolve, reject) => {
            rejectStream = reject;
          });
        },
      );
      api.createCard.mockResolvedValue({ id: createdId, term: "created term" });
      render(AssistantPage);
      const input = await screen.findByLabelText("Ask the assistant");
      await fireEvent.input(input, {
        target: { value: "propose before failure" },
      });
      await fireEvent.click(
        screen.getByRole("button", { name: "Send message" }),
      );
      await screen.findByText("stream draft");
      if (status === "committed") {
        await fireEvent.click(
          screen.getByRole("button", { name: "Add to owner-a deck · 1 card" }),
        );
        await screen.findByRole("link", { name: "created term" });
      } else if (status === "dismissed") {
        await fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      }
      expect(screen.getByRole("button", { name: "Replying…" })).toBeDisabled();
      rejectStream(new Error("stream broke"));
      await screen.findByRole("button", { name: "Send message" });
      expect(screen.getByText("propose before failure")).toBeVisible();
      expect(input).toHaveValue("");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not get a reply.",
      );
      if (status === "committed")
        expect(
          screen.getByRole("link", { name: "created term" }),
        ).toBeVisible();
      if (status === "pending")
        expect(screen.getByText("stream draft")).toBeVisible();
      if (status === "dismissed")
        expect(screen.getByText("Skipped. No cards were added.")).toBeVisible();
      await fireEvent.input(input, { target: { value: "what happened" } });
      await fireEvent.click(
        screen.getByRole("button", { name: "Send message" }),
      );
      const messages = api.streamAssistantReply.mock.calls[1][0];
      expect(messages[0]).toEqual({
        role: "user",
        content: "propose before failure",
      });
      expect(messages[1].content.trim().length).toBeGreaterThan(0);
      expect(messages[1].parts).toEqual([
        {
          type: "proposal_state",
          proposal_id: command.proposal_id,
          status,
          created_card_ids: status === "committed" ? [createdId] : [],
        },
      ]);
    },
  );

  it("retains a rendered clarification after interruption and echoes it on the next turn", async () => {
    const question = {
      question_id: "30000000-0000-0000-0000-000000000101",
      question: "Which meaning?",
      options: [
        { id: "40000000-0000-0000-0000-000000000101", label: "River bank" },
      ],
      allow_free_text: true,
      purpose: "term" as const,
    };
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, _ontext, _signal, options) => {
        options.onPart({
          id: "question-part",
          type: "clarification_question",
          payload: question,
        });
        throw new Error("stream broke");
      },
    );
    const view = render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    expect(document.documentElement).toHaveClass("assistant-route");
    expect(document.body).toHaveClass("assistant-route");
    await fireEvent.input(input, { target: { value: "Add bank" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByRole("alert");
    expect(
      screen.getByRole("heading", { name: question.question }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "River bank" })).toBeEnabled();
    expect(screen.getByText("Add bank")).toBeVisible();
    await fireEvent.input(input, { target: { value: "River" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[1][0][1]).toEqual({
      role: "assistant",
      content: question.question,
      parts: [{ type: "clarification_question", ...question }],
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeInTheDocument(),
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });
    await waitFor(() =>
      expect(screen.queryByText("Add bank")).not.toBeInTheDocument(),
    );
    await fireEvent.input(input, { target: { value: "Other owner" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[2][0]).toEqual([
      { role: "user", content: "Other owner" },
    ]);
    view.unmount();
    expect(document.documentElement).not.toHaveClass("assistant-route");
    expect(document.body).not.toHaveClass("assistant-route");
  });

  it("clears proposal state on an account change before the next request", async () => {
    const proposal = {
      id: "p1",
      type: "card_proposal" as const,
      payload: {
        proposal_id: "30000000-0000-4000-8000-000000000098",
        deck: {
          id: "10000000-0000-4000-8000-000000000098",
          title: "Travel English",
          target_language: "en" as const,
        },
        drafts: [
          { term: "wander", meaning: "walk", synonyms: [], antonyms: [] },
        ],
        warnings: [],
      },
    };
    api.streamAssistantReply.mockImplementation(
      async (_messages, ontext, _signal, options) => {
        ontext("Review your draft.");
        options.onPart(proposal);
        return { stop: "completed", tools: [] };
      },
    );
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "propose" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByRole("button", { name: "Dismiss" });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeInTheDocument(),
    );
    await fireEvent.input(input, { target: { value: "explain" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[1][0][1].parts).toEqual([
      {
        type: "proposal_state",
        proposal_id: proposal.payload.proposal_id,
        status: "pending",
        created_card_ids: [],
      },
    ]);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeInTheDocument(),
    );
    authSession.set({
      kind: "authenticated",
      profile: { id: 2, email: "owner-b@example.test" },
    });
    await waitFor(() =>
      expect(screen.queryByText("Review your draft.")).not.toBeInTheDocument(),
    );
    await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "new account" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(api.streamAssistantReply.mock.calls[2][0]).toEqual([
      { role: "user", content: "new account" },
    ]);
  });
  it("keeps the conversation and draft visible after session expiry and disables send", async () => {
    api.streamAssistantReply.mockImplementationOnce(
      async (_messages, ontext) => {
        ontext("A reply to keep.");
        return { stop: "completed", tools: [] };
      },
    );
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "first question" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("A reply to keep.");
    await fireEvent.input(input, { target: { value: "unsent draft" } });
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeDisabled(),
    );
    expect(screen.getByText("A reply to keep.")).toBeVisible();
    expect(screen.getByLabelText("Ask the assistant")).toHaveValue(
      "unsent draft",
    );
    await fireEvent.submit(input.closest("form")!);
    expect(api.streamAssistantReply).toHaveBeenCalledTimes(1);
  });

  it("finishes an already open assistant stream after session expiry", async () => {
    let deliver: ((text: string) => void) | undefined;
    let finish: (() => void) | undefined;
    let signal: AbortSignal | undefined;
    api.streamAssistantReply.mockImplementationOnce(
      (_messages, ontext, requestSignal) => {
        deliver = ontext;
        signal = requestSignal;
        ontext("Before expiry.");
        return new Promise((resolve) => {
          finish = () => resolve({ stop: "completed", tools: [] });
        });
      },
    );
    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "first question" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Before expiry.");
    authSession.set({
      kind: "expired",
      profile: { id: 1, email: "owner-a@example.test" },
    });
    await waitFor(() => expect(signal?.aborted).toBe(false));
    deliver?.(" After expiry.");
    finish?.();
    await screen.findByText("Before expiry. After expiry.");
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("AT-6: renders a clarification-only turn without extra prose and sends clean history on deck selection", async () => {
    const deckQuestion = {
      question_id: "30000000-0000-4000-8000-000000000201",
      question: "Which deck should these drafts use?",
      options: [
        {
          id: "40000000-0000-4000-8000-000000000201",
          label: "阿喬日文",
          deck_id: "50000000-0000-4000-8000-000000000201",
        },
        {
          id: "40000000-0000-4000-8000-000000000202",
          label: "English",
          deck_id: "50000000-0000-4000-8000-000000000202",
        },
      ],
      allow_free_text: false,
      purpose: "deck" as const,
    };
    api.streamAssistantReply
      .mockImplementationOnce(async (_messages, _ontext, _signal, options) => {
        options.onPart({
          id: "p1",
          type: "clarification_question",
          payload: deckQuestion,
        });
        return { stop: "completed", tools: [] };
      })
      .mockImplementationOnce(async (_messages, ontext) => {
        ontext("Prepared your drafts.");
        return { stop: "completed", tools: [] };
      });

    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "add 7 words" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await screen.findByRole("radiogroup", { name: deckQuestion.question });
    expect(screen.queryByText("Waiting for a reply…")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/This is the final answer turn/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("The reply was interrupted."),
    ).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole("radio", { name: "English" }));
    await fireEvent.click(
      screen.getByRole("button", { name: "Use this deck" }),
    );
    await screen.findByText("Prepared your drafts.");

    const secondMessages = api.streamAssistantReply.mock.calls[1][0];
    expect(secondMessages[1]).toEqual({
      role: "assistant",
      content: deckQuestion.question,
      parts: [{ type: "clarification_question", ...deckQuestion }],
    });
    expect(secondMessages[2]).toEqual({
      role: "user",
      content: "English",
      parts: [
        {
          type: "clarification_answer",
          question_id: deckQuestion.question_id,
          option_id: deckQuestion.options[1].id,
          deck_id: deckQuestion.options[1].deck_id,
        },
      ],
    });
  });

  it("AT-6: scrubs known leaked sentences from prior assistant replies before sending the next turn", async () => {
    const leaked =
      "This is the final answer turn. Answer in plain text now, based on available results. If results are missing, state the limitation. Do not call any tools.";
    const deckQuestion = {
      question_id: "30000000-0000-4000-8000-000000000203",
      question: "Which deck should these drafts use?",
      options: [
        {
          id: "40000000-0000-4000-8000-000000000203",
          label: "English",
          deck_id: "50000000-0000-4000-8000-000000000203",
        },
      ],
      allow_free_text: false,
      purpose: "deck" as const,
    };
    api.streamAssistantReply
      .mockImplementationOnce(async (_messages, ontext, _signal, options) => {
        ontext(`${leaked}\nPlease pick a deck.`);
        options.onPart({
          id: "p1",
          type: "clarification_question",
          payload: deckQuestion,
        });
        return { stop: "completed", tools: [] };
      })
      .mockImplementationOnce(async (_messages, ontext) => {
        ontext("Done.");
        return { stop: "completed", tools: [] };
      });

    render(AssistantPage);
    const input = await screen.findByLabelText("Ask the assistant");
    await fireEvent.input(input, { target: { value: "add 7 words" } });
    await fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByRole("radiogroup", { name: deckQuestion.question });

    await fireEvent.click(screen.getByRole("radio", { name: "English" }));
    await fireEvent.click(
      screen.getByRole("button", { name: "Use this deck" }),
    );
    await screen.findByText("Done.");

    const secondMessages = api.streamAssistantReply.mock.calls[1][0];
    expect(secondMessages[1].content).toBe("Please pick a deck.");
    expect(secondMessages[1].content).not.toContain(leaked);
  });
});

const createdId = "20000000-0000-4000-8000-000000000001";
function pendingCommand(ownerSubject: string, term: string, meaning: string) {
  return createPendingAssistantProposal({
    ownerSubject,
    proposal_id: "30000000-0000-4000-8000-000000000098",
    deck: {
      id: "10000000-0000-4000-8000-000000000098",
      title: `${ownerSubject === "1" ? "owner-a" : "owner-b"} deck`,
      target_language: "en",
    },
    drafts: [{ term, meaning, synonyms: [], antonyms: [] }],
    idempotencyKeys: [createdId],
  });
}

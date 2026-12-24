import type { components } from "./generated";
import { env } from "$env/dynamic/public";
import {
  getTokenIfValid,
  isCurrentToken,
  ensureAccessToken,
  refreshSession,
  expireSession,
  getProfile,
  getSessionGeneration,
} from "$lib/auth";
import { get } from "svelte/store";
import { authNotice, authSession } from "$lib/stores/auth";
import {
  isCardDraft,
  type CardDraft,
  JSON_CARD_LIMIT,
} from "$lib/management/json-cards";
import {
  isApiErrorEnvelope,
  isCardDetail,
  isCardSummaryPage,
  isDeck,
  isDeckPage,
  isDueCardPage,
  isDueDialogues,
  isDialogueResponse,
  isReviewResult,
  isSemanticSearchResponse,
  type ArchiveStatus,
  type ApiErrorBody,
  type CardDetail,
  type CardCreate,
  type CardBulkCreate,
  type CardProposal,
  type CardSummary,
  type CardSort,
  type CardUpdate,
  type Deck,
  type DeckCreate,
  type DeckUpdate,
  type DueReviewPage,
  type DialogueResponse,
  type Page,
  type ReviewResult,
  type ReviewSubmission,
  type SemanticSearchRequest,
  type SemanticSearchResponse,
  type TargetLanguage,
} from "./contracts";

type ApiFailureKind =
  | "configuration"
  | "authentication"
  | "network"
  | "api"
  | "invalid_response";

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly kind: ApiFailureKind,
    readonly retryable: boolean,
    readonly status?: number,
    readonly code?: string,
    readonly requestId?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

function endpoint(path: string): string {
  const base = (env.PUBLIC_API_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) {
    throw new ApiClientError(
      "The API is not configured.",
      "configuration",
      false,
    );
  }
  return `${base}${path}`;
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function authenticatedResponse(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const ownerId = getProfile()?.id;
  const sessionGeneration = getSessionGeneration();
  const sameSession = () =>
    getSessionGeneration() === sessionGeneration &&
    getProfile()?.id === ownerId;
  const previousToken = getTokenIfValid();
  const token = await ensureAccessToken(path.endsWith("/stream") ? 30 : 0);
  if (!token && get(authSession).kind === "authenticated") {
    throw new ApiClientError(
      "Session is refreshing in another tab. Please try again.",
      "api",
      true,
      undefined,
      "refresh_superseded",
    );
  }
  if (!token || !sameSession()) {
    throw new ApiClientError(
      "Please sign in again.",
      "authentication",
      false,
      401,
    );
  }

  const url = endpoint(path);
  async function send(
    accessToken: string,
    refreshed: boolean,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${accessToken}` },
      });
    } catch (cause) {
      if (init.signal?.aborted) throw cause;
      throw new ApiClientError(
        "We could not reach the service. The result is not confirmed yet.",
        "network",
        true,
      );
    }
    if (response.ok) return response;
    const data = await parseJson(response);
    const error: ApiErrorBody = isApiErrorEnvelope(data)
      ? data.error
      : {
          code: "invalid_error_response",
          message: "The review service returned an unexpected error response.",
          retryable: response.status >= 500,
          request_id: response.headers.get("X-Request-ID") ?? "",
        };
    if (response.status === 401 && sameSession()) {
      // A concurrent request may already have rotated access for this session.
      // Reuse it once; never rotate again or cross a sign-out/account transition.
      const newer = getTokenIfValid();
      if (
        !refreshed &&
        (error.code === "access_token_expired" || path.endsWith("/stream")) &&
        !init.signal?.aborted &&
        get(authSession).kind === "authenticated" &&
        newer &&
        newer !== accessToken
      )
        return send(newer, true);
      if (!isCurrentToken(accessToken))
        throw new ApiClientError(
          error.message,
          "authentication",
          false,
          response.status,
          error.code,
          error.request_id,
          error.details,
        );
      if (
        !refreshed &&
        (error.code === "access_token_expired" || path.endsWith("/stream"))
      ) {
        const renewed = await refreshSession();
        if (renewed && !init.signal?.aborted && sameSession())
          return send(renewed, true);
        if (
          !renewed &&
          get(authSession).kind === "authenticated" &&
          isCurrentToken(accessToken)
        ) {
          throw new ApiClientError(
            "Session is refreshing in another tab. Please try again.",
            "api",
            true,
            undefined,
            "refresh_superseded",
          );
        }
      }
      if (sameSession()) expireSession(accessToken);
    } else if (
      response.status === 403 &&
      error.code === "account_not_allowed" &&
      isCurrentToken(accessToken) &&
      sameSession()
    ) {
      const email = getProfile()?.email;
      expireSession(accessToken);
      authNotice.set({ kind: "error", email });
    }
    throw new ApiClientError(
      error.message,
      response.status === 401 ||
      (response.status === 403 && error.code === "account_not_allowed")
        ? "authentication"
        : "api",
      error.retryable || response.status >= 500,
      response.status,
      error.code,
      error.request_id,
      error.details,
    );
  }
  return send(token, previousToken !== token);
}

async function authenticatedRequest(
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  return parseJson(await authenticatedResponse(path, init));
}

type StreamMessage = components["schemas"]["StreamMessage"];
// Generated defaults are non-nullable; parts is optional on the request wire.
export type AssistantMessage = Omit<StreamMessage, "parts"> &
  Partial<Pick<StreamMessage, "parts">>;
type AssistantStop = components["schemas"]["AssistantResponse"]["stop_reason"];
export type AssistantTool = Pick<
  components["schemas"]["ToolCallSummary"],
  "name" | "status" | "result_code" | "counts" | "warning_codes"
>;
type AssistantStep = components["schemas"]["AssistantStepSummary"];
type AssistantUsage = components["schemas"]["GenerationUsage"];
type AssistantStreamResult = {
  stop: AssistantStop;
  tools: AssistantTool[];
  steps?: AssistantStep[];
  usage?: AssistantUsage | null;
  requestId?: string;
};

export type ClarificationQuestion = {
  question_id: string;
  question: string;
  options: { id: string; label: string; deck_id?: string }[];
  allow_free_text: boolean;
  purpose?: "deck" | "term" | "other";
};

export type AssistantPart =
  | {
      id: string;
      type: "clarification_question";
      payload: ClarificationQuestion;
    }
  | {
      id: string;
      type: "card_list";
      payload: {
        purpose: "due" | "search";
        items: { id: string; deck_id: string; term: string; meaning: string }[];
      };
    }
  | {
      id: string;
      type: "card_proposal";
      payload: {
        proposal_id: string;
        deck: Pick<Deck, "id" | "title" | "target_language">;
        drafts: CardDraft[];
        warnings: {
          code: "duplicate_term";
          term: string;
          draft_index: number;
          existing_card_ids: string[];
        }[];
      };
    };

function hasExactKeys(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isAssistantPart(value: unknown): value is AssistantPart {
  if (
    !hasExactKeys(value, ["id", "type", "payload"]) ||
    typeof value.id !== "string"
  )
    return false;
  const payload = value.payload;
  if (value.type === "clarification_question") {
    if (
      typeof payload !== "object" ||
      payload === null ||
      !hasExactKeys(payload, [
        "question_id",
        "question",
        "options",
        "allow_free_text",
        ...(Object.hasOwn(payload, "purpose") ? ["purpose"] : []),
      ]) ||
      !isUuid(payload.question_id) ||
      typeof payload.question !== "string" ||
      !payload.question.trim() ||
      payload.question.length > 300 ||
      typeof payload.allow_free_text !== "boolean" ||
      (Object.hasOwn(payload, "purpose") &&
        payload.purpose !== "deck" &&
        payload.purpose !== "term" &&
        payload.purpose !== "other") ||
      !Array.isArray(payload.options)
    )
      return false;
    const deck = payload.purpose === "deck";
    if (
      payload.options.length > (deck ? 20 : 4) ||
      (deck
        ? payload.allow_free_text
        : !payload.options.length && !payload.allow_free_text)
    )
      return false;
    const optionIds = new Set<string>();
    return payload.options.every((option: unknown) => {
      if (
        !hasExactKeys(option, ["id", "label", ...(deck ? ["deck_id"] : [])]) ||
        !isUuid(option.id) ||
        optionIds.has(option.id) ||
        typeof option.label !== "string" ||
        !option.label.trim() ||
        option.label.length > (deck ? 200 : 80) ||
        (deck && !isUuid(option.deck_id))
      )
        return false;
      optionIds.add(option.id);
      return true;
    });
  }
  if (value.type === "card_proposal") {
    if (
      !hasExactKeys(payload, ["proposal_id", "deck", "drafts", "warnings"]) ||
      !isUuid(payload.proposal_id) ||
      !hasExactKeys(payload.deck, ["id", "title", "target_language"]) ||
      !isUuid(payload.deck.id) ||
      typeof payload.deck.title !== "string" ||
      (payload.deck.target_language !== "en" &&
        payload.deck.target_language !== "ja") ||
      !Array.isArray(payload.drafts) ||
      payload.drafts.length < 1 ||
      payload.drafts.length > JSON_CARD_LIMIT ||
      !payload.drafts.every(isCardDraft) ||
      !Array.isArray(payload.warnings)
    )
      return false;
    const draftCount = payload.drafts.length;
    return payload.warnings.every(
      (warning: unknown) =>
        hasExactKeys(warning, [
          "code",
          "term",
          "draft_index",
          "existing_card_ids",
        ]) &&
        warning.code === "duplicate_term" &&
        typeof warning.term === "string" &&
        typeof warning.draft_index === "number" &&
        Number.isInteger(warning.draft_index) &&
        warning.draft_index >= 0 &&
        warning.draft_index < draftCount &&
        Array.isArray(warning.existing_card_ids) &&
        warning.existing_card_ids.every(isUuid),
    );
  }
  return (
    value.type === "card_list" &&
    hasExactKeys(payload, ["purpose", "items"]) &&
    (payload.purpose === "due" || payload.purpose === "search") &&
    Array.isArray(payload.items) &&
    payload.items.every(
      (item: unknown) =>
        hasExactKeys(item, ["id", "deck_id", "term", "meaning"]) &&
        typeof item.id === "string" &&
        typeof item.deck_id === "string" &&
        typeof item.term === "string" &&
        typeof item.meaning === "string",
    )
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

const assistantResultCodes = [
  "deck_not_found",
  "deck_archived",
  "too_many_cards",
  "clarification_limit",
  "invalid_tool_call",
  "too_many_tool_calls",
  "tool_unavailable",
  "ok",
  "needs_deck",
  "complete",
  "partial",
  "empty",
] satisfies NonNullable<AssistantTool["result_code"]>[];
const assistantCountKeys = [
  "card_count",
  "warning_count",
  "deck_option_count",
  "item_count",
  "eligible_count",
  "indexed_count",
  "total_count",
  "due_count",
];
const assistantStepStatuses = [
  "tools_processed",
  "answer_pending",
  "completed",
  "empty_reply",
  "max_steps",
  "timeout",
] satisfies AssistantStep["status"][];
const assistantFinalReasons = [
  "terminal_tool",
  "max_steps",
  "timeout",
  "answer_pending",
  "no_tool_text",
] satisfies NonNullable<AssistantStep["final_reason"]>[];
const assistantUsageKeys = [
  "input_tokens",
  "output_tokens",
  "total_tokens",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAssistantUsage(
  value: unknown,
): AssistantUsage | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;

  const usage: AssistantUsage = {};
  for (const key of assistantUsageKeys) {
    const tokens = value[key];
    if (
      tokens === null ||
      (typeof tokens === "number" && Number.isInteger(tokens))
    )
      usage[key] = tokens;
  }
  return Object.keys(usage).length ? usage : undefined;
}

function parseAssistantSteps(value: unknown): AssistantStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: AssistantStep[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { step, tools_disabled, status, tool_names, final_reason, usage } =
      entry;
    const stepStatus = assistantStepStatuses.find((code) => code === status);
    if (
      typeof step !== "number" ||
      !Number.isInteger(step) ||
      typeof tools_disabled !== "boolean" ||
      !stepStatus ||
      !Array.isArray(tool_names) ||
      !tool_names.every((name: unknown) => typeof name === "string")
    )
      continue;
    const reason =
      final_reason === null
        ? null
        : assistantFinalReasons.find((code) => code === final_reason);
    const stepUsage = parseAssistantUsage(usage);
    steps.push({
      step,
      tools_disabled,
      status: stepStatus,
      tool_names,
      ...(reason !== undefined && { final_reason: reason }),
      ...(stepUsage !== undefined && { usage: stepUsage }),
    });
  }
  return steps;
}

function parseAssistantToolDebug(
  tool: object,
): Pick<AssistantTool, "result_code" | "counts" | "warning_codes"> {
  const debug: Pick<AssistantTool, "result_code" | "counts" | "warning_codes"> =
    {};
  if ("result_code" in tool) {
    const resultCode = tool.result_code;
    const code =
      resultCode === null
        ? null
        : assistantResultCodes.find((allowed) => allowed === resultCode);
    if (code !== undefined) debug.result_code = code;
  }
  if ("counts" in tool) {
    if (tool.counts === null) debug.counts = null;
    if (isRecord(tool.counts)) {
      const counts: Record<string, number> = {};
      for (const key of assistantCountKeys) {
        const value = tool.counts[key];
        if (typeof value === "number" && Number.isInteger(value))
          counts[key] = value;
      }
      if (Object.keys(counts).length) debug.counts = counts;
    }
  }
  if ("warning_codes" in tool) {
    if (tool.warning_codes === null) debug.warning_codes = null;
    if (Array.isArray(tool.warning_codes)) {
      const codes = tool.warning_codes.filter(
        (code: unknown): code is "duplicate_term" => code === "duplicate_term",
      );
      if (codes.length || !tool.warning_codes.length)
        debug.warning_codes = codes;
    }
  }
  return debug;
}

function invalidAssistantStream(requestId?: string): ApiClientError {
  return new ApiClientError(
    "The assistant response was interrupted.",
    "invalid_response",
    true,
    undefined,
    undefined,
    requestId,
  );
}

export async function streamAssistantReply(
  messages: AssistantMessage[],
  onText: (text: string) => void,
  signal: AbortSignal,
  options?: {
    capabilities?: "parts.v1"[];
    onPart?: (part: AssistantPart) => void;
  },
): Promise<AssistantStreamResult> {
  const response = await authenticatedResponse(
    "/v1/assistant/messages/stream",
    {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages,
        ...(options?.capabilities?.length
          ? { capabilities: options.capabilities }
          : {}),
      } satisfies Omit<
        components["schemas"]["AssistantStreamRequest"],
        "capabilities" | "messages"
      > & { messages: AssistantMessage[] } & Partial<
          Pick<components["schemas"]["AssistantStreamRequest"], "capabilities">
        >),
      signal,
    },
  );
  const requestId = response.headers.get("X-Request-ID") || undefined;
  const contentType = response.headers
    .get("Content-Type")
    ?.split(";")[0]
    ?.trim();
  if (!response.body || contentType !== "text/event-stream")
    throw invalidAssistantStream(requestId);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw invalidAssistantStream(requestId);
      buffer += value;
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        const lines = buffer.slice(0, boundary.index).split(/\r?\n/);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        boundary = /\r?\n\r?\n/.exec(buffer);
        const event = lines
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (!event || !data) continue;
        if (!["delta", "error", "done", "part"].includes(event)) continue;
        const payload: unknown = JSON.parse(data);
        if (typeof payload !== "object" || payload === null)
          throw invalidAssistantStream(requestId);

        if (event === "part") {
          if (
            !("type" in payload) ||
            (payload.type !== "card_list" &&
              payload.type !== "card_proposal" &&
              payload.type !== "clarification_question")
          )
            continue;
          if (!isAssistantPart(payload))
            throw invalidAssistantStream(requestId);
          options?.onPart?.(payload);
          continue;
        }
        if (
          event === "delta" &&
          "text" in payload &&
          typeof payload.text === "string"
        ) {
          onText(payload.text);
          continue;
        }
        if (
          event === "error" &&
          "code" in payload &&
          typeof payload.code === "string" &&
          "message" in payload &&
          typeof payload.message === "string" &&
          "retryable" in payload &&
          typeof payload.retryable === "boolean"
        ) {
          throw new ApiClientError(
            payload.message,
            "api",
            payload.retryable,
            undefined,
            payload.code,
            requestId,
          );
        }
        if (
          event === "done" &&
          "stop_reason" in payload &&
          "tool_calls" in payload &&
          (payload.stop_reason === "completed" ||
            payload.stop_reason === "max_steps" ||
            payload.stop_reason === "timeout") &&
          Array.isArray(payload.tool_calls)
        ) {
          const tools = payload.tool_calls.map((tool: unknown) => {
            if (
              typeof tool !== "object" ||
              tool === null ||
              !("name" in tool) ||
              typeof tool.name !== "string" ||
              !("status" in tool)
            )
              throw invalidAssistantStream(requestId);
            switch (tool.status) {
              case "ok":
              case "invalid_call":
              case "too_many_calls":
              case "tool_unavailable":
              case "tools_disabled":
              case "timeout":
                return {
                  name: tool.name,
                  status: tool.status,
                  ...parseAssistantToolDebug(tool),
                };
              default:
                throw invalidAssistantStream(requestId);
            }
          });
          return {
            stop: payload.stop_reason,
            tools,
            steps: parseAssistantSteps(
              "steps" in payload ? payload.steps : undefined,
            ),
            usage: parseAssistantUsage(
              "usage" in payload ? payload.usage : undefined,
            ),
            requestId,
          };
        }
        throw invalidAssistantStream(requestId);
      }
    }
  } catch (cause) {
    if (signal.aborted || cause instanceof ApiClientError) throw cause;
    throw invalidAssistantStream(requestId);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function queryString(
  values: Record<string, string | number | null | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== null && value !== undefined) query.set(key, String(value));
  }
  return query.toString();
}

export async function getDecks(
  targetLanguage: TargetLanguage,
  status: ArchiveStatus = "active",
  limit = 20,
  cursor?: string,
): Promise<Page<Deck>> {
  const query = queryString({
    target_language: targetLanguage,
    status,
    limit,
    cursor,
  });
  const data = await authenticatedRequest(`/v1/decks?${query}`);
  if (!isDeckPage(data)) {
    throw new ApiClientError(
      "The deck list response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function getDeck(deckId: string): Promise<Deck> {
  const data = await authenticatedRequest(
    `/v1/decks/${encodeURIComponent(deckId)}`,
  );
  if (!isDeck(data)) {
    throw new ApiClientError(
      "The deck response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function getCards(
  deckId: string,
  status: ArchiveStatus = "active",
  limit = 20,
  cursor?: string,
  sort: CardSort = "updated_at",
): Promise<Page<CardSummary>> {
  const query = queryString({
    deck_id: deckId,
    status,
    limit,
    cursor,
    sort: sort === "updated_at" ? undefined : sort,
  });
  const data = await authenticatedRequest(`/v1/cards?${query}`);
  if (!isCardSummaryPage(data)) {
    throw new ApiClientError(
      "The card list response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function keywordSearch(
  queryText: string,
  limit = 100,
): Promise<Page<CardSummary>> {
  const query = queryString({ query: queryText, status: "active", limit });
  const data = await authenticatedRequest(`/v1/cards?${query}`);
  if (!isCardSummaryPage(data)) {
    throw new ApiClientError(
      "The search response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function getCard(cardId: string): Promise<CardDetail> {
  const data = await authenticatedRequest(
    `/v1/cards/${encodeURIComponent(cardId)}`,
  );
  if (!isCardDetail(data)) {
    throw new ApiClientError(
      "The card response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function createDeck(
  payload: DeckCreate,
  idempotencyKey: string,
): Promise<Deck> {
  const data = await authenticatedRequest("/v1/decks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  if (!isDeck(data))
    throw new ApiClientError(
      "The created deck response was invalid.",
      "invalid_response",
      true,
    );
  return data;
}

export async function updateDeck(
  deckId: string,
  payload: DeckUpdate,
): Promise<Deck> {
  const data = await authenticatedRequest(
    `/v1/decks/${encodeURIComponent(deckId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!isDeck(data))
    throw new ApiClientError(
      "The updated deck response was invalid.",
      "invalid_response",
      true,
    );
  return data;
}

export async function archiveDeck(deckId: string): Promise<void> {
  await authenticatedRequest(`/v1/decks/${encodeURIComponent(deckId)}`, {
    method: "DELETE",
  });
}

export async function createCard(
  payload: CardCreate,
  idempotencyKey: string,
): Promise<CardDetail> {
  const data = await authenticatedRequest("/v1/cards", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  if (!isCardDetail(data))
    throw new ApiClientError(
      "The created card response was invalid.",
      "invalid_response",
      true,
    );
  return data;
}

export async function createCards(
  deckId: string,
  payload: CardBulkCreate,
): Promise<CardDetail[]> {
  const data = await authenticatedRequest(
    `/v1/decks/${encodeURIComponent(deckId)}/cards/bulk`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (
    !data ||
    typeof data !== "object" ||
    !("cards" in data) ||
    !Array.isArray(data.cards) ||
    data.cards.length !== payload.cards.length ||
    !data.cards.every(
      (item, index) =>
        item &&
        typeof item === "object" &&
        item.idempotency_key === payload.cards[index].idempotency_key &&
        isCardDetail(item.card) &&
        item.card.deck.id === deckId,
    ) ||
    new Set(data.cards.map((item) => item.card.id)).size !== data.cards.length
  )
    throw new ApiClientError(
      "The created cards response was invalid.",
      "invalid_response",
      true,
    );
  return data.cards.map((item) => item.card);
}

export async function validateCardDrafts(
  deckId: string,
  payload: unknown,
): Promise<CardDraft[]> {
  const data = await authenticatedRequest(
    `/v1/decks/${encodeURIComponent(deckId)}/card-drafts/validate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const requestCards =
    payload && typeof payload === "object" && "cards" in payload
      ? payload.cards
      : null;
  if (
    !Array.isArray(requestCards) ||
    !data ||
    typeof data !== "object" ||
    !("cards" in data) ||
    !Array.isArray(data.cards) ||
    data.cards.length < 1 ||
    data.cards.length > JSON_CARD_LIMIT ||
    data.cards.length !== requestCards.length ||
    !data.cards.every(isCardDraft)
  ) {
    throw new ApiClientError(
      "The draft response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data.cards;
}

export async function updateCard(
  cardId: string,
  payload: CardUpdate,
): Promise<CardDetail> {
  const data = await authenticatedRequest(
    `/v1/cards/${encodeURIComponent(cardId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!isCardDetail(data))
    throw new ApiClientError(
      "The updated card response was invalid.",
      "invalid_response",
      true,
    );
  return data;
}

export async function archiveCard(cardId: string): Promise<void> {
  await authenticatedRequest(`/v1/cards/${encodeURIComponent(cardId)}`, {
    method: "DELETE",
  });
}

export async function getDueReviews(
  targetLanguage: TargetLanguage,
  limit = 10,
  { includeDialogues = false } = {},
): Promise<DueReviewPage> {
  const query = new URLSearchParams({
    target_language: targetLanguage,
    limit: String(limit),
  });
  if (includeDialogues) query.set("include_dialogues", "true");
  const data = await authenticatedRequest(`/v1/reviews/due?${query}`);
  if (!isDueCardPage(data)) {
    throw new ApiClientError(
      "The due-review response was invalid.",
      "invalid_response",
      true,
    );
  }
  if (
    "dialogues" in data &&
    data.dialogues != null &&
    !isDueDialogues(
      data.dialogues,
      data.items.map((card) => card.id),
    )
  ) {
    return { items: data.items, next_cursor: data.next_cursor };
  }
  return data;
}

export async function generateReviewDialogues(
  cardIds: string[],
): Promise<DialogueResponse> {
  const data = await authenticatedRequest("/v1/reviews/dialogues", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ card_ids: cardIds }),
  });
  if (!isDialogueResponse(data, cardIds))
    throw new ApiClientError(
      "The review dialogue response was invalid.",
      "invalid_response",
      false,
    );
  return data;
}

export async function submitReviews(
  payload: ReviewSubmission,
  idempotencyKey: string,
): Promise<ReviewResult> {
  const data = await authenticatedRequest("/v1/reviews", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  if (!isReviewResult(data)) {
    throw new ApiClientError(
      "The review result was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

export async function semanticSearch(
  payload: SemanticSearchRequest,
): Promise<SemanticSearchResponse> {
  const data = await authenticatedRequest("/v1/cards/semantic-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!isSemanticSearchResponse(data)) {
    throw new ApiClientError(
      "The search response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data;
}

type GenAIConsent = components["schemas"]["GenAIConsentResponse"];

async function requestGenAIConsent(
  method: "GET" | "PUT" | "DELETE",
): Promise<GenAIConsent> {
  const data = await authenticatedRequest("/v1/me/genai-consent", { method });
  if (
    !data ||
    typeof data !== "object" ||
    !("genai_consent_at" in data) ||
    !(
      data.genai_consent_at === null ||
      (typeof data.genai_consent_at === "string" &&
        Number.isFinite(Date.parse(data.genai_consent_at)))
    )
  ) {
    throw new ApiClientError(
      "The consent response was invalid.",
      "invalid_response",
      true,
    );
  }
  return { genai_consent_at: data.genai_consent_at };
}

export function getGenAIConsent(): Promise<GenAIConsent> {
  return requestGenAIConsent("GET");
}

export function grantGenAIConsent(): Promise<GenAIConsent> {
  return requestGenAIConsent("PUT");
}

export function withdrawGenAIConsent(): Promise<GenAIConsent> {
  return requestGenAIConsent("DELETE");
}

function isCardProposalWarning(
  value: unknown,
  draftCount: number,
): value is CardProposal["warnings"][number] {
  return (
    isRecord(value) &&
    value.code === "duplicate_term" &&
    typeof value.term === "string" &&
    typeof value.draft_index === "number" &&
    Number.isInteger(value.draft_index) &&
    value.draft_index >= 0 &&
    value.draft_index < draftCount &&
    Array.isArray(value.existing_card_ids) &&
    value.existing_card_ids.every(isUuid)
  );
}

function isCardProposal(value: unknown): value is CardProposal {
  if (
    !isRecord(value) ||
    !isUuid(value.proposal_id) ||
    !isUuid(value.deck_id) ||
    typeof value.created_at !== "string" ||
    !Number.isFinite(Date.parse(value.created_at)) ||
    typeof value.expires_at !== "string" ||
    !Number.isFinite(Date.parse(value.expires_at)) ||
    !Array.isArray(value.cards) ||
    value.cards.length < 1 ||
    value.cards.length > JSON_CARD_LIMIT ||
    !Array.isArray(value.warnings)
  ) {
    return false;
  }
  const seenKeys = new Set<string>();
  for (const item of value.cards) {
    if (
      !isRecord(item) ||
      !isUuid(item.idempotency_key) ||
      seenKeys.has(item.idempotency_key) ||
      !isCardDraft(item.fields)
    ) {
      return false;
    }
    seenKeys.add(item.idempotency_key);
  }
  const draftCount = value.cards.length;
  return value.warnings.every((warning) =>
    isCardProposalWarning(warning, draftCount),
  );
}

export async function listCardProposals(): Promise<CardProposal[]> {
  const data = await authenticatedRequest("/v1/card-proposals");
  if (
    !isRecord(data) ||
    !Array.isArray(data.items) ||
    !data.items.every(isCardProposal) ||
    new Set(data.items.map((item) => item.proposal_id)).size !==
      data.items.length
  ) {
    throw new ApiClientError(
      "The card proposals response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data.items;
}

export async function dismissCardProposal(proposalId: string): Promise<void> {
  const response = await authenticatedResponse(
    `/v1/card-proposals/${encodeURIComponent(proposalId)}/dismiss`,
    { method: "POST" },
  );
  if (response.status !== 204) {
    throw new ApiClientError(
      "The dismiss proposal response was invalid.",
      "invalid_response",
      true,
    );
  }
}

export type OAuthAuthorizeRequestDetails = {
  client_name: string | null;
  redirect_host: string;
  redirect_is_loopback: boolean;
  scopes: string[];
  expires_at: string;
};

export type OAuthDecision = "approve" | "deny";

export type OAuthDecisionResponse = {
  redirect_url: string;
};

function isOAuthAuthorizeRequestDetails(
  value: unknown,
): value is OAuthAuthorizeRequestDetails {
  return (
    isRecord(value) &&
    (value.client_name === null || typeof value.client_name === "string") &&
    typeof value.redirect_host === "string" &&
    typeof value.redirect_is_loopback === "boolean" &&
    Array.isArray(value.scopes) &&
    value.scopes.every((scope) => typeof scope === "string") &&
    typeof value.expires_at === "string" &&
    Number.isFinite(Date.parse(value.expires_at))
  );
}

export async function getOAuthAuthorizeRequest(
  requestId: string,
): Promise<OAuthAuthorizeRequestDetails> {
  const data = await authenticatedRequest(
    `/v1/oauth/authorize-requests/${encodeURIComponent(requestId)}`,
  );
  if (!isOAuthAuthorizeRequestDetails(data)) {
    throw new ApiClientError(
      "The authorization request response was invalid.",
      "invalid_response",
      true,
    );
  }
  return {
    client_name: data.client_name,
    redirect_host: data.redirect_host,
    redirect_is_loopback: data.redirect_is_loopback,
    scopes: data.scopes,
    expires_at: data.expires_at,
  };
}

export async function decideOAuthAuthorizeRequest(
  requestId: string,
  decision: OAuthDecision,
): Promise<OAuthDecisionResponse> {
  const data = await authenticatedRequest(
    `/v1/oauth/authorize-requests/${encodeURIComponent(requestId)}/decision`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    },
  );
  if (
    !isRecord(data) ||
    typeof data.redirect_url !== "string" ||
    data.redirect_url.trim().length === 0
  ) {
    throw new ApiClientError(
      "The authorization decision response was invalid.",
      "invalid_response",
      true,
    );
  }
  return { redirect_url: data.redirect_url };
}

export type OAuthGrant = {
  id: string;
  client_id: string;
  client_name: string | null;
  scopes: string[];
  created_at: string;
  last_refreshed_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  status: "active" | "expired";
};

function isOAuthGrant(value: unknown): value is OAuthGrant {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.client_id === "string" &&
    value.client_id.trim().length > 0 &&
    (value.client_name === null || typeof value.client_name === "string") &&
    Array.isArray(value.scopes) &&
    value.scopes.every((scope) => typeof scope === "string") &&
    typeof value.created_at === "string" &&
    Number.isFinite(Date.parse(value.created_at)) &&
    typeof value.last_refreshed_at === "string" &&
    Number.isFinite(Date.parse(value.last_refreshed_at)) &&
    typeof value.idle_expires_at === "string" &&
    Number.isFinite(Date.parse(value.idle_expires_at)) &&
    typeof value.absolute_expires_at === "string" &&
    Number.isFinite(Date.parse(value.absolute_expires_at)) &&
    (value.status === "active" || value.status === "expired")
  );
}

export async function listOAuthGrants(): Promise<OAuthGrant[]> {
  const data = await authenticatedRequest("/v1/oauth/grants");
  if (
    !isRecord(data) ||
    !Array.isArray(data.grants) ||
    !data.grants.every(isOAuthGrant)
  ) {
    throw new ApiClientError(
      "The connected MCP clients response was invalid.",
      "invalid_response",
      true,
    );
  }
  return data.grants.map((grant) => ({
    id: grant.id,
    client_id: grant.client_id,
    client_name: grant.client_name,
    scopes: [...grant.scopes],
    created_at: grant.created_at,
    last_refreshed_at: grant.last_refreshed_at,
    idle_expires_at: grant.idle_expires_at,
    absolute_expires_at: grant.absolute_expires_at,
    status: grant.status,
  }));
}

export async function revokeOAuthGrant(grantId: string): Promise<void> {
  const response = await authenticatedResponse(
    `/v1/oauth/grants/${encodeURIComponent(grantId)}/revoke`,
    { method: "POST" },
  );
  if (response.status !== 204) {
    throw new ApiClientError(
      "The revoke connected client response was invalid.",
      "invalid_response",
      true,
    );
  }
}

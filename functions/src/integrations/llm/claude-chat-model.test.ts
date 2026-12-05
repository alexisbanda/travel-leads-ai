import Anthropic from "@anthropic-ai/sdk";
import type { ClientOptions as VertexClientOptions } from "@anthropic-ai/vertex-sdk";
import { describe, expect, it } from "vitest";
import { budgetTokens, ChatModelUnavailableError, type ChatTurnRequest } from "./chat-model.js";
import {
  ClaudeChatModel,
  claudeClientOptions,
  createVertexChatModel,
  turnUsage,
  type ClaudeModelSettings,
} from "./claude-chat-model.js";

// Modelos y textos ficticios: el test no llama a ninguna API.
const SETTINGS: ClaudeModelSettings = {
  model: "modelo-principal",
  fallbackModels: ["modelo-reserva"],
  effort: "low",
  maxTokens: 1000,
};

const REQUEST: ChatTurnRequest = {
  system: "Sistema de prueba",
  messages: [{ role: "user", content: "Hola" }],
  tools: [
    {
      name: "offer_contact",
      description: "Ofrece el formulario",
      input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    },
  ],
};

type SseEvent = Record<string, unknown> & { type: string };

/** Respuesta en streaming (SSE) de la Messages API. */
function sse(events: SseEvent[]): Response {
  const body = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

interface Turn {
  model: string;
  text?: string[];
  toolUse?: { name: string; input: Record<string, unknown> };
  stopReason: string;
  stopDetails?: Record<string, unknown>;
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

/** Eventos de un mensaje completo con texto y, opcionalmente, una herramienta. */
function turnEvents(turn: Turn): SseEvent[] {
  const usage = turn.usage ?? { input: 10, output: 5 };
  const events: SseEvent[] = [
    {
      type: "message_start",
      message: {
        id: "msg_prueba",
        type: "message",
        role: "assistant",
        model: turn.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: usage.input,
          output_tokens: 1,
          cache_read_input_tokens: usage.cacheRead ?? 0,
          cache_creation_input_tokens: usage.cacheWrite ?? 0,
        },
      },
    },
  ];
  let index = 0;
  if (turn.text !== undefined) {
    events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
    for (const text of turn.text) {
      events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
    }
    events.push({ type: "content_block_stop", index });
    index++;
  }
  if (turn.toolUse !== undefined) {
    events.push({
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: "toolu_prueba", name: turn.toolUse.name, input: {} },
    });
    events.push({
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(turn.toolUse.input) },
    });
    events.push({ type: "content_block_stop", index });
  }
  events.push({
    type: "message_delta",
    delta: {
      stop_reason: turn.stopReason,
      stop_sequence: null,
      ...(turn.stopDetails === undefined ? {} : { stop_details: turn.stopDetails }),
    },
    usage: { output_tokens: usage.output },
  });
  events.push({ type: "message_stop" });
  return events;
}

interface Recorded {
  url: string;
  body: Record<string, unknown>;
}

/** `fetch` simulado que responde en orden y guarda cada petición. */
function fakeFetch(responses: (() => Response)[]) {
  const requests: Recorded[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requests.push({
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses.shift();
    if (next === undefined) throw new Error("petición inesperada");
    return next();
  };
  return { fetch, requests };
}

function apiModel(responses: (() => Response)[], maxRetries = 0) {
  const { fetch, requests } = fakeFetch(responses);
  const client = new Anthropic({
    ...claudeClientOptions(SETTINGS),
    apiKey: "clave-de-prueba",
    maxRetries,
    fetch,
  });
  return { model: new ClaudeChatModel(client, SETTINGS), requests };
}

describe("ClaudeChatModel", () => {
  it("envía el turno con caché, herramientas strict y esfuerzo, y emite el texto", async () => {
    const { model, requests } = apiModel([
      () =>
        sse(
          turnEvents({
            model: "modelo-principal",
            text: ["Hola, ", "¿cuándo?"],
            stopReason: "end_turn",
          }),
        ),
    ]);
    const deltas: string[] = [];
    const result = await model.openSession().streamTurn(REQUEST, (delta) => deltas.push(delta));

    expect(deltas.join("")).toBe("Hola, ¿cuándo?");
    expect(result).toMatchObject({
      stopReason: "end_turn",
      model: "modelo-principal",
      content: [{ type: "text", text: "Hola, ¿cuándo?" }],
    });
    const body = requests[0]?.body;
    expect(body).toMatchObject({
      model: "modelo-principal",
      max_tokens: 1000,
      stream: true,
      output_config: { effort: "low" },
      system: [{ type: "text", text: "Sistema de prueba", cache_control: { type: "ephemeral" } }],
      cache_control: { type: "ephemeral" },
      messages: REQUEST.messages,
    });
    expect(body?.tools).toEqual([{ ...REQUEST.tools[0], strict: true }]);
    expect(body).not.toHaveProperty("thinking");
  });

  it("devuelve las llamadas a herramientas con su entrada", async () => {
    const { model } = apiModel([
      () =>
        sse(
          turnEvents({
            model: "modelo-principal",
            toolUse: { name: "offer_contact", input: {} },
            stopReason: "tool_use",
          }),
        ),
    ]);
    const result = await model.openSession().streamTurn(REQUEST, () => undefined);
    expect(result.stopReason).toBe("tool_use");
    expect(result.content).toEqual([
      expect.objectContaining({ type: "tool_use", name: "offer_contact", input: {} }),
    ]);
  });

  it("si el principal se niega, responde la reserva y la sesión se queda en ella", async () => {
    const refusal = {
      type: "refusal",
      category: null,
      explanation: null,
      fallback_credit_token: "token-de-prueba",
      fallback_has_prefill_claim: false,
    };
    const { model, requests } = apiModel([
      () =>
        sse(turnEvents({ model: "modelo-principal", stopReason: "refusal", stopDetails: refusal })),
      () =>
        sse(turnEvents({ model: "modelo-reserva", text: ["Respuesta"], stopReason: "end_turn" })),
      () => sse(turnEvents({ model: "modelo-reserva", text: ["Otra"], stopReason: "end_turn" })),
    ]);
    const session = model.openSession();

    const first = await session.streamTurn(REQUEST, () => undefined);
    expect(first.stopReason).toBe("end_turn");
    expect(first.model).toBe("modelo-reserva");
    expect(requests.map((request) => request.body.model)).toEqual([
      "modelo-principal",
      "modelo-reserva",
    ]);
    expect(requests[1]?.body.fallback_credit_token).toBeDefined();

    await session.streamTurn(REQUEST, () => undefined);
    expect(requests[2]?.body.model).toBe("modelo-reserva");
  });

  it("traduce los errores de la API a ChatModelUnavailableError, sin el texto del viajero", async () => {
    const { model } = apiModel([
      () =>
        new Response(
          JSON.stringify({ type: "error", error: { type: "api_error", message: "x" } }),
          { status: 500 },
        ),
    ]);
    const error = await model
      .openSession()
      .streamTurn(REQUEST, () => undefined)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChatModelUnavailableError);
    expect((error as Error).message).toBe("LLM: error de la API (500)");
    expect((error as Error).message).not.toContain("Hola");
  });

  it("también los errores de conexión", async () => {
    const { model } = apiModel([
      () => {
        throw new TypeError("fetch failed");
      },
    ]);
    await expect(model.openSession().streamTurn(REQUEST, () => undefined)).rejects.toThrow(
      "LLM: error de conexión",
    );
  });
});

/** Cliente de autenticación de Google simulado: token fijo, sin red. */
const fakeAuthClient = {
  projectId: null,
  getRequestHeaders: () =>
    Promise.resolve(new Headers({ authorization: "Bearer token-de-prueba" })),
} as unknown as NonNullable<VertexClientOptions["authClient"]>;

describe("createVertexChatModel", () => {
  it("llama al endpoint de la ubicación del pack en el proyecto de la instancia", async () => {
    const { fetch, requests } = fakeFetch([
      () => sse(turnEvents({ model: "modelo-principal", text: ["Hola"], stopReason: "end_turn" })),
    ]);
    const model = createVertexChatModel(
      SETTINGS,
      { projectId: "proyecto-prueba", location: "zz" },
      { fetch, authClient: fakeAuthClient },
    );
    await model.openSession().streamTurn(REQUEST, () => undefined);

    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toContain("/projects/proyecto-prueba/locations/zz/");
    expect(url.pathname).toContain("/models/modelo-principal:streamRawPredict");
  });
});

describe("turnUsage", () => {
  it("suma los intentos del principal y de las reservas", () => {
    const usage = turnUsage({
      input_tokens: 7,
      output_tokens: 3,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      iterations: [
        {
          type: "message",
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 4,
          cache_creation_input_tokens: 0,
        },
        {
          type: "fallback_message",
          input_tokens: 7,
          output_tokens: 3,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 2,
        },
      ],
    } as unknown as Anthropic.Beta.BetaUsage);
    expect(usage).toEqual({
      inputTokens: 17,
      outputTokens: 4,
      cacheReadInputTokens: 4,
      cacheCreationInputTokens: 2,
    });
    expect(budgetTokens(usage)).toBe(27);
  });

  it("sin desglose, usa el total", () => {
    const usage = turnUsage({
      input_tokens: 7,
      output_tokens: 3,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: 5,
      iterations: null,
    } as unknown as Anthropic.Beta.BetaUsage);
    expect(budgetTokens(usage)).toBe(15);
  });
});

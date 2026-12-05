import {
  ChatModelUnavailableError,
  type ChatContentBlock,
  type ChatModel,
  type ChatSession,
  type ChatStopReason,
  type ChatTurnRequest,
  type ChatTurnResult,
} from "./chat-model.js";

/** Respuesta guionizada de un turno del modelo simulado. */
export interface FakeTurn {
  /** Fragmentos de texto, en el orden en que se emiten. */
  text?: readonly string[];
  /** Llamadas a herramientas tras el texto. */
  toolUses?: readonly { name: string; input: Record<string, unknown> }[];
  /** Por defecto, `tool_use` si hay herramientas y `end_turn` si no. */
  stopReason?: ChatStopReason;
  /** Simula que el LLM no está disponible. */
  unavailable?: boolean;
}

/** Decide la respuesta de cada turno; `turn` empieza en 0 en cada sesión. */
export type FakeResponder = (request: ChatTurnRequest, turn: number) => FakeTurn;

/** Modelo con el que responde el simulado. */
export const FAKE_MODEL_ID = "fake-chat-model";

/** Tokens que el simulado declara por turno (para probar el presupuesto). */
export const FAKE_TURN_TOKENS = { input: 100, output: 20 } as const;

/**
 * LLM simulado para tests y para el emulador: responde lo que diga el
 * `responder`, sin red ni credenciales. Guarda las peticiones para poder
 * comprobarlas.
 */
export class FakeChatModel implements ChatModel {
  readonly requests: ChatTurnRequest[] = [];

  constructor(private readonly responder: FakeResponder) {}

  openSession(): ChatSession {
    let turn = 0;
    return {
      streamTurn: async (request, onText): Promise<ChatTurnResult> => {
        this.requests.push(structuredClone(request));
        const scripted = this.responder(request, turn++);
        if (scripted.unavailable === true) {
          throw new ChatModelUnavailableError("LLM simulado: no disponible");
        }
        const content: ChatContentBlock[] = [];
        const text = scripted.text ?? [];
        for (const delta of text) onText(delta);
        if (text.length > 0) content.push({ type: "text", text: text.join(""), citations: null });
        for (const [index, toolUse] of (scripted.toolUses ?? []).entries()) {
          content.push({
            type: "tool_use",
            id: `toolu_fake_${turn}_${index}`,
            name: toolUse.name,
            input: toolUse.input,
          });
        }
        const hasToolUse = content.some((block) => block.type === "tool_use");
        return {
          stopReason: scripted.stopReason ?? (hasToolUse ? "tool_use" : "end_turn"),
          content,
          usage: {
            inputTokens: FAKE_TURN_TOKENS.input,
            outputTokens: FAKE_TURN_TOKENS.output,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
          model: FAKE_MODEL_ID,
        };
      },
    };
  }
}

/**
 * Respuesta del emulador: repite el último mensaje del viajero, marcado como
 * simulado. No es un texto para viajeros reales (solo hay emulador en local).
 */
export const echoResponder: FakeResponder = (request) => {
  const last = request.messages.at(-1);
  const content = last?.role === "user" ? last.content : "";
  const text =
    typeof content === "string"
      ? content
      : content
          .map((block) => (block.type === "text" ? block.text : ""))
          .join(" ")
          .trim();
  return { text: [`[simulado] ${text}`] };
};

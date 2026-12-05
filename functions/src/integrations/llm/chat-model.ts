import type Anthropic from "@anthropic-ai/sdk";

/**
 * Interfaz común de los LLM de chat del motor (ADR 0010, doc 06). La usan los
 * agentes que hablan con viajeros; tiene una implementación con Claude
 * (Vertex AI en producción, API de Anthropic en evals con datos ficticios) y
 * otra simulada para tests y emulador.
 *
 * Los tipos de mensajes, herramientas y bloques son los del SDK de Anthropic:
 * el motor solo habla con Claude (ADR 0010) y así no se duplican.
 */

export type ChatMessageParam = Anthropic.Beta.BetaMessageParam;
export type ChatTool = Anthropic.Beta.BetaTool;
export type ChatContentBlock = Anthropic.Beta.BetaContentBlock;
export type ChatStopReason = Anthropic.Beta.BetaStopReason;

/** Un turno del modelo. */
export interface ChatTurnRequest {
  /**
   * Prompt de sistema ya compuesto (`composePrompt`). Es estable para la
   * instancia, así que se cachea entre sesiones: no metas aquí nada que cambie
   * por petición.
   */
  system: string;
  /** Historial completo, ya pasado por el filtro de PII. */
  messages: ChatMessageParam[];
  /** Herramientas cliente; la implementación las envía con `strict: true`. */
  tools: ChatTool[];
}

/** Tokens del turno, sumando los intentos del modelo de reserva si los hubo. */
export interface ChatTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export interface ChatTurnResult {
  /**
   * `refusal` solo si se negaron el modelo principal y todos los de reserva;
   * `max_tokens` si la respuesta se cortó (no ejecutes sus herramientas).
   */
  stopReason: ChatStopReason | null;
  /**
   * Bloques de la respuesta, tal cual. Para seguir el bucle de herramientas,
   * añádelos sin cambios como mensaje `assistant` (incluidos los de
   * razonamiento y los de cambio de modelo).
   */
  content: ChatContentBlock[];
  usage: ChatTurnUsage;
  /** Modelo que dio la respuesta final (puede ser uno de reserva). */
  model: string;
}

/** Una conversación: sus turnos se quedan en el modelo que aceptó la primera vez. */
export interface ChatSession {
  /** Ejecuta un turno en streaming: `onText` recibe cada fragmento de texto. */
  streamTurn(request: ChatTurnRequest, onText: (delta: string) => void): Promise<ChatTurnResult>;
}

export interface ChatModel {
  /** Abre una conversación. Crea una por petición de chat, no la compartas entre viajeros. */
  openSession(): ChatSession;
}

/**
 * El LLM no está disponible (error de la API, cuota, red o tiempo de espera
 * agotado, tras los reintentos del SDK). El chat responde `llm_unavailable` y
 * la landing muestra el formulario. El mensaje no incluye datos del viajero.
 */
export class ChatModelUnavailableError extends Error {
  override name = "ChatModelUnavailableError";
}

/** Tokens que cuentan para el presupuesto diario (`agents.landing.dailyTokenBudget`). */
export function budgetTokens(usage: ChatTurnUsage): number {
  return (
    usage.inputTokens +
    usage.outputTokens +
    usage.cacheReadInputTokens +
    usage.cacheCreationInputTokens
  );
}

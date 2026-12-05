import type { ClaudeModelSettings } from "../../integrations/llm/claude-chat-model.js";

/**
 * Modelo del asistente de la landing (ADR 0010). Valores de partida: el modelo
 * definitivo y el esfuerzo se fijan con las evals del canal web (#59), entre
 * los modelos que Model Garden publique en el endpoint del pack de mercado.
 * Antes de desplegar, comprueba en Model Garden que el principal y la reserva
 * están disponibles en esa ubicación.
 */
export const LANDING_MODEL_SETTINGS: ClaudeModelSettings = {
  model: "claude-opus-5-5",
  // Reserva si el principal se niega a responder (refusal).
  fallbackModels: ["claude-opus-4-8"],
  // Respuestas cortas de chat; las evals dirán si basta con un esfuerzo menor.
  effort: "medium",
  // Respuestas de 2-4 frases; el margen cubre el razonamiento adaptativo.
  maxTokens: 16_000,
};

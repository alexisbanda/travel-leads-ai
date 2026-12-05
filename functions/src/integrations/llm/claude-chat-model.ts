import Anthropic, {
  AnthropicError,
  BetaFallbackState,
  betaRefusalFallbackMiddleware,
} from "@anthropic-ai/sdk";
import {
  AnthropicVertex,
  type ClientOptions as VertexClientOptions,
} from "@anthropic-ai/vertex-sdk";
import {
  ChatModelUnavailableError,
  type ChatModel,
  type ChatSession,
  type ChatTurnRequest,
  type ChatTurnResult,
  type ChatTurnUsage,
} from "./chat-model.js";

/** Modelo, reservas y parámetros de un agente (los elige el agente con evals). */
export interface ClaudeModelSettings {
  /** ID del modelo principal, sin prefijo ni fecha (`claude-…`). */
  model: string;
  /**
   * Modelos de reserva, en orden, si el principal se niega (`stop_reason:
   * refusal`). Vertex AI no tiene `fallbacks` de servidor: los reintenta el
   * middleware del SDK en el cliente (ADR 0010).
   */
  fallbackModels: readonly string[];
  /** Profundidad del razonamiento; el razonamiento adaptativo va siempre activo. */
  effort: NonNullable<Anthropic.Beta.BetaOutputConfig["effort"]>;
  /** Límite de tokens de salida por respuesta (incluye el razonamiento). */
  maxTokens: number;
}

/** Tiempo máximo de espera de cada petición al LLM, en milisegundos. */
export const CHAT_REQUEST_TIMEOUT_MS = 60_000;
/** Reintentos del SDK ante 429, 5xx y errores de conexión (antes de empezar el stream). */
export const CHAT_MAX_RETRIES = 2;

/** Lo que el adaptador usa del cliente del SDK (`Anthropic` o `AnthropicVertex`). */
export interface BetaMessagesClient {
  beta: { messages: Pick<Anthropic["beta"]["messages"], "stream"> };
}

/** Opciones comunes de los clientes: tiempo de espera, reintentos y reservas ante negativas. */
export function claudeClientOptions(settings: ClaudeModelSettings) {
  return {
    timeout: CHAT_REQUEST_TIMEOUT_MS,
    maxRetries: CHAT_MAX_RETRIES,
    middleware: [
      betaRefusalFallbackMiddleware(settings.fallbackModels.map((model) => ({ model }))),
    ],
  };
}

/**
 * Claude en Vertex AI desde el proyecto de la instancia (ADR 0010). Sin claves:
 * usa las credenciales por defecto de Google Cloud (la cuenta de servicio de
 * las funciones, con `roles/aiplatform.user`). `location` sale del pack de
 * mercado (`ai.vertexLocation`).
 */
export function createVertexChatModel(
  settings: ClaudeModelSettings,
  target: { projectId: string; location: string },
  /** Solo para tests: `fetch` y autenticación simulados, sin credenciales de Google. */
  clientOverrides: Pick<VertexClientOptions, "fetch" | "authClient"> = {},
): ChatModel {
  const client = new AnthropicVertex({
    projectId: target.projectId,
    region: target.location,
    ...claudeClientOptions(settings),
    ...clientOverrides,
  });
  return new ClaudeChatModel(client, settings);
}

/**
 * Claude con la API de Anthropic. Solo fuera de producción y con datos
 * ficticios (evals, ADR 0010): la inferencia no queda en la región del pack.
 * Las credenciales salen del entorno (`ANTHROPIC_API_KEY` o `ant auth login`).
 */
export function createAnthropicApiChatModel(settings: ClaudeModelSettings): ChatModel {
  return new ClaudeChatModel(new Anthropic(claudeClientOptions(settings)), settings);
}

/**
 * Adaptador del SDK: streaming, herramientas `strict`, prompt caching y
 * traducción de errores. Público para poder probarlo con un cliente simulado.
 */
export class ClaudeChatModel implements ChatModel {
  constructor(
    private readonly client: BetaMessagesClient,
    private readonly settings: ClaudeModelSettings,
  ) {}

  openSession(): ChatSession {
    // Fija los turnos de la conversación al modelo que aceptó (si el principal
    // se negó, los siguientes van directos a la reserva).
    const fallbackState = new BetaFallbackState();
    return {
      streamTurn: (request, onText) => this.streamTurn(request, onText, fallbackState),
    };
  }

  private async streamTurn(
    request: ChatTurnRequest,
    onText: (delta: string) => void,
    fallbackState: BetaFallbackState,
  ): Promise<ChatTurnResult> {
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: this.settings.model,
          max_tokens: this.settings.maxTokens,
          output_config: { effort: this.settings.effort },
          // Prefijo estable y compartido entre sesiones: herramientas + sistema.
          system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
          tools: request.tools.map((tool) => ({ ...tool, strict: true })),
          messages: request.messages,
          // Caché automática del historial: cada turno reenvía la conversación.
          cache_control: { type: "ephemeral" },
        },
        { fallbackState },
      );
      stream.on("text", (delta) => onText(delta));
      const message = await stream.finalMessage();
      return {
        stopReason: message.stop_reason,
        content: message.content,
        usage: turnUsage(message.usage),
        model: message.model,
      };
    } catch (error) {
      if (error instanceof AnthropicError) {
        throw new ChatModelUnavailableError(describeError(error), { cause: error });
      }
      throw error;
    }
  }
}

/** Suma los intentos (modelo principal y reservas) o, si no hay desglose, el total. */
export function turnUsage(usage: Anthropic.Beta.BetaUsage): ChatTurnUsage {
  const attempts = (usage.iterations ?? []).filter(
    (entry) => entry.type === "message" || entry.type === "fallback_message",
  );
  const sources = attempts.length > 0 ? attempts : [usage];
  return sources.reduce<ChatTurnUsage>(
    (total, entry) => ({
      inputTokens: total.inputTokens + entry.input_tokens,
      outputTokens: total.outputTokens + entry.output_tokens,
      cacheReadInputTokens: total.cacheReadInputTokens + (entry.cache_read_input_tokens ?? 0),
      cacheCreationInputTokens:
        total.cacheCreationInputTokens + (entry.cache_creation_input_tokens ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
  );
}

/** Descripción del error sin el cuerpo de la petición (puede llevar texto del viajero). */
function describeError(error: AnthropicError): string {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "LLM: tiempo de espera agotado";
  if (error instanceof Anthropic.APIConnectionError) return "LLM: error de conexión";
  if (error instanceof Anthropic.RateLimitError) return "LLM: cuota o límite de peticiones (429)";
  if (error instanceof Anthropic.AuthenticationError) return "LLM: credenciales no válidas (401)";
  if (error instanceof Anthropic.PermissionDeniedError) {
    return "LLM: sin permiso para usar el modelo (403); revisa roles/aiplatform.user y Model Garden";
  }
  if (error instanceof Anthropic.NotFoundError) {
    return "LLM: modelo no encontrado en esta ubicación (404); revisa Model Garden";
  }
  if (error instanceof Anthropic.APIError) return `LLM: error de la API (${error.status ?? "?"})`;
  return "LLM: respuesta no válida";
}

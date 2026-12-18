// Cliente de Claude en Vertex AI (ADR 0010). La ubicación del endpoint y el modelo salen
// del pack de mercado de la configuración resuelta (`marketPack.ai`); el proyecto, del
// runtime de Cloud Functions. Se autentica con la cuenta de servicio de las funciones
// (ADC, `google-auth-library`), sin claves de API.
//
// Privacidad: ni los logs ni los errores llevan el texto de los mensajes, del system
// prompt ni de la respuesta; los errores del SDK no se encadenan como `cause` porque su
// mensaje puede incluir el cuerpo de la respuesta.
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import type { MarketAi } from "@tla/shared";
import { logger as firebaseLogger } from "firebase-functions";

type SdkMessages = AnthropicVertex["messages"];
type SdkCreateBody = Parameters<SdkMessages["create"]>[0];

/** Respuesta completa (sin streaming) de la Messages API. */
export type LlmMessage = Extract<Awaited<ReturnType<SdkMessages["create"]>>, { type: "message" }>;

/** Parámetros de la Messages API sin `model` (lo fija el pack) ni `stream`. */
export type CreateMessageParams = Omit<SdkCreateBody, "model" | "stream">;

/** Cuerpo que recibe el SDK: los parámetros del llamador más el modelo del pack. */
export type VertexCreateBody = CreateMessageParams & { model: string; stream: false };

/** Lo mínimo del SDK que usa el cliente; los tests lo sustituyen por un doble. */
export interface VertexSdk {
  createMessage(body: VertexCreateBody): Promise<LlmMessage>;
}

export interface VertexSdkOptions {
  region: string;
  projectId: string;
}

export type VertexSdkFactory = (options: VertexSdkOptions) => VertexSdk;

/**
 * SDK real. `maxRetries: 0` desactiva los reintentos internos del SDK: el único
 * reintento es el de `createMessage`, para que el número de intentos sea predecible.
 */
export const defaultVertexSdk: VertexSdkFactory = ({ region, projectId }) => {
  const client = new AnthropicVertex({ region, projectId, maxRetries: 0 });
  return { createMessage: (body) => client.messages.create(body) };
};

export type LlmUnavailableKind = "refusal" | "status" | "network";

/**
 * Claude no dio una respuesta útil tras el reintento (o el fallo no admite reintento).
 * El llamador lo convierte en `503`. `code` es apto para logs: `llm_unavailable_refusal`,
 * `llm_unavailable_<status>` o `llm_unavailable_network`. No lleva texto de la
 * conversación ni del cuerpo de la respuesta.
 */
export class LlmUnavailableError extends Error {
  override name = "LlmUnavailableError";
  readonly code: string;
  readonly status?: number;
  readonly attempts: number;

  constructor(
    readonly kind: LlmUnavailableKind,
    info: { status?: number; attempts: number },
  ) {
    const code =
      kind === "status" ? `llm_unavailable_${info.status ?? 0}` : `llm_unavailable_${kind}`;
    super(code);
    this.code = code;
    this.attempts = info.attempts;
    if (info.status !== undefined) this.status = info.status;
  }
}

/** Campos del evento de log; nunca texto de mensajes, system prompt ni respuesta. */
export interface LlmLogFields {
  model: string;
  region: string;
  attempts: number;
  duration_ms: number;
  stop_reason: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  error_code?: string;
}

export interface LlmLogger {
  info(message: string, fields: LlmLogFields): void;
  warn(message: string, fields: LlmLogFields): void;
}

export interface AnthropicVertexClientOptions {
  /** Configuración resuelta de la instancia; solo se lee `marketPack.ai`. */
  config: { marketPack: { ai: MarketAi } };
  /** Proyecto de GCP del runtime; por defecto `GCLOUD_PROJECT` o `GOOGLE_CLOUD_PROJECT`. */
  projectId?: () => string | undefined;
  sdk?: VertexSdkFactory;
  logger?: LlmLogger;
  now?: () => number;
}

export interface AnthropicVertexClient {
  /**
   * Llama a la Messages API con el modelo del pack. Un único reintento ante `refusal`,
   * 5xx, 429 o fallo de red; si vuelve a fallar, `LlmUnavailableError`. Los 4xx distintos
   * de 429 no se reintentan y lanzan `LlmUnavailableError` de tipo `status`.
   */
  createMessage(params: CreateMessageParams): Promise<LlmMessage>;
}

const MAX_ATTEMPTS = 2;

function runtimeProjectId(): string | undefined {
  return process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}

/**
 * 5xx (incluido 529, sobrecarga) y 429 se reintentan una vez: el 429 de Vertex suele ser
 * una cuota por minuto que se libera en segundos. Sin status (red, timeout, credenciales
 * del runtime) también se reintenta una vez.
 */
function isRetryable(status: number | undefined): boolean {
  return status === undefined || status >= 500 || status === 429;
}

type Usage = Pick<
  LlmLogFields,
  "input_tokens" | "output_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens"
>;

function addUsage(total: Usage, message: LlmMessage): void {
  const usage = message.usage;
  total.input_tokens += usage.input_tokens;
  total.output_tokens += usage.output_tokens;
  total.cache_read_input_tokens += usage.cache_read_input_tokens ?? 0;
  total.cache_creation_input_tokens += usage.cache_creation_input_tokens ?? 0;
}

export function createAnthropicVertexClient(
  options: AnthropicVertexClientOptions,
): AnthropicVertexClient {
  const { vertexLocation: region, model } = options.config.marketPack.ai;
  const projectIdOf = options.projectId ?? runtimeProjectId;
  const sdkFactory = options.sdk ?? defaultVertexSdk;
  const log = options.logger ?? firebaseLogger;
  const now = options.now ?? Date.now;
  let sdk: VertexSdk | undefined;

  function getSdk(): VertexSdk {
    if (sdk !== undefined) return sdk;
    const projectId = projectIdOf();
    if (projectId === undefined || projectId === "") {
      throw new Error("anthropic-vertex: proyecto de GCP no disponible en el runtime");
    }
    sdk = sdkFactory({ region, projectId });
    return sdk;
  }

  return {
    async createMessage(params) {
      const client = getSdk();
      const started = now();
      const usage: Usage = {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      };
      let stopReason: string | null = null;
      let failure: LlmUnavailableError | undefined;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        let retryable: boolean;
        try {
          const message = await client.createMessage({ ...params, model, stream: false });
          addUsage(usage, message);
          stopReason = message.stop_reason;
          if (message.stop_reason !== "refusal") {
            log.info("llm_message", {
              model,
              region,
              attempts: attempt,
              duration_ms: now() - started,
              stop_reason: stopReason,
              ...usage,
            });
            return message;
          }
          failure = new LlmUnavailableError("refusal", { attempts: attempt });
          retryable = true;
        } catch (error) {
          const status = statusOf(error);
          failure = new LlmUnavailableError(status === undefined ? "network" : "status", {
            attempts: attempt,
            ...(status !== undefined && { status }),
          });
          retryable = isRetryable(status);
        }
        if (!retryable) break;
      }

      const error = failure ?? new LlmUnavailableError("network", { attempts: 0 });
      log.warn("llm_unavailable", {
        model,
        region,
        attempts: error.attempts,
        duration_ms: now() - started,
        stop_reason: stopReason,
        ...usage,
        error_code: error.code,
      });
      throw error;
    },
  };
}

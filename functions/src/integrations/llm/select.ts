import type { ResolvedInstanceConfig } from "@tla/shared";
import type { ChatModel } from "./chat-model.js";
import {
  createAnthropicApiChatModel,
  createVertexChatModel,
  type ClaudeModelSettings,
} from "./claude-chat-model.js";
import { echoResponder, FakeChatModel } from "./fake-chat-model.js";

/** Variable de entorno que elige el proveedor del LLM. */
export const LLM_PROVIDER_ENV = "TLA_LLM_PROVIDER";

/**
 * - `vertex`: Claude en Vertex AI (por defecto; el único admitido desplegado).
 * - `anthropic`: API de Anthropic, solo en local y con datos ficticios (evals).
 * - `fake`: modelo simulado (por defecto en el emulador).
 */
export const LLM_PROVIDERS = ["vertex", "anthropic", "fake"] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

function isLlmProvider(value: string): value is LlmProvider {
  return (LLM_PROVIDERS as readonly string[]).includes(value);
}

/** Configuración del LLM que no permite crear el modelo. */
export class LlmConfigError extends Error {
  override name = "LlmConfigError";
}

/** Proveedor pedido en el entorno o, si no hay, el de por defecto. */
export function selectLlmProvider(env: NodeJS.ProcessEnv): LlmProvider {
  const raw = env[LLM_PROVIDER_ENV];
  if (raw === undefined || raw === "") {
    return env.FUNCTIONS_EMULATOR === "true" ? "fake" : "vertex";
  }
  if (!isLlmProvider(raw)) {
    throw new LlmConfigError(
      `${LLM_PROVIDER_ENV} inválido (${raw}): usa ${LLM_PROVIDERS.join(", ")}`,
    );
  }
  return raw;
}

/** Proyecto de Google Cloud en el que corre la función. */
function currentProject(env: NodeJS.ProcessEnv): string | undefined {
  const project = env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT;
  return project === "" ? undefined : project;
}

/**
 * Crea el LLM de chat de un agente para la instancia (ADR 0010). Desplegado
 * (Cloud Functions, fuera del emulador) y en el proyecto de producción solo se
 * admite Vertex AI, en la ubicación del pack de mercado (`ai.vertexLocation`)
 * y en el proyecto donde corre la función.
 */
export function createChatModel(
  settings: ClaudeModelSettings,
  config: ResolvedInstanceConfig,
  env: NodeJS.ProcessEnv = process.env,
): ChatModel {
  const provider = selectLlmProvider(env);
  const project = currentProject(env);
  const deployed = env.K_SERVICE !== undefined && env.FUNCTIONS_EMULATOR !== "true";
  const production = project !== undefined && project === config.infra.firebaseProjects.prod;
  if (provider !== "vertex" && (deployed || production)) {
    throw new LlmConfigError(
      `${LLM_PROVIDER_ENV}=${provider} solo se admite en local: desplegado y en producción el LLM va por Vertex AI (ADR 0010)`,
    );
  }

  switch (provider) {
    case "fake":
      return new FakeChatModel(echoResponder);
    case "anthropic":
      return createAnthropicApiChatModel(settings);
    case "vertex": {
      const location = config.marketPack.ai?.vertexLocation;
      if (location === undefined) {
        throw new LlmConfigError(
          `el pack de mercado ${config.marketPack.country} no define ai.vertexLocation: los agentes que hablan con viajeros no pueden ejecutarse`,
        );
      }
      if (project === undefined) {
        throw new LlmConfigError(
          "no se conoce el proyecto de Google Cloud (GCLOUD_PROJECT) para llamar a Vertex AI",
        );
      }
      return createVertexChatModel(settings, { projectId: project, location });
    }
  }
}

import type { ResolvedInstanceConfig } from "@tla/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAnthropicApiChatModel, createVertexChatModel } from "./claude-chat-model.js";
import { FakeChatModel } from "./fake-chat-model.js";
import { createChatModel, LLM_PROVIDER_ENV, LlmConfigError, selectLlmProvider } from "./select.js";

// Los clientes reales buscarían credenciales al crearse: aquí solo se comprueba la elección.
vi.mock("./claude-chat-model.js", () => ({
  createVertexChatModel: vi.fn(() => ({ openSession: vi.fn() })),
  createAnthropicApiChatModel: vi.fn(() => ({ openSession: vi.fn() })),
}));

const SETTINGS = { model: "modelo", fallbackModels: [], effort: "low", maxTokens: 100 } as const;

// Configuración ficticia: solo los campos que usa la selección.
function config(vertexLocation?: string): ResolvedInstanceConfig {
  return {
    infra: { firebaseProjects: { dev: "proyecto-dev", prod: "proyecto-prod" } },
    marketPack: {
      country: "XX",
      ...(vertexLocation === undefined ? {} : { ai: { vertexLocation } }),
    },
  } as unknown as ResolvedInstanceConfig;
}

beforeEach(() => vi.clearAllMocks());

describe("selectLlmProvider", () => {
  it.each([
    [{}, "vertex"],
    [{ FUNCTIONS_EMULATOR: "true" }, "fake"],
    [{ [LLM_PROVIDER_ENV]: "anthropic" }, "anthropic"],
    [{ [LLM_PROVIDER_ENV]: "vertex", FUNCTIONS_EMULATOR: "true" }, "vertex"],
  ])("%j → %s", (env, provider) => {
    expect(selectLlmProvider(env)).toBe(provider);
  });

  it("rechaza un proveedor desconocido", () => {
    expect(() => selectLlmProvider({ [LLM_PROVIDER_ENV]: "otro" })).toThrow(LlmConfigError);
  });
});

describe("createChatModel", () => {
  it("usa Vertex AI en la ubicación del pack y el proyecto de la función", () => {
    createChatModel(SETTINGS, config("zz"), {
      GCLOUD_PROJECT: "proyecto-dev",
      K_SERVICE: "landingchat",
    });
    expect(createVertexChatModel).toHaveBeenCalledWith(SETTINGS, {
      projectId: "proyecto-dev",
      location: "zz",
    });
  });

  it("falla si el pack no define ai.vertexLocation", () => {
    expect(() => createChatModel(SETTINGS, config(), { GCLOUD_PROJECT: "proyecto-dev" })).toThrow(
      /ai\.vertexLocation/,
    );
  });

  it("falla si no se conoce el proyecto", () => {
    expect(() => createChatModel(SETTINGS, config("zz"), {})).toThrow(/GCLOUD_PROJECT/);
  });

  it("en el emulador usa el modelo simulado", () => {
    const model = createChatModel(SETTINGS, config("zz"), {
      FUNCTIONS_EMULATOR: "true",
      K_SERVICE: "x",
    });
    expect(model).toBeInstanceOf(FakeChatModel);
  });

  it("en local admite la API de Anthropic (evals con datos ficticios)", () => {
    createChatModel(SETTINGS, config("zz"), { [LLM_PROVIDER_ENV]: "anthropic" });
    expect(createAnthropicApiChatModel).toHaveBeenCalledWith(SETTINGS);
  });

  it.each([
    ["desplegado", { [LLM_PROVIDER_ENV]: "anthropic", K_SERVICE: "landingchat" }],
    ["desplegado, simulado", { [LLM_PROVIDER_ENV]: "fake", K_SERVICE: "landingchat" }],
    [
      "en el proyecto de producción",
      { [LLM_PROVIDER_ENV]: "anthropic", GCLOUD_PROJECT: "proyecto-prod" },
    ],
  ])("rechaza otro proveedor que Vertex %s", (_case, env) => {
    expect(() => createChatModel(SETTINGS, config("zz"), env)).toThrow(/ADR 0010/);
    expect(createAnthropicApiChatModel).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAnthropicVertexClient,
  LlmUnavailableError,
  type CreateMessageParams,
  type LlmLogFields,
  type LlmMessage,
  type VertexCreateBody,
  type VertexSdkOptions,
} from "./anthropic-vertex.js";

// Valores ficticios: ni la ubicación ni el modelo ni el proyecto son reales.
const AI = { vertexLocation: "zona-ficticia", model: "modelo-ficticio" };
const PROJECT = "proyecto-ficticio";
const SECRET_SYSTEM = "SYSTEM-FICTICIO-NO-DEBE-SALIR";
const SECRET_USER = "MENSAJE-FICTICIO-NO-DEBE-SALIR";
const SECRET_REPLY = "RESPUESTA-FICTICIA-NO-DEBE-SALIR";
const SECRET_ERROR_BODY = "CUERPO-DE-ERROR-FICTICIO-NO-DEBE-SALIR";

const PARAMS: CreateMessageParams = {
  max_tokens: 64,
  system: SECRET_SYSTEM,
  messages: [{ role: "user", content: SECRET_USER }],
};

function message(stopReason: string): LlmMessage {
  return {
    id: "msg_ficticio",
    type: "message",
    role: "assistant",
    model: AI.model,
    content: [{ type: "text", text: SECRET_REPLY, citations: null }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 2,
    },
  } as unknown as LlmMessage;
}

function statusError(status: number): Error {
  return Object.assign(new Error(`${status} ${SECRET_ERROR_BODY}`), { status });
}

type Outcome = LlmMessage | Error;

function setup(outcomes: Outcome[], projectId: (() => string | undefined) | null = () => PROJECT) {
  const bodies: VertexCreateBody[] = [];
  const sdkOptions: VertexSdkOptions[] = [];
  const logger = { info: vi.fn(), warn: vi.fn() };
  let clock = 1_000;
  const client = createAnthropicVertexClient({
    config: { marketPack: { ai: AI } },
    ...(projectId !== null && { projectId }),
    logger,
    now: () => (clock += 25),
    sdk: (options) => {
      sdkOptions.push(options);
      return {
        createMessage: async (body) => {
          bodies.push(body);
          const next = outcomes.shift();
          if (next === undefined) throw new Error("sin más respuestas simuladas");
          if (next instanceof Error) throw next;
          return next;
        },
      };
    },
  });
  return { client, bodies, sdkOptions, logger };
}

async function unavailable(promise: Promise<unknown>): Promise<LlmUnavailableError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LlmUnavailableError);
  return error as LlmUnavailableError;
}

describe("createAnthropicVertexClient", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("toma la ubicación y el modelo del pack y el proyecto del runtime", async () => {
    const { client, bodies, sdkOptions } = setup([message("end_turn"), message("end_turn")]);
    const reply = await client.createMessage(PARAMS);
    await client.createMessage(PARAMS);
    expect(reply.stop_reason).toBe("end_turn");
    expect(sdkOptions).toEqual([{ region: AI.vertexLocation, projectId: PROJECT }]);
    expect(bodies[0]).toEqual({ ...PARAMS, model: AI.model, stream: false });
  });

  it("el modelo del pack prevalece aunque el llamador intente pasar otro", async () => {
    const { client, bodies } = setup([message("end_turn")]);
    const withModel = { ...PARAMS, model: "otro-modelo" } as CreateMessageParams;
    await client.createMessage(withModel);
    expect(bodies[0]?.model).toBe(AI.model);
  });

  it("lee el proyecto de GCLOUD_PROJECT o GOOGLE_CLOUD_PROJECT por defecto", async () => {
    vi.stubEnv("GCLOUD_PROJECT", "");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "proyecto-del-entorno");
    const { client, sdkOptions } = setup([message("end_turn")], null);
    await client.createMessage(PARAMS);
    expect(sdkOptions[0]?.projectId).toBe("proyecto-del-entorno");
  });

  it("falla sin proyecto en el runtime y sin llamar al SDK", async () => {
    const { client, bodies } = setup([message("end_turn")], () => undefined);
    await expect(client.createMessage(PARAMS)).rejects.toThrow(/proyecto de GCP/);
    expect(bodies).toHaveLength(0);
  });

  it("reintenta una vez tras un refusal y devuelve la segunda respuesta", async () => {
    const { client, bodies, logger } = setup([message("refusal"), message("end_turn")]);
    const reply = await client.createMessage(PARAMS);
    expect(reply.stop_reason).toBe("end_turn");
    expect(bodies).toHaveLength(2);
    expect(logger.info).toHaveBeenCalledWith(
      "llm_message",
      expect.objectContaining({ attempts: 2, input_tokens: 20, output_tokens: 10 }),
    );
  });

  it("con dos refusal lanza LlmUnavailableError de tipo refusal", async () => {
    const { client, bodies } = setup([message("refusal"), message("refusal"), message("end_turn")]);
    const error = await unavailable(client.createMessage(PARAMS));
    expect(error).toMatchObject({
      name: "LlmUnavailableError",
      kind: "refusal",
      code: "llm_unavailable_refusal",
      attempts: 2,
    });
    expect(bodies).toHaveLength(2);
  });

  it.each([500, 503, 529, 429])("reintenta una vez tras un %i", async (status) => {
    const { client, bodies } = setup([statusError(status), message("end_turn")]);
    await expect(client.createMessage(PARAMS)).resolves.toMatchObject({ stop_reason: "end_turn" });
    expect(bodies).toHaveLength(2);
  });

  it("con dos 5xx lanza LlmUnavailableError con el status y sin el cuerpo", async () => {
    const { client, bodies } = setup([statusError(503), statusError(502), message("end_turn")]);
    const error = await unavailable(client.createMessage(PARAMS));
    expect(error).toMatchObject({
      kind: "status",
      status: 502,
      code: "llm_unavailable_502",
      attempts: 2,
    });
    expect(error.message).not.toContain(SECRET_ERROR_BODY);
    expect(error.cause).toBeUndefined();
    expect(bodies).toHaveLength(2);
  });

  it("con dos fallos de red lanza LlmUnavailableError de tipo network", async () => {
    const network = () =>
      Object.assign(new Error("connection reset"), { name: "APIConnectionError" });
    const { client, bodies } = setup([network(), network()]);
    const error = await unavailable(client.createMessage(PARAMS));
    expect(error).toMatchObject({ kind: "network", code: "llm_unavailable_network" });
    expect(error.status).toBeUndefined();
    expect(bodies).toHaveLength(2);
  });

  it.each([400, 401, 403, 404])("no reintenta un %i y lanza el error tipado", async (status) => {
    const { client, bodies } = setup([statusError(status), message("end_turn")]);
    const error = await unavailable(client.createMessage(PARAMS));
    expect(error).toMatchObject({ kind: "status", status, attempts: 1 });
    expect(bodies).toHaveLength(1);
  });

  it("registra modelo, región, tokens, stop_reason, intentos y duración", async () => {
    const { client, logger } = setup([message("end_turn")]);
    await client.createMessage(PARAMS);
    expect(logger.info).toHaveBeenCalledTimes(1);
    const fields: LlmLogFields = {
      model: AI.model,
      region: AI.vertexLocation,
      attempts: 1,
      duration_ms: 25,
      stop_reason: "end_turn",
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 2,
    };
    expect(logger.info).toHaveBeenCalledWith("llm_message", fields);
  });

  it("registra el fallo con su código", async () => {
    const { client, logger } = setup([statusError(503), statusError(503)]);
    await unavailable(client.createMessage(PARAMS));
    expect(logger.warn).toHaveBeenCalledWith(
      "llm_unavailable",
      expect.objectContaining({ attempts: 2, error_code: "llm_unavailable_503" }),
    );
  });

  it("los logs no contienen el texto enviado, el de la respuesta ni el cuerpo de error", async () => {
    const { client, logger } = setup([
      message("refusal"),
      message("end_turn"),
      statusError(500),
      statusError(500),
    ]);
    await client.createMessage(PARAMS);
    await unavailable(client.createMessage(PARAMS));
    const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls]);
    expect(logged).toContain("input_tokens");
    for (const secret of [SECRET_SYSTEM, SECRET_USER, SECRET_REPLY, SECRET_ERROR_BODY]) {
      expect(logged).not.toContain(secret);
    }
  });
});

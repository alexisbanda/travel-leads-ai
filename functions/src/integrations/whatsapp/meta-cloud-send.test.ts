import { describe, expect, it } from "vitest";
import { META_GRAPH_API_VERSION } from "../meta-graph-api.js";
import {
  createWhatsappBspAdapter,
  META_RATE_LIMIT_CODES,
  META_RECIPIENT_REJECTED_CODES,
  metaCloudRecipient,
  WhatsappSendError,
  type WhatsappBspAdapterDeps,
} from "./index.js";

const TOKEN = "test-access-token-SECRET";
const PHONE_NUMBER_ID = "100000000000002";
const TO = "+12025550123"; // hardcoding-ok: número ficticio de pruebas
const TO_DIGITS = "12025550123";
const WAMID = "wamid.TESTOUT0001";
const INPUT = { to: TO, name: "plantilla_prueba", language: "xx", bodyParams: ["Nombre"] };

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { calls, fetchFn };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function adapter(fetchFn: typeof fetch, extra: Partial<WhatsappBspAdapterDeps> = {}) {
  return createWhatsappBspAdapter("meta_cloud", {
    appSecret: "x",
    accessToken: TOKEN,
    phoneNumberId: PHONE_NUMBER_ID,
    fetch: fetchFn,
    env: {},
    ...extra,
  });
}

async function sendError(promise: Promise<unknown>): Promise<WhatsappSendError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(WhatsappSendError);
  const sendErr = error as WhatsappSendError;
  // Nunca expone el teléfono ni el token.
  for (const text of [sendErr.message, sendErr.detail, JSON.stringify(sendErr)]) {
    expect(text).not.toContain(TO_DIGITS);
    expect(text).not.toContain(TOKEN);
  }
  return sendErr;
}

describe("meta_cloud sendTemplate", () => {
  it("hace POST a /{versión}/{phoneNumberId}/messages con el cuerpo de plantilla exacto", async () => {
    const { calls, fetchFn } = fakeFetch(() =>
      json(200, { messaging_product: "whatsapp", messages: [{ id: WAMID }] }),
    );
    const result = await adapter(fetchFn).sendTemplate({ ...INPUT, bodyParams: ["Ana", "B"] });

    expect(result).toEqual({ messageId: WAMID });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    );
    expect(call?.url).not.toContain(TOKEN);
    expect(call?.init.method).toBe("POST");
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(call?.init.body))).toEqual({
      messaging_product: "whatsapp",
      to: TO_DIGITS,
      type: "template",
      template: {
        name: "plantilla_prueba",
        language: { code: "xx" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "Ana" },
              { type: "text", text: "B" },
            ],
          },
        ],
      },
    });
    expect(String(call?.init.body)).not.toContain(TOKEN);
  });

  it("acepta `to` sin + y lo envía igual", async () => {
    const { calls, fetchFn } = fakeFetch(() => json(200, { messages: [{ id: WAMID }] }));
    await adapter(fetchFn).sendTemplate({ ...INPUT, to: TO_DIGITS });
    expect(JSON.parse(String(calls[0]?.init.body)).to).toBe(TO_DIGITS);
  });

  it("metaCloudRecipient quita el + y rechaza lo que no es E.164", () => {
    expect(metaCloudRecipient(TO)).toBe(TO_DIGITS);
    expect(metaCloudRecipient(TO_DIGITS)).toBe(TO_DIGITS);
    for (const bad of ["", "+", "12 025", "+1-202", "123456", "1234567890123456"]) {
      expect(metaCloudRecipient(bad)).toBeUndefined();
    }
  });

  it.each([131030, 131026])(
    "%i (destinatario rechazado) → permanente con el código de Meta",
    async (code) => {
      const { fetchFn } = fakeFetch(() =>
        json(400, {
          error: {
            message: `Recipient ${TO_DIGITS} not allowed`,
            type: "OAuthException",
            code,
            error_data: { details: `to ${TO_DIGITS}` },
            fbtrace_id: "Atrace_123",
          },
        }),
      );
      const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
      expect(error.kind).toBe("status");
      expect(error.transient).toBe(false);
      expect(error.recipientRejected).toBe(true);
      expect(error.code).toBe(code);
      expect(error.status).toBe(400);
      expect(error.traceId).toBe("Atrace_123");
      expect(error.detail).toBe(`whatsapp_${code}`);
      expect(META_RECIPIENT_REJECTED_CODES.has(code)).toBe(true);
    },
  );

  it("otro 4xx de Meta → permanente, sin destinatario rechazado", async () => {
    const { fetchFn } = fakeFetch(() => json(400, { error: { code: 132001 } }));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({ transient: false, recipientRejected: false, code: 132001 });
    expect(error.detail).toBe("whatsapp_132001");
  });

  it("4xx sin cuerpo de Meta → permanente con el status", async () => {
    const { fetchFn } = fakeFetch(() => new Response("nope", { status: 403 }));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({ transient: false, status: 403, detail: "whatsapp_http_403" });
  });

  it.each([500, 503, 429])("HTTP %i → reintentable", async (status) => {
    const { fetchFn } = fakeFetch(() => json(status, { error: { code: 131000 } }));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({
      kind: "status",
      status,
      transient: true,
      recipientRejected: false,
    });
  });

  it.each([130429, 131056])(
    "%i (límite de ritmo) con HTTP 4xx → reintentable, sin destinatario rechazado",
    async (code) => {
      const { fetchFn } = fakeFetch(() => json(400, { error: { code } }));
      const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
      expect(error).toMatchObject({
        kind: "status",
        status: 400,
        code,
        transient: true,
        recipientRejected: false,
        detail: `whatsapp_${code}`,
      });
      expect(META_RATE_LIMIT_CODES.has(code)).toBe(true);
    },
  );

  it("red caída → reintentable", async () => {
    const { fetchFn } = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({ kind: "network", transient: true, detail: "whatsapp_network" });
  });

  it("timeout → reintentable", async () => {
    const timeout = new Error("timeout");
    timeout.name = "TimeoutError";
    const { fetchFn } = fakeFetch(() => Promise.reject(timeout));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({ kind: "timeout", transient: true });
  });

  it("2xx sin messages[0].id → invalid_response permanente", async () => {
    const { fetchFn } = fakeFetch(() => json(200, { messages: [] }));
    const error = await sendError(adapter(fetchFn).sendTemplate(INPUT));
    expect(error).toMatchObject({ kind: "invalid_response", transient: false });
  });

  it.each([
    ["sin token", { accessToken: undefined }],
    ["token vacío", { accessToken: " " }],
    ["sin phoneNumberId", { phoneNumberId: undefined }],
    ["phoneNumberId vacío", { phoneNumberId: "" }],
  ])("%s → not_configured sin llamar a Meta", async (_label, extra) => {
    const { calls, fetchFn } = fakeFetch(() => json(200, { messages: [{ id: WAMID }] }));
    const error = await sendError(adapter(fetchFn, extra).sendTemplate(INPUT));
    expect(error).toMatchObject({ kind: "not_configured", transient: false });
    expect(error.message).toBe("whatsapp_not_configured");
    expect(calls).toHaveLength(0);
  });

  it("`to` inválido → invalid_recipient (destinatario rechazado) sin llamar a Meta", async () => {
    const { calls, fetchFn } = fakeFetch(() => json(200, { messages: [{ id: WAMID }] }));
    const error = await sendError(adapter(fetchFn).sendTemplate({ ...INPUT, to: "abc" }));
    expect(error).toMatchObject({
      kind: "invalid_recipient",
      transient: false,
      recipientRejected: true,
    });
    expect(calls).toHaveLength(0);
  });

  it("usa la URL base del stub solo en el emulador", async () => {
    const { calls, fetchFn } = fakeFetch(() => json(200, { messages: [{ id: WAMID }] }));
    await adapter(fetchFn, {
      env: { FUNCTIONS_EMULATOR: "true", META_GRAPH_API_BASE_URL: "http://127.0.0.1:9999/" },
    }).sendTemplate(INPUT);
    expect(calls[0]?.url).toBe(
      `http://127.0.0.1:9999/${META_GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    );
  });
});

describe("meta_cloud sendText", () => {
  // Texto ficticio: en runtime sale del pack de mercado.
  const TEXT_INPUT = { to: TO, text: "Aviso ficticio.\n\nhttps://agencia.example.test/legal/x" };

  it("hace POST con type text, el cuerpo exacto y vista previa de enlaces", async () => {
    const { calls, fetchFn } = fakeFetch(() =>
      json(200, { messaging_product: "whatsapp", messages: [{ id: WAMID }] }),
    );
    const result = await adapter(fetchFn).sendText(TEXT_INPUT);

    expect(result).toEqual({ messageId: WAMID });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    );
    expect(call?.init.method).toBe("POST");
    expect((call?.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(call?.init.body))).toEqual({
      messaging_product: "whatsapp",
      to: TO_DIGITS,
      type: "text",
      text: { body: TEXT_INPUT.text, preview_url: true },
    });
    expect(String(call?.init.body)).not.toContain(TOKEN);
  });

  it("131030 (destinatario rechazado) → permanente, sin el texto ni el teléfono en el error", async () => {
    const { fetchFn } = fakeFetch(() =>
      json(400, { error: { message: `Recipient ${TO_DIGITS}`, code: 131030 } }),
    );
    const error = await sendError(adapter(fetchFn).sendText(TEXT_INPUT));
    expect(error).toMatchObject({
      kind: "status",
      transient: false,
      recipientRejected: true,
      detail: "whatsapp_131030",
    });
    expect(JSON.stringify(error)).not.toContain("Aviso ficticio");
  });

  it.each([
    ["HTTP 500", () => json(500, {}), "whatsapp_http_500"],
    ["HTTP 429", () => json(429, {}), "whatsapp_http_429"],
  ])("%s → reintentable", async (_case, respond, detail) => {
    const { fetchFn } = fakeFetch(respond);
    const error = await sendError(adapter(fetchFn).sendText(TEXT_INPUT));
    expect(error).toMatchObject({ kind: "status", transient: true, detail });
  });

  it("red caída → reintentable", async () => {
    const { fetchFn } = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    const error = await sendError(adapter(fetchFn).sendText(TEXT_INPUT));
    expect(error).toMatchObject({ kind: "network", transient: true });
  });

  it("sin token o `to` inválido → no llama a Meta", async () => {
    const { calls, fetchFn } = fakeFetch(() => json(200, { messages: [{ id: WAMID }] }));
    const notConfigured = await sendError(
      adapter(fetchFn, { accessToken: "" }).sendText(TEXT_INPUT),
    );
    expect(notConfigured.kind).toBe("not_configured");
    const invalid = await sendError(adapter(fetchFn).sendText({ ...TEXT_INPUT, to: "123" }));
    expect(invalid).toMatchObject({ kind: "invalid_recipient", recipientRejected: true });
    expect(calls).toEqual([]);
  });
});

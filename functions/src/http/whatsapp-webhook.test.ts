import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ResolvedInstanceConfig } from "@tla/shared";
import { describe, expect, it, vi } from "vitest";
import { createWhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import { INBOX_TTL_MS } from "./meta-lead-webhook.js";
import {
  createWhatsappWebhookFunction,
  createWhatsappWebhookHandler,
  whatsappWebhookNotConfigured,
  type WhatsappInboxWrite,
  type WhatsappWebhookLogFields,
  type WhatsappWebhookRequest,
  type WhatsappWebhookResponse,
} from "./whatsapp-webhook.js";

/** Región sintética: no corresponde a ninguna región real. */
const FAKE_REGION = "region-sintetica";
vi.mock("../config.js", () => ({
  loadInstanceConfig: () => ({
    infra: { region: FAKE_REGION },
    agency: {},
    channels: {
      meta: {
        pageTokenSecret: "secret:PAGINA_DE_PRUEBA",
        pixelId: "",
        capiTokenSecret: "secret:META_CAPI_ACCESS_TOKEN",
      },
      whatsapp: {
        bsp: "meta_cloud",
        number: "",
        webhookSecret: "secret:FIRMA_DE_PRUEBA",
        cloudApi: {
          phoneNumberId: "",
          accessTokenSecret: "secret:TOKEN_DE_PRUEBA",
          verifyTokenSecret: "secret:VERIFICACION_DE_PRUEBA",
        },
      },
    },
  }),
}));

const APP_SECRET = "test-app-secret";
const VERIFY_TOKEN = "test-verify-token";
const NOW = new Date("2030-01-01T00:00:00.000Z");
const INBOUND = "whatsapp-cloud-delivery-inbound.json";
const STATUSES = "whatsapp-cloud-delivery-statuses.json";

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url)));
}

function sign(body: Buffer, secret = APP_SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

type LogEntry = [level: string, message: string, fields: WhatsappWebhookLogFields];

function setup(overrides: { save?: (id: string) => Promise<"created" | "exists"> } = {}) {
  const inbox = new Map<string, WhatsappInboxWrite>();
  const saveInboxIfAbsent = vi.fn(async (id: string, doc: WhatsappInboxWrite) => {
    if (overrides.save) return overrides.save(id);
    if (inbox.has(id)) return "exists" as const;
    inbox.set(id, doc);
    return "created" as const;
  });
  const logs: LogEntry[] = [];
  const record = (level: string) => (message: string, fields: WhatsappWebhookLogFields) =>
    void logs.push([level, message, fields]);
  const handler = createWhatsappWebhookHandler({
    verifyToken: () => VERIFY_TOKEN,
    adapter: () => createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET }),
    saveInboxIfAbsent,
    now: () => NOW,
    log: { info: record("info"), warn: record("warn"), error: record("error") },
  });
  return { inbox, saveInboxIfAbsent, logs, handler };
}

interface FakeResponse extends WhatsappWebhookResponse {
  statusCode?: number;
  body?: string;
  headers: Record<string, string>;
}

function fakeRes(): FakeResponse {
  const res: FakeResponse = {
    headers: {},
    status(code) {
      res.statusCode = code;
      return res;
    },
    set(field, value) {
      res.headers[field.toLowerCase()] = value;
      return res;
    },
    send(body) {
      res.body = body;
      return res;
    },
  };
  return res;
}

function fakeReq(init: {
  method: string;
  query?: Record<string, unknown>;
  rawBody?: Buffer;
  headers?: Record<string, string>;
}): WhatsappWebhookRequest {
  return {
    method: init.method,
    query: init.query ?? {},
    rawBody: init.rawBody,
    headers: Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    ),
  };
}

function signedPost(body: Buffer, signature = sign(body)): WhatsappWebhookRequest {
  return fakeReq({ method: "POST", rawBody: body, headers: { "X-Hub-Signature-256": signature } });
}

async function call(handler: ReturnType<typeof setup>["handler"], req: WhatsappWebhookRequest) {
  const res = fakeRes();
  await handler(req, res);
  return res;
}

describe("whatsappWebhook · GET de verificación", () => {
  const query = (token: string, mode = "subscribe") => ({
    "hub.mode": mode,
    "hub.verify_token": token,
    "hub.challenge": "8675309",
  });

  it("responde 200 con el challenge si el token coincide", async () => {
    const { handler } = setup();
    const res = await call(handler, fakeReq({ method: "GET", query: query(VERIFY_TOKEN) }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("8675309");
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
  });

  it.each([
    ["token incorrecto", query("otro-token")],
    ["hub.mode distinto", query(VERIFY_TOKEN, "unsubscribe")],
    ["sin token", { "hub.mode": "subscribe", "hub.challenge": "8675309" }],
    ["sin challenge", { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN }],
  ])("responde 403 con %s", async (_, q) => {
    const { handler } = setup();
    const res = await call(handler, fakeReq({ method: "GET", query: q }));
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("8675309");
  });
});

describe("whatsappWebhook · POST", () => {
  it("guarda cada mensaje entrante con create() en inbox/wa_in_{messageId}", async () => {
    const { handler, inbox } = setup();
    const res = await call(handler, signedPost(fixture(INBOUND)));
    expect(res.statusCode).toBe(200);
    expect([...inbox.keys()]).toEqual(["wa_in_wamid.TEST0001", "wa_in_wamid.TEST0002"]);
    const doc = inbox.get("wa_in_wamid.TEST0001");
    expect(doc).toMatchObject({
      source: "whatsapp",
      event: { kind: "inbound", messageId: "wamid.TEST0001", type: "text" },
      receivedAt: NOW,
      expiresAt: new Date(NOW.getTime() + INBOX_TTL_MS),
    });
    expect(INBOX_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("guarda cada estado en inbox/wa_st_{messageId}_{status}", async () => {
    const { handler, inbox } = setup();
    const res = await call(handler, signedPost(fixture(STATUSES)));
    expect(res.statusCode).toBe(200);
    expect([...inbox.keys()]).toEqual([
      "wa_st_wamid.OUT0001_sent",
      "wa_st_wamid.OUT0001_delivered",
      "wa_st_wamid.OUT0002_failed",
    ]);
    expect(inbox.get("wa_st_wamid.OUT0002_failed")?.event).toMatchObject({ errorCode: 131030 });
  });

  it("usa whatsappDocId en el ID: un wamid con / no rompe la ruta", async () => {
    const { handler, inbox } = setup();
    const body = Buffer.from(
      fixture(INBOUND).toString("utf8").replace("wamid.TEST0001", "wamid.TE/ST/0001"),
    );
    await call(handler, signedPost(body));
    expect([...inbox.keys()]).toContain("wa_in_wamid.TE_ST_0001");
    expect(inbox.get("wa_in_wamid.TE_ST_0001")?.event.messageId).toBe("wamid.TE/ST/0001");
  });

  it("una entrega repetida (ALREADY_EXISTS) responde 200 sin sobrescribir", async () => {
    const { handler, inbox, saveInboxIfAbsent } = setup();
    await call(handler, signedPost(fixture(INBOUND)));
    const first = inbox.get("wa_in_wamid.TEST0001");
    const res = await call(handler, signedPost(fixture(INBOUND)));
    expect(res.statusCode).toBe(200);
    expect(saveInboxIfAbsent).toHaveBeenCalledTimes(4);
    expect(inbox.size).toBe(2);
    expect(inbox.get("wa_in_wamid.TEST0001")).toBe(first);
  });

  it.each([
    ["firma de otro secreto", (b: Buffer) => sign(b, "otro-secreto")],
    ["firma mal formada", () => "sha256=nope"],
  ])("responde 401 sin escribir con %s", async (_, signature) => {
    const { handler, saveInboxIfAbsent } = setup();
    const body = fixture(INBOUND);
    const res = await call(handler, signedPost(body, signature(body)));
    expect(res.statusCode).toBe(401);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });

  it("responde 401 sin escribir si falta la cabecera de firma o el cuerpo crudo", async () => {
    const { handler, saveInboxIfAbsent } = setup();
    const noHeader = await call(handler, fakeReq({ method: "POST", rawBody: fixture(INBOUND) }));
    const noBody = await call(
      handler,
      fakeReq({ method: "POST", headers: { "X-Hub-Signature-256": sign(fixture(INBOUND)) } }),
    );
    expect([noHeader.statusCode, noBody.statusCode]).toEqual([401, 401]);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });

  it("responde 400 con JSON inválido y firma válida", async () => {
    const { handler, saveInboxIfAbsent } = setup();
    const res = await call(handler, signedPost(Buffer.from("{no es json")));
    expect(res.statusCode).toBe(400);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });

  it("responde 400 si la entrega no tiene la forma esperada", async () => {
    const { handler, saveInboxIfAbsent } = setup();
    const res = await call(handler, signedPost(Buffer.from(JSON.stringify({ object: "page" }))));
    expect(res.statusCode).toBe(400);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });

  it("responde 200 sin escribir si la entrega no trae eventos (otro field)", async () => {
    const { handler, saveInboxIfAbsent } = setup();
    const body = Buffer.from(
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "1", changes: [{ field: "account_update", value: {} }] }],
      }),
    );
    const res = await call(handler, signedPost(body));
    expect(res.statusCode).toBe(200);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });

  it("escribe en paralelo y responde 200 solo cuando terminan todas", async () => {
    const pending: (() => void)[] = [];
    const { handler } = setup({
      save: () => new Promise((resolve) => pending.push(() => resolve("created"))),
    });
    const res = fakeRes();
    const done = handler(signedPost(fixture(INBOUND)), res);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(res.statusCode).toBeUndefined();
    pending[0]!();
    await Promise.resolve();
    expect(res.statusCode).toBeUndefined();
    pending[1]!();
    await done;
    expect(res.statusCode).toBe(200);
  });

  it("responde 500 si alguna escritura falla, tras esperar al resto", async () => {
    const saved: string[] = [];
    const { handler } = setup({
      save: async (id) => {
        if (id.endsWith("TEST0001")) throw Object.assign(new Error("boom"), { code: 14 });
        saved.push(id);
        return "created";
      },
    });
    const res = await call(handler, signedPost(fixture(INBOUND)));
    expect(res.statusCode).toBe(500);
    expect(saved).toEqual(["wa_in_wamid.TEST0002"]);
  });

  it.each(["PUT", "DELETE", "PATCH"])("responde 405 a %s", async (method) => {
    const { handler, saveInboxIfAbsent } = setup();
    const res = await call(handler, fakeReq({ method }));
    expect(res.statusCode).toBe(405);
    expect(saveInboxIfAbsent).not.toHaveBeenCalled();
  });
});

describe("whatsappWebhook · logs sin datos personales", () => {
  it("no registra from, profileName ni text del fixture en ningún camino", async () => {
    const ok = setup();
    await call(ok.handler, signedPost(fixture(INBOUND)));
    const failing = setup({
      save: async () => Promise.reject(new Error("Viajera Prueba 12025550123")),
    });
    await call(failing.handler, signedPost(fixture(INBOUND)));
    const bad = setup();
    await call(
      bad.handler,
      signedPost(Buffer.from(JSON.stringify({ object: "x", from: "12025550123" }))),
    );

    const logs = [...ok.logs, ...failing.logs, ...bad.logs];
    expect(logs.map(([level]) => level)).toEqual(expect.arrayContaining(["info", "error", "warn"]));
    const serialized = JSON.stringify(logs);
    for (const secret of ["12025550123", "Viajera Prueba", "me interesa el viaje", "GAL-01"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(failing.logs).toContainEqual([
      "error",
      expect.any(String),
      expect.objectContaining({ inboxId: "wa_in_wamid.TEST0001", errorName: "Error" }),
    ]);
  });
});

type Endpoint = { region?: unknown; secretEnvironmentVariables?: { key: string }[] };
const endpointOf = (fn: unknown) => (fn as { __endpoint: Endpoint }).__endpoint;

describe("whatsappWebhook · función de Firebase", () => {
  it("index la exporta con la región y los secretos de webhookSecret y verifyTokenSecret", async () => {
    vi.resetModules();
    const { whatsappWebhook } = await import("../index.js");
    const endpoint = endpointOf(whatsappWebhook);
    expect(endpoint.region).toEqual([FAKE_REGION]);
    expect(endpoint.secretEnvironmentVariables?.map((s) => s.key).sort()).toEqual([
      "FIRMA_DE_PRUEBA",
      "VERIFICACION_DE_PRUEBA",
    ]);
  });

  it("sin adaptador para el BSP no declara secretos y responde 404 a todo", () => {
    const config = {
      channels: {
        whatsapp: { bsp: "respond_io", number: "", webhookSecret: "secret:FIRMA_DE_PRUEBA" },
      },
    } as unknown as ResolvedInstanceConfig;
    const endpoint = endpointOf(createWhatsappWebhookFunction(config));
    expect(endpoint.secretEnvironmentVariables ?? []).toEqual([]);
    for (const method of ["GET", "POST"]) {
      const res = fakeRes();
      whatsappWebhookNotConfigured(fakeReq({ method }), res);
      expect(res.statusCode).toBe(404);
    }
  });
});

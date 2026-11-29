import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createWhatsappBspAdapter,
  hasWhatsappBspAdapter,
  META_SIGNATURE_HEADER,
  parseMetaCloudDelivery,
  WhatsappDeliveryShapeError,
  whatsappWelcomeSettings,
} from "./index.js";

const APP_SECRET = "test-app-secret";
const FROM_WITH_PLUS = "+12025550123"; // hardcoding-ok: número ficticio de pruebas

function fixtureRaw(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../../../test/fixtures/${name}`, import.meta.url)));
}

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(fixtureRaw(name).toString("utf8")) as Record<string, unknown>;
}

function sign(body: Buffer, secret = APP_SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

/** Entrega mínima con un único `value` de `field: "messages"`. */
function delivery(value: Record<string, unknown>, field = "messages"): Record<string, unknown> {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: "100000000000001", changes: [{ field, value }] }],
  };
}

const message = (extra: Record<string, unknown>) => ({
  from: "12025550123",
  id: "wamid.TEST0009",
  timestamp: "1795000000",
  ...extra,
});

describe("meta_cloud · parseDelivery", () => {
  const adapter = createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET });

  it("convierte la entrega de mensajes en 2 eventos inbound", () => {
    const events = adapter.parseDelivery(fixture("whatsapp-cloud-delivery-inbound.json"));
    expect(events).toEqual([
      {
        kind: "inbound",
        messageId: "wamid.TEST0001",
        from: "12025550123",
        timestamp: new Date(1795000000 * 1000),
        type: "text",
        text: "Hola, me interesa el viaje [GAL-01]",
        profileName: "Viajera Prueba",
        referral: {
          sourceType: "ad",
          sourceId: "120000000000001",
          ctwaClid: "ctwa-test-0001",
          headline: "Anuncio de prueba",
        },
      },
      {
        kind: "inbound",
        messageId: "wamid.TEST0002",
        from: "12025550123",
        timestamp: new Date(1795000060 * 1000),
        type: "image",
        profileName: "Viajera Prueba",
      },
    ]);
  });

  it("convierte la entrega de estados en 3 eventos status", () => {
    const events = adapter.parseDelivery(fixture("whatsapp-cloud-delivery-statuses.json"));
    expect(events).toEqual([
      {
        kind: "status",
        messageId: "wamid.OUT0001",
        status: "sent",
        timestamp: new Date(1795000100 * 1000),
      },
      {
        kind: "status",
        messageId: "wamid.OUT0001",
        status: "delivered",
        timestamp: new Date(1795000105 * 1000),
      },
      {
        kind: "status",
        messageId: "wamid.OUT0002",
        status: "failed",
        timestamp: new Date(1795000200 * 1000),
        errorCode: 131030,
      },
    ]);
  });

  it("ignora los cambios con otro field", () => {
    const body = delivery(
      { messages: [message({ type: "text", text: { body: "x" } })] },
      "account_update",
    );
    expect(adapter.parseDelivery(body)).toEqual([]);
  });

  it("normaliza tipos desconocidos a other y solo guarda texto de text/button/interactive", () => {
    const events = parseMetaCloudDelivery(
      delivery({
        messages: [
          message({ id: "wamid.A", type: "sticker", sticker: { id: "1" } }),
          message({ id: "wamid.B", type: "button", button: { text: "Sí", payload: "p" } }),
          message({
            id: "wamid.C",
            type: "interactive",
            interactive: { type: "list_reply", list_reply: { id: "1", title: "Opción" } },
          }),
          message({ id: "wamid.D", type: "location", location: { latitude: 0, longitude: 0 } }),
        ],
      }),
    );
    expect(events.map((e) => (e.kind === "inbound" ? [e.type, e.text] : []))).toEqual([
      ["other", undefined],
      ["button", "Sí"],
      ["interactive", "Opción"],
      ["location", undefined],
    ]);
    expect(events.every((e) => !("profileName" in e))).toBe(true);
  });

  it("referral de publicación o desconocido → post/other, sin campos vacíos", () => {
    const events = parseMetaCloudDelivery(
      delivery({
        messages: [
          message({
            id: "wamid.A",
            type: "text",
            text: { body: "x" },
            referral: { source_type: "post", source_id: "" },
          }),
          message({
            id: "wamid.B",
            type: "text",
            text: { body: "y" },
            referral: { source_type: "x" },
          }),
        ],
      }),
    );
    expect(events.map((e) => (e.kind === "inbound" ? e.referral : undefined))).toEqual([
      { sourceType: "post" },
      { sourceType: "other" },
    ]);
  });

  it("ignora estados que el motor no distingue (p. ej. deleted)", () => {
    const body = delivery({
      statuses: [{ id: "wamid.OUT9", status: "deleted", timestamp: "1795000000" }],
    });
    expect(parseMetaCloudDelivery(body)).toEqual([]);
  });

  it.each([
    ["no es un objeto", []],
    ["otro object", { object: "page", entry: [] }],
    ["sin entry", { object: "whatsapp_business_account" }],
    ["entry sin changes", { object: "whatsapp_business_account", entry: [{}] }],
    ["value no es objeto", delivery("x" as unknown as Record<string, unknown>)],
    ["messages no es array", delivery({ messages: {} })],
    ["timestamp inválido", delivery({ messages: [message({ type: "text", timestamp: "ayer" })] })],
    ["from con +", delivery({ messages: [message({ type: "text", from: FROM_WITH_PLUS })] })],
    ["sin id", delivery({ messages: [{ from: "12025550123", timestamp: "1", type: "text" }] })],
  ])("lanza WhatsappDeliveryShapeError si %s, sin datos del cuerpo", (_, body) => {
    let error: unknown;
    try {
      parseMetaCloudDelivery(body);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(WhatsappDeliveryShapeError);
    expect((error as Error).message).not.toContain("1555");
  });
});

describe("meta_cloud · verifySignature", () => {
  const adapter = createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET });
  const body = fixtureRaw("whatsapp-cloud-delivery-inbound.json");

  it("acepta la firma correcta del cuerpo crudo", () => {
    expect(adapter.verifySignature(body, { [META_SIGNATURE_HEADER]: sign(body) })).toBe(true);
  });

  it("rechaza una firma de otro secreto o de otro cuerpo", () => {
    expect(adapter.verifySignature(body, { [META_SIGNATURE_HEADER]: sign(body, "otro") })).toBe(
      false,
    );
    expect(
      adapter.verifySignature(Buffer.concat([body, Buffer.from(" ")]), {
        [META_SIGNATURE_HEADER]: sign(body),
      }),
    ).toBe(false);
  });

  it("rechaza sin cabecera, con cabecera mal formada o sin secreto, sin lanzar", () => {
    expect(adapter.verifySignature(body, {})).toBe(false);
    expect(adapter.verifySignature(body, { [META_SIGNATURE_HEADER]: "sha256=zz" })).toBe(false);
    const noSecret = createWhatsappBspAdapter("meta_cloud", { appSecret: "" });
    expect(noSecret.verifySignature(body, { [META_SIGNATURE_HEADER]: sign(body, "") })).toBe(false);
    const sendOnly = createWhatsappBspAdapter("meta_cloud", {});
    expect(sendOnly.verifySignature(body, { [META_SIGNATURE_HEADER]: sign(body, "") })).toBe(false);
  });
});

describe("createWhatsappBspAdapter", () => {
  it.each(["respond_io", "360dialog", "other"] as const)("lanza para %s (sin adaptador)", (bsp) => {
    expect(hasWhatsappBspAdapter(bsp)).toBe(false);
    expect(() => createWhatsappBspAdapter(bsp, { appSecret: APP_SECRET })).toThrow(/sin adaptador/);
  });

  it("meta_cloud tiene adaptador", () => {
    expect(hasWhatsappBspAdapter("meta_cloud")).toBe(true);
  });
});

describe("whatsappWelcomeSettings", () => {
  // Valores ficticios de prueba.
  const template = { name: "bienvenida_test", language: "xx", fallbackName: "viajero" };
  const cloudApi = {
    phoneNumberId: "100000000000001",
    accessTokenSecret: "secret:WA_TOKEN_TEST",
    verifyTokenSecret: "secret:WA_VERIFY_TEST",
  };

  it("meta_cloud + cloudApi con phoneNumberId + templates.welcome → ajustes", () => {
    expect(
      whatsappWelcomeSettings({ bsp: "meta_cloud", cloudApi, templates: { welcome: template } }),
    ).toEqual({
      bsp: "meta_cloud",
      phoneNumberId: "100000000000001",
      accessTokenSecret: "secret:WA_TOKEN_TEST",
      template,
    });
  });

  it.each([
    ["BSP sin adaptador", { bsp: "respond_io", cloudApi, templates: { welcome: template } }],
    ["sin cloudApi", { bsp: "meta_cloud", templates: { welcome: template } }],
    [
      "phoneNumberId vacío",
      {
        bsp: "meta_cloud",
        cloudApi: { ...cloudApi, phoneNumberId: "" },
        templates: { welcome: template },
      },
    ],
    ["sin templates", { bsp: "meta_cloud", cloudApi }],
    ["sin templates.welcome", { bsp: "meta_cloud", cloudApi, templates: {} }],
  ] as const)("%s → undefined", (_case, whatsapp) => {
    expect(whatsappWelcomeSettings(whatsapp)).toBeUndefined();
  });
});

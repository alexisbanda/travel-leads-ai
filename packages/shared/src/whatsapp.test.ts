import { describe, expect, it } from "vitest";
import {
  WHATSAPP_INBOUND_INBOX_PREFIX,
  WHATSAPP_INBOX_PREFIX,
  WHATSAPP_STATUS_INBOX_PREFIX,
  WhatsappEvent,
  WhatsappInboxDoc,
  whatsappDocId,
  whatsappInboxId,
  type WhatsappInboundEvent,
  type WhatsappStatusEvent,
} from "./whatsapp.js";

// Datos ficticios: wa_id con dígitos de prueba, sin personas reales.
const inbound: WhatsappInboundEvent = {
  kind: "inbound",
  messageId: "wamid.TEST0001",
  from: "15550001111",
  timestamp: new Date("2026-11-20T10:00:00Z"),
  type: "text",
  text: "Hola [GAL-01]",
  profileName: "Viajera Prueba",
  referral: {
    sourceType: "ad",
    sourceId: "120000000000001",
    ctwaClid: "ctwa-test-0001",
    headline: "Anuncio de prueba",
  },
};

const status: WhatsappStatusEvent = {
  kind: "status",
  messageId: "wamid.OUT0001",
  status: "failed",
  timestamp: new Date("2026-11-20T10:01:00Z"),
  errorCode: 131026,
};

describe("WhatsappEvent", () => {
  it("acepta un mensaje entrante y un estado de saliente", () => {
    expect(WhatsappEvent.parse(inbound)).toEqual(inbound);
    expect(WhatsappEvent.parse(status)).toEqual(status);
  });

  it("acepta un entrante mínimo de tipo other, sin texto ni referral", () => {
    const { text: _t, profileName: _p, referral: _r, ...minimal } = inbound;
    expect(WhatsappEvent.safeParse({ ...minimal, type: "other" }).success).toBe(true);
  });

  it("rechaza un kind desconocido", () => {
    expect(WhatsappEvent.safeParse({ ...status, kind: "reaction" }).success).toBe(false);
  });

  it("rechaza un remitente con + o un tipo o estado desconocidos", () => {
    expect(WhatsappEvent.safeParse({ ...inbound, from: `+${inbound.from}` }).success).toBe(false);
    expect(WhatsappEvent.safeParse({ ...inbound, type: "sticker" }).success).toBe(false);
    expect(WhatsappEvent.safeParse({ ...status, status: "deleted" }).success).toBe(false);
  });

  it("exige Date en timestamp y rechaza campos de otro kind", () => {
    expect(WhatsappEvent.safeParse({ ...inbound, timestamp: "1795000000" }).success).toBe(false);
    expect(WhatsappEvent.safeParse({ ...status, from: "15550001111" }).success).toBe(false);
  });
});

describe("WhatsappInboxDoc", () => {
  const receivedAt = new Date("2026-11-20T10:00:05Z");
  const expiresAt = new Date("2026-11-27T10:00:05Z");

  it("acepta el documento que escribe el webhook", () => {
    const doc = { source: "whatsapp", event: inbound, receivedAt, expiresAt };
    expect(WhatsappInboxDoc.parse(doc)).toEqual(doc);
  });

  it("acepta los campos de proceso de la spec 004", () => {
    const doc = {
      source: "whatsapp",
      event: status,
      receivedAt,
      expiresAt,
      status: "processed",
      leadId: "01JD0000000000000000000000",
      deduplicated: false,
      processedAt: receivedAt,
      attempts: 1,
      error: "graph_5xx",
      lastAttemptAt: receivedAt,
      detail: "unknown_message",
    };
    expect(WhatsappInboxDoc.safeParse(doc).success).toBe(true);
  });

  it("rechaza otra source, un estado de proceso desconocido o claves extra", () => {
    const base = { source: "whatsapp", event: inbound, receivedAt, expiresAt };
    expect(WhatsappInboxDoc.safeParse({ ...base, source: "meta" }).success).toBe(false);
    expect(WhatsappInboxDoc.safeParse({ ...base, status: "done" }).success).toBe(false);
    expect(WhatsappInboxDoc.safeParse({ ...base, payload: {} }).success).toBe(false);
  });
});

describe("whatsappInboxId", () => {
  it("usa wa_in_{messageId} para los entrantes", () => {
    expect(whatsappInboxId(inbound)).toBe("wa_in_wamid.TEST0001");
  });

  it("usa wa_st_{messageId}_{status} para los estados", () => {
    expect(whatsappInboxId(status)).toBe("wa_st_wamid.OUT0001_failed");
    expect(whatsappInboxId({ ...status, status: "delivered" })).toBe(
      "wa_st_wamid.OUT0001_delivered",
    );
  });

  it("los prefijos comparten wa_", () => {
    expect(WHATSAPP_INBOUND_INBOX_PREFIX.startsWith(WHATSAPP_INBOX_PREFIX)).toBe(true);
    expect(WHATSAPP_STATUS_INBOX_PREFIX.startsWith(WHATSAPP_INBOX_PREFIX)).toBe(true);
  });
});

describe("whatsappDocId", () => {
  it("deja igual un wamid sin /", () => {
    expect(whatsappDocId("wamid.TEST0001")).toBe("wamid.TEST0001");
  });

  it("sustituye cada / por _ (wamid en base64)", () => {
    expect(whatsappDocId("wamid.HBgL/TEST+0001/AB==")).toBe("wamid.HBgL_TEST+0001_AB==");
  });

  it("whatsappInboxId usa el ID seguro y nunca contiene /", () => {
    const id = whatsappInboxId({ ...inbound, messageId: "wamid.A/B/C" });
    expect(id).toBe("wa_in_wamid.A_B_C");
    expect(whatsappInboxId({ ...status, messageId: "wamid.A/B" })).toBe("wa_st_wamid.A_B_failed");
  });
});

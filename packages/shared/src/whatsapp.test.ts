import { describe, expect, it } from "vitest";
import {
  LEAD_MESSAGE_TEXT_MAX,
  LEAD_MESSAGES_SUBCOLLECTION,
  LeadMessage,
  webChatMessageId,
  WHATSAPP_INBOUND_INBOX_PREFIX,
  WHATSAPP_INBOX_PREFIX,
  WHATSAPP_OUTBOUND_COLLECTION,
  WHATSAPP_OUTBOUND_TTL_MS,
  WHATSAPP_STATUS_INBOX_PREFIX,
  WhatsappEvent,
  WhatsappInboxDoc,
  WhatsappOutboundIndex,
  whatsappDocId,
  whatsappInboxId,
  type WhatsappInboundEvent,
  type WhatsappStatusEvent,
} from "./whatsapp.js";

// Datos ficticios: wa_id con dígitos de prueba, sin personas reales.
const inbound: WhatsappInboundEvent = {
  kind: "inbound",
  messageId: "wamid.TEST0001",
  from: "12025550123",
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
    expect(WhatsappEvent.safeParse({ ...status, from: "12025550123" }).success).toBe(false);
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

describe("LeadMessage", () => {
  const at = new Date("2026-11-20T10:00:00Z");
  const inText = {
    messageId: "wamid.TEST0001",
    direction: "in",
    author: "traveler",
    type: "text",
    text: "Hola [GAL-01]",
    at,
  };
  const outTemplate = {
    messageId: "wamid.OUT0001",
    direction: "out",
    author: "automation",
    type: "template",
    templateName: "bienvenida_prueba",
    at,
    status: "delivered",
    statusAt: new Date("2026-11-20T10:00:05Z"),
  };
  const paths = (value: unknown): string[] => {
    const result = LeadMessage.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
  };

  describe("canal web (spec 008)", () => {
    const SESSION = "00000000-0000-4000-8000-000000000000";
    const webIn = {
      messageId: webChatMessageId(SESSION, 0),
      channel: "web",
      direction: "in",
      author: "traveler",
      type: "text",
      text: "Hola",
      at,
    };
    const webOut = {
      ...webIn,
      messageId: webChatMessageId(SESSION, 1),
      direction: "out",
      author: "agent_web",
    };

    it("acepta mensajes del viajero y del asistente de la landing", () => {
      expect(webIn.messageId).toBe(`web_${SESSION}_0`);
      expect(paths(webIn)).toEqual([]);
      expect(paths(webOut)).toEqual([]);
    });

    it.each([
      ["tipo distinto de text", { ...webOut, type: "image", text: undefined }, "type"],
      ["autor de WhatsApp en web", { ...webOut, author: "agent_draft" }, "author"],
      ["messageId sin prefijo web_", { ...webOut, messageId: "wamid.X" }, "messageId"],
      ["estado de entrega en web", { ...webOut, status: "delivered" }, "status"],
      ["agent_web fuera de web", { ...webOut, channel: "whatsapp" }, "author"],
      ["agent_web sin canal (whatsapp)", { ...webOut, channel: undefined }, "author"],
      ["agent_web entrante", { ...webOut, direction: "in" }, "direction"],
    ])("rechaza %s", (_case, value, path) => {
      expect(paths(value)).toContain(path);
    });

    it("los mensajes sin canal siguen siendo válidos (whatsapp)", () => {
      expect(paths(inText)).toEqual([]);
    });
  });

  it("expone la subcolección y el máximo de texto", () => {
    expect(LEAD_MESSAGES_SUBCOLLECTION).toBe("messages");
    expect(LEAD_MESSAGE_TEXT_MAX).toBe(1000);
  });

  it("acepta un entrante de texto, una imagen sin texto y una plantilla saliente con estado", () => {
    expect(paths(inText)).toEqual([]);
    const { text: _text, ...image } = inText;
    expect(paths({ ...image, type: "image" })).toEqual([]);
    expect(paths(outTemplate)).toEqual([]);
    expect(paths({ ...inText, direction: "out", author: "agent_approved" })).toEqual([]);
  });

  it("acepta todos los autores en out salvo traveler", () => {
    for (const author of ["automation", "agent_draft", "agent_approved", "human"]) {
      expect(paths({ ...inText, direction: "out", author })).toEqual([]);
    }
    expect(paths({ ...inText, direction: "out", author: "traveler" })).toEqual(["author"]);
  });

  it("rechaza texto de más de 1 000 caracteres y texto en tipos sin contenido", () => {
    expect(paths({ ...inText, text: "a".repeat(1001) })).toEqual(["text"]);
    expect(paths({ ...inText, text: "a".repeat(1000) })).toEqual([]);
    expect(paths({ ...inText, type: "image" })).toEqual(["text"]);
    expect(paths({ ...outTemplate, text: "Hola" })).toEqual(["text"]);
  });

  it("exige templateName en template y solo en template", () => {
    const { templateName: _name, ...noName } = outTemplate;
    expect(paths(noName)).toEqual(["templateName"]);
    expect(paths({ ...inText, templateName: "bienvenida_prueba" })).toEqual(["templateName"]);
  });

  it("rechaza status y statusAt en mensajes in", () => {
    expect(paths({ ...inText, status: "read", statusAt: at })).toEqual(["status", "statusAt"]);
  });

  it("rechaza campos desconocidos, tipos fuera de la lista y at que no es Date", () => {
    expect(paths({ ...inText, phone: "x" })).toEqual([""]);
    expect(paths({ ...inText, type: "sticker" })).toEqual(["type"]);
    expect(paths({ ...inText, at: "2026-11-20" })).toEqual(["at"]);
  });
});

describe("WhatsappOutboundIndex", () => {
  const sentAt = new Date("2026-11-01T10:00:00Z");
  const valid = {
    leadId: "01JD0000000000000000000000",
    sentAt,
    expiresAt: new Date(sentAt.getTime() + WHATSAPP_OUTBOUND_TTL_MS),
  };

  it("expone la colección waOutbound y un TTL de 30 días", () => {
    expect(WHATSAPP_OUTBOUND_COLLECTION).toBe("waOutbound");
    expect(WHATSAPP_OUTBOUND_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(valid.expiresAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("acepta leadId, sentAt y expiresAt", () => {
    expect(WhatsappOutboundIndex.parse(valid)).toEqual(valid);
  });

  it("rechaza campos extra (sin teléfono ni texto)", () => {
    expect(WhatsappOutboundIndex.safeParse({ ...valid, to: "12025550123" }).success).toBe(false);
    expect(WhatsappOutboundIndex.safeParse({ ...valid, text: "hola" }).success).toBe(false);
  });

  it("exige un leadId ULID y fechas", () => {
    expect(WhatsappOutboundIndex.safeParse({ ...valid, leadId: "L1" }).success).toBe(false);
    expect(WhatsappOutboundIndex.safeParse({ ...valid, sentAt: "2026-11-01" }).success).toBe(false);
    const { expiresAt: _omit, ...withoutExpiry } = valid;
    expect(WhatsappOutboundIndex.safeParse(withoutExpiry).success).toBe(false);
  });
});

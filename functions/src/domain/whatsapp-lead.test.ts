import { Consent, Lead, LeadMessage, type WhatsappInboundEvent } from "@tla/shared";
import { describe, expect, it } from "vitest";
import { dedupeKey } from "./dedupe-key.js";
import { phoneCountry } from "./landing-lead.js";
import {
  buildInboundLeadMessage,
  buildWhatsappLeadIngest,
  decideWhatsappEpisode,
  extractCampaignCode,
  missingAttribution,
  nextLastInboundAt,
  whatsappAttribution,
  type WhatsappLeadContext,
} from "./whatsapp-lead.js";

// Datos ficticios evidentes: nunca datos reales de leads (AGENTS.md).
// wa_id válido para libphonenumber en el rango reservado a ficción (555-01XX).
const WA_ID = "12025550123"; // hardcoding-ok: número ficticio de pruebas
const PHONE_E164 = `+${WA_ID}`;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-11-20T12:00:00Z");

const ctx: WhatsappLeadContext = {
  ids: {
    leadId: "01J0000000000000000000000A",
    consentId: "01J0000000000000000000000B",
    eventId: "01J0000000000000000000000C",
    reengagedEventId: "01J0000000000000000000000D",
  },
  now: NOW,
  settings: {
    phoneDefaultRegion: "YY",
    marketCountry: "YY",
    locale: "xx-YY",
    dataRetentionMonths: 24,
    consentTextVersion: "2026-01",
  },
};

// Los dos mensajes de functions/test/fixtures/whatsapp-cloud-delivery-inbound.json.
const fixtureText: WhatsappInboundEvent = {
  kind: "inbound",
  messageId: "wamid.TEST0001",
  from: WA_ID,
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
};
const fixtureImage: WhatsappInboundEvent = {
  kind: "inbound",
  messageId: "wamid.TEST0002",
  from: WA_ID,
  timestamp: new Date(1795000060 * 1000),
  type: "image",
  profileName: "Viajera Prueba",
};

function build(event: WhatsappInboundEvent) {
  const result = buildWhatsappLeadIngest(event, ctx);
  if (!result.ok) throw new Error(`se esperaba ok, llegó ${result.error}`);
  return result.ingest;
}

describe("extractCampaignCode", () => {
  it("extrae el código entre corchetes", () => {
    expect(extractCampaignCode("Hola, me interesa el viaje [GAL-01]")).toBe("GAL-01");
  });

  it("ignora minúsculas, códigos sin corchetes y de más de 20 caracteres", () => {
    expect(extractCampaignCode("Hola [gal-01]")).toBeUndefined();
    expect(extractCampaignCode("Hola GAL-01")).toBeUndefined();
    expect(extractCampaignCode(`Hola [${"A".repeat(21)}]`)).toBeUndefined();
    expect(extractCampaignCode(`Hola [${"A".repeat(20)}]`)).toBe("A".repeat(20));
    expect(extractCampaignCode("Hola [-GAL]")).toBeUndefined();
    expect(extractCampaignCode(undefined)).toBeUndefined();
  });

  it("con dos códigos devuelve el primero", () => {
    expect(extractCampaignCode("[GAL-01] y luego [AMZ-02]")).toBe("GAL-01");
    expect(extractCampaignCode("[gal] y luego [AMZ-02]")).toBe("AMZ-02");
  });
});

describe("whatsappAttribution", () => {
  it("con referral de anuncio guarda ctwaClid, metaAdId y campaignCode", () => {
    expect(whatsappAttribution(fixtureText)).toEqual({
      ctwaClid: "ctwa-test-0001",
      metaAdId: "120000000000001",
      campaignCode: "GAL-01",
    });
  });

  it("con referral que no es de anuncio solo guarda campaignCode", () => {
    const post = {
      ...fixtureText,
      referral: { ...fixtureText.referral!, sourceType: "post" as const },
    };
    expect(whatsappAttribution(post)).toEqual({ campaignCode: "GAL-01" });
  });

  it("sin referral ni código queda vacía", () => {
    expect(whatsappAttribution(fixtureImage)).toEqual({});
  });
});

describe("buildWhatsappLeadIngest", () => {
  it("primer mensaje del fixture: lead whatsapp con atribución CTWA y campaignCode", () => {
    const ingest = build(fixtureText);
    const { lead, consent, event, dedupe } = ingest.newLead;
    expect(Lead.safeParse(lead).success).toBe(true);
    expect(Consent.safeParse(consent).success).toBe(true);
    expect(lead.source).toBe("whatsapp");
    expect(lead.status).toBe("new");
    expect(lead.contact).toEqual({
      name: "Viajera Prueba",
      phoneE164: PHONE_E164,
      country: phoneCountry(PHONE_E164, "YY"),
      language: "xx-YY",
    });
    expect(lead.attribution).toEqual({
      ctwaClid: "ctwa-test-0001",
      metaAdId: "120000000000001",
      campaignCode: "GAL-01",
      firstTouchAt: fixtureText.timestamp,
    });
    expect(lead.whatsapp).toEqual({ lastInboundAt: fixtureText.timestamp });
    expect(lead.interest).toEqual({ tourIds: [] });
    expect(lead.createdAt).toEqual(NOW);
    expect(lead.retentionUntil).toEqual(new Date("2028-11-20T12:00:00Z"));
    expect(ingest.dedupeKey).toBe(dedupeKey({ phoneE164: PHONE_E164 }));
    expect(lead.dedupeKey).toBe(ingest.dedupeKey);
    expect(dedupe).toEqual({ leadId: ctx.ids.leadId, createdAt: NOW });
    expect(event).toEqual({ type: "created", actor: "system", at: NOW });
    expect(ingest.reengaged).toEqual({
      eventId: ctx.ids.reengagedEventId,
      event: {
        type: "reengaged",
        actor: "system",
        at: NOW,
        attribution: {
          ctwaClid: "ctwa-test-0001",
          metaAdId: "120000000000001",
          campaignCode: "GAL-01",
        },
      },
    });
    expect(ingest.messageAt).toEqual(fixtureText.timestamp);
    expect(ingest.message).toEqual({
      messageId: "wamid.TEST0001",
      direction: "in",
      author: "traveler",
      type: "text",
      text: "Hola, me interesa el viaje [GAL-01]",
      at: fixtureText.timestamp,
    });
  });

  it("consentimiento contact por whatsapp con la versión de los textos legales, nunca marketing", () => {
    const { consent } = build(fixtureText).newLead;
    expect(consent).toEqual({
      leadId: ctx.ids.leadId,
      purposes: ["contact"],
      textVersion: "2026-01",
      channel: "whatsapp",
      grantedAt: fixtureText.timestamp,
    });
  });

  it("sin referral de anuncio no hay ctwaClid, metaAdId ni firstTouchAt", () => {
    const { lead } = build(fixtureImage).newLead;
    expect(lead.attribution).toEqual({});
    const post = { ...fixtureText, referral: { sourceType: "post" as const, sourceId: "p-1" } };
    expect(build(post).newLead.lead.attribution).toEqual({ campaignCode: "GAL-01" });
  });

  it("recorta el nombre del perfil y, sin nombre, usa el teléfono", () => {
    const spaced = { ...fixtureImage, profileName: "  Viajera   Prueba  " };
    expect(build(spaced).newLead.lead.contact.name).toBe("Viajera Prueba");
    const { profileName: _name, ...anonymous } = fixtureImage;
    expect(build(anonymous).newLead.lead.contact.name).toBe(PHONE_E164);
    expect(build({ ...fixtureImage, profileName: "   " }).newLead.lead.contact.name).toBe(
      PHONE_E164,
    );
  });

  it("un remitente que no es un teléfono válido devuelve invalid_phone", () => {
    for (const from of ["0", "123", "99999999999999999"]) {
      expect(buildWhatsappLeadIngest({ ...fixtureText, from }, ctx)).toEqual({
        ok: false,
        error: "invalid_phone",
      });
    }
  });

  it.each(["", "v 1"])("la versión de consentimiento %j devuelve invalid_text_version", (v) => {
    const bad = { ...ctx, settings: { ...ctx.settings, consentTextVersion: v } };
    expect(buildWhatsappLeadIngest(fixtureText, bad)).toEqual({
      ok: false,
      error: "invalid_text_version",
    });
  });

  it("acepta la versión draft de un pack en borrador", () => {
    const draft = { ...ctx, settings: { ...ctx.settings, consentTextVersion: "draft" } };
    const result = buildWhatsappLeadIngest(fixtureText, draft);
    expect(result.ok && result.ingest.newLead.consent.textVersion).toBe("draft");
  });

  it("no deja campos undefined", () => {
    const { lead, consent } = build(fixtureImage).newLead;
    const hasUndefined = (value: object) => Object.values(value).some((v) => v === undefined);
    expect(hasUndefined(lead) || hasUndefined(lead.contact) || hasUndefined(consent)).toBe(false);
  });
});

describe("decideWhatsappEpisode", () => {
  const messageAt = NOW;
  const open = (lastInboundAt?: Date) => ({
    status: "contacted" as const,
    createdAt: new Date(NOW.getTime() - 10 * DAY),
    ...(lastInboundAt !== undefined && { lastInboundAt }),
  });
  const ago = (ms: number) => new Date(messageAt.getTime() - ms);

  it("sin lead: new_lead", () => {
    expect(decideWhatsappEpisode({ messageAt, now: NOW })).toBe("new_lead");
  });

  it("lead abierto con entrante de hace 2 h: append", () => {
    expect(decideWhatsappEpisode({ existing: open(ago(2 * HOUR)), messageAt, now: NOW })).toBe(
      "append",
    );
  });

  it("lead abierto con entrante de hace 30 h, exactamente 24 h o sin entrantes: reengaged", () => {
    expect(decideWhatsappEpisode({ existing: open(ago(30 * HOUR)), messageAt, now: NOW })).toBe(
      "reengaged",
    );
    expect(decideWhatsappEpisode({ existing: open(ago(24 * HOUR)), messageAt, now: NOW })).toBe(
      "reengaged",
    );
    expect(decideWhatsappEpisode({ existing: open(ago(24 * HOUR - 1)), messageAt, now: NOW })).toBe(
      "append",
    );
    expect(decideWhatsappEpisode({ existing: open(), messageAt, now: NOW })).toBe("reengaged");
  });

  it("mensaje fuera de orden (anterior a lastInboundAt): append", () => {
    expect(decideWhatsappEpisode({ existing: open(ago(-HOUR)), messageAt, now: NOW })).toBe(
      "append",
    );
  });

  it("lead cerrado (won, lost, invalid): new_lead", () => {
    for (const status of ["won", "lost", "invalid"] as const) {
      const existing = { ...open(ago(HOUR)), status };
      expect(decideWhatsappEpisode({ existing, messageAt, now: NOW })).toBe("new_lead");
    }
  });

  it("lead abierto creado hace 91 días: new_lead", () => {
    const existing = { ...open(ago(HOUR)), createdAt: new Date(NOW.getTime() - 91 * DAY) };
    expect(decideWhatsappEpisode({ existing, messageAt, now: NOW })).toBe("new_lead");
  });
});

describe("nextLastInboundAt", () => {
  it("sin valor previo toma la hora del mensaje", () => {
    expect(nextLastInboundAt(undefined, NOW)).toEqual(NOW);
  });

  it("avanza con un mensaje posterior y no retrocede con uno fuera de orden", () => {
    const later = new Date(NOW.getTime() + HOUR);
    const earlier = new Date(NOW.getTime() - HOUR);
    expect(nextLastInboundAt(NOW, later)).toEqual(later);
    expect(nextLastInboundAt(NOW, earlier)).toEqual(NOW);
  });
});

describe("buildInboundLeadMessage", () => {
  it("recorta el texto largo a 1 000 caracteres", () => {
    const message = buildInboundLeadMessage({ ...fixtureText, text: "a".repeat(1500) });
    expect(message.text).toHaveLength(1000);
    expect(LeadMessage.safeParse(message).success).toBe(true);
  });

  it("guarda el texto de button e interactive", () => {
    for (const type of ["button", "interactive"] as const) {
      expect(buildInboundLeadMessage({ ...fixtureImage, type, text: "Sí" }).text).toBe("Sí");
    }
  });

  it("imagen del fixture: solo el type, sin contenido", () => {
    const message = buildInboundLeadMessage(fixtureImage);
    expect(message).toEqual({
      messageId: "wamid.TEST0002",
      direction: "in",
      author: "traveler",
      type: "image",
      at: fixtureImage.timestamp,
    });
    expect(LeadMessage.safeParse(message).success).toBe(true);
  });

  it("no guarda texto en tipos sin contenido aunque el evento lo traiga", () => {
    expect(buildInboundLeadMessage({ ...fixtureImage, text: "x" }).text).toBeUndefined();
  });
});

describe("missingAttribution", () => {
  const ad = {
    ctwaClid: "ctwa-test-0001",
    metaAdId: "120000000000001",
    firstTouchAt: NOW,
    campaignCode: "GAL-01",
  };

  it("completa todo en un lead sin atribución (lo creó un mensaje sin referral)", () => {
    expect(missingAttribution({}, ad)).toEqual(ad);
    expect(missingAttribution(undefined, ad)).toEqual(ad);
  });

  it("no pisa nada ni mezcla anuncios", () => {
    expect(missingAttribution(ad, { ...ad, ctwaClid: "otro", campaignCode: "OTRO" })).toEqual({});
    expect(missingAttribution({ metaAdId: "000000000000200" }, ad)).toEqual({
      campaignCode: "GAL-01",
    });
    expect(missingAttribution({ campaignCode: "GAL-02" }, ad)).toEqual({
      ctwaClid: "ctwa-test-0001",
      metaAdId: "120000000000001",
      firstTouchAt: NOW,
    });
  });

  it("sin referral no añade firstTouchAt", () => {
    expect(missingAttribution({}, { firstTouchAt: NOW })).toEqual({});
    expect(missingAttribution({}, {})).toEqual({});
  });
});

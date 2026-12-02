import {
  CAMPAIGN_CODE_BODY,
  Consent,
  Lead,
  LEAD_MESSAGE_TEXT_TYPES,
  TextVersion,
  type Attribution,
  type LeadEvent,
  type LeadMessage,
  type WhatsappInboundEvent,
} from "@tla/shared";
import { normalizeFreeText, normalizeName, normalizePhone } from "./contact.js";
import { dedupeKey } from "./dedupe-key.js";
import {
  addMonthsUtc,
  INGEST_ACTOR,
  isReengageable,
  phoneCountry,
  type ExistingLeadSnapshot,
  type NewLeadDocs,
} from "./landing-lead.js";

/**
 * Mapeo de un mensaje entrante de WhatsApp a los documentos de la ingesta
 * (docs/specs/006-whatsapp-ingesta.md, sección 2).
 *
 * Lógica pura: sin Firebase ni SDKs. Los valores por mercado (región telefónica, país,
 * idioma, retención y versión de los textos legales) llegan como parámetros desde la
 * configuración resuelta de la instancia.
 */

/** Un mensaje abre episodio nuevo (`reengaged`) si el anterior entrante es de hace 24 h o más. */
export const WHATSAPP_EPISODE_WINDOW_MS = 24 * 60 * 60 * 1000;

const CAMPAIGN_CODE_IN_TEXT = new RegExp(`\\[(${CAMPAIGN_CODE_BODY})\\]`);

/**
 * Código de campaña del texto: primera coincidencia de `\[([A-Z0-9][A-Z0-9-]{0,19})\]`
 * (formato del `prefill` de las landings). Sin coincidencia, `undefined`.
 */
export function extractCampaignCode(text?: string): string | undefined {
  if (text === undefined) return undefined;
  return CAMPAIGN_CODE_IN_TEXT.exec(text)?.[1];
}

/**
 * Atribución de un mensaje: `ctwaClid` y `metaAdId` solo con `referral` de anuncio
 * (`sourceType: "ad"`); `campaignCode` del texto, con o sin `referral`. Sin `firstTouchAt`:
 * eso solo va en el lead (ver `buildWhatsappLeadIngest`).
 */
export function whatsappAttribution(event: WhatsappInboundEvent): Attribution {
  const referral = event.referral?.sourceType === "ad" ? event.referral : undefined;
  const campaignCode = extractCampaignCode(event.text);
  return {
    ...(referral?.ctwaClid !== undefined && { ctwaClid: referral.ctwaClid }),
    ...(referral?.sourceId !== undefined && { metaAdId: referral.sourceId }),
    ...(campaignCode !== undefined && { campaignCode }),
  };
}

/**
 * Resumen del mensaje para `leads/{leadId}/messages/{messageId}`: `in`, `traveler`, `at` =
 * hora del BSP y `text` (recortado a 1 000 caracteres) solo en `text`, `button` o
 * `interactive`. Del resto solo se guarda el `type`.
 */
export function buildInboundLeadMessage(event: WhatsappInboundEvent): LeadMessage {
  const text =
    event.text !== undefined && LEAD_MESSAGE_TEXT_TYPES.includes(event.type)
      ? normalizeFreeText(event.text)
      : undefined;
  return {
    messageId: event.messageId,
    direction: "in",
    author: "traveler",
    type: event.type,
    ...(text !== undefined && text !== "" && { text }),
    at: event.timestamp,
  };
}

/** `lastInboundAt` tras un mensaje: el máximo, nunca retrocede con mensajes fuera de orden. */
export function nextLastInboundAt(current: Date | undefined, messageAt: Date): Date {
  return current !== undefined && current.getTime() >= messageAt.getTime() ? current : messageAt;
}

/**
 * Atribución que un mensaje del mismo episodio (`append`) completa en el lead, sin pisar
 * nada: `incoming` es la que tendría el lead si lo hubiera creado este mensaje.
 *
 * Varios mensajes de un remitente nuevo se procesan en paralelo y cualquiera puede crear el
 * lead; si gana uno sin `referral` ni código (p. ej. una imagen), el mensaje del anuncio entra
 * como `append` y su atribución se perdería. Por eso:
 * - `ctwaClid`, `metaAdId` y `firstTouchAt` van juntos y solo si el lead no tiene ni
 *   `ctwaClid` ni `metaAdId` (no se mezclan anuncios);
 * - `campaignCode`, solo si el lead no tiene ninguno.
 */
export function missingAttribution(
  current: Readonly<Record<string, unknown>> | undefined,
  incoming: Attribution,
): Partial<Attribution> {
  const has = (key: keyof Attribution) => current?.[key] !== undefined && current[key] !== null;
  const patch: Partial<Attribution> = {};
  if (!has("ctwaClid") && !has("metaAdId")) {
    if (incoming.ctwaClid !== undefined) patch.ctwaClid = incoming.ctwaClid;
    if (incoming.metaAdId !== undefined) patch.metaAdId = incoming.metaAdId;
    if (incoming.firstTouchAt !== undefined && (patch.ctwaClid ?? patch.metaAdId) !== undefined) {
      patch.firstTouchAt = incoming.firstTouchAt;
    }
  }
  if (!has("campaignCode") && incoming.campaignCode !== undefined) {
    patch.campaignCode = incoming.campaignCode;
  }
  return patch;
}

/** Lo que la regla de episodio necesita saber del lead existente. */
export interface ExistingWhatsappLead extends ExistingLeadSnapshot {
  lastInboundAt?: Date;
}

/**
 * - `new_lead`: no hay lead, o está cerrado (`won`, `lost`, `invalid`) o se creó hace 90 días
 *   o más (`isReengageable`, spec 001).
 * - `reengaged`: lead abierto y `lastInboundAt` ausente o de hace 24 h o más respecto al mensaje.
 * - `append`: lead abierto con un entrante de hace menos de 24 h; solo se registra el mensaje.
 */
export type WhatsappEpisode = "new_lead" | "reengaged" | "append";

export function decideWhatsappEpisode(input: {
  existing?: ExistingWhatsappLead;
  messageAt: Date;
  now: Date;
}): WhatsappEpisode {
  const { existing, messageAt, now } = input;
  if (existing === undefined || !isReengageable(existing, now)) return "new_lead";
  if (existing.lastInboundAt === undefined) return "reengaged";
  const gap = messageAt.getTime() - existing.lastInboundAt.getTime();
  return gap >= WHATSAPP_EPISODE_WINDOW_MS ? "reengaged" : "append";
}

/** Valores de la instancia que usa el mapeo (salen de la configuración resuelta). */
export interface WhatsappLeadSettings {
  /** `market.phoneDefaultRegion`: solo por contrato de `normalizePhone` (el `wa_id` es internacional). */
  phoneDefaultRegion: string;
  /** `market.country`: país del contacto si el teléfono no lo deja deducir. */
  marketCountry: string;
  /** `market.locale`. */
  locale: string;
  /** `compliance.dataRetentionMonths`. */
  dataRetentionMonths: number;
  /**
   * Versión del consentimiento `contact`: `legalTexts.version` del pack de
   * mercado resuelto, la misma que fija el formulario de las landings.
   */
  consentTextVersion: string;
}

export interface WhatsappLeadContext {
  ids: { leadId: string; consentId: string; eventId: string; reengagedEventId: string };
  /** Hora de proceso: `createdAt`, `updatedAt` y `at` de los eventos. */
  now: Date;
  settings: WhatsappLeadSettings;
}

/** Lo que necesita la transacción de ingesta (`runIngestTransaction`). */
export interface WhatsappLeadIngest {
  dedupeKey: string;
  /** Lead nuevo, con `whatsapp.lastInboundAt` = hora del mensaje. */
  newLead: NewLeadDocs;
  /** Evento `reengaged` con la atribución del mensaje (solo si la regla de episodio lo pide). */
  reengaged: { eventId: string; event: LeadEvent };
  /** Documento de `messages/`; su ID es `whatsappDocId(message.messageId)`. */
  message: LeadMessage;
  /** Hora del BSP del mensaje (para la regla de episodio y `nextLastInboundAt`). */
  messageAt: Date;
}

export type WhatsappLeadError = "invalid_phone" | "invalid_text_version" | "invalid_lead_data";

export type BuildWhatsappLeadResult =
  { ok: true; ingest: WhatsappLeadIngest } | { ok: false; error: WhatsappLeadError };

/**
 * Construye lead (`source: "whatsapp"`), consentimiento (`contact`, canal `whatsapp`, nunca
 * `marketing`), entrada de `dedupe`, eventos `created` y `reengaged` y el resumen del mensaje.
 * El remitente (`wa_id`, dígitos sin `+`) se normaliza a E.164; si no es válido devuelve
 * `invalid_phone` y no se crea nada. El nombre es `profileName` recortado; sin él, el teléfono
 * E.164 (el esquema exige un nombre y no se inventa ninguno). No deja campos `undefined`.
 */
export function buildWhatsappLeadIngest(
  event: WhatsappInboundEvent,
  ctx: WhatsappLeadContext,
): BuildWhatsappLeadResult {
  const { settings, now } = ctx;
  if (!TextVersion.safeParse(settings.consentTextVersion).success) {
    return { ok: false, error: "invalid_text_version" };
  }
  const phone = normalizePhone(`+${event.from}`, settings.phoneDefaultRegion);
  if (!phone.ok) return { ok: false, error: "invalid_phone" };
  const phoneE164 = phone.value;

  const { leadId, consentId, eventId, reengagedEventId } = ctx.ids;
  const messageAt = event.timestamp;
  const key = dedupeKey({ phoneE164 });
  const attribution = whatsappAttribution(event);
  const isAd = event.referral?.sourceType === "ad";
  const profileName = normalizeName(event.profileName ?? "");

  const lead: Lead = {
    leadId,
    dedupeKey: key,
    source: "whatsapp",
    status: "new",
    contact: {
      name: profileName !== "" ? profileName : phoneE164,
      phoneE164,
      country: phoneCountry(phoneE164, settings.marketCountry),
      language: settings.locale,
    },
    interest: { tourIds: [] },
    attribution: { ...attribution, ...(isAd && { firstTouchAt: messageAt }) },
    consentId,
    whatsapp: { lastInboundAt: messageAt },
    createdAt: now,
    updatedAt: now,
    retentionUntil: addMonthsUtc(now, settings.dataRetentionMonths),
  };
  const consent: Consent = {
    leadId,
    purposes: ["contact"],
    textVersion: settings.consentTextVersion,
    channel: "whatsapp",
    grantedAt: messageAt,
  };
  // Defensa final: lo que se escribe cumple los esquemas del modelo de datos.
  if (!Lead.safeParse(lead).success || !Consent.safeParse(consent).success) {
    return { ok: false, error: "invalid_lead_data" };
  }

  return {
    ok: true,
    ingest: {
      dedupeKey: key,
      newLead: {
        leadId,
        lead,
        consentId,
        consent,
        dedupe: { leadId, createdAt: now },
        eventId,
        event: { type: "created", actor: INGEST_ACTOR, at: now },
      },
      reengaged: {
        eventId: reengagedEventId,
        event: { type: "reengaged", actor: INGEST_ACTOR, at: now, attribution },
      },
      message: buildInboundLeadMessage(event),
      messageAt,
    },
  };
}

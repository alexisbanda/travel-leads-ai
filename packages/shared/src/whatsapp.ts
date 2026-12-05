import { z } from "zod";
import { Ulid } from "./lead.js";

/**
 * Esquemas de la ingesta de WhatsApp (spec 006, ADR 0007).
 *
 * Como en `lead.ts`, las marcas de tiempo son `Date`: la conversión desde y hacia
 * los `Timestamp` de Firestore se hace en `functions/`, no aquí.
 */

/** Tipo de un mensaje entrante. Lo que el motor no distingue queda como `other`. */
export const WhatsappMessageType = z.enum([
  "text",
  "image",
  "audio",
  "video",
  "document",
  "location",
  "button",
  "interactive",
  "other",
]);
export type WhatsappMessageType = z.infer<typeof WhatsappMessageType>;

/** Estado de un mensaje saliente que notifica el BSP. */
export const WhatsappDeliveryStatus = z.enum(["sent", "delivered", "read", "failed"]);
export type WhatsappDeliveryStatus = z.infer<typeof WhatsappDeliveryStatus>;

/**
 * Subcolección `leads/{leadId}/messages/{messageId}` (`LeadMessage`): resumen de la
 * conversación. El ID del documento es `whatsappDocId(messageId)`.
 */
export const LEAD_MESSAGES_SUBCOLLECTION = "messages";
/** Máximo de caracteres de `LeadMessage.text`. */
export const LEAD_MESSAGE_TEXT_MAX = 1000;

/** Sentido de un mensaje: `in` lo escribe el viajero, `out` lo envía el motor o la agencia. */
export const LeadMessageDirection = z.enum(["in", "out"]);
export type LeadMessageDirection = z.infer<typeof LeadMessageDirection>;

/** Autor de un mensaje. `traveler` solo en `in`. */
export const LeadMessageAuthor = z.enum([
  "traveler",
  "automation",
  "agent_draft",
  "agent_approved",
  "human",
  /** Asistente de la landing (spec 008): solo en `channel: web`. No cuenta para `sla.firstResponseAt`. */
  "agent_web",
]);
export type LeadMessageAuthor = z.infer<typeof LeadMessageAuthor>;

/** Canal del mensaje. Sin valor equivale a `whatsapp` (documentos anteriores a la spec 008). */
export const LeadMessageChannel = z.enum(["whatsapp", "web"]);
export type LeadMessageChannel = z.infer<typeof LeadMessageChannel>;

/** `messageId` de un mensaje del chat de la landing: `web_<sessionId>_<n>`. */
export function webChatMessageId(sessionId: string, index: number): string {
  return `web_${sessionId}_${index}`;
}

/** Tipo de un mensaje: los de `WhatsappMessageType` más `template` (plantilla saliente). */
export const LeadMessageType = z.enum([...WhatsappMessageType.options, "template"] as const);
export type LeadMessageType = z.infer<typeof LeadMessageType>;

/** Tipos cuyo `text` se guarda; del resto (medios, ubicaciones, contactos) solo el `type`. */
export const LEAD_MESSAGE_TEXT_TYPES: readonly LeadMessageType[] = [
  "text",
  "button",
  "interactive",
];

/**
 * Documento `leads/{leadId}/messages/{messageId}` (spec 006, «Contratos»). No guarda
 * medios, ubicaciones ni contactos compartidos: solo el `type`. Las plantillas guardan
 * su nombre (`templateName`), no el texto.
 */
export const LeadMessage = z
  .object({
    /** `wamid` original (el ID del documento pasa por `whatsappDocId`), o `web_<sessionId>_<n>` en web. */
    messageId: z.string().min(1),
    /** Sin valor: `whatsapp`. */
    channel: LeadMessageChannel.optional(),
    direction: LeadMessageDirection,
    author: LeadMessageAuthor,
    type: LeadMessageType,
    /** Solo en `text`, `button` o `interactive`; recortado a `LEAD_MESSAGE_TEXT_MAX`. */
    text: z.string().max(LEAD_MESSAGE_TEXT_MAX).optional(),
    /** Solo (y siempre) en `template`. */
    templateName: z.string().min(1).optional(),
    /** Hora del BSP, no la de proceso. */
    at: z.date(),
    /** Solo en `out`. */
    status: WhatsappDeliveryStatus.optional(),
    /** Solo en `out`. */
    statusAt: z.date().optional(),
  })
  .strict()
  .superRefine((message, ctx) => {
    if (message.author === "traveler" && message.direction !== "in") {
      ctx.addIssue({ code: "custom", path: ["author"], message: "traveler solo en mensajes in" });
    }
    if (message.text !== undefined && !LEAD_MESSAGE_TEXT_TYPES.includes(message.type)) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "text solo en text, button o interactive",
      });
    }
    if (message.channel === "web") {
      if (message.type !== "text") {
        ctx.addIssue({ code: "custom", path: ["type"], message: "en web solo hay mensajes text" });
      }
      if (message.author !== "traveler" && message.author !== "agent_web") {
        ctx.addIssue({
          code: "custom",
          path: ["author"],
          message: "en web el autor es traveler o agent_web",
        });
      }
      if (!message.messageId.startsWith("web_")) {
        ctx.addIssue({
          code: "custom",
          path: ["messageId"],
          message: "en web el messageId empieza por web_",
        });
      }
      for (const key of ["status", "statusAt"] as const) {
        if (message[key] !== undefined) {
          ctx.addIssue({ code: "custom", path: [key], message: `${key} no aplica en web` });
        }
      }
    } else if (message.author === "agent_web") {
      ctx.addIssue({ code: "custom", path: ["author"], message: "agent_web solo en channel web" });
    }
    if (message.author === "agent_web" && message.direction !== "out") {
      ctx.addIssue({
        code: "custom",
        path: ["direction"],
        message: "agent_web solo en mensajes out",
      });
    }
    if ((message.type === "template") !== (message.templateName !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["templateName"],
        message: "templateName solo y siempre en template",
      });
    }
    if (message.direction !== "out") {
      for (const key of ["status", "statusAt"] as const) {
        if (message[key] !== undefined) {
          ctx.addIssue({ code: "custom", path: [key], message: `${key} solo en mensajes out` });
        }
      }
    }
  });
export type LeadMessage = z.infer<typeof LeadMessage>;

/** Origen del mensaje cuando el viajero llega desde un anuncio o publicación (click-to-WhatsApp). */
export const WhatsappReferral = z
  .object({
    sourceType: z.enum(["ad", "post", "other"]),
    sourceId: z.string().min(1).optional(),
    ctwaClid: z.string().min(1).optional(),
    headline: z.string().optional(),
  })
  .strict();
export type WhatsappReferral = z.infer<typeof WhatsappReferral>;

/** ID de mensaje del BSP (`wamid` en la Cloud API). */
const WhatsappMessageId = z.string().min(1);

/** Mensaje entrante del viajero, normalizado por el adaptador del BSP. */
export const WhatsappInboundEvent = z
  .object({
    kind: z.literal("inbound"),
    messageId: WhatsappMessageId,
    /** `wa_id` del remitente: solo dígitos, sin `+`. */
    from: z.string().regex(/^[0-9]+$/, { message: "remitente inválido: solo dígitos, sin +" }),
    /** Hora del BSP, no la de proceso. */
    timestamp: z.date(),
    type: WhatsappMessageType,
    /** Solo en `text`, `button` o `interactive`. */
    text: z.string().optional(),
    profileName: z.string().optional(),
    referral: WhatsappReferral.optional(),
  })
  .strict();
export type WhatsappInboundEvent = z.infer<typeof WhatsappInboundEvent>;

/** Cambio de estado de un mensaje saliente, normalizado por el adaptador del BSP. */
export const WhatsappStatusEvent = z
  .object({
    kind: z.literal("status"),
    messageId: WhatsappMessageId,
    status: WhatsappDeliveryStatus,
    /** Hora del BSP, no la de proceso. */
    timestamp: z.date(),
    /** Código de error del BSP (solo en `failed`). */
    errorCode: z.number().int().optional(),
  })
  .strict();
export type WhatsappStatusEvent = z.infer<typeof WhatsappStatusEvent>;

/** Evento normalizado del adaptador de BSP (spec 006, «Contratos»). */
export const WhatsappEvent = z.discriminatedUnion("kind", [
  WhatsappInboundEvent,
  WhatsappStatusEvent,
]);
export type WhatsappEvent = z.infer<typeof WhatsappEvent>;

/** Estado de proceso de un documento de `inbox` (spec 004). Ausente = pendiente. */
export const InboxProcessStatus = z.enum(["pending", "processed", "error"]);
export type InboxProcessStatus = z.infer<typeof InboxProcessStatus>;

/**
 * Documento `inbox/{inboxId}` de WhatsApp: el evento lo escribe `whatsappWebhook` y
 * los campos de proceso (spec 004) los añade `processWhatsappInbox`.
 */
export const WhatsappInboxDoc = z
  .object({
    source: z.literal("whatsapp"),
    event: WhatsappEvent,
    receivedAt: z.date(),
    /** `receivedAt` + 7 días (TTL de `inbox`). */
    expiresAt: z.date(),
    status: InboxProcessStatus.optional(),
    leadId: Ulid.optional(),
    deduplicated: z.boolean().optional(),
    processedAt: z.date().optional(),
    attempts: z.number().int().min(0).optional(),
    /** Código del último error, sin datos personales. */
    error: z.string().optional(),
    lastAttemptAt: z.date().optional(),
    /** Detalle del resultado, p. ej. `unknown_message`. */
    detail: z.string().optional(),
  })
  .strict();
export type WhatsappInboxDoc = z.infer<typeof WhatsappInboxDoc>;

/** Prefijo común de los documentos de `inbox` de WhatsApp. */
export const WHATSAPP_INBOX_PREFIX = "wa_";
/** Prefijo de `inbox` para mensajes entrantes: `wa_in_{messageId}`. */
export const WHATSAPP_INBOUND_INBOX_PREFIX = "wa_in_";
/** Prefijo de `inbox` para estados de salientes: `wa_st_{messageId}_{status}`. */
export const WHATSAPP_STATUS_INBOX_PREFIX = "wa_st_";

/**
 * Parte de un ID de documento de Firestore derivada de un `wamid`. Los `wamid` reales van
 * en base64 y pueden contener `/`, que Firestore no admite en IDs: se sustituye cada `/`
 * por `_`. Es inyectiva porque el base64 estándar no usa `_`. El `messageId` original se
 * guarda tal cual dentro de los documentos; esto solo afecta al ID (`inbox/`, `messages/`,
 * `waOutbound/`).
 */
export function whatsappDocId(messageId: string): string {
  return messageId.replaceAll("/", "_");
}

/**
 * ID determinista del documento de `inbox` de un evento (sin la colección):
 * `wa_in_{messageId}` o `wa_st_{messageId}_{status}`, con el `messageId` pasado por
 * `whatsappDocId`. Una entrega repetida da el mismo ID.
 */
export function whatsappInboxId(event: WhatsappEvent): string {
  const id = whatsappDocId(event.messageId);
  return event.kind === "inbound"
    ? `${WHATSAPP_INBOUND_INBOX_PREFIX}${id}`
    : `${WHATSAPP_STATUS_INBOX_PREFIX}${id}_${event.status}`;
}

/** Colección del índice de salientes de WhatsApp (spec 006, «Contratos»). */
export const WHATSAPP_OUTBOUND_COLLECTION = "waOutbound";
/** Vida del índice de salientes: `expiresAt` = `sentAt` + 30 días (TTL). */
export const WHATSAPP_OUTBOUND_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Documento `waOutbound/{whatsappDocId(messageId)}`: lead de un saliente que envió el
 * motor, para resolver los eventos de estado (que solo traen el `wamid`). Se escribe en
 * el mismo lote que el saliente en `messages/`. No guarda teléfonos ni texto.
 */
export const WhatsappOutboundIndex = z
  .object({
    leadId: Ulid,
    sentAt: z.date(),
    /** `sentAt` + `WHATSAPP_OUTBOUND_TTL_MS` (política TTL). */
    expiresAt: z.date(),
  })
  .strict();
export type WhatsappOutboundIndex = z.infer<typeof WhatsappOutboundIndex>;

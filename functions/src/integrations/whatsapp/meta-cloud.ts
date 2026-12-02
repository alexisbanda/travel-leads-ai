// Adaptador `meta_cloud`: Cloud API de WhatsApp de Meta (ADR 0007, spec 006).
// Firma `X-Hub-Signature-256` con el secreto de la app y normalización de
// `entry[].changes[]` con `field: "messages"` a `WhatsappEvent`.
import { WhatsappEvent, WhatsappMessageType, type WhatsappReferral } from "@tla/shared";
import { isValidMetaSignature } from "../../domain/meta-signature.js";
import {
  META_GRAPH_API_TIMEOUT_MS,
  META_GRAPH_API_VERSION,
  metaGraphApiBaseUrl,
} from "../meta-graph-api.js";
import {
  WhatsappDeliveryShapeError,
  WhatsappSendError,
  type WhatsappBspAdapter,
  type WhatsappSendErrorInfo,
  type WhatsappTemplateMessage,
  type WhatsappTextMessage,
  type WhatsappWebhookHeaders,
} from "./types.js";

export const META_SIGNATURE_HEADER = "x-hub-signature-256";
const WHATSAPP_OBJECT = "whatsapp_business_account";
const MESSAGES_FIELD = "messages";
const UNIX_SECONDS = /^[0-9]+$/;
/** Estados de salientes que normaliza el adaptador; el resto (p. ej. `deleted`) se ignora. */
const KNOWN_STATUSES = new Set(["sent", "delivered", "read", "failed"]);

export interface MetaCloudAdapterDeps {
  /**
   * Secreto de la app de Meta (`channels.whatsapp.webhookSecret`). Solo para verificar
   * entregas: sin él, `verifySignature` siempre devuelve `false` (adaptador de envío).
   */
  appSecret?: string;
  /** Token de la Cloud API (`channels.whatsapp.cloudApi.accessTokenSecret`). Solo para enviar. */
  accessToken?: string;
  /** `channels.whatsapp.cloudApi.phoneNumberId`. Solo para enviar. */
  phoneNumberId?: string;
  fetch?: typeof fetch;
  /** Para `metaGraphApiBaseUrl` (stub local en el emulador). */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/**
 * Códigos de Meta que significan que el destinatario no puede recibir el mensaje:
 * 131026 (no entregable: sin WhatsApp, entre otros) y 131030 (no está en la lista de
 * destinatarios permitidos del número de prueba).
 */
export const META_RECIPIENT_REJECTED_CODES: ReadonlySet<number> = new Set([131026, 131030]);

/**
 * Códigos de Meta de límite de ritmo, que llegan con HTTP 4xx pero se resuelven solos:
 * 130429 (límite de ritmo de la Cloud API) y 131056 (límite por par emisor-destinatario).
 * Son reintentables.
 */
export const META_RATE_LIMIT_CODES: ReadonlySet<number> = new Set([130429, 131056]);

const PHONE_DIGITS = /^[0-9]{7,15}$/;
const PHONE_NUMBER_ID = /^[0-9]+$/;
const TRACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * La Cloud API espera `to` como el `wa_id`: el E.164 sin `+`, solo dígitos. Admite el
 * E.164 con o sin `+`; devuelve `undefined` si no es un teléfono.
 */
export function metaCloudRecipient(to: string): string | undefined {
  const digits = to.startsWith("+") ? to.slice(1) : to;
  return PHONE_DIGITS.test(digits) ? digits : undefined;
}

/** Solo `code`, `error_subcode` y `fbtrace_id` del error de Meta; el resto se descarta. */
function metaErrorInfo(body: unknown): Omit<WhatsappSendErrorInfo, "status"> {
  if (!isRecord(body) || !isRecord(body.error)) return {};
  const { code, error_subcode: subcode, fbtrace_id: traceId } = body.error;
  return {
    ...(Number.isInteger(code) && {
      code: code as number,
      recipientRejected: META_RECIPIENT_REJECTED_CODES.has(code as number),
      rateLimited: META_RATE_LIMIT_CODES.has(code as number),
    }),
    ...(Number.isInteger(subcode) && { subcode: subcode as number }),
    ...(typeof traceId === "string" && TRACE_ID.test(traceId) && { traceId }),
  };
}

/**
 * `POST /{versión}/{phoneNumberId}/messages` con el mensaje `content` (`type` y su objeto).
 * El token va solo en la cabecera `Authorization`. Los errores llevan el status y los
 * códigos de Meta, nunca el cuerpo enviado ni la respuesta completa.
 */
async function postMetaCloudMessage(
  deps: MetaCloudAdapterDeps,
  recipient: string,
  content: JsonRecord,
): Promise<{ messageId: string }> {
  const phoneNumberId = deps.phoneNumberId?.trim() ?? "";
  const accessToken = deps.accessToken?.trim() ?? "";
  if (!PHONE_NUMBER_ID.test(phoneNumberId) || accessToken === "") {
    throw new WhatsappSendError("not_configured");
  }
  const to = metaCloudRecipient(recipient);
  if (to === undefined) throw new WhatsappSendError("invalid_recipient");

  const base = metaGraphApiBaseUrl(deps.env ?? process.env);
  const url = `${base}/${META_GRAPH_API_VERSION}/${phoneNumberId}/messages`;
  const body = JSON.stringify({ messaging_product: "whatsapp", to, ...content });

  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(deps.timeoutMs ?? META_GRAPH_API_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new WhatsappSendError(timedOut ? "timeout" : "network");
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    throw new WhatsappSendError("status", { status: response.status, ...metaErrorInfo(json) });
  }
  const messages = isRecord(json) ? json.messages : undefined;
  const messageId = Array.isArray(messages) ? nonEmptyString(messages[0]?.id) : undefined;
  if (messageId === undefined) {
    throw new WhatsappSendError("invalid_response", { status: response.status });
  }
  return { messageId };
}

/** Plantilla aprobada (`type: "template"`) con los parámetros del cuerpo en orden. */
function sendMetaCloudTemplate(
  deps: MetaCloudAdapterDeps,
  input: WhatsappTemplateMessage,
): Promise<{ messageId: string }> {
  return postMetaCloudMessage(deps, input.to, {
    type: "template",
    template: {
      name: input.name,
      language: { code: input.language },
      components: [
        {
          type: "body",
          parameters: input.bodyParams.map((text) => ({ type: "text", text })),
        },
      ],
    },
  });
}

/** Texto libre (`type: "text"`) con vista previa de enlaces. */
function sendMetaCloudText(
  deps: MetaCloudAdapterDeps,
  input: WhatsappTextMessage,
): Promise<{ messageId: string }> {
  return postMetaCloudMessage(deps, input.to, {
    type: "text",
    text: { body: input.text, preview_url: true },
  });
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shapeError(where: string): never {
  throw new WhatsappDeliveryShapeError(`entrega de WhatsApp con forma inesperada: ${where}`);
}

function optionalArray(value: JsonRecord, key: string, where: string): unknown[] {
  const raw = value[key];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) shapeError(`${where}.${key}`);
  return raw;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Segundos Unix (cadena o número) → `Date`. */
function parseTimestamp(value: unknown, where: string): Date {
  const seconds =
    typeof value === "string" && UNIX_SECONDS.test(value)
      ? Number(value)
      : typeof value === "number" && Number.isInteger(value) && value >= 0
        ? value
        : shapeError(`${where}.timestamp`);
  return new Date(seconds * 1000);
}

function messageType(raw: unknown): WhatsappMessageType {
  const parsed = WhatsappMessageType.safeParse(raw);
  return parsed.success ? parsed.data : "other";
}

/** Texto visible de `text`, `button` e `interactive`; nada para el resto. */
function messageText(message: JsonRecord, type: WhatsappMessageType): string | undefined {
  if (type === "text")
    return isRecord(message.text) ? nonEmptyString(message.text.body) : undefined;
  if (type === "button") {
    return isRecord(message.button) ? nonEmptyString(message.button.text) : undefined;
  }
  if (type === "interactive" && isRecord(message.interactive)) {
    const reply = message.interactive.button_reply ?? message.interactive.list_reply;
    return isRecord(reply) ? nonEmptyString(reply.title) : undefined;
  }
  return undefined;
}

function referralOf(raw: unknown): WhatsappReferral | undefined {
  if (!isRecord(raw)) return undefined;
  const sourceType =
    raw.source_type === "ad" || raw.source_type === "post" ? raw.source_type : "other";
  const referral: WhatsappReferral = { sourceType };
  const sourceId = nonEmptyString(raw.source_id);
  const ctwaClid = nonEmptyString(raw.ctwa_clid);
  const headline = nonEmptyString(raw.headline);
  if (sourceId !== undefined) referral.sourceId = sourceId;
  if (ctwaClid !== undefined) referral.ctwaClid = ctwaClid;
  if (headline !== undefined) referral.headline = headline;
  return referral;
}

/** Valida con el esquema de `@tla/shared`; el error no incluye los valores. */
function validated(candidate: unknown, where: string): WhatsappEvent {
  const parsed = WhatsappEvent.safeParse(candidate);
  if (!parsed.success) shapeError(where);
  return parsed.data;
}

function inboundEvent(raw: unknown, names: Map<string, string>, where: string): WhatsappEvent {
  if (!isRecord(raw)) shapeError(where);
  const type = messageType(raw.type);
  const candidate: JsonRecord = {
    kind: "inbound",
    messageId: raw.id,
    from: raw.from,
    timestamp: parseTimestamp(raw.timestamp, where),
    type,
  };
  const text = messageText(raw, type);
  if (text !== undefined) candidate.text = text;
  const profileName = typeof raw.from === "string" ? names.get(raw.from) : undefined;
  if (profileName !== undefined) candidate.profileName = profileName;
  const referral = referralOf(raw.referral);
  if (referral !== undefined) candidate.referral = referral;
  return validated(candidate, where);
}

function statusEvent(raw: unknown, where: string): WhatsappEvent | undefined {
  if (!isRecord(raw)) shapeError(where);
  if (typeof raw.status !== "string") shapeError(`${where}.status`);
  if (!KNOWN_STATUSES.has(raw.status)) return undefined;
  const candidate: JsonRecord = {
    kind: "status",
    messageId: raw.id,
    status: raw.status,
    timestamp: parseTimestamp(raw.timestamp, where),
  };
  const firstError = Array.isArray(raw.errors) ? raw.errors[0] : undefined;
  if (isRecord(firstError) && Number.isInteger(firstError.code)) {
    candidate.errorCode = firstError.code;
  }
  return validated(candidate, where);
}

/** `wa_id` → `profile.name` de `value.contacts[]`. */
function profileNames(value: JsonRecord, where: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const contact of optionalArray(value, "contacts", where)) {
    if (!isRecord(contact) || typeof contact.wa_id !== "string") continue;
    const name = isRecord(contact.profile) ? nonEmptyString(contact.profile.name) : undefined;
    if (name !== undefined) names.set(contact.wa_id, name);
  }
  return names;
}

/** Normaliza una entrega de la Cloud API. Lanza `WhatsappDeliveryShapeError` si la forma no encaja. */
export function parseMetaCloudDelivery(body: unknown): WhatsappEvent[] {
  if (!isRecord(body) || body.object !== WHATSAPP_OBJECT) shapeError("object");
  if (!Array.isArray(body.entry)) shapeError("entry");
  const events: WhatsappEvent[] = [];
  body.entry.forEach((entry, i) => {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) shapeError(`entry[${i}].changes`);
    entry.changes.forEach((change, j) => {
      const where = `entry[${i}].changes[${j}]`;
      if (!isRecord(change)) shapeError(where);
      if (change.field !== MESSAGES_FIELD) return;
      if (!isRecord(change.value)) shapeError(`${where}.value`);
      const value = change.value;
      const names = profileNames(value, `${where}.value`);
      optionalArray(value, "messages", `${where}.value`).forEach((message, k) => {
        events.push(inboundEvent(message, names, `${where}.value.messages[${k}]`));
      });
      optionalArray(value, "statuses", `${where}.value`).forEach((status, k) => {
        const event = statusEvent(status, `${where}.value.statuses[${k}]`);
        if (event !== undefined) events.push(event);
      });
    });
  });
  return events;
}

export function createMetaCloudAdapter(deps: MetaCloudAdapterDeps): WhatsappBspAdapter {
  return {
    verifySignature(rawBody: Buffer, headers: WhatsappWebhookHeaders): boolean {
      try {
        return isValidMetaSignature(rawBody, headers[META_SIGNATURE_HEADER], deps.appSecret ?? "");
      } catch {
        return false;
      }
    },
    parseDelivery: parseMetaCloudDelivery,
    sendTemplate: (input) => sendMetaCloudTemplate(deps, input),
    sendText: (input) => sendMetaCloudText(deps, input),
  };
}

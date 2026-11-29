// Webhook de WhatsApp (docs/specs/006-whatsapp-ingesta.md, sección 1; ADR 0007):
// - GET: verificación de la suscripción con `channels.whatsapp.cloudApi.verifyTokenSecret`.
// - POST: el adaptador del BSP verifica la firma con `channels.whatsapp.webhookSecret` y
//   normaliza la entrega; cada evento se guarda con `create()` en
//   `inbox/wa_in_{messageId}` o `inbox/wa_st_{messageId}_{status}`. El procesamiento lo
//   hace después un trigger sobre `inbox` (#54).
//
// Logs: solo `inboxId`, número de eventos y nombre o código del error. Nunca texto de
// mensajes, teléfonos ni nombres.
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import {
  whatsappInboxId,
  type ResolvedInstanceConfig,
  type WhatsappEvent,
  type WhatsappInboxDoc,
} from "@tla/shared";
import { matchesVerifyToken } from "../domain/meta-signature.js";
import { defaultAdminApp } from "../integrations/firebase-app.js";
import { secretName } from "../integrations/secrets.js";
import {
  createWhatsappBspAdapter,
  hasWhatsappBspAdapter,
  type WhatsappBspAdapter,
  type WhatsappWebhookHeaders,
} from "../integrations/whatsapp/index.js";
import { INBOX_COLLECTION, INBOX_TTL_MS } from "./meta-lead-webhook.js";

/** Documento de `inbox` tal como lo escribe el webhook (sin campos de proceso). */
export type WhatsappInboxWrite = Pick<
  WhatsappInboxDoc,
  "source" | "event" | "receivedAt" | "expiresAt"
>;

/** Campos permitidos en los logs: nada de datos personales. */
export interface WhatsappWebhookLogFields {
  inboxId?: string;
  events?: number;
  failed?: number;
  error?: string;
  errorName?: string;
}

export interface WhatsappWebhookDeps {
  verifyToken(): string;
  /** Adaptador del BSP con el secreto de firma ya resuelto. */
  adapter(): WhatsappBspAdapter;
  /** Crea `inbox/{id}` si no existe. Nunca sobrescribe. */
  saveInboxIfAbsent(id: string, doc: WhatsappInboxWrite): Promise<"created" | "exists">;
  now(): Date;
  log: {
    info(message: string, fields: WhatsappWebhookLogFields): void;
    warn(message: string, fields: WhatsappWebhookLogFields): void;
    error(message: string, fields: WhatsappWebhookLogFields): void;
  };
}

/** Interfaz mínima de la petición (compatible con la de `firebase-functions/v2/https`). */
export interface WhatsappWebhookRequest {
  method: string;
  query: Record<string, unknown>;
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

/** Interfaz mínima de la respuesta (compatible con la de Express). */
export interface WhatsappWebhookResponse {
  status(code: number): WhatsappWebhookResponse;
  set(field: string, value: string): WhatsappWebhookResponse;
  send(body: string): unknown;
}

function reply(res: WhatsappWebhookResponse, code: number, body: string): void {
  res.status(code).set("Content-Type", "text/plain; charset=utf-8").send(body);
}

/** Cabeceras con el nombre en minúsculas y un solo valor. */
function normalizeHeaders(headers: WhatsappWebhookRequest["headers"]): WhatsappWebhookHeaders {
  const result: WhatsappWebhookHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Código del error (p. ej. gRPC de Firestore), nunca su mensaje. */
function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

export function createWhatsappWebhookHandler(deps: WhatsappWebhookDeps) {
  return async function whatsappWebhookHandler(
    req: WhatsappWebhookRequest,
    res: WhatsappWebhookResponse,
  ): Promise<void> {
    if (req.method === "GET") {
      const mode = req.query["hub.mode"];
      const challenge = req.query["hub.challenge"];
      if (
        mode === "subscribe" &&
        typeof challenge === "string" &&
        matchesVerifyToken(req.query["hub.verify_token"], deps.verifyToken())
      ) {
        reply(res, 200, challenge);
      } else {
        reply(res, 403, "Forbidden");
      }
      return;
    }

    if (req.method !== "POST") {
      reply(res, 405, "Method Not Allowed");
      return;
    }

    const adapter = deps.adapter();
    const rawBody = req.rawBody;
    if (!rawBody || !adapter.verifySignature(rawBody, normalizeHeaders(req.headers))) {
      reply(res, 401, "Unauthorized");
      return;
    }

    let events: WhatsappEvent[];
    try {
      events = adapter.parseDelivery(JSON.parse(rawBody.toString("utf8")));
    } catch (error) {
      deps.log.warn("whatsappWebhook: entrega rechazada", { errorName: errorName(error) });
      reply(res, 400, "Bad Request");
      return;
    }

    if (events.length === 0) {
      reply(res, 200, "OK");
      return;
    }

    // Se escribe antes de responder: tras la respuesta la instancia puede congelarse.
    const receivedAt = deps.now();
    const expiresAt = new Date(receivedAt.getTime() + INBOX_TTL_MS);
    const results = await Promise.allSettled(
      events.map(async (event) => {
        const inboxId = whatsappInboxId(event);
        try {
          await deps.saveInboxIfAbsent(inboxId, {
            source: "whatsapp",
            event,
            receivedAt,
            expiresAt,
          });
        } catch (error) {
          deps.log.error("whatsappWebhook: no se pudo guardar el evento en inbox", {
            inboxId,
            errorName: errorName(error),
            error: errorCode(error),
          });
          throw error;
        }
      }),
    );
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed > 0) {
      // 500 para que Meta reintente; la escritura es idempotente.
      deps.log.error("whatsappWebhook: entrega incompleta", { events: events.length, failed });
      reply(res, 500, "Internal Server Error");
      return;
    }

    deps.log.info("whatsappWebhook: entrega guardada", { events: events.length });
    reply(res, 200, "OK");
  };
}

/** Código gRPC `ALREADY_EXISTS`, que devuelve `create()` si el documento ya existe. */
const GRPC_ALREADY_EXISTS = 6;

/** Evento con sus `Date` como `Timestamp` de Firestore. */
function eventForFirestore(event: WhatsappEvent): Record<string, unknown> {
  return { ...event, timestamp: Timestamp.fromDate(event.timestamp) };
}

/** Crea `inbox/{id}` con `create()`; `ALREADY_EXISTS` → `"exists"` (entrega repetida). */
export async function saveWhatsappInboxIfAbsent(
  db: Firestore,
  id: string,
  doc: WhatsappInboxWrite,
): Promise<"created" | "exists"> {
  try {
    await db
      .collection(INBOX_COLLECTION)
      .doc(id)
      .create({
        source: doc.source,
        event: eventForFirestore(doc.event),
        receivedAt: Timestamp.fromDate(doc.receivedAt),
        expiresAt: Timestamp.fromDate(doc.expiresAt),
      });
    return "created";
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === GRPC_ALREADY_EXISTS) return "exists";
    throw error;
  }
}

/** Respuesta cuando la instancia no tiene adaptador de BSP para WhatsApp. */
export function whatsappWebhookNotConfigured(
  _req: WhatsappWebhookRequest,
  res: WhatsappWebhookResponse,
): void {
  reply(res, 404, "Not Found");
}

/**
 * Construye la Cloud Function. Es una fábrica porque `onRequest` fija las opciones
 * globales al definirse: `index.ts` la llama después de `setGlobalOptions({ region })`.
 *
 * Sin adaptador para `channels.whatsapp.bsp` (o sin `cloudApi`), la función se exporta
 * igual pero responde `404` a todo, sin declarar secretos ni escribir nada: así el
 * despliegue no exige secretos de un BSP que no se usa y nunca se acepta una entrega
 * sin verificar su firma.
 */
export function createWhatsappWebhookFunction(config: ResolvedInstanceConfig) {
  const whatsapp = config.channels.whatsapp;
  const cloudApi = whatsapp.cloudApi;
  if (!hasWhatsappBspAdapter(whatsapp.bsp) || cloudApi === undefined) {
    return onRequest(whatsappWebhookNotConfigured);
  }
  const bsp = whatsapp.bsp;
  const appSecret = defineSecret(secretName(whatsapp.webhookSecret));
  const verifyToken = defineSecret(secretName(cloudApi.verifyTokenSecret));
  let db: Firestore | undefined;
  return onRequest(
    { secrets: [appSecret, verifyToken] },
    createWhatsappWebhookHandler({
      verifyToken: () => verifyToken.value(),
      adapter: () => createWhatsappBspAdapter(bsp, { appSecret: appSecret.value() }),
      saveInboxIfAbsent: (id, doc) =>
        saveWhatsappInboxIfAbsent((db ??= getFirestore(defaultAdminApp())), id, doc),
      now: () => new Date(),
      // Acceso perezoso a `logger`: no se resuelve al definir la función.
      log: {
        info: (message, fields) => logger.info(message, fields),
        warn: (message, fields) => logger.warn(message, fields),
        error: (message, fields) => logger.error(message, fields),
      },
    }),
  );
}

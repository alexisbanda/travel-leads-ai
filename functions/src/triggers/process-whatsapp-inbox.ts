// `processWhatsappInbox` (docs/specs/006-whatsapp-ingesta.md, sección 2): convierte cada
// mensaje entrante guardado en `inbox/wa_in_{messageId}` en un lead (nuevo, `reengaged` o
// mensaje añadido) y guarda su resumen en `leads/{leadId}/messages/`. Mapeo puro
// (`domain/whatsapp-lead.ts`) → transacción de ingesta común con la landing y Meta Lead Ads,
// con el documento de `inbox` como marcador de idempotencia. Los estados de salientes
// (`inbox/wa_st_*`) buscan su lead en `waOutbound/{wamid}` y actualizan `status` y `statusAt`
// del mensaje si el estado avanza (`domain/whatsapp-status.ts`), en una transacción.
//
// Logs: solo `inboxId`, `leadId`, `messageId`, resultado, `detail` y códigos o nombre del
// error. Nunca teléfonos, nombres ni texto de los mensajes.
import {
  FieldValue,
  getFirestore,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import {
  LEAD_MESSAGES_SUBCOLLECTION,
  WHATSAPP_INBOUND_INBOX_PREFIX,
  WHATSAPP_OUTBOUND_COLLECTION,
  WHATSAPP_STATUS_INBOX_PREFIX,
  WhatsappDeliveryStatus,
  WhatsappInboundEvent,
  WhatsappStatusEvent,
  whatsappDocId,
  type ResolvedInstanceConfig,
} from "@tla/shared";
import {
  buildWhatsappLeadIngest,
  decideWhatsappEpisode,
  missingAttribution,
  nextLastInboundAt,
  type WhatsappLeadIngest,
  type WhatsappLeadSettings,
} from "../domain/whatsapp-lead.js";
import { shouldAdvanceStatus } from "../domain/whatsapp-status.js";
import { ulid } from "../domain/ulid.js";
import { INBOX_COLLECTION } from "../http/meta-lead-webhook.js";
import { defaultAdminApp } from "../integrations/firebase-app.js";
import {
  createRunIngestTransaction,
  LEADS_COLLECTION,
  toDate,
  type IngestOutcome,
  type IngestTransactionContext,
  type IngestTransactionRequest,
  type ReusableLead,
  type ReuseDecision,
} from "../integrations/landing-lead-store.js";
import { createFirestoreInboxErrorMarker, type InboxWrite } from "./process-meta-inbox.js";

/** Resultado de procesar una escritura en `inbox`. */
export type ProcessWhatsappInboxResult =
  | "ignored"
  | "created"
  | "reengaged"
  | "appended"
  | "already_processed"
  | "error"
  | WhatsappStatusResult;

/**
 * Resultado de aplicar un estado de saliente. `unknown_message` y `stale_status` también se
 * guardan como `detail` del inbox.
 */
export type WhatsappStatusResult = "status_updated" | "unknown_message" | "stale_status";

/** Lo que aplica `applyStatus` en una transacción. */
export interface ApplyWhatsappStatusRequest {
  inboxId: string;
  event: WhatsappStatusEvent;
  now: Date;
}

export interface ApplyWhatsappStatusOutcome {
  result: WhatsappStatusResult | "already_processed";
  /** Lead del índice `waOutbound`; ausente si no hay índice. */
  leadId?: string;
}

/** Campos permitidos en los logs: nada de datos personales. */
export interface ProcessWhatsappInboxLogFields {
  inboxId: string;
  leadId?: string;
  /** `wamid` del mensaje (identificador de Meta, no dato personal). */
  messageId?: string;
  result?: ProcessWhatsappInboxResult;
  /** Estado de entrega de un `wa_st_*`. */
  status?: WhatsappDeliveryStatus;
  /** Código de error del BSP de un estado `failed`. */
  errorCode?: number;
  error?: string;
  errorName?: string;
}

export interface ProcessWhatsappInboxDeps {
  /** Se resuelve en cada evento para no leer la configuración al cargar el módulo. */
  settings(): WhatsappLeadSettings;
  newId(): string;
  now(): Date;
  runIngestTransaction(request: IngestTransactionRequest): Promise<IngestOutcome>;
  /** Aplica un estado de saliente (`wa_st_*`) en una transacción. */
  applyStatus(request: ApplyWhatsappStatusRequest): Promise<ApplyWhatsappStatusOutcome>;
  /** Marca el inbox `status: "error"` con el código y suma un intento. */
  markInboxError(inboxId: string, error: string, at: Date): Promise<void>;
  log: {
    info(message: string, fields: ProcessWhatsappInboxLogFields): void;
    warn(message: string, fields: ProcessWhatsappInboxLogFields): void;
    error(message: string, fields: ProcessWhatsappInboxLogFields): void;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatusInbox(inboxId: string): boolean {
  return inboxId.startsWith(WHATSAPP_STATUS_INBOX_PREFIX);
}

/**
 * Solo mensajes entrantes (`wa_in_*`) y estados de salientes (`wa_st_*`) de WhatsApp
 * pendientes: así las escrituras del propio trigger (`processed`, `error`) no lo vuelven
 * a disparar.
 */
export function shouldProcessWhatsappInbox(write: InboxWrite): boolean {
  const { after, inboxId } = write;
  if (
    after === undefined ||
    !(inboxId.startsWith(WHATSAPP_INBOUND_INBOX_PREFIX) || isStatusInbox(inboxId))
  ) {
    return false;
  }
  if (after.source !== "whatsapp") return false;
  return after.status === undefined || after.status === "pending";
}

/**
 * Evento entrante del documento de `inbox` (el webhook guarda `timestamp` como `Timestamp`),
 * validado con su esquema. `undefined` si no es un evento entrante válido.
 */
export function inboundEventOf(doc: Record<string, unknown>): WhatsappInboundEvent | undefined {
  const event = doc.event;
  if (!isRecord(event)) return undefined;
  const parsed = WhatsappInboundEvent.safeParse({
    ...event,
    timestamp: toDate(event.timestamp) ?? event.timestamp,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Evento de estado del documento de `inbox` (`timestamp` como `Timestamp`), validado con
 * su esquema. `undefined` si no es un evento de estado válido.
 */
export function statusEventOf(doc: Record<string, unknown>): WhatsappStatusEvent | undefined {
  const event = doc.event;
  if (!isRecord(event)) return undefined;
  const parsed = WhatsappStatusEvent.safeParse({
    ...event,
    timestamp: toDate(event.timestamp) ?? event.timestamp,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Cuerpo de la transacción de un estado de saliente (todas las lecturas antes de escribir):
 * 1. Inbox ya `processed` → `already_processed`, sin escribir (idempotencia).
 * 2. Sin `waOutbound/{wamid}` → inbox `processed`, `detail: "unknown_message"`.
 * 3. Sin `leads/{leadId}/messages/{wamid}` → igual, con `leadId`.
 * 4. Si el estado avanza (`shouldAdvanceStatus`) → `status` y `statusAt` (hora del BSP) del
 *    mensaje; si no, `detail: "stale_status"`. Inbox `processed` con `leadId`.
 */
export async function applyWhatsappStatusInTransaction(
  db: Firestore,
  tx: Transaction,
  { inboxId, event, now }: ApplyWhatsappStatusRequest,
): Promise<ApplyWhatsappStatusOutcome> {
  const docId = whatsappDocId(event.messageId);
  const inboxRef = db.collection(INBOX_COLLECTION).doc(inboxId);
  const inboxSnap = await tx.get(inboxRef);
  if (inboxSnap.get("status") === "processed") {
    const processedLeadId: unknown = inboxSnap.get("leadId");
    return {
      result: "already_processed",
      ...(typeof processedLeadId === "string" && { leadId: processedLeadId }),
    };
  }
  const markInbox = (outcome: ApplyWhatsappStatusOutcome): ApplyWhatsappStatusOutcome => {
    tx.update(inboxRef, {
      status: "processed",
      processedAt: now,
      error: FieldValue.delete(),
      ...(outcome.leadId !== undefined && { leadId: outcome.leadId }),
      ...(outcome.result !== "status_updated" && { detail: outcome.result }),
    });
    return outcome;
  };

  const indexSnap = await tx.get(db.collection(WHATSAPP_OUTBOUND_COLLECTION).doc(docId));
  const leadId: unknown = indexSnap.exists ? indexSnap.get("leadId") : undefined;
  if (typeof leadId !== "string" || leadId === "") {
    return markInbox({ result: "unknown_message" });
  }
  const messageRef = db
    .collection(LEADS_COLLECTION)
    .doc(leadId)
    .collection(LEAD_MESSAGES_SUBCOLLECTION)
    .doc(docId);
  const messageSnap = await tx.get(messageRef);
  // Sin más lecturas a partir de aquí.
  if (!messageSnap.exists) return markInbox({ result: "unknown_message", leadId });

  const current = WhatsappDeliveryStatus.safeParse(messageSnap.get("status"));
  if (!shouldAdvanceStatus(current.success ? current.data : undefined, event.status)) {
    return markInbox({ result: "stale_status", leadId });
  }
  tx.update(messageRef, { status: event.status, statusAt: event.timestamp });
  return markInbox({ result: "status_updated", leadId });
}

/** `applyStatus` con una transacción de Firestore. */
export function createApplyWhatsappStatus(db: () => Firestore = defaultDb) {
  return (request: ApplyWhatsappStatusRequest): Promise<ApplyWhatsappStatusOutcome> => {
    const firestore = db();
    return firestore.runTransaction((tx) =>
      applyWhatsappStatusInTransaction(firestore, tx, request),
    );
  };
}

/**
 * Ganchos de la transacción para un mensaje entrante:
 * - `decideReuse`: regla de episodio de 24 h con `lead.whatsapp.lastInboundAt`.
 * - `extraWrites`: crea `messages/{whatsappDocId(wamid)}` si no existe; en un lead existente,
 *   `whatsapp.lastInboundAt = max(actual, hora del mensaje)` y, en `append`, la atribución
 *   que le falte (`missingAttribution`).
 */
export function whatsappTransactionHooks(
  ingest: WhatsappLeadIngest,
  now: Date,
): Pick<IngestTransactionRequest, "decideReuse" | "extraWrites"> {
  const lastInboundAtOf = (existing: ReusableLead): Date | undefined => {
    const whatsapp = existing.data.whatsapp;
    return isRecord(whatsapp) ? toDate(whatsapp.lastInboundAt) : undefined;
  };
  return {
    decideReuse(existing): ReuseDecision {
      const episode = decideWhatsappEpisode({
        existing: {
          status: existing.status,
          createdAt: existing.createdAt,
          lastInboundAt: lastInboundAtOf(existing),
        },
        messageAt: ingest.messageAt,
        now,
      });
      // `runIngestTransaction` solo pregunta por leads reutilizables: nunca `new_lead`.
      return episode === "append" ? "append" : "reengaged";
    },
    async extraWrites({ tx, leadRef, episode, existing }: IngestTransactionContext) {
      const messageRef = leadRef
        .collection(LEAD_MESSAGES_SUBCOLLECTION)
        .doc(whatsappDocId(ingest.message.messageId));
      const messageSnap = await tx.get(messageRef);
      // Sin más lecturas a partir de aquí.
      if (!messageSnap.exists) tx.create(messageRef, ingest.message);
      if (existing === undefined) return;

      const patch: Record<string, unknown> = {};
      const current = lastInboundAtOf(existing);
      const next = nextLastInboundAt(current, ingest.messageAt);
      if (current === undefined || next.getTime() !== current.getTime()) {
        patch["whatsapp.lastInboundAt"] = next;
      }
      if (episode === "append") {
        const attribution = existing.data.attribution;
        const missing = missingAttribution(
          isRecord(attribution) ? attribution : undefined,
          ingest.newLead.lead.attribution,
        );
        for (const [key, value] of Object.entries(missing)) patch[`attribution.${key}`] = value;
      }
      if (Object.keys(patch).length > 0) tx.update(leadRef, patch);
    },
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

const RESULT_BY_EPISODE = {
  new_lead: "created",
  reengaged: "reengaged",
  append: "appended",
} as const satisfies Record<NonNullable<IngestOutcome["episode"]>, ProcessWhatsappInboxResult>;

export function createProcessWhatsappInboxHandler(deps: ProcessWhatsappInboxDeps) {
  async function processStatus(write: InboxWrite): Promise<ProcessWhatsappInboxResult> {
    const { inboxId } = write;
    const now = deps.now();
    const event = statusEventOf(write.after ?? {});
    if (event === undefined) {
      deps.log.warn("processWhatsappInbox: error", {
        inboxId,
        result: "error",
        error: "invalid_event",
      });
      await deps.markInboxError(inboxId, "invalid_event", now);
      return "error";
    }
    const fields: ProcessWhatsappInboxLogFields = {
      inboxId,
      messageId: event.messageId,
      status: event.status,
      ...(event.errorCode !== undefined && { errorCode: event.errorCode }),
    };

    let outcome: ApplyWhatsappStatusOutcome;
    try {
      outcome = await deps.applyStatus({ inboxId, event, now });
    } catch (error) {
      deps.log.error("processWhatsappInbox: unexpected_error", {
        ...fields,
        errorName: errorName(error),
      });
      deps.log.warn("processWhatsappInbox: error", {
        ...fields,
        result: "error",
        error: "internal_error",
      });
      await deps.markInboxError(inboxId, "internal_error", now);
      return "error";
    }
    deps.log.info(`processWhatsappInbox: ${outcome.result}`, {
      ...fields,
      ...(outcome.leadId !== undefined && { leadId: outcome.leadId }),
      result: outcome.result,
    });
    return outcome.result;
  }

  return async function processWhatsappInbox(
    write: InboxWrite,
  ): Promise<ProcessWhatsappInboxResult> {
    if (!shouldProcessWhatsappInbox(write)) return "ignored";
    if (isStatusInbox(write.inboxId)) return processStatus(write);
    const { inboxId } = write;
    const now = deps.now();

    const event = inboundEventOf(write.after ?? {});
    const messageId = event?.messageId;
    const fail = async (code: string): Promise<ProcessWhatsappInboxResult> => {
      deps.log.warn("processWhatsappInbox: error", {
        inboxId,
        ...(messageId !== undefined && { messageId }),
        result: "error",
        error: code,
      });
      await deps.markInboxError(inboxId, code, now);
      return "error";
    };
    if (event === undefined) return fail("invalid_event");

    const built = buildWhatsappLeadIngest(event, {
      ids: {
        leadId: deps.newId(),
        consentId: deps.newId(),
        eventId: deps.newId(),
        reengagedEventId: deps.newId(),
      },
      now,
      settings: deps.settings(),
    });
    if (!built.ok) return fail(built.error);
    const { ingest } = built;

    let outcome: IngestOutcome;
    try {
      outcome = await deps.runIngestTransaction({
        dedupeKey: ingest.dedupeKey,
        newLead: ingest.newLead,
        reengaged: ingest.reengaged,
        now,
        inbox: { collection: INBOX_COLLECTION, id: inboxId },
        ...whatsappTransactionHooks(ingest, now),
      });
    } catch (error) {
      // Queda visible y reintentable en el inbox; si tampoco se puede marcar, se lanza.
      deps.log.error("processWhatsappInbox: unexpected_error", {
        inboxId,
        messageId: event.messageId,
        errorName: errorName(error),
      });
      return fail("internal_error");
    }

    const result: ProcessWhatsappInboxResult =
      outcome.alreadyProcessed === true || outcome.episode === undefined
        ? "already_processed"
        : RESULT_BY_EPISODE[outcome.episode];
    deps.log.info(`processWhatsappInbox: ${result}`, {
      inboxId,
      leadId: outcome.leadId,
      messageId: event.messageId,
      result,
    });
    return result;
  };
}

/** Valores de la instancia que usa el mapeo. */
export function whatsappLeadSettingsFrom(config: ResolvedInstanceConfig): WhatsappLeadSettings {
  return {
    phoneDefaultRegion: config.market.phoneDefaultRegion,
    marketCountry: config.market.country,
    locale: config.market.locale,
    dataRetentionMonths: config.compliance.dataRetentionMonths,
    consentTextVersion: config.marketPack.legalTexts.version,
  };
}

function defaultDb(): Firestore {
  return getFirestore(defaultAdminApp());
}

/**
 * Trigger de Firestore. Es una fábrica porque `onDocumentWritten` fija las opciones
 * globales al definirse: `index.ts` la llama tras `setGlobalOptions({ region })`. Sin
 * `retry`: los errores quedan en el inbox (`status: "error"`) y se reintentan volviendo a
 * `pending`.
 */
export function createProcessWhatsappInboxFunction(config: ResolvedInstanceConfig) {
  let settings: WhatsappLeadSettings | undefined;
  const handler = createProcessWhatsappInboxHandler({
    settings: () => (settings ??= whatsappLeadSettingsFrom(config)),
    newId: () => ulid(),
    now: () => new Date(),
    runIngestTransaction: createRunIngestTransaction(defaultDb),
    applyStatus: createApplyWhatsappStatus(defaultDb),
    markInboxError: createFirestoreInboxErrorMarker(defaultDb),
    // Acceso perezoso a `logger`: no se resuelve al definir la función.
    log: {
      info: (message, fields) => logger.info(message, fields),
      warn: (message, fields) => logger.warn(message, fields),
      error: (message, fields) => logger.error(message, fields),
    },
  });
  return onDocumentWritten({ document: `${INBOX_COLLECTION}/{inboxId}` }, async (event) => {
    const after = event.data?.after;
    await handler({
      inboxId: event.params.inboxId,
      after: after?.exists === true ? after.data() : undefined,
    });
  });
}

// `processWhatsappInbox` (docs/specs/006-whatsapp-ingesta.md, sección 2): convierte cada
// mensaje entrante guardado en `inbox/wa_in_{messageId}` en un lead (nuevo, `reengaged` o
// mensaje añadido) y guarda su resumen en `leads/{leadId}/messages/`. Mapeo puro
// (`domain/whatsapp-lead.ts`) → transacción de ingesta común con la landing y Meta Lead Ads,
// con el documento de `inbox` como marcador de idempotencia. Los estados de salientes
// (`wa_st_*`) quedan para #80.
//
// Logs: solo `inboxId`, `leadId`, `messageId`, resultado y código o nombre del error. Nunca
// teléfonos, nombres ni texto de los mensajes.
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import {
  LEAD_MESSAGES_SUBCOLLECTION,
  WHATSAPP_INBOUND_INBOX_PREFIX,
  WhatsappInboundEvent,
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
import { ulid } from "../domain/ulid.js";
import { INBOX_COLLECTION } from "../http/meta-lead-webhook.js";
import { defaultAdminApp } from "../integrations/firebase-app.js";
import {
  createRunIngestTransaction,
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
  "ignored" | "created" | "reengaged" | "appended" | "already_processed" | "error";

/** Campos permitidos en los logs: nada de datos personales. */
export interface ProcessWhatsappInboxLogFields {
  inboxId: string;
  leadId?: string;
  /** `wamid` del mensaje (identificador de Meta, no dato personal). */
  messageId?: string;
  result?: ProcessWhatsappInboxResult;
  error?: string;
  errorName?: string;
}

export interface ProcessWhatsappInboxDeps {
  /** Se resuelve en cada evento para no leer la configuración al cargar el módulo. */
  settings(): WhatsappLeadSettings;
  newId(): string;
  now(): Date;
  runIngestTransaction(request: IngestTransactionRequest): Promise<IngestOutcome>;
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

/**
 * Solo mensajes entrantes de WhatsApp pendientes: así las escrituras del propio trigger
 * (`processed`, `error`) no lo vuelven a disparar, y los `wa_st_*` quedan fuera.
 */
export function shouldProcessWhatsappInbox(write: InboxWrite): boolean {
  const { after } = write;
  if (after === undefined || !write.inboxId.startsWith(WHATSAPP_INBOUND_INBOX_PREFIX)) {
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
  return async function processWhatsappInbox(
    write: InboxWrite,
  ): Promise<ProcessWhatsappInboxResult> {
    if (!shouldProcessWhatsappInbox(write)) return "ignored";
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
    legalTextsVersion: config.compliance.legalTextsVersion,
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

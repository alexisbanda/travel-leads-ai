// Persistencia de la ingesta de leads (landing, spec 001; Meta Lead Ads, spec 004;
// WhatsApp, spec 006): una sola transacción de Firestore que decide entre reutilizar el
// lead (evento `reengaged` o, si el origen lo pide, ningún evento) o crear lead,
// consentimiento, entrada de `dedupe` y evento `created`. El origen puede añadir sus
// propias lecturas y escrituras en la misma transacción.
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { LeadStatus, type LeadEvent } from "@tla/shared";
import { isReengageable, type NewLeadDocs } from "../domain/landing-lead.js";
import { defaultAdminApp } from "./firebase-app.js";

export const LEADS_COLLECTION = "leads";
export const LEAD_EVENTS_SUBCOLLECTION = "events";
export const CONSENTS_COLLECTION = "consents";
export const DEDUPE_COLLECTION = "dedupe";

export interface IngestTransactionRequest {
  dedupeKey: string;
  now: Date;
  /** Documentos a crear si no hay lead que reutilizar. */
  newLead: NewLeadDocs;
  /** Evento a añadir al lead existente si se reutiliza. */
  reengaged: { eventId: string; event: LeadEvent };
  /**
   * Marcador de idempotencia (spec 004): documento de entrega cuyo proceso es esta
   * ingesta. Si ya tiene `leadId`, no se escribe nada; si no, se marca `processed`
   * en la misma transacción.
   */
  inbox?: { collection: string; id: string };
  /**
   * Con un lead existente reutilizable (abierto y reciente), decide si se añade el evento
   * `reengaged` o ninguno (`append`). Sin gancho, siempre `reengaged`.
   */
  decideReuse?(existing: ReusableLead): ReuseDecision;
  /**
   * Lecturas y escrituras extra en la misma transacción. Se llama después de las lecturas
   * propias y antes de cualquier escritura, así que puede leer con `tx.get` y luego
   * escribir (Firestore exige todas las lecturas antes de la primera escritura). No se
   * llama si el inbox ya estaba procesado.
   */
  extraWrites?(context: IngestTransactionContext): Promise<void>;
}

/** Qué hacer con un lead existente reutilizable. */
export type ReuseDecision = "reengaged" | "append";

/** Resultado de la ingesta: lead nuevo, lead reutilizado con `reengaged` o sin evento. */
export type IngestEpisode = "new_lead" | ReuseDecision;

/** Lead existente, abierto y reciente (`isReengageable`), leído en la transacción. */
export interface ReusableLead {
  leadId: string;
  status: LeadStatus;
  createdAt: Date;
  /** Documento tal como está en Firestore (fechas como `Timestamp`). */
  data: Record<string, unknown>;
}

export interface IngestTransactionContext {
  db: Firestore;
  tx: Transaction;
  /** Lead resultante: el reutilizado o el que se va a crear. */
  leadId: string;
  leadRef: DocumentReference;
  episode: IngestEpisode;
  /** Solo si se reutiliza un lead existente. */
  existing?: ReusableLead;
}

export interface IngestOutcome {
  leadId: string;
  /** `true` si se reutilizó un lead existente (`reengaged` o `append`). */
  deduplicated: boolean;
  /** Ausente si el inbox ya estaba procesado. */
  episode?: IngestEpisode;
  /** `true` si el documento de `inbox` ya estaba procesado y no se escribió nada. */
  alreadyProcessed?: boolean;
}

/** Firestore guarda `Timestamp`; las reglas de deduplicación trabajan con `Date`. */
export function toDate(value: unknown): Date | undefined {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  return undefined;
}

/**
 * Ejecuta la ingesta en una transacción. Lee `dedupe/{dedupeKey}` y el lead al que
 * apunta: si sigue abierto y es reciente (`isReengageable`) añade el evento `reengaged`
 * (o ninguno, si `decideReuse` devuelve `append`); si no, crea todo. Firestore reintenta la transacción si otra escribe la misma entrada
 * de `dedupe` a la vez, así que dos envíos simultáneos acaban en un solo lead.
 */
export async function runIngestTransaction(
  db: Firestore,
  request: IngestTransactionRequest,
): Promise<IngestOutcome> {
  return db.runTransaction(async (tx) => {
    // Todas las lecturas van antes de cualquier escritura (requisito de Firestore).
    const inboxRef =
      request.inbox === undefined
        ? undefined
        : db.collection(request.inbox.collection).doc(request.inbox.id);
    if (inboxRef !== undefined) {
      const inboxSnap = await tx.get(inboxRef);
      const processedLeadId: unknown = inboxSnap.get("leadId");
      if (typeof processedLeadId === "string" && processedLeadId !== "") {
        return {
          leadId: processedLeadId,
          deduplicated: inboxSnap.get("deduplicated") === true,
          alreadyProcessed: true,
        };
      }
    }
    const markInbox = (outcome: IngestOutcome): IngestOutcome => {
      if (inboxRef !== undefined) {
        tx.update(inboxRef, {
          status: "processed",
          leadId: outcome.leadId,
          deduplicated: outcome.deduplicated,
          processedAt: request.now,
          error: FieldValue.delete(),
        });
      }
      return outcome;
    };

    const leads = db.collection(LEADS_COLLECTION);
    const dedupeRef = db.collection(DEDUPE_COLLECTION).doc(request.dedupeKey);
    const dedupeSnap = await tx.get(dedupeRef);
    const existingId: unknown = dedupeSnap.exists ? dedupeSnap.get("leadId") : undefined;

    if (typeof existingId === "string" && existingId !== "") {
      const existingRef = leads.doc(existingId);
      const existingSnap = await tx.get(existingRef);
      const status = LeadStatus.safeParse(existingSnap.get("status"));
      const createdAt = toDate(existingSnap.get("createdAt"));
      if (
        existingSnap.exists &&
        status.success &&
        createdAt !== undefined &&
        isReengageable({ status: status.data, createdAt }, request.now)
      ) {
        const existing: ReusableLead = {
          leadId: existingId,
          status: status.data,
          createdAt,
          data: existingSnap.data() ?? {},
        };
        const episode = request.decideReuse?.(existing) ?? "reengaged";
        await request.extraWrites?.({
          db,
          tx,
          leadId: existingId,
          leadRef: existingRef,
          episode,
          existing,
        });
        if (episode === "reengaged") {
          tx.create(
            existingRef.collection(LEAD_EVENTS_SUBCOLLECTION).doc(request.reengaged.eventId),
            request.reengaged.event,
          );
        }
        return markInbox({ leadId: existingId, deduplicated: true, episode });
      }
    }

    const { newLead } = request;
    const leadRef = leads.doc(newLead.leadId);
    await request.extraWrites?.({ db, tx, leadId: newLead.leadId, leadRef, episode: "new_lead" });
    tx.create(leadRef, newLead.lead);
    tx.create(db.collection(CONSENTS_COLLECTION).doc(newLead.consentId), newLead.consent);
    tx.set(dedupeRef, newLead.dedupe);
    tx.create(leadRef.collection(LEAD_EVENTS_SUBCOLLECTION).doc(newLead.eventId), newLead.event);
    return markInbox({ leadId: newLead.leadId, deduplicated: false, episode: "new_lead" });
  });
}

function defaultDb(): Firestore {
  return getFirestore(defaultAdminApp());
}

/** `runIngestTransaction` sobre la app por defecto (inicializada de forma perezosa). */
export function createRunIngestTransaction(db: () => Firestore = defaultDb) {
  return (request: IngestTransactionRequest): Promise<IngestOutcome> =>
    runIngestTransaction(db(), request);
}

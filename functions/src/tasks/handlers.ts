// Handlers de las tareas de un lead (docs/specs/003-on-lead-created.md), con
// dependencias inyectadas para probarlos sin Cloud Tasks ni Firestore.
//
// Cada ejecución añade un evento `<acción>.<resultado>` al lead. Un `failed` por error
// del proveedor se re-lanza para que Cloud Tasks reintente según `retryConfig`.
// Logs: solo `leadId`, acción, resultado y `detail` (código o nombre del error); los
// fallos de Meta CAPI y de WhatsApp añaden `status`, `code`, `subcode` y `fbtrace_id`; los
// envíos de WhatsApp, el `wamid`. Nunca teléfonos, nombres ni textos.
import {
  Consent,
  Lead,
  LEAD_MESSAGE_TEXT_MAX,
  Ulid,
  WHATSAPP_OUTBOUND_TTL_MS,
  type LeadEvent,
  type LeadMessage,
  type WhatsappTemplateRef,
} from "@tla/shared";
import { buildCapiLeadEvent, type CapiLeadEvent } from "../domain/capi-lead-event.js";
import {
  errorDetail,
  LEAD_TASK_ACTOR,
  taskEventType,
  type LeadTaskAction,
  type LeadTaskOutcome,
} from "../domain/lead-tasks.js";
import type { CrmAdapter } from "../integrations/crm/index.js";
import { isServiceWindowOpen } from "../domain/service-window.js";
import {
  buildWhatsappPrivacyNotice,
  type PrivacyNoticeSource,
} from "../domain/whatsapp-privacy-notice.js";
import { welcomeFirstName } from "../domain/whatsapp-welcome.js";
import { MetaCapiError } from "../integrations/meta-capi.js";
import type { NotifierResolution } from "../integrations/notifier/index.js";
import { WhatsappSendError, type WhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import type { LeadTaskStore } from "./lead-task-store.js";

export interface TaskLogFields {
  action: LeadTaskAction;
  leadId?: string;
  outcome?: LeadTaskOutcome;
  detail?: string;
  /** Status HTTP de una respuesta de error del proveedor. */
  status?: number;
  /** Código de error del proveedor (Meta: `error.code`). */
  code?: number;
  /** Subcódigo de error del proveedor (Meta: `error.error_subcode`). */
  subcode?: number;
  /** Traza de Meta para soporte. */
  fbtrace_id?: string;
  /** ID del mensaje de WhatsApp enviado (`wamid`). */
  wamid?: string;
}

/** Campos extra de log del proveedor; nunca datos personales. */
type ProviderLogFields = Pick<
  TaskLogFields,
  "status" | "code" | "subcode" | "fbtrace_id" | "wamid"
>;

export interface TaskLogger {
  info(message: string, fields: TaskLogFields): void;
  warn(message: string, fields: TaskLogFields): void;
  error(message: string, fields: TaskLogFields): void;
}

export interface LeadTaskDeps {
  store: LeadTaskStore;
  newId: () => string;
  now: () => Date;
  log: TaskLogger;
}

/** Handler de una tarea: recibe el payload (`request.data`) de Cloud Tasks. */
export type LeadTaskHandler = (payload: unknown) => Promise<void>;

/** Campos del lead que usan el CRM, el aviso y Meta CAPI. */
const TaskLead = Lead.pick({
  leadId: true,
  dedupeKey: true,
  source: true,
  contact: true,
  interest: true,
  crm: true,
  attribution: true,
  consentId: true,
  createdAt: true,
});

/** Lo que `meta.capi.lead` y `whatsapp.welcome` leen del consentimiento. */
const TaskConsent = Consent.pick({ purposes: true, withdrawnAt: true });

function leadIdFrom(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const parsed = Ulid.safeParse((payload as { leadId?: unknown }).leadId);
  return parsed.success ? parsed.data : undefined;
}

type TaskRunner = ReturnType<typeof taskRunner>;

function taskRunner(action: LeadTaskAction, deps: LeadTaskDeps) {
  const fields = (
    leadId: string,
    outcome: LeadTaskOutcome,
    detail?: string,
    extra: ProviderLogFields = {},
  ): TaskLogFields => ({
    action,
    leadId,
    outcome,
    ...(detail !== undefined && { detail }),
    ...extra,
  });

  return {
    action,

    /** leadId y datos del lead, o `undefined` si no hay nada que hacer (sin reintento). */
    async load(payload: unknown) {
      const leadId = leadIdFrom(payload);
      if (leadId === undefined) {
        deps.log.warn("lead task: payload sin leadId válido", { action });
        return undefined;
      }
      const data = await deps.store.loadLead(leadId);
      if (data === null) {
        deps.log.warn("lead task: el lead no existe", { action, leadId });
        return undefined;
      }
      return { leadId, data };
    },

    event(outcome: LeadTaskOutcome, detail?: string): LeadEvent {
      return {
        type: taskEventType(action, outcome),
        actor: LEAD_TASK_ACTOR,
        at: deps.now(),
        ...(detail !== undefined && { detail }),
      };
    },

    /** Registra el evento del resultado y lo deja en los logs. */
    async record(
      leadId: string,
      outcome: LeadTaskOutcome,
      detail?: string,
      extra?: ProviderLogFields,
    ) {
      await deps.store.addEvent(leadId, deps.newId(), this.event(outcome, detail));
      this.log(leadId, outcome, detail, extra);
    },

    log(leadId: string, outcome: LeadTaskOutcome, detail?: string, extra?: ProviderLogFields) {
      const level = outcome === "failed" ? "error" : "info";
      deps.log[level]("lead task", fields(leadId, outcome, detail, extra));
    },
  };
}

/** `crm.upsert`: contacto y deal en el CRM; los IDs se guardan en `lead.crm`. */
export function createCrmUpsertHandler(
  deps: LeadTaskDeps & { crm: () => CrmAdapter | null },
): LeadTaskHandler {
  const run = taskRunner("crm.upsert", deps);
  return async (payload) => {
    const loaded = await run.load(payload);
    if (loaded === undefined) return;
    const { leadId, data } = loaded;

    const adapter = deps.crm();
    if (adapter === null) return run.record(leadId, "skipped", "not_implemented");

    const lead = TaskLead.safeParse(data);
    if (!lead.success) return run.record(leadId, "failed", "invalid_lead");

    let ids;
    try {
      ids = await adapter.upsert(lead.data);
    } catch (error) {
      await run.record(leadId, "failed", errorDetail(error));
      throw error;
    }
    await deps.store.saveCrmIds(leadId, ids, deps.newId(), run.event("succeeded"));
    run.log(leadId, "succeeded");
  };
}

/** `agency.notify`: aviso a la agencia por el canal configurado. */
export function createAgencyNotifyHandler(
  deps: LeadTaskDeps & { notifier: () => NotifierResolution },
): LeadTaskHandler {
  const run = taskRunner("agency.notify", deps);
  return async (payload) => {
    const loaded = await run.load(payload);
    if (loaded === undefined) return;
    const { leadId, data } = loaded;

    const resolution = deps.notifier();
    if (resolution.status === "no_channel") {
      deps.log.warn("agency.notify: la instancia no configura agency.notify", {
        action: "agency.notify",
        leadId,
      });
      return run.record(leadId, "skipped", "no_channel");
    }
    if (resolution.status === "not_implemented") {
      return run.record(leadId, "skipped", "not_implemented");
    }

    const lead = TaskLead.safeParse(data);
    if (!lead.success) return run.record(leadId, "failed", "invalid_lead");

    let result;
    try {
      result = await resolution.notifier.notify({ kind: "lead_created", lead: lead.data });
    } catch (error) {
      await run.record(leadId, "failed", errorDetail(error));
      throw error;
    }
    if (result.status === "skipped") {
      // Sin datos personales ni destinatarios: solo el motivo.
      deps.log.warn("agency.notify: aviso omitido", {
        action: "agency.notify",
        leadId,
        detail: result.reason,
      });
      return run.record(leadId, "skipped", result.reason);
    }
    await run.record(leadId, "succeeded");
  };
}

/** Envía eventos a la CAPI con el píxel y el token de la instancia; devuelve `events_received`. */
export type MetaCapiSender = (events: CapiLeadEvent[]) => Promise<number>;

function capiLogFields(error: MetaCapiError): ProviderLogFields {
  return {
    ...(error.status !== undefined && { status: error.status }),
    ...(error.code !== undefined && { code: error.code }),
    ...(error.subcode !== undefined && { subcode: error.subcode }),
    ...(error.fbtraceId !== undefined && { fbtrace_id: error.fbtraceId }),
  };
}

/**
 * `meta.capi.lead`: evento `Lead` a la Conversions API (ticket #17).
 * - Sin `attribution.eventId`: `skipped` (`no_event_id`).
 * - `em`/`ph` solo con consentimiento de marketing (`consents/{consentId}`); si el
 *   consentimiento no consta, se trata como no concedido.
 * - 5xx, 429, red o timeout: `failed` y re-lanza para que Cloud Tasks reintente. El
 *   reintento no duplica el evento en Meta: lleva el mismo `event_id`, con el que Meta
 *   deduplica.
 * - Otro 4xx: `failed` sin reintento.
 */
export function createMetaCapiLeadHandler(
  deps: LeadTaskDeps & { capi: () => MetaCapiSender },
): LeadTaskHandler {
  const run = taskRunner("meta.capi.lead", deps);
  return async (payload) => {
    const loaded = await run.load(payload);
    if (loaded === undefined) return;
    const { leadId, data } = loaded;

    const lead = TaskLead.safeParse(data);
    if (!lead.success) return run.record(leadId, "failed", "invalid_lead");
    if (
      lead.data.attribution.eventId === undefined ||
      lead.data.attribution.eventId.trim() === ""
    ) {
      return run.record(leadId, "skipped", "no_event_id");
    }

    const consentData = await deps.store.loadConsent(lead.data.consentId);
    const consent = consentData === null ? null : TaskConsent.safeParse(consentData);
    const built = buildCapiLeadEvent({
      attribution: lead.data.attribution,
      contact: lead.data.contact,
      createdAt: lead.data.createdAt,
      consent: consent?.success === true ? consent.data : null,
    });
    if ("skip" in built) return run.record(leadId, "skipped", built.skip);

    try {
      await deps.capi()([built.event]);
    } catch (error) {
      if (error instanceof MetaCapiError) {
        await run.record(leadId, "failed", error.detail, capiLogFields(error));
        if (error.transient) throw error;
        return;
      }
      await run.record(leadId, "failed", errorDetail(error));
      throw error;
    }
    await run.record(leadId, "succeeded");
  };
}

/** Adaptador y plantilla de la bienvenida, con los secretos ya resueltos. */
export interface WhatsappWelcomeSender {
  adapter: Pick<WhatsappBspAdapter, "sendTemplate">;
  template: WhatsappTemplateRef;
}

function whatsappLogFields(error: WhatsappSendError): ProviderLogFields {
  return {
    ...(error.status !== undefined && { status: error.status }),
    ...(error.code !== undefined && { code: error.code }),
    ...(error.subcode !== undefined && { subcode: error.subcode }),
    ...(error.traceId !== undefined && { fbtrace_id: error.traceId }),
  };
}

/**
 * `whatsapp.welcome`: plantilla de bienvenida a un lead de landing o Lead Ads (spec 006,
 * sección 3). `onLeadCreated` solo la encola con la bienvenida configurada y teléfono.
 * - Ya hay un `whatsapp.welcome.succeeded`: no reenvía (reintento tras un éxito).
 * - Sin teléfono: `skipped` (`no_phone`); sin consentimiento `contact` vigente (o sin
 *   documento de consentimiento): `skipped` (`no_consent`). En ambos casos no llama al BSP.
 * - Envío y registro con `deliverWhatsapp`: éxito en un lote, destinatario rechazado
 *   `skipped`, 5xx/429/red `failed` con reintento, otro error del BSP `failed` sin él, y
 *   `succeeded` con `not_recorded` si el lote falla tras enviar.
 */
export function createWhatsappWelcomeHandler(
  deps: LeadTaskDeps & { whatsapp: () => WhatsappWelcomeSender | null },
): LeadTaskHandler {
  const action = "whatsapp.welcome";
  const run = taskRunner(action, deps);
  return async (payload) => {
    const loaded = await run.load(payload);
    if (loaded === undefined) return;
    const { leadId, data } = loaded;

    const lead = TaskLead.safeParse(data);
    if (!lead.success) return run.record(leadId, "failed", "invalid_lead");

    if (await deps.store.hasEvent(leadId, taskEventType(action, "succeeded"))) {
      deps.log.info("whatsapp.welcome: ya enviada, no se reenvía", { action, leadId });
      return;
    }

    const sender = deps.whatsapp();
    if (sender === null) return run.record(leadId, "skipped", "not_configured");
    const to = lead.data.contact.phoneE164;
    if (to === undefined) return run.record(leadId, "skipped", "no_phone");

    const consentData = await deps.store.loadConsent(lead.data.consentId);
    const consent = consentData === null ? null : TaskConsent.safeParse(consentData);
    if (
      consent?.success !== true ||
      consent.data.withdrawnAt !== undefined ||
      !consent.data.purposes.includes("contact")
    ) {
      return run.record(leadId, "skipped", "no_consent");
    }

    const { template } = sender;
    await deliverWhatsapp(run, deps, leadId, {
      send: () =>
        sender.adapter.sendTemplate({
          to,
          name: template.name,
          language: template.language,
          bodyParams: [welcomeFirstName(lead.data.contact.name, template.fallbackName)],
        }),
      message: (messageId, sentAt) => ({
        messageId,
        direction: "out",
        author: "automation",
        type: "template",
        templateName: template.name,
        at: sentAt,
        status: "sent",
        statusAt: sentAt,
      }),
      succeeded: (detail) => run.event("succeeded", detail),
    });
  };
}

/** Lo que cambia entre los envíos de WhatsApp de las tareas. */
interface WhatsappDelivery {
  /** Llama al adaptador. Lanza `WhatsappSendError` u otro error. */
  send: () => Promise<{ messageId: string }>;
  /** Saliente para `messages/` (`author: "automation"`). */
  message: (messageId: string, sentAt: Date) => LeadMessage;
  /** Evento `succeeded`; `detail` es `not_recorded` si el lote falló tras enviar. */
  succeeded: (detail?: string) => LeadEvent;
}

/**
 * Envío de WhatsApp de una tarea y su registro (spec 006, secciones 3 y 4):
 * - Éxito: índice `waOutbound/`, saliente en `messages/` y evento `succeeded` en un lote.
 * - Destinatario rechazado (sin WhatsApp, no permitido o `to` inválido): `skipped` con
 *   el código, sin reintento.
 * - 5xx, 429, límite de ritmo, red o timeout: `failed` y re-lanza (Cloud Tasks reintenta).
 * - Otro error del BSP: `failed` sin reintento. Error inesperado: `failed` y re-lanza.
 * - Si el envío salió pero el lote falla, no re-lanza: un reintento reenviaría el mensaje.
 *   Lo deja en el log (con el `wamid`) e intenta el evento `succeeded` con
 *   `detail: "not_recorded"`.
 */
async function deliverWhatsapp(
  run: TaskRunner,
  deps: LeadTaskDeps,
  leadId: string,
  delivery: WhatsappDelivery,
): Promise<void> {
  let messageId: string;
  try {
    ({ messageId } = await delivery.send());
  } catch (error) {
    if (error instanceof WhatsappSendError) {
      const extra = whatsappLogFields(error);
      if (error.recipientRejected) return run.record(leadId, "skipped", error.detail, extra);
      await run.record(leadId, "failed", error.detail, extra);
      if (error.transient) throw error;
      return;
    }
    await run.record(leadId, "failed", errorDetail(error));
    throw error;
  }

  const sentAt = deps.now();
  const event = delivery.succeeded();
  try {
    await deps.store.saveWhatsappOutbound(leadId, {
      message: delivery.message(messageId, sentAt),
      index: {
        leadId,
        sentAt,
        expiresAt: new Date(sentAt.getTime() + WHATSAPP_OUTBOUND_TTL_MS),
      },
      eventId: deps.newId(),
      event,
    });
  } catch (error) {
    deps.log.error(`${run.action}: enviado pero no registrado`, {
      action: run.action,
      leadId,
      wamid: messageId,
      detail: errorDetail(error),
    });
    try {
      await deps.store.addEvent(leadId, deps.newId(), delivery.succeeded("not_recorded"));
    } catch {
      // Sin evento: el log de arriba es la única traza; no se reintenta el envío.
    }
    return;
  }
  run.log(leadId, "succeeded", event.detail, { wamid: messageId });
}

/** Adaptador y textos del aviso de privacidad, con los secretos ya resueltos. */
export interface WhatsappPrivacyNoticeSender {
  adapter: Pick<WhatsappBspAdapter, "sendText">;
  /** Aviso del pack, `brand.domain` y slug de la política (`PrivacyNoticeSource`). */
  notice: PrivacyNoticeSource;
  /** `marketPack.legalTexts.version`: queda en el evento `succeeded`. */
  textVersion: string;
}

/** Campos del lead que usa el aviso de privacidad. */
const PrivacyNoticeLead = Lead.pick({ contact: true, whatsapp: true });

/**
 * `whatsapp.privacyNotice`: aviso de privacidad del pack al viajero que escribió primero
 * por WhatsApp (spec 006, sección 4). `onLeadCreated` solo la encola para
 * `source: "whatsapp"` con el envío configurado.
 * - Ya hay un `whatsapp.privacyNotice.succeeded`: no reenvía (reintento tras un éxito).
 * - Sin teléfono: `skipped` (`no_phone`); ventana de 24 h cerrada (`isServiceWindowOpen`):
 *   `skipped` (`window_closed`). En ambos casos no llama al BSP.
 * - Envía `legalTexts.privacyNotice` y el enlace a la política (`buildWhatsappPrivacyNotice`)
 *   con `sendText`. El evento `succeeded` lleva `textVersion` y, sin `brand.domain`,
 *   `detail: "no_privacy_url"`. Errores: como la bienvenida (`deliverWhatsapp`).
 * - No es una respuesta al viajero: no toca `sla.firstResponseAt` ni el estado del lead.
 */
export function createWhatsappPrivacyNoticeHandler(
  deps: LeadTaskDeps & { whatsapp: () => WhatsappPrivacyNoticeSender | null },
): LeadTaskHandler {
  const action = "whatsapp.privacyNotice";
  const run = taskRunner(action, deps);
  return async (payload) => {
    const loaded = await run.load(payload);
    if (loaded === undefined) return;
    const { leadId, data } = loaded;

    const lead = PrivacyNoticeLead.safeParse(data);
    if (!lead.success) return run.record(leadId, "failed", "invalid_lead");

    if (await deps.store.hasEvent(leadId, taskEventType(action, "succeeded"))) {
      deps.log.info("whatsapp.privacyNotice: ya enviado, no se reenvía", { action, leadId });
      return;
    }

    const sender = deps.whatsapp();
    if (sender === null) return run.record(leadId, "skipped", "not_configured");
    const to = lead.data.contact.phoneE164;
    if (to === undefined) return run.record(leadId, "skipped", "no_phone");
    if (!isServiceWindowOpen(lead.data.whatsapp?.lastInboundAt, deps.now())) {
      return run.record(leadId, "skipped", "window_closed");
    }

    const notice = buildWhatsappPrivacyNotice(sender.notice);
    await deliverWhatsapp(run, deps, leadId, {
      send: () => sender.adapter.sendText({ to, text: notice.text }),
      message: (messageId, sentAt) => ({
        messageId,
        direction: "out",
        author: "automation",
        type: "text",
        text: notice.text.slice(0, LEAD_MESSAGE_TEXT_MAX),
        at: sentAt,
        status: "sent",
        statusAt: sentAt,
      }),
      succeeded: (detail = notice.detail) => ({
        ...run.event("succeeded", detail),
        textVersion: sender.textVersion,
      }),
    });
  };
}

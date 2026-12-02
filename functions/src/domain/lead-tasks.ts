// Reglas puras de la orquestación tras crear un lead (docs/specs/003-on-lead-created.md):
// qué tareas se encolan, con qué ID de idempotencia y qué evento registra cada resultado.
import {
  Lead,
  LeadEventDetail,
  type LeadSource,
  type LeadTaskAction,
  type LeadTaskEventType,
  type LeadTaskOutcome,
} from "@tla/shared";

export type { LeadTaskAction, LeadTaskEventType, LeadTaskOutcome };

/** Actor de los eventos que registran las tareas (el mismo que el de `created`). */
export const LEAD_TASK_ACTOR = "system";

/** Parte de la configuración resuelta que decide qué tareas están activas. */
export interface LeadTasksConfig {
  channels: { meta: { pixelId: string } };
  /**
   * La instancia puede enviar la bienvenida de WhatsApp: BSP con adaptador, `cloudApi`
   * con `phoneNumberId` y `templates.welcome`. Lo calcula quien conoce los adaptadores
   * (`whatsappWelcomeSettings` en `integrations/whatsapp`); por defecto, `false`.
   */
  whatsappWelcome?: boolean;
  /**
   * La instancia puede enviar texto por WhatsApp (aviso de privacidad): BSP con adaptador
   * y `cloudApi` con `phoneNumberId`; no depende de las plantillas. Lo calcula
   * `whatsappSendSettings` en `integrations/whatsapp`; por defecto, `false`.
   */
  whatsappPrivacyNotice?: boolean;
}

/** Lo que se lee del lead recién creado para decidir sus tareas. */
export interface LeadTaskTarget {
  source: LeadSource;
  contact: { phoneE164?: string | undefined };
}

/** Orígenes que reciben la bienvenida de WhatsApp. En `whatsapp` el viajero ya escribió. */
export const WHATSAPP_WELCOME_SOURCES: readonly LeadSource[] = ["landing", "meta_lead_ad"];

/** Orígenes que reciben el aviso de privacidad por WhatsApp: no han visto ningún formulario. */
export const WHATSAPP_PRIVACY_NOTICE_SOURCES: readonly LeadSource[] = ["whatsapp"];

const LeadTaskTargetSchema = Lead.pick({ source: true, contact: true });

/** `source` y `contact` del documento del lead, o `undefined` si no es un lead válido. */
export function leadTaskTarget(data: unknown): LeadTaskTarget | undefined {
  const parsed = LeadTaskTargetSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Acciones activas para la instancia y el lead, en orden de encolado:
 * - `crm.upsert`: siempre (`channels.crm` es obligatorio).
 * - `agency.notify`: siempre (el handler decide si hay canal).
 * - `meta.capi.lead`: solo con `channels.meta.pixelId`.
 * - `whatsapp.welcome`: con `whatsappWelcome`, si el lead tiene teléfono y viene de
 *   `landing` o `meta_lead_ad`. El consentimiento `contact` lo comprueba el handler
 *   (`skipped`, `no_consent`), que es quien lee `consents/`. Sin lead, no se activa.
 * - `whatsapp.privacyNotice`: con `whatsappPrivacyNotice`, si el lead viene de `whatsapp`
 *   (nunca de `landing` ni `meta_lead_ad`, que ya vieron el aviso junto al formulario). La
 *   ventana de 24 h y el teléfono los comprueba el handler. Sin lead, no se activa.
 */
export function activeLeadTasks(config: LeadTasksConfig, lead?: LeadTaskTarget): LeadTaskAction[] {
  const actions: LeadTaskAction[] = ["crm.upsert", "agency.notify"];
  if (config.channels.meta.pixelId.trim() !== "") actions.push("meta.capi.lead");
  if (
    config.whatsappWelcome === true &&
    lead !== undefined &&
    WHATSAPP_WELCOME_SOURCES.includes(lead.source) &&
    lead.contact.phoneE164 !== undefined &&
    lead.contact.phoneE164 !== ""
  ) {
    actions.push("whatsapp.welcome");
  }
  if (
    config.whatsappPrivacyNotice === true &&
    lead !== undefined &&
    WHATSAPP_PRIVACY_NOTICE_SOURCES.includes(lead.source)
  ) {
    actions.push("whatsapp.privacyNotice");
  }
  return actions;
}

const TASK_ID_PART = /^[A-Za-z0-9_-]+$/;

/**
 * ID de idempotencia de la tarea en Cloud Tasks (solo letras, dígitos, `-` y `_`):
 * `crm.upsert` + `L1` → `crm-upsert-L1`. El mismo lead produce siempre el mismo ID,
 * así que reencolarlo no duplica la tarea.
 */
export function taskIdFor(action: LeadTaskAction, leadId: string): string {
  if (!TASK_ID_PART.test(leadId)) {
    throw new Error("leadId inválido para un ID de tarea: solo letras, dígitos, - y _");
  }
  return `${action.replaceAll(".", "-")}-${leadId}`;
}

/** Tipo de evento del resultado de una tarea: `<acción>.<resultado>`. */
export function taskEventType(action: LeadTaskAction, outcome: LeadTaskOutcome): LeadTaskEventType {
  return `${action}.${outcome}`;
}

/**
 * `detail` de un evento `failed`: el nombre del error si es un código válido
 * (p. ej. `TypeError`); si no, `Error`. Nunca el mensaje, que puede llevar datos personales.
 */
export function errorDetail(error: unknown): string {
  const name = error instanceof Error ? error.name : undefined;
  return name !== undefined && LeadEventDetail.safeParse(name).success ? name : "Error";
}

/**
 * Antigüedad máxima del evento de alta para encolar. Cloud Tasks solo deduplica un ID
 * durante ~1 hora tras ejecutar la tarea: un reintento posterior podría duplicarla.
 */
export const LEAD_CREATED_MAX_AGE_MS = 50 * 60 * 1000;

/** `true` si el evento es demasiado antiguo para encolar sin riesgo de duplicados. */
export function isStaleLeadCreatedEvent(
  eventTime: Date,
  now: Date,
  maxAgeMs: number = LEAD_CREATED_MAX_AGE_MS,
): boolean {
  return now.getTime() - eventTime.getTime() > maxAgeMs;
}

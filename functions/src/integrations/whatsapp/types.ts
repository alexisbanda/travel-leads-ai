// Contrato del adaptador de BSP de WhatsApp (spec 006, «Contratos»; ADR 0007).
import type { WhatsappEvent } from "@tla/shared";

/** Cabeceras de la petición con el nombre en minúsculas. */
export type WhatsappWebhookHeaders = Record<string, string | undefined>;

/**
 * Adaptador de un BSP de WhatsApp. El webhook solo habla con esta interfaz: cada BSP
 * verifica su firma y normaliza sus entregas a `WhatsappEvent`.
 *
 * Envío: `sendTemplate` (bienvenida, #80) y `sendText` (aviso de privacidad, #81).
 */
export interface WhatsappBspAdapter {
  /** Comprueba la firma de la entrega sobre el cuerpo crudo. Nunca lanza. */
  verifySignature(rawBody: Buffer, headers: WhatsappWebhookHeaders): boolean;
  /**
   * Convierte el JSON de una entrega en eventos normalizados y validados. Lanza
   * `WhatsappDeliveryShapeError` si el JSON no tiene la forma esperada.
   */
  parseDelivery(body: unknown): WhatsappEvent[];
  /**
   * Envía una plantilla aprobada con parámetros de cuerpo `{{1}}`, `{{2}}`… en orden.
   * `to` es el teléfono en E.164, con o sin `+`. Devuelve el ID del mensaje del BSP
   * (`wamid`). Lanza `WhatsappSendError` en cualquier fallo.
   */
  sendTemplate(input: WhatsappTemplateMessage): Promise<{ messageId: string }>;
  /**
   * Envía un texto libre (con vista previa de enlaces). Solo dentro de la ventana de 24 h:
   * quien llama lo comprueba antes con `isServiceWindowOpen` (spec 006, sección 5). `to`
   * es el teléfono en E.164, con o sin `+`. Devuelve el ID del mensaje del BSP (`wamid`).
   * Lanza `WhatsappSendError` en cualquier fallo.
   */
  sendText(input: WhatsappTextMessage): Promise<{ messageId: string }>;
}

/** Texto libre a enviar dentro de la ventana de 24 h. */
export interface WhatsappTextMessage {
  to: string;
  text: string;
}

/** Plantilla a enviar: nombre y código de idioma en el BSP, y parámetros del cuerpo. */
export interface WhatsappTemplateMessage {
  to: string;
  name: string;
  language: string;
  bodyParams: string[];
}

/**
 * Tipo de fallo de un envío:
 * - `status`: el BSP respondió con un HTTP no 2xx (`status` y, si lo trae, `code` del BSP);
 * - `network` / `timeout`: sin respuesta;
 * - `invalid_response`: 2xx sin ID de mensaje;
 * - `not_configured`: faltan el ID del número o el token (no se llega a llamar al BSP);
 * - `invalid_recipient`: `to` no es un teléfono E.164 (no se llega a llamar al BSP).
 */
export type WhatsappSendErrorKind =
  "status" | "network" | "timeout" | "invalid_response" | "not_configured" | "invalid_recipient";

export interface WhatsappSendErrorInfo {
  status?: number;
  /** Código de error del BSP (en Meta, `error.code`, p. ej. 131030). */
  code?: number;
  /** Subcódigo del BSP (en Meta, `error.error_subcode`). */
  subcode?: number;
  /** ID de traza del BSP para soporte (en Meta, `error.fbtrace_id`). */
  traceId?: string;
  /** El BSP rechazó al destinatario (sin WhatsApp o no permitido). */
  recipientRejected?: boolean;
  /** El BSP limitó el ritmo de envíos (aunque responda 4xx): reintentable. */
  rateLimited?: boolean;
}

/**
 * Fallo al enviar por WhatsApp. Nunca lleva el teléfono, el texto ni el token.
 *
 * - `transient`: conviene reintentar (HTTP 5xx, 429, límite de ritmo del BSP, red o timeout). Si es `false`, el
 *   fallo es permanente y reintentar no sirve.
 * - `recipientRejected`: permanente porque el destinatario no es válido (sin WhatsApp o
 *   no permitido en el número de prueba) o `to` no es un E.164. La spec 006 lo registra
 *   como `skipped`, no como `failed`.
 * - `detail`: código corto para el evento del lead y los logs: `whatsapp_<code>` si el
 *   BSP dio código, `whatsapp_http_<status>` si no, o `whatsapp_<kind>`.
 */
export class WhatsappSendError extends Error {
  override name = "WhatsappSendError";
  readonly detail: string;
  readonly transient: boolean;
  readonly recipientRejected: boolean;
  readonly status?: number;
  readonly code?: number;
  readonly subcode?: number;
  readonly traceId?: string;

  constructor(
    readonly kind: WhatsappSendErrorKind,
    info: WhatsappSendErrorInfo = {},
  ) {
    const detail =
      kind !== "status"
        ? `whatsapp_${kind}`
        : info.code !== undefined
          ? `whatsapp_${info.code}`
          : `whatsapp_http_${info.status ?? 0}`;
    super(detail);
    this.detail = detail;
    this.transient =
      kind === "network" ||
      kind === "timeout" ||
      (kind === "status" &&
        info.status !== undefined &&
        (info.status >= 500 || info.status === 429 || info.rateLimited === true));
    this.recipientRejected =
      kind === "invalid_recipient" || (!this.transient && info.recipientRejected === true);
    if (info.status !== undefined) this.status = info.status;
    if (info.code !== undefined) this.code = info.code;
    if (info.subcode !== undefined) this.subcode = info.subcode;
    if (info.traceId !== undefined) this.traceId = info.traceId;
  }
}

/**
 * La entrega no tiene la forma esperada. El mensaje nunca incluye datos del cuerpo
 * (teléfonos, nombres o textos del viajero).
 */
export class WhatsappDeliveryShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsappDeliveryShapeError";
  }
}

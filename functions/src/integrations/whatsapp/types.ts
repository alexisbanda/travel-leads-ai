// Contrato del adaptador de BSP de WhatsApp (spec 006, «Contratos»; ADR 0007).
import type { WhatsappEvent } from "@tla/shared";

/** Cabeceras de la petición con el nombre en minúsculas. */
export type WhatsappWebhookHeaders = Record<string, string | undefined>;

/**
 * Adaptador de un BSP de WhatsApp. El webhook solo habla con esta interfaz: cada BSP
 * verifica su firma y normaliza sus entregas a `WhatsappEvent`.
 *
 * El envío (`sendTemplate` y `sendText`) llega en #80 y #81; aquí solo hay recepción.
 */
export interface WhatsappBspAdapter {
  /** Comprueba la firma de la entrega sobre el cuerpo crudo. Nunca lanza. */
  verifySignature(rawBody: Buffer, headers: WhatsappWebhookHeaders): boolean;
  /**
   * Convierte el JSON de una entrega en eventos normalizados y validados. Lanza
   * `WhatsappDeliveryShapeError` si el JSON no tiene la forma esperada.
   */
  parseDelivery(body: unknown): WhatsappEvent[];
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

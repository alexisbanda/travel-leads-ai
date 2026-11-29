// Fábrica de adaptadores de BSP de WhatsApp (ADR 0007). Solo `meta_cloud` está implementado.
import type { ResolvedInstanceConfig, WhatsappTemplateRef } from "@tla/shared";
import { createMetaCloudAdapter, type MetaCloudAdapterDeps } from "./meta-cloud.js";
import type { WhatsappBspAdapter } from "./types.js";

export * from "./types.js";
export {
  createMetaCloudAdapter,
  parseMetaCloudDelivery,
  META_SIGNATURE_HEADER,
  META_RECIPIENT_REJECTED_CODES,
  META_RATE_LIMIT_CODES,
  metaCloudRecipient,
} from "./meta-cloud.js";

/** BSP configurado en `channels.whatsapp.bsp`. */
export type WhatsappBsp = ResolvedInstanceConfig["channels"]["whatsapp"]["bsp"];

/** Dependencias de los adaptadores: secretos ya resueltos, nunca leídos de variables globales. */
export type WhatsappBspAdapterDeps = MetaCloudAdapterDeps;

/** BSP con adaptador. Sirve para decidir si el webhook de WhatsApp está activo. */
export function hasWhatsappBspAdapter(bsp: WhatsappBsp): bsp is "meta_cloud" {
  return bsp === "meta_cloud";
}

/** Devuelve el adaptador del BSP. Lanza para los BSP sin adaptador. */
export function createWhatsappBspAdapter(
  bsp: WhatsappBsp,
  deps: WhatsappBspAdapterDeps,
): WhatsappBspAdapter {
  if (bsp === "meta_cloud") return createMetaCloudAdapter(deps);
  throw new Error(`BSP de WhatsApp sin adaptador: ${bsp}`);
}

/** Parte de `channels.whatsapp` que usa la bienvenida (`whatsapp.welcome`). */
export interface WhatsappWelcomeConfig {
  bsp: WhatsappBsp;
  cloudApi?: { phoneNumberId: string; accessTokenSecret: string } | undefined;
  templates?: { welcome?: WhatsappTemplateRef | undefined } | undefined;
}

/** Lo que necesita la tarea `whatsapp.welcome` para enviar. */
export interface WhatsappWelcomeSettings {
  bsp: "meta_cloud";
  phoneNumberId: string;
  accessTokenSecret: string;
  template: WhatsappTemplateRef;
}

/**
 * Ajustes de la bienvenida si la instancia puede enviarla: BSP con adaptador, `cloudApi`
 * con `phoneNumberId` (vacío solo en draft) y `templates.welcome`. Si no, `undefined` y la
 * tarea no se encola (spec 006, sección 3).
 */
export function whatsappWelcomeSettings(
  whatsapp: WhatsappWelcomeConfig,
): WhatsappWelcomeSettings | undefined {
  const { bsp, cloudApi } = whatsapp;
  const template = whatsapp.templates?.welcome;
  if (!hasWhatsappBspAdapter(bsp) || cloudApi === undefined || template === undefined) {
    return undefined;
  }
  const phoneNumberId = cloudApi.phoneNumberId.trim();
  if (phoneNumberId === "") return undefined;
  return { bsp, phoneNumberId, accessTokenSecret: cloudApi.accessTokenSecret, template };
}

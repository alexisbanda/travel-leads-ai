// Fábrica de adaptadores de BSP de WhatsApp (ADR 0007). Solo `meta_cloud` está implementado.
import type { ResolvedInstanceConfig } from "@tla/shared";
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

// Ventana de servicio de 24 h de WhatsApp (docs/specs/006-whatsapp-ingesta.md, sección 5):
// fuera de ella solo se envían plantillas, nunca texto libre.

/** Duración de la ventana de servicio: 24 h desde el último mensaje del viajero. */
export const WHATSAPP_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * `true` si se puede enviar texto libre: han pasado menos de 24 h desde
 * `lastInboundAt` (`lead.whatsapp.lastInboundAt`, hora del BSP). Con 24 h o más, sin
 * `lastInboundAt` o con una fecha inválida, `false`.
 */
export function isServiceWindowOpen(lastInboundAt: Date | undefined, now: Date): boolean {
  if (lastInboundAt === undefined) return false;
  const from = lastInboundAt.getTime();
  if (Number.isNaN(from) || Number.isNaN(now.getTime())) return false;
  return now.getTime() - from < WHATSAPP_SERVICE_WINDOW_MS;
}

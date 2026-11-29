// Orden de los estados de un saliente de WhatsApp (docs/specs/006-whatsapp-ingesta.md,
// sección 2): `sent < delivered < read`; `failed` es terminal.
import type { WhatsappDeliveryStatus } from "@tla/shared";

const RANK = { sent: 0, delivered: 1, read: 2 } as const satisfies Record<
  Exclude<WhatsappDeliveryStatus, "failed">,
  number
>;

/**
 * `true` si `next` debe sustituir al estado guardado (`current`):
 * - sin estado guardado, cualquiera avanza;
 * - `failed` es terminal: nada lo sobrescribe;
 * - `failed` llega desde `sent` o `delivered`, no tras `read` (el mensaje ya se leyó);
 * - en `sent < delivered < read`, solo avanza un estado posterior (un estado igual o
 *   anterior que llega fuera de orden no retrocede).
 */
export function shouldAdvanceStatus(
  current: WhatsappDeliveryStatus | undefined,
  next: WhatsappDeliveryStatus,
): boolean {
  if (current === undefined) return true;
  if (current === "failed") return false;
  if (next === "failed") return current !== "read";
  return RANK[next] > RANK[current];
}

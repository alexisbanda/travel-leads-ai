import { describe, expect, it } from "vitest";
import type { WhatsappDeliveryStatus } from "@tla/shared";
import { shouldAdvanceStatus } from "./whatsapp-status.js";

describe("shouldAdvanceStatus", () => {
  // Tabla completa: estado guardado × estado nuevo.
  it.each<[WhatsappDeliveryStatus | undefined, WhatsappDeliveryStatus, boolean]>([
    [undefined, "sent", true],
    [undefined, "delivered", true],
    [undefined, "read", true],
    [undefined, "failed", true],
    ["sent", "sent", false],
    ["sent", "delivered", true],
    ["sent", "read", true],
    ["sent", "failed", true],
    ["delivered", "sent", false],
    ["delivered", "delivered", false],
    ["delivered", "read", true],
    ["delivered", "failed", true],
    ["read", "sent", false],
    ["read", "delivered", false],
    ["read", "read", false],
    ["read", "failed", false],
    ["failed", "sent", false],
    ["failed", "delivered", false],
    ["failed", "read", false],
    ["failed", "failed", false],
  ])("%s → %s: %s", (current, next, expected) => {
    expect(shouldAdvanceStatus(current, next)).toBe(expected);
  });

  it("fuera de orden: read y después delivered → sigue read", () => {
    let status: WhatsappDeliveryStatus | undefined = "sent";
    for (const next of ["read", "delivered", "sent"] as const) {
      if (shouldAdvanceStatus(status, next)) status = next;
    }
    expect(status).toBe("read");
  });
});

import { describe, expect, it } from "vitest";
import { welcomeFirstName } from "./whatsapp-welcome.js";

// Valores ficticios de prueba.
const FALLBACK = "viajero";
const PHONE = "+10000000000"; // hardcoding-ok: teléfono ficticio de prueba

describe("welcomeFirstName", () => {
  it.each([
    ["Ana María Pérez", "Ana"],
    ["  Zoë  ", "Zoë"],
    ["José\tLuis", "José"],
    ["O'Neil Test", "O'Neil"],
  ])("%j → %j", (name, expected) => {
    expect(welcomeFirstName(name, FALLBACK)).toBe(expected);
  });

  it.each([undefined, "", "   ", PHONE, "12345", "- Ana"])("%j → fallbackName", (name) => {
    expect(welcomeFirstName(name, ` ${FALLBACK} `)).toBe(FALLBACK);
  });
});

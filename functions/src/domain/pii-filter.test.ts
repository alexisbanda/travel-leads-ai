import type { MarketPiiFilter } from "@tla/shared";
import { describe, expect, it } from "vitest";
import { createPiiFilter, normalizeForMatch, passesLuhn, PII_PLACEHOLDERS } from "./pii-filter.js";

// Región y datos ficticios de prueba: el motor nunca fija la región ni los
// formatos de documento; los recibe de la configuración resuelta.
const REGION = "ES";
const MARKET: MarketPiiFilter = {
  idDocumentPatterns: [{ id: "doc-prueba", pattern: String.raw`\d{8}[\s-]?[A-Z]` }],
  sensitiveTopics: {
    health: ["silla de ruedas", "estoy embarazada"],
    minorsAlone: ["menor no acompañado"],
  },
};

const filter = createPiiFilter({ phoneRegion: REGION, market: MARKET });

describe("filtro de PII: datos de contacto", () => {
  it("sustituye teléfono y correo (ejemplo del issue)", () => {
    const result = filter("Mi número es +99 000 000 001 y mi correo qa@example.test");
    expect(result.text).toBe("Mi número es [TELEFONO] y mi correo [EMAIL]");
    expect(result.redactions).toEqual({ phone: 1, email: 1 });
    expect(result.handoff).toBeUndefined();
  });

  it.each([
    [
      "nacional con espacios",
      "llámame al 600 00 00 00 por la tarde",
      "llámame al [TELEFONO] por la tarde",
    ],
    ["nacional con guiones", "mi móvil: 600-000-000.", "mi móvil: [TELEFONO]."],
    ["nacional sin separadores", "600000000", "[TELEFONO]"],
    ["con prefijo 00", "escribe al 0099 123 456 789", "escribe al [TELEFONO]"],
    ["con paréntesis", "tel (0099) 123 456 789", "tel [TELEFONO]"],
  ])("teléfono %s", (_case, input, expected) => {
    expect(filter(input).text).toBe(expected);
  });

  it("sustituye varios correos y cuenta cada uno", () => {
    const result = filter("uno@example.test, Dos.Apellido+viaje@sub.example.test");
    expect(result.text).toBe("[EMAIL], [EMAIL]");
    expect(result.redactions).toEqual({ email: 2 });
  });

  it("sustituye IBAN con y sin espacios", () => {
    expect(filter("IBAN ZZ00 1234 5678 9012 3456 7890").text).toBe("IBAN [IBAN]");
    expect(filter("cuenta zz0012345678901234567890").text).toBe("cuenta [IBAN]");
  });

  it("sustituye tarjetas que pasan Luhn y deja otras secuencias largas a las demás reglas", () => {
    expect(filter("pago con 4111 1111 1111 1111").text).toBe("pago con [TARJETA]");
    expect(filter("pago con 4111-1111-1111-1111").redactions).toEqual({ card: 1 });
  });

  it("sustituye documentos de identidad con los patrones del pack", () => {
    const result = filter("mi documento es 00000000-T y el de mi pareja 00000001t");
    expect(result.text).toBe("mi documento es [DOCUMENTO] y el de mi pareja [DOCUMENTO]");
    expect(result.redactions).toEqual({ id_document: 2 });
  });

  it("sin patrones de documento en el pack, no inventa ninguno", () => {
    const noDocs = createPiiFilter({
      phoneRegion: REGION,
      market: { ...MARKET, idDocumentPatterns: [] },
    });
    expect(noDocs("ref ABC").text).toBe("ref ABC");
  });
});

describe("filtro de PII: texto sin datos personales", () => {
  it.each([
    "Somos 2 adultos y 1 niño",
    "Queremos viajar en 2027-03, unos 10 días",
    "Del 15/03/2027 al 25/03/2027",
    "Presupuesto de 1500-2000 por persona",
    "Presupuesto entre 1500 y 2000",
    "Vi que el viaje sale desde 1.890 por persona",
    "¿El día 3 hay 2 h de bus a las 10:30?",
    "Código de campaña EJEMPLO-01",
  ])("no altera «%s»", (input) => {
    const result = filter(input);
    expect(result.text).toBe(input);
    expect(result.redactions).toEqual({});
    expect(result.handoff).toBeUndefined();
  });
});

describe("filtro de PII: temas sensibles", () => {
  it("detecta salud sin distinguir mayúsculas ni tildes", () => {
    const result = filter("Mi madre va en SILLA DE RUEDAS, ¿es accesible?");
    expect(result.handoff).toEqual({ reason: "sensitive_topic", topics: ["health"] });
  });

  it("detecta menores que viajan solos", () => {
    const result = filter("Es un menor no acompanado de 15 años");
    expect(result.handoff).toEqual({ reason: "sensitive_topic", topics: ["minors_alone"] });
  });

  it("devuelve todos los temas detectados y enmascara igualmente", () => {
    const result = filter("Estoy embarazada y viaja un menor no acompañado, mi tel 600 00 00 00");
    expect(result.handoff?.topics).toEqual(["health", "minors_alone"]);
    expect(result.text).toContain(PII_PLACEHOLDERS.phone);
  });

  it("compara frases completas, no trozos de palabra", () => {
    const strict = createPiiFilter({
      phoneRegion: REGION,
      market: { ...MARKET, sensitiveTopics: { health: ["vih"], minorsAlone: ["solo"] } },
    });
    expect(strict("Quiero vivir la selva").handoff).toBeUndefined();
    expect(strict("¿Hay consolidado de vuelos?").handoff).toBeUndefined();
    expect(strict("Tengo VIH").handoff?.topics).toEqual(["health"]);
  });
});

describe("utilidades", () => {
  it("normalizeForMatch quita tildes, mayúsculas y espacios de más", () => {
    expect(normalizeForMatch("  Menor  NO acompañado ")).toBe("menor no acompanado");
  });

  it("passesLuhn", () => {
    expect(passesLuhn("4111 1111 1111 1111")).toBe(true);
    expect(passesLuhn("4111 1111 1111 1112")).toBe(false);
    expect(passesLuhn("")).toBe(false);
  });
});

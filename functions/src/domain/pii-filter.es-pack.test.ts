// Prueba del filtro con el pack de mercado `es` real, no con datos de prueba.
//
// Es la única excepción a «el motor no importa packs de país»: el código del
// motor nunca lo hace (recibe el pack por la configuración resuelta), pero
// este test necesita los patrones y las frases reales, y no puede vivir en
// `packages/markets` porque ese paquete no puede depender de `functions`.
// `@tla/markets` es solo devDependency de `functions`: el build
// (tsconfig.build.json) excluye los tests y el despliegue no lo usa.
//
// Datos ficticios: documentos todo ceros e IBAN de ejemplo del estándar.
import { es } from "@tla/markets";
import { describe, expect, it } from "vitest";
import { createPiiFilter } from "./pii-filter.js";

const market = es.piiFilter;
if (!market) throw new Error("el pack es debe definir piiFilter");
const filter = createPiiFilter({ phoneRegion: es.phoneDefaultRegion, market });

describe("filtro de PII con el pack es: documentos", () => {
  it.each([
    ["DNI", "mi documento es 00000000T", "mi documento es [DOCUMENTO]"],
    ["DNI con guion", "mi documento es 00000000-T", "mi documento es [DOCUMENTO]"],
    ["NIE", "NIE X0000000T, gracias", "NIE [DOCUMENTO], gracias"],
    ["NIE con guiones", "NIE X-0000000-T", "NIE [DOCUMENTO]"],
    ["pasaporte", "pasaporte PAA000000", "pasaporte [DOCUMENTO]"],
  ])("enmascara %s", (_case, input, expected) => {
    const result = filter(input);
    expect(result.text).toBe(expected);
    expect(result.redactions).toEqual({ id_document: 1 });
  });

  it("no confunde una fecha compacta seguida de una palabra con un DNI", () => {
    const result = filter("pedido 20270315 a nombre");
    expect(result.text).toBe("pedido 20270315 a nombre");
    expect(result.redactions).toEqual({});
  });

  it("IBAN con mod-97 o con errata, sin comerse texto", () => {
    expect(filter("IBAN ES91 2100 0418 4502 0005 1332").text).toBe("IBAN [IBAN]");
    expect(filter("IBAN ES91 2100 0418 4502 0005 1333 (con errata)").text).toBe(
      "IBAN [IBAN] (con errata)",
    );
    expect(filter("Es12 personas").text).toBe("Es12 personas");
    expect(filter("ES91 2100 0418 4502 0005 1332 gracias").text).toBe("[IBAN] gracias");
  });
});

describe("filtro de PII con el pack es: salud", () => {
  it.each([
    "¿Es accesible para personas con discapacidad?",
    "¿Hay opciones para alérgicos al marisco?",
    "¿Se puede ir en silla de ruedas por el casco antiguo?",
    "¿Es recomendable viajar durante el embarazo?",
    "¿Hay restaurantes para celíacos?",
    "¿El hotel tiene habitaciones adaptadas?",
    "¿Se puede pedir silla de ruedas en el aeropuerto?",
  ])("una pregunta general no deriva: «%s»", (input) => {
    expect(filter(input).handoff).toBeUndefined();
  });

  it.each([
    "Mi madre va en silla de ruedas",
    "Tengo alergia al marisco",
    "Mi padre tiene una discapacidad",
    "Estoy embarazada de cinco meses",
    "Llevo marcapasos, ¿puedo volar?",
    "Mi hijo es alérgico al marisco",
    "Mi hija tiene alergia a los frutos secos",
    "Mi madre está en silla de ruedas",
    "Necesito silla de ruedas en el aeropuerto",
    "Mi padre tiene marcapasos",
    "Tengo marcapasos",
    "Mi padre está en diálisis",
    "Mi madre está en quimioterapia",
    "Mi hijo tiene discapacidad intelectual",
    "Tengo un 65% de discapacidad",
    "Estoy de 5 meses de embarazo",
    "Mi mujer es diabética",
    "Mi hijo es celíaco",
    "Mi madre está enferma",
    "Soy epiléptico",
  ])("los datos de salud de una persona concreta derivan: «%s»", (input) => {
    expect(filter(input).handoff).toEqual({ reason: "sensitive_topic", topics: ["health"] });
  });
});

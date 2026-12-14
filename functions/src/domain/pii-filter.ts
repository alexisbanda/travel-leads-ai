import { findPhoneNumbersInText, type CountryCode } from "libphonenumber-js";
import type { MarketPiiFilter } from "@tla/shared";

/**
 * Filtro de datos personales antes de cualquier llamada a un LLM (doc 06,
 * «Filtro de PII»; spec 008).
 *
 * - Enmascara teléfonos, correos, IBAN, tarjetas y documentos de identidad con
 *   marcadores fijos (`[TELEFONO]`, `[EMAIL]`...).
 * - Detecta temas de salud y de menores que viajan sin adultos. Si aparecen,
 *   devuelve `handoff` y el llamador no debe enviar el mensaje al LLM.
 *
 * Lógica pura: sin Firebase ni SDKs. Lo que depende del país o del idioma
 * (región telefónica, formatos de documento y frases sensibles) llega por
 * parámetro desde la configuración resuelta: `market.phoneDefaultRegion` y
 * `marketPack.piiFilter`.
 *
 * Es una red de seguridad, no una garantía: el agente también deriva temas
 * sensibles por sí mismo (`handoff` con `sensitive_topic`).
 */

export type PiiKind = "email" | "iban" | "card" | "id_document" | "phone";

/** Marcadores que sustituyen a cada dato. Son tokens internos para el LLM, no textos para viajeros. */
export const PII_PLACEHOLDERS: Readonly<Record<PiiKind, string>> = {
  email: "[EMAIL]",
  iban: "[IBAN]",
  card: "[TARJETA]",
  id_document: "[DOCUMENTO]",
  phone: "[TELEFONO]",
};

export type SensitiveTopic = "health" | "minors_alone";

export interface PiiFilterOptions {
  /** Región ISO 3166-1 alfa-2 para interpretar teléfonos sin prefijo internacional. */
  phoneRegion: string;
  /** `marketPack.piiFilter` de la configuración resuelta. */
  market: MarketPiiFilter;
}

export interface PiiFilterResult {
  /** Texto con los datos personales sustituidos por marcadores. */
  text: string;
  /** Cuántos datos de cada tipo se han sustituido (solo los tipos presentes). */
  redactions: Partial<Record<PiiKind, number>>;
  /** Presente si el texto toca un tema sensible: no se envía al LLM y se deriva a una persona. */
  handoff?: { reason: "sensitive_topic"; topics: SensitiveTopic[] };
}

/** Filtro listo para usar, con las expresiones del mercado ya compiladas. */
export type PiiFilter = (text: string) => PiiFilterResult;

/** Mínimo y máximo de dígitos de un teléfono (E.164 admite hasta 15). */
const PHONE_MIN_DIGITS_PREFIXED = 8;
const PHONE_MIN_DIGITS_NATIONAL = 9;
const PHONE_MAX_DIGITS = 15;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
/** IBAN: 2 letras de país, 2 dígitos de control y de 11 a 30 caracteres más, con espacios opcionales cada 4. */
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/giu;
/** Candidato a tarjeta: de 13 a 19 dígitos con espacios o guiones; se confirma con Luhn. */
const CARD = /(?<![\p{L}\p{N}])(?:\d[ -]?){12,18}\d(?![\p{L}\p{N}])/gu;
/** Candidato a teléfono: dígitos con separadores habituales, con `+` o `00` opcional. */
const PHONE_CANDIDATE = /(?<![\p{L}\p{N}+])(?:\+|00)?\(?\d[\d\s().-]{5,}\d(?![\p{L}\p{N}])/gu;
/** Dos cantidades separadas por un guion (rangos de presupuesto o fechas), no un teléfono. */
const RANGE = /^\d{1,6}\s*[-–]\s*\d{1,6}$/u;

/** Minúsculas, sin tildes ni diacríticos y con espacios simples. */
export function normalizeForMatch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function digitCount(value: string): number {
  return value.replace(/\D/g, "").length;
}

/** Algoritmo de Luhn sobre los dígitos del texto. */
export function passesLuhn(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/** Expresión que encuentra cualquiera de las frases como frase completa sobre texto normalizado. */
function phrasePattern(phrases: readonly string[]): RegExp {
  const alternatives = phrases
    .map(normalizeForMatch)
    .filter((phrase) => phrase !== "")
    .map(escapeRegExp)
    .join("|");
  return new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${alternatives})(?![\p{L}\p{N}])`, "u");
}

function looksLikePhone(candidate: string): boolean {
  const digits = digitCount(candidate);
  if (digits > PHONE_MAX_DIGITS) return false;
  const trimmed = candidate.trim();
  if (trimmed.startsWith("+") || trimmed.startsWith("00")) {
    return digits >= PHONE_MIN_DIGITS_PREFIXED;
  }
  return digits >= PHONE_MIN_DIGITS_NATIONAL && !RANGE.test(trimmed);
}

/** Crea el filtro de una instancia. Lanza un error si un patrón del pack no compila. */
export function createPiiFilter(options: PiiFilterOptions): PiiFilter {
  const region = options.phoneRegion as CountryCode;
  const idDocuments = options.market.idDocumentPatterns.map(
    (doc) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${doc.pattern})(?![\p{L}\p{N}])`, "giu"),
  );
  const topics: [SensitiveTopic, RegExp][] = [
    ["health", phrasePattern(options.market.sensitiveTopics.health)],
    ["minors_alone", phrasePattern(options.market.sensitiveTopics.minorsAlone)],
  ];

  return (input: string): PiiFilterResult => {
    const redactions: Partial<Record<PiiKind, number>> = {};
    const count = (kind: PiiKind): string => {
      redactions[kind] = (redactions[kind] ?? 0) + 1;
      return PII_PLACEHOLDERS[kind];
    };

    const normalized = normalizeForMatch(input);
    const sensitive = topics
      .filter(([, pattern]) => pattern.test(normalized))
      .map(([topic]) => topic);

    // Orden: de lo más específico a lo más genérico, para que un IBAN o una
    // tarjeta no acaben como teléfono. Los marcadores no llevan dígitos, así que
    // las pasadas siguientes no los vuelven a tocar.
    let text = input.replace(EMAIL, () => count("email"));
    text = text.replace(IBAN, () => count("iban"));
    text = text.replace(CARD, (match) => (passesLuhn(match) ? count("card") : match));
    for (const pattern of idDocuments) {
      text = text.replace(pattern, () => count("id_document"));
    }

    // Teléfonos válidos para la región del mercado (también los que no tienen prefijo).
    const numbers = findPhoneNumbersInText(text, region);
    for (const number of [...numbers].reverse()) {
      text = `${text.slice(0, number.startsAt)}${count("phone")}${text.slice(number.endsAt)}`;
    }
    // Red de seguridad: secuencias largas de dígitos que libphonenumber no reconoce.
    text = text.replace(PHONE_CANDIDATE, (match) =>
      looksLikePhone(match) ? count("phone") : match,
    );

    return sensitive.length > 0
      ? { text, redactions, handoff: { reason: "sensitive_topic", topics: sensitive } }
      : { text, redactions };
  };
}

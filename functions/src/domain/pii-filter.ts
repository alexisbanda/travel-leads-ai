import { findPhoneNumbersInText, type CountryCode } from "libphonenumber-js";
import type { MarketPiiFilter } from "@tla/shared";

/**
 * Filtro de datos personales antes de cualquier llamada a un LLM (doc 06,
 * «Filtro de PII»; spec 008).
 *
 * - Enmascara teléfonos, correos, IBAN (con mod-97, o con errata si tienen
 *   12 dígitos o más), tarjetas (con Luhn) y
 *   documentos de identidad con marcadores fijos (`[TELEFONO]`, `[EMAIL]`...).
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
/**
 * Candidato a IBAN: 2 letras de país, 2 dígitos de control y de 11 a 30
 * caracteres más, con espacios opcionales cada 4. Se confirma con mod-97. Sin
 * `\b` inicial, para encontrarlo también pegado a la palabra anterior
 * («cuentaES91…»).
 */
const IBAN = /[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/giu;
/** IBAN compacto (sin espacios): de 15 a 34 caracteres (ISO 13616). */
const IBAN_COMPACT = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u;
const IBAN_MIN_LENGTH = 15;
/** Dígitos a partir de los cuales un candidato que no pasa mod-97 se trata como IBAN con errata. */
const IBAN_TYPO_MIN_DIGITS = 12;
const ALPHANUMERIC = /[\p{L}\p{N}]/u;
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

/**
 * Dígito de control del IBAN (ISO 13616, mod-97): se mueven los 4 primeros
 * caracteres al final, cada letra pasa a número (A=10 … Z=35) y el resto de
 * dividir entre 97 debe ser 1. Sin distinguir mayúsculas ni espacios.
 */
export function passesIbanCheck(value: string): boolean {
  const compact = value.replace(/\s/g, "").toUpperCase();
  if (!IBAN_COMPACT.test(compact)) return false;
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    remainder =
      code >= 65 ? (remainder * 100 + (code - 55)) % 97 : (remainder * 10 + (code - 48)) % 97;
  }
  return remainder === 1;
}

/**
 * Final del IBAN válido más largo con el que empieza el candidato, buscando
 * hacia atrás desde `from`; 0 si no hay ninguno. Solo se corta en fin de
 * palabra, para no partir una palabra en dos.
 */
function previousValidIbanEnd(candidate: string, from: number): number {
  for (let end = from; end > 0; end -= 1) {
    const last = candidate.charAt(end - 1);
    const next = candidate.charAt(end);
    if (!ALPHANUMERIC.test(last) || (next !== "" && ALPHANUMERIC.test(next))) continue;
    const prefix = candidate.slice(0, end);
    if (prefix.replace(/\s/g, "").length < IBAN_MIN_LENGTH) return 0;
    if (passesIbanCheck(prefix)) return end;
  }
  return 0;
}

/**
 * Longitud del IBAN válido con el que empieza el candidato, o 0. La expresión
 * puede arrastrar la palabra siguiente («… 1332 gracias»), así que se prueban
 * prefijos más cortos. Y como mod-97 deja pasar 1 de cada 97 combinaciones,
 * si un prefijo más corto también es válido y lo que sobra no lleva dígitos
 * (una palabra), se queda el más corto.
 */
function validIbanPrefixLength(candidate: string): number {
  let end = previousValidIbanEnd(candidate, candidate.length);
  while (end > 0) {
    const shorter = previousValidIbanEnd(candidate, end - 1);
    if (shorter === 0 || /\d/u.test(candidate.slice(shorter, end))) break;
    end = shorter;
  }
  return end;
}

/**
 * Longitud del IBAN con errata con el que empieza el candidato, o 0. Un IBAN
 * que no pasa mod-97 sigue siendo un dato personal si tiene al menos
 * `IBAN_TYPO_MIN_DIGITS` dígitos. Se enmascara hasta el último grupo con
 * dígitos (no se come la palabra siguiente) y solo si los grupos son coherentes:
 * todo junto o separado cada 4 caracteres («Es12 personas …» no lo es).
 */
function mistypedIbanLength(candidate: string): number {
  const groups = candidate.split(" ");
  let last = groups.length - 1;
  while (last > 0 && !/\d/u.test(groups[last] ?? "")) last -= 1;
  const kept = groups.slice(0, last + 1);
  if (digitCount(kept.join("")) < IBAN_TYPO_MIN_DIGITS) return 0;
  const consistent = kept.every((group, index) =>
    index === kept.length - 1 ? kept.length === 1 || group.length <= 4 : group.length === 4,
  );
  return consistent ? kept.join(" ").length : 0;
}

/**
 * Sustituye cada candidato a IBAN que `measure` acepta (longitud > 0). Un
 * candidato rechazado se deja intacto y se sigue buscando desde el carácter
 * siguiente, para no perder un IBAN que la expresión haya absorbido.
 */
function redactIbanCandidates(
  text: string,
  mark: () => string,
  measure: (candidate: string) => number,
): string {
  const pattern = new RegExp(IBAN.source, IBAN.flags);
  let output = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const length = measure(match[0]);
    if (length === 0) {
      pattern.lastIndex = match.index + 1;
      continue;
    }
    output += `${text.slice(cursor, match.index)}${mark()}`;
    cursor = match.index + length;
    pattern.lastIndex = cursor;
  }
  return `${output}${text.slice(cursor)}`;
}

/**
 * IBAN: primero los que pasan mod-97; después, sobre lo que queda, los que
 * tienen una errata pero bastantes dígitos para ser una cuenta. Por separado,
 * para que un IBAN válido no se mezcle con el texto anterior
 * («para Es12 ES91 …» → «para Es12 [IBAN]»).
 */
function redactIbans(text: string, mark: () => string): string {
  const valid = redactIbanCandidates(text, mark, validIbanPrefixLength);
  return redactIbanCandidates(valid, mark, mistypedIbanLength);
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
    text = redactIbans(text, () => count("iban"));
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

import { z } from "zod";
import {
  BigQueryLocation,
  BusinessHours,
  CountryCode,
  CurrencyCode,
  duplicates,
  GcpRegion,
  InternationalTransfer,
  Locale,
  NonEmptyText,
  TextVersion,
  TimeZone,
} from "./primitives.js";

/**
 * Régimen de protección de datos del mercado. Enumeración genérica de
 * regímenes; añadir uno nuevo exige revisión legal del pack que lo use.
 */
export const LegalRegime = z.enum(["gdpr", "ccpa", "lgpd", "other"]);
export type LegalRegime = z.infer<typeof LegalRegime>;

/** Texto con versión, para poder probar qué versión vio el viajero. */
export const VersionedText = z
  .object({
    text: NonEmptyText,
    version: TextVersion,
  })
  .strict();
export type VersionedText = z.infer<typeof VersionedText>;

/** Identificador en kebab-case (minúsculas, dígitos y guiones). */
const KebabSlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
  message: "identificador inválido: usa kebab-case (minúsculas, dígitos y -)",
});

/** Página legal completa (privacidad, cookies, aviso legal...) del mercado. */
export const MarketLegalPage = z
  .object({
    /** Identificador en kebab-case; se usa como ruta `/legal/<slug>`. */
    slug: KebabSlug,
    title: NonEmptyText,
    body: NonEmptyText,
  })
  .strict();
export type MarketLegalPage = z.infer<typeof MarketLegalPage>;

/** Textos legales base del mercado, en su idioma, con una versión común. */
export const MarketLegalTexts = z
  .object({
    version: TextVersion,
    /** Información de privacidad junto al formulario y en el primer mensaje. */
    privacyNotice: NonEmptyText,
    /** Consentimiento para el contacto comercial (casilla no premarcada). */
    commercialConsent: NonEmptyText,
    /** Consentimiento separado y opcional para marketing posterior. */
    marketingConsent: NonEmptyText.optional(),
    /** Texto del banner de cookies. */
    cookieBanner: NonEmptyText.optional(),
    /** Páginas legales completas que publica la plantilla de landings en `/legal/<slug>`. */
    pages: z.array(MarketLegalPage).min(1, { message: "indica al menos una página legal" }),
    /**
     * Slug de `pages` con la página de privacidad; el aviso de privacidad del
     * formulario enlaza a `/legal/<privacyPageSlug>`.
     */
    privacyPageSlug: KebabSlug,
  })
  .strict()
  .superRefine((legal, ctx) => {
    for (const slug of duplicates(legal.pages.map((page) => page.slug))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pages"],
        message: `slug de página legal repetido: ${slug}`,
      });
    }
    if (!legal.pages.some((page) => page.slug === legal.privacyPageSlug)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["privacyPageSlug"],
        message: `privacyPageSlug "${legal.privacyPageSlug}" no coincide con ninguna página legal`,
      });
    }
  });
export type MarketLegalTexts = z.infer<typeof MarketLegalTexts>;

/** Marcador del precio formateado en `landingUi.priceFrom`. */
export const PRICE_PLACEHOLDER = "{price}";
/** Marcador del número de día en `landingUi.dayLabel`. */
export const DAY_PLACEHOLDER = "{day}";

/** Texto no vacío que debe contener el marcador `placeholder`. */
function templateText(placeholder: string) {
  return NonEmptyText.refine((text) => text.includes(placeholder), {
    message: `la plantilla debe contener el marcador ${placeholder}`,
  });
}

/**
 * Textos de interfaz de la plantilla de landings, en el idioma del mercado.
 * El motor no escribe textos para viajeros: los componentes los leen de aquí.
 */
export const MarketLandingUi = z
  .object({
    /** Etiqueta visible junto a un medio generado con IA (`aiGenerated: true`). */
    aiImageLabel: NonEmptyText,
    /**
     * Texto de la banda de borrador que se muestra junto al icono ⚠ mientras
     * la instancia está en `status: draft`.
     */
    draftNotice: NonEmptyText,
    /** Plantilla del precio orientativo con el marcador `{price}` (precio ya formateado). */
    priceFrom: templateText(PRICE_PLACEHOLDER),
    /** Títulos de las secciones de la landing. */
    sectionTitles: z
      .object({
        itinerary: NonEmptyText,
        gallery: NonEmptyText,
        includes: NonEmptyText,
        bestSeason: NonEmptyText,
        priceGuidance: NonEmptyText,
        faq: NonEmptyText,
        trust: NonEmptyText,
      })
      .strict(),
    /** Plantilla de la etiqueta de cada día del itinerario, con el marcador `{day}`. */
    dayLabel: templateText(DAY_PLACEHOLDER),
    /** Encabezado de la lista de lo que incluye el viaje. */
    includedLabel: NonEmptyText,
    /** Encabezado de la lista de lo que no incluye el viaje. */
    notIncludedLabel: NonEmptyText,
    /** Etiquetas del bloque de confianza. */
    trust: z
      .object({
        /** Etiqueta del teléfono o canal de atención. */
        phoneLabel: NonEmptyText,
        /** Etiqueta de la agencia. */
        agencyLabel: NonEmptyText,
      })
      .strict(),
    /** Texto del botón de WhatsApp. */
    whatsappCta: NonEmptyText,
    /**
     * Botón principal del hero y de la barra fija de contacto en móvil; lleva
     * al formulario o al botón de WhatsApp de la landing.
     */
    heroCta: NonEmptyText,
    /** Etiqueta accesible del control para reproducir el vídeo del hero. */
    videoPlay: NonEmptyText,
    /** Etiqueta accesible del control para pausar el vídeo del hero. */
    videoPause: NonEmptyText,
    /**
     * Textos del formulario de lead. Los de consentimiento y privacidad no van
     * aquí: salen de `legalTexts`.
     */
    form: z
      .object({
        /** Título encima del formulario. */
        title: NonEmptyText,
        /** Frase de contexto bajo el título. */
        intro: NonEmptyText,
        nameLabel: NonEmptyText,
        phoneLabel: NonEmptyText,
        emailLabel: NonEmptyText,
        travelMonthLabel: NonEmptyText,
        /** Ayuda bajo el campo de mes. */
        travelMonthHint: NonEmptyText,
        adultsLabel: NonEmptyText,
        childrenLabel: NonEmptyText,
        /** Botón de envío. */
        submit: NonEmptyText,
        /** Botón mientras se envía. */
        submitting: NonEmptyText,
        /** Campo obligatorio vacío. */
        errorRequired: NonEmptyText,
        /** Formato inválido (mes, número de personas, niños sin adultos). */
        errorInvalid: NonEmptyText,
        /** Teléfono inválido. */
        errorPhone: NonEmptyText,
        /** Email inválido. */
        errorEmail: NonEmptyText,
        /** Falta aceptar el consentimiento obligatorio. */
        errorConsent: NonEmptyText,
        /** Error general (401, 429, red). No revela la causa. */
        errorGeneric: NonEmptyText,
        /** Título de la pantalla de gracias. */
        thanksTitle: NonEmptyText,
        /** Cuerpo de la pantalla de gracias. */
        thanksBody: NonEmptyText,
        /** Texto del botón a WhatsApp en la pantalla de gracias. */
        thanksWhatsapp: NonEmptyText,
      })
      .strict(),
  })
  .strict();
export type MarketLandingUi = z.infer<typeof MarketLandingUi>;

/**
 * Salvaguardas del contenido para viajeros que se redacta con IA (p. ej. el
 * generador de landings de instance-cli). `forbiddenClaims` son frases, en el
 * idioma del mercado, que prometen disponibilidad, una reserva confirmada o un
 * precio final: si el texto generado contiene alguna (sin distinguir
 * mayúsculas ni tildes, como frase completa), se rechaza. Usa frases y no
 * palabras sueltas para no bloquear preguntas legítimas.
 */
export const MarketContentGuardrails = z
  .object({
    forbiddenClaims: z
      .array(NonEmptyText)
      .min(1, { message: "indica al menos una frase prohibida" }),
  })
  .strict()
  .superRefine((guardrails, ctx) => {
    for (const claim of duplicates(guardrails.forbiddenClaims)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["forbiddenClaims"],
        message: `frase prohibida repetida: ${claim}`,
      });
    }
  });
export type MarketContentGuardrails = z.infer<typeof MarketContentGuardrails>;

/** Expresión regular escrita como texto; debe compilar con el flag `u`. */
const RegexSource = NonEmptyText.superRefine((source, ctx) => {
  try {
    new RegExp(source, "u");
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expresión regular inválida: ${source}` });
  }
});

/** Formato de un documento de identidad del mercado (p. ej. el documento nacional). */
export const MarketIdDocumentPattern = z
  .object({
    /** Identificador corto del documento, en kebab-case (solo para métricas). */
    id: KebabSlug,
    /**
     * Expresión regular del documento, sin anclas ni flags. Se busca sin
     * distinguir mayúsculas y como palabra completa.
     */
    pattern: RegexSource,
  })
  .strict();
export type MarketIdDocumentPattern = z.infer<typeof MarketIdDocumentPattern>;

/** Frases que delatan un tema sensible, en el idioma del mercado. */
const SensitivePhrases = z
  .array(NonEmptyText)
  .min(1, { message: "indica al menos una frase" })
  .superRefine((phrases, ctx) => {
    for (const phrase of duplicates(phrases)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `frase repetida: ${phrase}` });
    }
  });

/**
 * Filtro de datos personales antes de cualquier llamada a un LLM (doc 06,
 * «Filtro de PII»). El motor enmascara por sí solo teléfonos, correos, IBAN y
 * tarjetas; aquí va lo que depende del país y del idioma del mercado:
 *
 * - `idDocumentPatterns`: formatos de documentos de identidad del mercado.
 * - `sensitiveTopics`: frases, en el idioma del mercado, que delatan datos de
 *   salud (`health`) o menores que viajan sin adultos (`minorsAlone`). Se
 *   comparan sin mayúsculas ni tildes y como frase completa. Si aparecen, el
 *   mensaje no se envía al LLM y se deriva a una persona.
 *
 * Opcional en el esquema; los agentes que hablan con viajeros se niegan a
 * ejecutarse si el pack no lo define. No es una clave bloqueable.
 */
export const MarketPiiFilter = z
  .object({
    idDocumentPatterns: z.array(MarketIdDocumentPattern),
    sensitiveTopics: z
      .object({
        health: SensitivePhrases,
        minorsAlone: SensitivePhrases,
      })
      .strict(),
  })
  .strict()
  .superRefine((filter, ctx) => {
    for (const id of duplicates(filter.idDocumentPatterns.map((doc) => doc.id))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idDocumentPatterns"],
        message: `documento repetido: ${id}`,
      });
    }
  });
export type MarketPiiFilter = z.infer<typeof MarketPiiFilter>;

/**
 * Acceso a Claude en producción (ADR 0010): Vertex AI desde el proyecto de la
 * instancia, con la ubicación y el modelo que fija el pack de mercado.
 */
export const MarketAi = z
  .object({
    /**
     * Ubicación del endpoint de Claude en Vertex AI: `eu` o `us` (endpoints
     * multirregionales) o una región de Google Cloud. La regla cruzada
     * `vertex-location` exige que sea compatible con `dataRegions`; `global`
     * nunca es válida, porque no garantiza dónde se procesan los datos.
     */
    vertexLocation: z.string().min(1),
    /**
     * ID del modelo de Claude en Vertex AI. Provisional hasta que las evals lo
     * fijen (ADR 0010); el código del motor nunca lo escribe.
     */
    model: z.string().min(1),
  })
  .strict();
export type MarketAi = z.infer<typeof MarketAi>;

/**
 * Claves del pack de mercado que se pueden declarar como bloqueadas: la
 * instancia no puede sobrescribirlas al resolver la configuración.
 */
export const MarketPackLockableKey = z.enum([
  "locale",
  "currency",
  "timezone",
  "phoneDefaultRegion",
  "businessHours",
  "legalRegime",
  "dataRegions",
  "bigqueryLocation",
  "dataRetentionMonths",
  "internationalTransferWithoutAdequacy",
  "aiDisclosure",
  "legalTexts",
  "priceDisclaimer",
  "agentTone",
  "ai",
]);
export type MarketPackLockableKey = z.infer<typeof MarketPackLockableKey>;

/** Pack de mercado (`packages/markets/<iso>`): lo que depende del país emisor. */
export const MarketPack = z
  .object({
    /** País del mercado emisor. */
    country: CountryCode,
    /** Idioma y variante de los textos para viajeros. */
    locale: Locale,
    /** Moneda en la que se muestran los precios orientativos. */
    currency: CurrencyCode,
    /** Zona horaria del mercado (horario de atención, envíos). */
    timezone: TimeZone,
    /** Región por defecto para interpretar teléfonos sin prefijo. */
    phoneDefaultRegion: CountryCode,
    /** Horario de atención por defecto, en la zona horaria del mercado. */
    businessHours: BusinessHours,
    /** Régimen de protección de datos aplicable. */
    legalRegime: LegalRegime,
    /** Regiones de Google Cloud donde pueden residir los datos de la instancia. */
    dataRegions: z
      .array(GcpRegion)
      .min(1, { message: "indica al menos una región de datos permitida" }),
    /** Ubicación de BigQuery exigida para la analítica. */
    bigqueryLocation: BigQueryLocation,
    /** Conservación por defecto de leads sin venta, en meses. */
    dataRetentionMonths: z.number().int().positive(),
    /** Mecanismo de transferencia exigido cuando el destino no tiene decisión de adecuación. */
    internationalTransferWithoutAdequacy: InternationalTransfer,
    /** Aviso de que el viajero habla con una IA (primer mensaje, perfil). */
    aiDisclosure: VersionedText,
    /** Textos legales base. */
    legalTexts: MarketLegalTexts,
    /** Aviso de que los precios son orientativos y no una oferta. */
    priceDisclaimer: NonEmptyText,
    /** Descripción del tono del agente para los prompts. */
    agentTone: NonEmptyText,
    /** Ubicación de Vertex AI y modelo de Claude para los agentes (ADR 0010). */
    ai: MarketAi,
    /** Textos de interfaz de la plantilla de landings. */
    landingUi: MarketLandingUi,
    /**
     * Salvaguardas del contenido generado con IA. Opcional en el esquema; las
     * herramientas que generan contenido (instance:landing:generate) se niegan
     * a ejecutarse si el pack no lo define. No es una clave bloqueable: la
     * instancia no tiene campo para sobrescribirlo.
     */
    contentGuardrails: MarketContentGuardrails.optional(),
    /**
     * Filtro de datos personales antes de los LLM. Opcional en el esquema; los
     * agentes que hablan con viajeros se niegan a ejecutarse si el pack no lo
     * define. No es una clave bloqueable.
     */
    piiFilter: MarketPiiFilter.optional(),
    /** Claves que la instancia no puede sobrescribir. */
    locked: z.array(MarketPackLockableKey),
  })
  .strict()
  .superRefine((pack, ctx) => {
    for (const region of duplicates(pack.dataRegions)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dataRegions"],
        message: `región de datos repetida: ${region}`,
      });
    }
    for (const key of duplicates(pack.locked)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["locked"],
        message: `clave bloqueada repetida: ${key}`,
      });
    }
  });
export type MarketPack = z.infer<typeof MarketPack>;

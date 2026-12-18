import { MarketPack } from "@tla/shared";

/**
 * Pack de mercado `es`: viajeros residentes en España (UE, RGPD).
 *
 * Fuente: docs/08-seguridad-y-cumplimiento.md (sección «Pack de mercado UE / España»)
 * y docs/11-instancias-y-configuracion.md.
 *
 * BORRADOR: `aiDisclosure` y `legalTexts` llevan `version: "draft"` y están
 * pendientes de revisión legal. No se pueden usar en una instancia `pilot` o
 * `active` hasta que un abogado del mercado los revise y se publique una versión.
 *
 * Marcador de plantilla: `{brand}` en `aiDisclosure.text` se sustituye al
 * resolver la configuración por `brand.displayName` de la instancia.
 */
export const es: MarketPack = MarketPack.parse({
  country: "ES",
  locale: "es-ES",
  currency: "EUR",
  timezone: "Europe/Madrid",
  phoneDefaultRegion: "ES",
  businessHours: {
    start: "09:00",
    end: "21:00",
    days: [1, 2, 3, 4, 5, 6],
  },
  legalRegime: "gdpr",
  // Solo regiones de Google Cloud en Estados miembros de la UE (se excluyen
  // Londres y Zúrich, fuera de la UE).
  dataRegions: [
    "europe-southwest1",
    "europe-west1",
    "europe-west3",
    "europe-west4",
    "europe-west8",
    "europe-west9",
    "europe-west10",
    "europe-west12",
    "europe-north1",
    "europe-north2",
    "europe-central2",
  ],
  bigqueryLocation: "EU",
  dataRetentionMonths: 24,
  internationalTransferWithoutAdequacy: "scc",
  aiDisclosure: {
    version: "draft",
    text:
      "Hola, soy un asistente de IA de {brand}. Te ayudo a preparar tu viaje con información " +
      "orientativa y, cuando haga falta, te paso con una persona del equipo.",
  },
  legalTexts: {
    version: "draft",
    privacyNotice:
      "Usaremos tus datos para responder a tu solicitud de información sobre el viaje y, si lo " +
      "aceptas, para enviarte novedades. La base legal es tu consentimiento. Tus datos pueden " +
      "transferirse a la agencia del destino con cláusulas contractuales tipo. Puedes ejercer tus " +
      "derechos de acceso, rectificación, supresión, oposición, limitación y portabilidad, y " +
      "reclamar ante la Agencia Española de Protección de Datos. Más información en la política " +
      "de privacidad.",
    commercialConsent:
      "Acepto que me contacten por WhatsApp, correo electrónico o teléfono para responder a mi " +
      "solicitud de información sobre el viaje.",
    marketingConsent:
      "Quiero recibir ideas y propuestas de viaje. Puedo retirar este consentimiento en " +
      "cualquier momento.",
    cookieBanner:
      "Usamos cookies propias y de terceros para medir y mejorar nuestra publicidad. Puedes " +
      "aceptarlas, rechazarlas o configurarlas. Si las rechazas, solo usamos las necesarias.",
    // BORRADOR: páginas legales genéricas, pendientes de revisión por un abogado del
    // mercado. No publicar en una instancia `pilot` o `active` sin esa revisión.
    pages: [
      {
        slug: "privacidad",
        title: "Política de privacidad (borrador)",
        body:
          "Borrador pendiente de revisión legal. Esta página describirá qué datos personales " +
          "recogemos, con qué finalidad los tratamos, con quién los compartimos (incluida la " +
          "agencia del destino) y cómo puedes ejercer tus derechos de acceso, rectificación, " +
          "supresión, oposición, limitación y portabilidad.",
      },
      {
        slug: "cookies",
        title: "Política de cookies (borrador)",
        body:
          "Borrador pendiente de revisión legal. Esta página describirá las cookies propias y " +
          "de terceros que usamos, su finalidad y cómo puedes aceptarlas, rechazarlas o " +
          "configurarlas desde el panel de preferencias.",
      },
      {
        slug: "aviso-legal",
        title: "Aviso legal (borrador)",
        body:
          "Borrador pendiente de revisión legal. Esta página describirá la identidad del " +
          "titular del sitio, sus datos de contacto y las condiciones generales de uso.",
      },
    ],
    privacyPageSlug: "privacidad",
  },
  priceDisclaimer:
    "Precio orientativo, sujeto a confirmación por la agencia. No es una oferta ni una reserva.",
  agentTone:
    "Español de España (es-ES), tuteo cercano y profesional, sin jerga ni exceso de formalidad. " +
    "Mensajes breves (2–4 frases) y una sola pregunta por mensaje. Sin emojis salvo que el " +
    "viajero los use primero.",
  // Endpoint multirregional de la UE: Claude se procesa dentro de la UE, igual
  // que dataRegions (ADR 0010). El modelo es provisional: lo fija la eval (#110).
  ai: {
    vertexLocation: "eu",
    model: "claude-sonnet-5-5",
  },
  landingUi: {
    aiImageLabel: "Imagen generada con IA",
    draftNotice: "Versión de prueba: esta página aún no es definitiva y puede cambiar.",
    priceFrom: "Desde {price} por persona",
    sectionTitles: {
      itinerary: "Itinerario",
      gallery: "Galería",
      includes: "Qué incluye",
      bestSeason: "Mejor época",
      priceGuidance: "Precio orientativo",
      faq: "Preguntas frecuentes",
      trust: "Por qué confiar en nosotros",
    },
    dayLabel: "Día {day}",
    includedLabel: "Incluye",
    notIncludedLabel: "No incluye",
    trust: {
      phoneLabel: "Atención por WhatsApp",
      agencyLabel: "Agencia receptiva",
    },
    whatsappCta: "Escríbenos por WhatsApp",
    heroCta: "Quiero mi propuesta",
    videoPlay: "Reproducir vídeo",
    videoPause: "Pausar vídeo",
    form: {
      title: "Cuéntanos tu viaje",
      intro:
        "Déjanos tus datos y te escribimos por WhatsApp con una propuesta orientativa, sin compromiso.",
      nameLabel: "Nombre",
      phoneLabel: "Teléfono (WhatsApp)",
      emailLabel: "Email",
      travelMonthLabel: "¿Cuándo quieres viajar?",
      travelMonthHint: "Opcional. Elige el mes y el año aproximados.",
      adultsLabel: "Adultos",
      childrenLabel: "Niños",
      submit: "Quiero que me contactéis",
      submitting: "Enviando…",
      errorRequired: "Este campo es obligatorio.",
      errorInvalid: "Revisa este dato: el formato no es válido.",
      errorPhone: "Revisa el teléfono: el número no es válido.",
      errorEmail: "Revisa el email.",
      errorConsent: "Necesitamos tu consentimiento para contactarte.",
      errorGeneric: "No hemos podido enviar tu solicitud. Inténtalo de nuevo en unos minutos.",
      thanksTitle: "¡Gracias!",
      thanksBody: "Hemos recibido tu solicitud. Te escribiremos en breve para preparar tu viaje.",
      thanksWhatsapp: "Escríbenos ahora por WhatsApp",
    },
  },
  // Frases que el contenido generado con IA no puede contener (regla 2: no se
  // promete disponibilidad, reserva ni precio final). Frases completas, no
  // palabras sueltas, para no bloquear FAQ legítimas como «¿cómo reservo?».
  contentGuardrails: {
    forbiddenClaims: [
      "reserva confirmada",
      "reservas confirmadas",
      "plaza garantizada",
      "plazas garantizadas",
      "disponibilidad garantizada",
      "disponibilidad confirmada",
      "salida garantizada",
      "salidas garantizadas",
      "precio final",
      "precio cerrado",
      "precio garantizado",
      "precio definitivo",
      "reserva ya",
      "reserva ahora",
      "resérvalo ya",
      "compra ahora",
      "compra ya",
      "paga ahora",
      "últimas plazas",
      "quedan pocas plazas",
    ],
  },
  // Filtro de PII antes de los LLM (doc 06). Documentos: DNI, NIE (letra de
  // control sin I, Ñ, O ni U, sin espacio antes de la letra para no confundir
  // fechas compactas como «20270315 a») y pasaporte. Frases de salud: solo las
  // que describen a una persona concreta, en primera persona o sobre un
  // acompañante (tengo/tiene, soy/es, estoy/está, necesito/necesita,
  // llevo/lleva).
  // Las preguntas generales de accesibilidad, salud o alergias («¿es accesible
  // para personas con discapacidad?») las responde el asistente; los datos de
  // salud de una persona concreta («mi madre va en silla de ruedas») no llegan
  // al LLM y se derivan a una persona. Es una red de seguridad: el agente
  // también deriva.
  piiFilter: {
    idDocumentPatterns: [
      { id: "dni", pattern: String.raw`\d{8}-?[A-HJ-NP-TV-Z]` },
      { id: "nie", pattern: String.raw`[XYZ]-?\d{7}-?[A-HJ-NP-TV-Z]` },
      { id: "pasaporte", pattern: String.raw`[A-Z]{3}\d{6}` },
    ],
    sensitiveTopics: {
      health: [
        "estoy embarazada",
        "está embarazada",
        "mi embarazo",
        "meses de embarazo",
        "soy diabético",
        "soy diabética",
        "es diabético",
        "es diabética",
        "tengo diabetes",
        "tiene diabetes",
        "voy en silla de ruedas",
        "va en silla de ruedas",
        "estoy en silla de ruedas",
        "está en silla de ruedas",
        "uso silla de ruedas",
        "usa silla de ruedas",
        "necesito silla de ruedas",
        "necesita silla de ruedas",
        "tengo movilidad reducida",
        "tiene movilidad reducida",
        "tengo una discapacidad",
        "tiene una discapacidad",
        "tengo discapacidad",
        "tiene discapacidad",
        "de discapacidad",
        "mi enfermedad",
        "estoy enfermo",
        "estoy enferma",
        "está enfermo",
        "está enferma",
        "tomo medicación",
        "mi medicación",
        "estoy en tratamiento",
        "estoy en quimioterapia",
        "está en quimioterapia",
        "tengo cáncer",
        "tiene cáncer",
        "llevo marcapasos",
        "lleva marcapasos",
        "tengo marcapasos",
        "tiene marcapasos",
        "hago diálisis",
        "hace diálisis",
        "estoy en diálisis",
        "está en diálisis",
        "tengo epilepsia",
        "tiene epilepsia",
        "soy epiléptico",
        "soy epiléptica",
        "es epiléptico",
        "es epiléptica",
        "soy alérgico",
        "soy alérgica",
        "es alérgico",
        "es alérgica",
        "tengo alergia",
        "tiene alergia",
        "soy celíaco",
        "soy celíaca",
        "es celíaco",
        "es celíaca",
        "tengo vih",
        "tiene vih",
      ],
      minorsAlone: [
        "menor no acompañado",
        "menores no acompañados",
        "menor sin acompañante",
        "viaja solo mi hijo",
        "viaja sola mi hija",
        "mi hijo viajará solo",
        "mi hija viajará sola",
        "mi hijo va solo",
        "mi hija va sola",
        "sin sus padres",
        "sin ningún adulto",
      ],
    },
  },
  locked: [
    "legalRegime",
    "dataRegions",
    "bigqueryLocation",
    "internationalTransferWithoutAdequacy",
    "aiDisclosure",
    "legalTexts",
    "priceDisclaimer",
    "ai",
  ],
});

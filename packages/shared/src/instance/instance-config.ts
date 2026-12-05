import { z } from "zod";
import {
  BigQueryLocation,
  BusinessHours,
  CountryCode,
  CurrencyCode,
  DomainName,
  duplicates,
  E164Phone,
  emptyOr,
  FirebaseProjectId,
  GcpRegion,
  HexColor,
  HttpsUrl,
  InternationalTransfer,
  Locale,
  NonEmptyText,
  SecretRef,
  Slug,
  TimeZone,
} from "./primitives.js";
import { LandingAgentConfig } from "./market-pack.js";

/** Ciclo de vida de una instancia. */
export const InstanceStatus = z.enum(["draft", "pilot", "active", "paused"]);
export type InstanceStatus = z.infer<typeof InstanceStatus>;

/** `<destino>-<mercado>[-<sufijo>]`, ISO 3166-1 alfa-2 en minúsculas. */
export const InstanceId = z.string().regex(/^[a-z]{2}-[a-z]{2}(-[a-z0-9]+)?$/, {
  message: "id de instancia inválido: usa <destino>-<mercado>[-<sufijo>] en minúsculas",
});

export const NotifyChannel = z.enum(["whatsapp_group", "email", "slack"]);
/** `memory`: adaptador en memoria, solo para desarrollo hasta el ADR de CRM. */
export const CrmProvider = z.enum(["hubspot", "pipedrive", "memory"]);
/** Proveedor de WhatsApp. `meta_cloud` es la Cloud API de Meta sin intermediario (ADR 0007). */
export const WhatsappBsp = z.enum(["meta_cloud", "respond_io", "360dialog", "other"]);
export const CommissionModel = z.enum(["fee", "commission", "fee_plus_commission"]);
export const QualificationMode = z.enum(["assisted", "autonomous"]);

/**
 * Destino de un aviso interno (`agency.notify`, `partner.notify`): canal y referencia
 * `secret:NOMBRE` al destino (p. ej. direcciones de email separadas por comas).
 */
export const NotifyTarget = z
  .object({
    channel: NotifyChannel,
    target: SecretRef,
  })
  .strict();
export type NotifyTarget = z.infer<typeof NotifyTarget>;

/** Rango de presupuesto por persona: `<N`, `N-M` o `>N`. */
export const BudgetRange = z.string().regex(/^(<[0-9]+|[0-9]+-[0-9]+|>[0-9]+)$/, {
  message: "rango de presupuesto inválido: usa <N, N-M o >N",
});

/**
 * Plantilla de WhatsApp registrada en WhatsApp Manager: nombre en Meta (minúsculas,
 * dígitos y `_`), código de idioma de la plantilla en Meta (`es`, `es_MX`…) y texto de
 * respaldo para el parámetro de nombre cuando el lead no lo trae.
 */
export const WhatsappTemplateRef = z
  .object({
    name: z.string().regex(/^[a-z0-9_]{1,512}$/, {
      message: "nombre de plantilla inválido: usa minúsculas, dígitos y _",
    }),
    language: z.string().regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/, {
      message: "código de idioma de plantilla inválido (p. ej. es o es_MX)",
    }),
    fallbackName: z.string().trim().min(1, { message: "texto de respaldo vacío" }),
  })
  .strict();
export type WhatsappTemplateRef = z.infer<typeof WhatsappTemplateRef>;

const REQUIRED_OUTSIDE_DRAFT = "obligatorio cuando status no es draft";

/**
 * Campos del lead a los que se puede mapear una pregunta personalizada del formulario
 * de Meta Lead Ads (`channels.meta.leadForm.fieldMap`, docs/specs/004-meta-lead-ads-ingesta.md).
 */
export const LeadFormField = z.enum([
  "travelMonth",
  "paxAdults",
  "paxChildren",
  "budgetRange",
  "segment",
  "notes",
  "marketingConsent",
]);
export type LeadFormField = z.infer<typeof LeadFormField>;

/**
 * Valor válido para cada campo destino. Repite `TravelMonth` y `LeadSegment` de
 * `lead.ts` porque `lead.ts` importa este módulo (un import circular rompería la
 * carga); un test comprueba que siguen coincidiendo.
 */
export const LeadFormFieldValue = {
  travelMonth: z.string().regex(/^\d{4}-\d{2}$/, { message: "mes inválido: usa AAAA-MM" }),
  paxAdults: z.number().int().min(1),
  paxChildren: z.number().int().min(0),
  budgetRange: BudgetRange,
  segment: z.enum(["adventure", "couple", "senior", "diaspora", "other"]),
  notes: z.string().trim().min(1),
  marketingConsent: z.boolean(),
} satisfies Record<LeadFormField, z.ZodTypeAny>;

/**
 * Cómo se mapea una pregunta: el nombre del campo destino (la respuesta se usa tal
 * cual) o `{ field, values }` para preguntas de opción múltiple (respuesta → valor).
 */
export const LeadFormFieldMapping = z.union([
  LeadFormField,
  z
    .object({
      field: LeadFormField,
      values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    })
    .strict()
    .superRefine((mapping, ctx) => {
      const schema = LeadFormFieldValue[mapping.field];
      for (const [answer, value] of Object.entries(mapping.values)) {
        if (schema.safeParse(value).success) continue;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["values", answer],
          message: `valor inválido para ${mapping.field}`,
        });
      }
    }),
]);
export type LeadFormFieldMapping = z.infer<typeof LeadFormFieldMapping>;

/** Mapa de preguntas personalizadas del formulario de Meta: clave de la pregunta → mapeo. */
export const LeadFormFieldMap = z.record(z.string().min(1), LeadFormFieldMapping);
export type LeadFormFieldMap = z.infer<typeof LeadFormFieldMap>;

/**
 * Forma de `InstanceConfig` sin las comprobaciones entre campos; sirve de
 * base a `ResolvedInstanceConfig`. Valida siempre con `InstanceConfig`.
 */
export const InstanceConfigObject = z
  .object({
    id: InstanceId,
    name: NonEmptyText,
    status: InstanceStatus,
    agency: z
      .object({
        slug: Slug,
        legalName: z.string(),
        country: CountryCode,
        /** Vacío u omitido: se usa la zona horaria del pack de destino. */
        timezone: emptyOr(TimeZone).optional(),
        website: emptyOr(HttpsUrl),
        /** Idioma de los avisos internos. Omitido: se usa el locale del mercado. */
        locale: Locale.optional(),
        /** Opcional: sin canal, la tarea `agency.notify` se omite con un aviso (spec 003). */
        notify: NotifyTarget.optional(),
      })
      .strict(),
    partner: z
      .object({
        legalName: z.string(),
        country: CountryCode,
        /** Opcional: aviso al socio (SLA, #18). Sin él, el aviso al socio se omite. */
        notify: NotifyTarget.optional(),
      })
      .strict(),
    destination: z.object({ country: CountryCode }).strict(),
    market: z
      .object({
        country: CountryCode,
        /** Opcionales: si se omiten, se usan los del pack de mercado. */
        locale: Locale.optional(),
        currency: CurrencyCode.optional(),
        timezone: TimeZone.optional(),
        phoneDefaultRegion: CountryCode.optional(),
        businessHours: BusinessHours.optional(),
      })
      .strict(),
    brand: z
      .object({
        displayName: z.string(),
        domain: emptyOr(DomainName),
        logo: z.string(),
        primaryColor: HexColor,
      })
      .strict(),
    infra: z
      .object({
        firebaseProjects: z
          .object({
            dev: FirebaseProjectId,
            prod: FirebaseProjectId,
          })
          .strict(),
        region: emptyOr(GcpRegion),
        bigqueryLocation: emptyOr(BigQueryLocation),
      })
      .strict(),
    channels: z
      .object({
        crm: z
          .object({
            provider: CrmProvider,
            tokenSecret: SecretRef,
          })
          .strict(),
        whatsapp: z
          .object({
            bsp: WhatsappBsp,
            number: emptyOr(E164Phone),
            /** Firma `X-Hub-Signature-256` de las entregas; con `meta_cloud`, el secreto de la app de Meta. */
            webhookSecret: SecretRef,
            /** Cloud API de Meta. Obligatorio si `bsp` es `meta_cloud` (ADR 0007, spec 006). */
            cloudApi: z
              .object({
                /** ID del número en la Cloud API (no es el número de teléfono). Vacío solo en draft. */
                phoneNumberId: emptyOr(
                  z.string().regex(/^[0-9]+$/, { message: "ID de número de WhatsApp inválido" }),
                ),
                /** Token de acceso de la Cloud API (usuario del sistema). */
                accessTokenSecret: SecretRef,
                /** Token de verificación del `GET` de suscripción del webhook. */
                verifyTokenSecret: SecretRef,
              })
              .strict()
              .optional(),
            /** Plantillas aprobadas en WhatsApp Manager (spec 006). Opcional. */
            templates: z
              .object({
                /** Bienvenida a leads de landing y Lead Ads. Sin ella no se activa `whatsapp.welcome`. */
                welcome: WhatsappTemplateRef.optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
        meta: z
          .object({
            pixelId: emptyOr(z.string().regex(/^[0-9]+$/, { message: "ID de píxel inválido" })),
            adAccountId: emptyOr(
              z
                .string()
                .regex(/^(act_)?[0-9]+$/, { message: "ID de cuenta publicitaria inválido" }),
            ),
            pageId: emptyOr(z.string().regex(/^[0-9]+$/, { message: "ID de página inválido" })),
            capiTokenSecret: SecretRef,
            /** Token de página para leer los leads de la Graph API. */
            pageTokenSecret: SecretRef,
            leadForm: z
              .object({
                fieldMap: LeadFormFieldMap.default({}),
              })
              .strict()
              .optional(),
          })
          .strict(),
        /**
         * Envío de email con la extensión Trigger Email. `smtpSecret` es la credencial
         * SMTP que usa la extensión; el código del motor no la lee.
         */
        email: z
          .object({
            /** Remitente (`dirección` o `Nombre <dirección>`). Obligatorio fuera de draft. */
            from: z.string(),
            smtpSecret: SecretRef,
          })
          .strict()
          .optional(),
        /**
         * Claves públicas de la app web de Firebase que usa el formulario de lead
         * de las landings (App Check). Cambian por instancia. Obligatorias fuera de draft.
         */
        web: z
          .object({
            /** Clave del sitio de reCAPTCHA Enterprise que usa App Check. */
            recaptchaSiteKey: emptyOr(
              z.string().regex(/^[A-Za-z0-9_-]{20,}$/, {
                message: "clave de sitio de reCAPTCHA inválida",
              }),
            ),
            /** `apiKey` de la app web de Firebase. */
            firebaseApiKey: emptyOr(
              z.string().regex(/^AIza[A-Za-z0-9_-]+$/, { message: "apiKey de Firebase inválida" }),
            ),
            /** `appId` de la app web de Firebase (`1:<número>:web:<hex>`). */
            firebaseAppId: emptyOr(
              z.string().regex(/^1:[0-9]+:web:[0-9a-f]+$/, {
                message: "appId de Firebase inválido",
              }),
            ),
          })
          .strict(),
        gtmId: emptyOr(z.string().regex(/^GTM-[A-Z0-9]+$/, { message: "ID de GTM inválido" })),
        ga4MeasurementId: emptyOr(
          z.string().regex(/^G-[A-Z0-9]+$/, { message: "ID de medición de GA4 inválido" }),
        ),
      })
      .strict(),
    segments: z
      .array(
        z
          .object({
            id: Slug,
            label: z.string(),
          })
          .strict(),
      )
      .min(1, { message: "indica al menos un segmento" }),
    pricing: z
      .object({
        budgetRanges: z.array(BudgetRange),
      })
      .strict(),
    sla: z
      .object({
        warnAfterMinutes: z.number().int().positive(),
        breachAfterMinutes: z.number().int().positive(),
      })
      .strict(),
    compliance: z
      .object({
        dataRetentionMonths: z.number().int().positive(),
        internationalTransfer: InternationalTransfer,
      })
      .strict(),
    commission: z
      .object({
        model: CommissionModel,
        /** Fracción entre 0 y 1 (0.1 = 10 %). */
        rate: z.number().min(0).max(1, { message: "la comisión es una fracción entre 0 y 1" }),
      })
      .strict(),
    agents: z
      .object({
        qualification: z
          .object({
            enabled: z.boolean(),
            mode: QualificationMode,
          })
          .strict(),
        proposal: z.object({ enabled: z.boolean() }).strict(),
        persona: z.object({ name: z.string() }).strict(),
        /**
         * Asistente de la landing (spec 008). Los límites que se omitan salen de
         * `agentDefaults.landing` del pack de mercado. El interruptor en caliente
         * es `features.landingChat` (`config/flags`).
         */
        landing: LandingAgentConfig.partial({
          maxTurns: true,
          maxToolCallsPerTurn: true,
          dailyTokenBudget: true,
        }).optional(),
      })
      .strict(),
    features: z
      .object({
        mcpCatalog: z.boolean(),
        /** Interruptor del chat de la landing: apagado, la landing muestra solo el formulario. */
        landingChat: z.boolean().default(false),
      })
      .strict(),
  })
  .strict();

/** Campos que `refineInstanceConfig` comprueba (comunes a la instancia y a la configuración resuelta). */
type RefinableInstance = Pick<
  z.infer<typeof InstanceConfigObject>,
  "status" | "segments" | "sla" | "agency" | "partner" | "channels" | "commission"
>;

/** Comprobaciones entre campos de la instancia: ids únicos, SLA coherente y obligatorios fuera de draft. */
export function refineInstanceConfig(config: RefinableInstance, ctx: z.RefinementCtx): void {
  for (const id of duplicates(config.segments.map((segment) => segment.id))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["segments"],
      message: `id de segmento repetido: ${id}`,
    });
  }

  if (config.sla.breachAfterMinutes <= config.sla.warnAfterMinutes) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sla", "breachAfterMinutes"],
      message: "breachAfterMinutes debe ser mayor que warnAfterMinutes",
    });
  }

  const emailNotify = (
    [
      ["agency", config.agency.notify],
      ["partner", config.partner.notify],
    ] as const
  ).filter(([, notify]) => notify?.channel === "email");
  for (const [owner] of emailNotify) {
    if (config.channels.email !== undefined) continue;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["channels", "email"],
      message: `obligatorio cuando ${owner}.notify.channel es email`,
    });
  }

  const whatsapp = config.channels.whatsapp;
  const metaCloud = whatsapp.bsp === "meta_cloud";
  if (metaCloud && whatsapp.cloudApi === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["channels", "whatsapp", "cloudApi"],
      message: "obligatorio cuando channels.whatsapp.bsp es meta_cloud",
    });
  }

  if (config.status === "draft") return;

  const required: Array<[path: (string | number)[], missing: boolean]> = [
    [["agency", "legalName"], config.agency.legalName.trim() === ""],
    [["partner", "legalName"], config.partner.legalName.trim() === ""],
    [["channels", "whatsapp", "number"], config.channels.whatsapp.number === ""],
    [
      ["channels", "whatsapp", "cloudApi", "phoneNumberId"],
      metaCloud && whatsapp.cloudApi?.phoneNumberId === "",
    ],
    [["commission", "rate"], !(config.commission.rate > 0)],
    [["channels", "email", "from"], config.channels.email?.from.trim() === ""],
    [["channels", "web", "recaptchaSiteKey"], config.channels.web.recaptchaSiteKey === ""],
    [["channels", "web", "firebaseApiKey"], config.channels.web.firebaseApiKey === ""],
    [["channels", "web", "firebaseAppId"], config.channels.web.firebaseAppId === ""],
  ];
  for (const [path, missing] of required) {
    if (!missing) continue;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message:
        path[0] === "commission"
          ? `debe ser mayor que 0: ${REQUIRED_OUTSIDE_DRAFT}`
          : REQUIRED_OUTSIDE_DRAFT,
    });
  }
}

/** Configuración de una instancia (`instances/<id>/instance.yaml`). */
export const InstanceConfig = InstanceConfigObject.superRefine(refineInstanceConfig);
export type InstanceConfig = z.infer<typeof InstanceConfig>;

/**
 * Claves que `InstanceConfig` ya no admite, con el mensaje que `instance:validate`
 * muestra si una instancia aún las declara. La ruta va con puntos desde la raíz.
 */
export const RETIRED_INSTANCE_KEYS: Readonly<Record<string, string>> = {
  "compliance.legalTextsVersion":
    "ya no existe: quítala; la versión del consentimiento sale de legalTexts.version del pack de mercado",
};

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createAgencyNotifyTaskFunction,
  createCrmUpsertTaskFunction,
  createMetaCapiLeadTaskFunction,
  createWhatsappPrivacyNoticeTaskFunction,
  createWhatsappWelcomeTaskFunction,
  LEAD_TASK_RATE_LIMITS,
  LEAD_TASK_RETRY_CONFIG,
} from "./lead-task-functions.js";
import { LEAD_TASK_FUNCTIONS } from "./names.js";

// Locales de prueba: en runtime salen de la configuración resuelta.
const ES_LOCALE = "es-XX"; // hardcoding-ok: valor de prueba
// Bienvenida de WhatsApp ficticia.
const WA_CLOUD_API = {
  phoneNumberId: "100000000000001",
  accessTokenSecret: "secret:WA_TOKEN_TEST",
};
const WA_TEMPLATE = { name: "bienvenida_test", language: "xx", fallbackName: "viajero" };
// Textos legales ficticios: en runtime salen del pack de mercado.
const privacyConfig = (
  whatsapp: Parameters<typeof createWhatsappPrivacyNoticeTaskFunction>[0]["channels"]["whatsapp"],
) => ({
  brand: { domain: "" },
  marketPack: {
    legalTexts: { version: "v-test", privacyNotice: "Aviso ficticio.", privacyPageSlug: "x" },
  },
  channels: { whatsapp },
});

describe("definición de las tareas", () => {
  const functions = {
    crmUpsertTask: createCrmUpsertTaskFunction({ channels: { crm: { provider: "memory" } } }),
    agencyNotifyTask: createAgencyNotifyTaskFunction({
      agency: {},
      market: { locale: ES_LOCALE },
      channels: {},
    }),
    metaCapiLeadTask: createMetaCapiLeadTaskFunction({
      channels: { meta: { pixelId: "", capiTokenSecret: "secret:META_CAPI_ACCESS_TOKEN" } },
    }),
    whatsappWelcomeTask: createWhatsappWelcomeTaskFunction({
      channels: { whatsapp: { bsp: "respond_io" } },
    }),
    whatsappPrivacyNoticeTask: createWhatsappPrivacyNoticeTaskFunction(
      privacyConfig({ bsp: "respond_io" }),
    ),
  };

  it.each(Object.entries(functions))(
    "%s declara retryConfig y rateLimits en su cola",
    (_name, fn) => {
      const trigger = fn.__endpoint.taskQueueTrigger;
      expect(trigger?.retryConfig).toMatchObject(LEAD_TASK_RETRY_CONFIG);
      expect(trigger?.rateLimits).toMatchObject(LEAD_TASK_RATE_LIMITS);
      expect(LEAD_TASK_RETRY_CONFIG.maxAttempts).toBeGreaterThan(1);
    },
  );

  it("con agency.notify por email ata el secreto del destino; sin él no declara secretos", () => {
    const withEmail = createAgencyNotifyTaskFunction({
      agency: { notify: { channel: "email", target: "secret:AGENCY_NOTIFY_TARGET" } },
      market: { locale: ES_LOCALE },
      channels: { email: { from: "" } },
    });
    expect(withEmail.__endpoint.secretEnvironmentVariables).toEqual([
      { key: "AGENCY_NOTIFY_TARGET" },
    ]);
    const otherChannel = createAgencyNotifyTaskFunction({
      agency: { notify: { channel: "slack", target: "secret:AGENCY_NOTIFY_TARGET" } },
      market: { locale: ES_LOCALE },
      channels: {},
    });
    expect(otherChannel.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
    expect(functions.agencyNotifyTask.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
  });

  it("meta.capi.lead ata el secreto de capiTokenSecret solo con pixelId", () => {
    const withPixel = createMetaCapiLeadTaskFunction({
      channels: {
        meta: { pixelId: "000000000000002", capiTokenSecret: "secret:META_CAPI_ACCESS_TOKEN" },
      },
    });
    expect(withPixel.__endpoint.secretEnvironmentVariables).toEqual([
      { key: "META_CAPI_ACCESS_TOKEN" },
    ]);
    const blankPixel = createMetaCapiLeadTaskFunction({
      channels: { meta: { pixelId: "  ", capiTokenSecret: "secret:META_CAPI_ACCESS_TOKEN" } },
    });
    expect(blankPixel.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
    expect(functions.metaCapiLeadTask.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
  });

  it("whatsapp.welcome ata solo el token de cloudApi y solo con la bienvenida configurada", () => {
    const configured = createWhatsappWelcomeTaskFunction({
      channels: {
        whatsapp: {
          bsp: "meta_cloud",
          cloudApi: WA_CLOUD_API,
          templates: { welcome: WA_TEMPLATE },
        },
      },
    });
    expect(configured.__endpoint.secretEnvironmentVariables).toEqual([{ key: "WA_TOKEN_TEST" }]);
    const noTemplate = createWhatsappWelcomeTaskFunction({
      channels: { whatsapp: { bsp: "meta_cloud", cloudApi: WA_CLOUD_API } },
    });
    expect(noTemplate.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
    expect(functions.whatsappWelcomeTask.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
  });

  it("whatsapp.privacyNotice ata solo el token de cloudApi, sin depender de las plantillas", () => {
    const configured = createWhatsappPrivacyNoticeTaskFunction(
      privacyConfig({ bsp: "meta_cloud", cloudApi: WA_CLOUD_API }),
    );
    expect(configured.__endpoint.secretEnvironmentVariables).toEqual([{ key: "WA_TOKEN_TEST" }]);
    const noCloudApi = createWhatsappPrivacyNoticeTaskFunction(
      privacyConfig({ bsp: "meta_cloud" }),
    );
    expect(noCloudApi.__endpoint.secretEnvironmentVariables ?? []).toEqual([]);
    expect(functions.whatsappPrivacyNoticeTask.__endpoint.secretEnvironmentVariables ?? []).toEqual(
      [],
    );
  });

  it("index.ts exporta cada tarea con el nombre de su cola", () => {
    const index = readFileSync(fileURLToPath(new URL("../index.ts", import.meta.url)), "utf8");
    for (const name of Object.values(LEAD_TASK_FUNCTIONS)) {
      expect(index).toMatch(new RegExp(`export const ${name} = `));
      expect(Object.keys(functions)).toContain(name);
    }
    expect(index).toMatch(/export const onLeadCreated = /);
  });
});

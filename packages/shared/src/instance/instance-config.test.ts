import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { parse } from "yaml";
import { LeadSegment, TravelMonth } from "../lead.js";
import { InstanceConfig, LeadFormField, LeadFormFieldValue } from "./instance-config.js";

// Utilidades de test (duplicadas en cada archivo de test para no publicarlas en el build).
/** Primer valor de una lista de `Intl.supportedValuesOf`, para no escribir valores reales. */
function firstSupported(kind: "currency" | "timeZone"): string {
  const value = Intl.supportedValuesOf(kind)[0];
  if (value === undefined) throw new Error(`Intl no expone valores de ${kind}`);
  return value;
}

/** Copia profunda de `base` con `value` en la ruta con puntos `path`. */
function withValue<T>(base: T, path: string, value: unknown): T {
  const copy = structuredClone(base);
  const keys = path.split(".");
  const last = keys.pop();
  if (last === undefined) throw new Error("ruta vacía");
  let node = copy as Record<string, unknown>;
  for (const key of keys) node = node[key] as Record<string, unknown>;
  node[last] = value;
  return copy;
}

/** Issues de un `safeParse` fallido cuyo path coincide con `path` (con puntos). */
function issuesAt(result: z.SafeParseReturnType<unknown, unknown>, path: string) {
  if (result.success) return [];
  return result.error.issues.filter((issue) => issue.path.join(".") === path);
}

/** Paths (con puntos) de todos los issues de un `safeParse`. */
function issuePaths(result: z.SafeParseReturnType<unknown, unknown>): string[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.path.join("."));
}

function loadInstanceYaml(id: string): unknown {
  const file = fileURLToPath(new URL(`../../../../instances/${id}/instance.yaml`, import.meta.url));
  return parse(readFileSync(file, "utf8"));
}

const template = loadInstanceYaml("_template");
const ecEs = loadInstanceYaml("ec-es");

// Número ficticio (código de país no asignado), construido para no parecer un literal real.
const FAKE_E164 = ["+", "999", "0000000"].join("");

const REQUIRED_OUTSIDE_DRAFT = [
  // "agency.legalName" y "channels.whatsapp.number" ya tienen datos ficticios
  // de demo en instances/ec-es/instance.yaml (#68, #23).
  "partner.legalName",
  "commission.rate",
  "channels.email.from",
  "channels.web.recaptchaSiteKey",
  "channels.web.firebaseApiKey",
  "channels.web.firebaseAppId",
  "channels.whatsapp.cloudApi.phoneNumberId",
];

/** ID ficticio de número de la Cloud API (solo dígitos). */
const FAKE_PHONE_NUMBER_ID = "123456789012345";

/** Claves públicas ficticias de la app web de Firebase. */
const FAKE_WEB = {
  "channels.web.recaptchaSiteKey": "fake-recaptcha-site-key-0000",
  "channels.web.firebaseApiKey": "AIzaFAKE-test-api-key",
  "channels.web.firebaseAppId": "1:123456789:web:abc123",
};

/** ec-es en pilot con todos los obligatorios rellenos (valores ficticios). */
function pilotReady(): unknown {
  let raw = withValue(ecEs, "status", "pilot");
  raw = withValue(raw, "channels.email.from", "avisos@example.test");
  raw = withValue(raw, "agency.legalName", "Agencia Ficticia S.A.");
  raw = withValue(raw, "partner.legalName", "Socio Ficticio");
  raw = withValue(raw, "channels.whatsapp.number", FAKE_E164);
  raw = withValue(raw, "commission.rate", 0.1);
  raw = withValue(raw, "channels.whatsapp.cloudApi.phoneNumberId", FAKE_PHONE_NUMBER_ID);
  for (const [path, value] of Object.entries(FAKE_WEB)) raw = withValue(raw, path, value);
  return raw;
}

const SECRET_FIELDS = [
  "agency.notify.target",
  "channels.crm.tokenSecret",
  "channels.whatsapp.webhookSecret",
  "channels.whatsapp.cloudApi.accessTokenSecret",
  "channels.whatsapp.cloudApi.verifyTokenSecret",
  "channels.meta.capiTokenSecret",
  "channels.meta.pageTokenSecret",
  "channels.email.smtpSecret",
];

describe("InstanceConfig con los YAML del repositorio", () => {
  it.each([
    ["_template", template],
    ["ec-es", ecEs],
  ])("parsea instances/%s/instance.yaml en draft", (_id, raw) => {
    const result = InstanceConfig.safeParse(raw);
    expect(issuePaths(result)).toEqual([]);
    expect(result.success).toBe(true);
    expect(result.data?.status).toBe("draft");
  });
});

describe("InstanceConfig: estándares de país, moneda, idioma y zona horaria", () => {
  it.each([
    ["market.country", "ESP", /ISO 3166-1 alfa-2/],
    ["market.currency", "EURO", /ISO 4217/],
    ["market.locale", "es_ES!", /BCP 47/],
    ["market.timezone", "Mars/Olympus", /IANA/],
  ])("rechaza %s = %s con un error que nombra el campo y el estándar", (path, value, standard) => {
    const result = InstanceConfig.safeParse(withValue(ecEs, path, value));
    expect(result.success).toBe(false);
    const issues = issuesAt(result, path);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toMatch(standard);
  });

  it("acepta moneda, idioma y zona horaria válidos cuando se indican", () => {
    let raw = withValue(ecEs, "market.currency", firstSupported("currency"));
    raw = withValue(raw, "market.timezone", firstSupported("timeZone"));
    raw = withValue(raw, "market.locale", "xx-XX");
    raw = withValue(raw, "agency.timezone", firstSupported("timeZone"));
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
  });

  it("rechaza un id que no sigue <destino>-<mercado>[-<sufijo>]", () => {
    const result = InstanceConfig.safeParse(withValue(ecEs, "id", "XX_YY"));
    expect(issuePaths(result)).toEqual(["id"]);
  });
});

describe("InstanceConfig: secretos", () => {
  it.each(SECRET_FIELDS)("rechaza un secreto en claro en %s", (path) => {
    const result = InstanceConfig.safeParse(withValue(ecEs, path, "abc123"));
    expect(result.success).toBe(false);
    const issues = issuesAt(result, path);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toMatch(/secret:NOMBRE/);
  });

  it("acepta una referencia secret:NOMBRE", () => {
    const raw = withValue(ecEs, "channels.crm.tokenSecret", "secret:HUBSPOT_TOKEN");
    expect(InstanceConfig.safeParse(raw).success).toBe(true);
  });
});

describe("InstanceConfig: canales de CRM y aviso", () => {
  it("acepta el proveedor de CRM memory (solo desarrollo)", () => {
    const raw = withValue(ecEs, "channels.crm.provider", "memory");
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
  });

  it("rechaza un proveedor de CRM desconocido", () => {
    const raw = withValue(ecEs, "channels.crm.provider", "otro-crm");
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["channels.crm.provider"]);
  });

  it.each(["meta_cloud", "respond_io", "360dialog", "other"])(
    "acepta el proveedor de WhatsApp %s",
    (bsp) => {
      const raw = withValue(ecEs, "channels.whatsapp.bsp", bsp);
      expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
    },
  );

  it("rechaza un proveedor de WhatsApp desconocido", () => {
    const raw = withValue(ecEs, "channels.whatsapp.bsp", "otro-bsp");
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["channels.whatsapp.bsp"]);
  });

  it("admite omitir agency.notify", () => {
    const raw = structuredClone(ecEs) as { agency: Record<string, unknown> };
    delete raw.agency.notify;
    const result = InstanceConfig.safeParse(raw);
    expect(issuePaths(result)).toEqual([]);
    expect(result.data?.agency.notify).toBeUndefined();
  });

  it("si agency.notify está, exige canal y destino", () => {
    const raw = withValue(ecEs, "agency.notify", { channel: "email" });
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["agency.notify.target"]);
  });

  it("admite partner.notify con el mismo formato que agency.notify", () => {
    const notify = { channel: "email", target: "secret:PARTNER_NOTIFY_TARGET" };
    const result = InstanceConfig.safeParse(withValue(ecEs, "partner.notify", notify));
    expect(issuePaths(result)).toEqual([]);
    expect(result.data?.partner.notify).toEqual(notify);
  });

  it("rechaza un secreto en claro en partner.notify.target", () => {
    const raw = withValue(ecEs, "partner.notify", { channel: "email", target: "a@b.test" });
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["partner.notify.target"]);
  });

  it.each(["agency", "partner"])("si %s.notify usa email, exige channels.email", (owner) => {
    const raw = structuredClone(ecEs) as {
      partner: Record<string, unknown>;
      channels: Record<string, unknown>;
    };
    delete raw.channels.email;
    const notify = { channel: "email", target: "secret:NOTIFY_TARGET" };
    const other = owner === "agency" ? "partner" : "agency";
    const withOwner = withValue(raw, `${owner}.notify`, notify);
    const onlyOwner = withValue(withOwner, `${other}.notify`, undefined);
    const result = InstanceConfig.safeParse(onlyOwner);
    expect(issuePaths(result)).toEqual(["channels.email"]);
    expect(issuesAt(result, "channels.email")[0]?.message).toContain(`${owner}.notify`);
  });

  it("sin canal email no exige channels.email", () => {
    const raw = structuredClone(ecEs) as { channels: Record<string, unknown> };
    delete raw.channels.email;
    const result = InstanceConfig.safeParse(
      withValue(raw, "agency.notify.channel", "whatsapp_group"),
    );
    expect(issuePaths(result)).toEqual([]);
  });
});

describe("InstanceConfig: idioma de la agencia", () => {
  it("admite agency.locale en BCP 47 y lo omite si no está", () => {
    expect(issuePaths(InstanceConfig.safeParse(withValue(ecEs, "agency.locale", "xx-XX")))).toEqual(
      [],
    );
    expect(InstanceConfig.parse(ecEs).agency.locale).toBeUndefined();
  });

  it("rechaza agency.locale fuera de BCP 47", () => {
    const result = InstanceConfig.safeParse(withValue(ecEs, "agency.locale", "es_ES!"));
    expect(issuePaths(result)).toEqual(["agency.locale"]);
    expect(issuesAt(result, "agency.locale")[0]?.message).toMatch(/BCP 47/);
  });
});

describe("InstanceConfig: campos obligatorios según status", () => {
  it("en draft admite vacíos los datos legales, el número de WhatsApp y la comisión", () => {
    expect(InstanceConfig.safeParse(withValue(ecEs, "status", "draft")).success).toBe(true);
  });

  it.each(["pilot", "active", "paused"])(
    "en %s exige datos legales, número de WhatsApp y comisión (un issue por campo)",
    (status) => {
      const result = InstanceConfig.safeParse(withValue(ecEs, "status", status));
      expect(result.success).toBe(false);
      expect(issuePaths(result).sort()).toEqual([...REQUIRED_OUTSIDE_DRAFT].sort());
    },
  );

  it("en pilot pasa con los campos obligatorios rellenos", () => {
    expect(issuePaths(InstanceConfig.safeParse(pilotReady()))).toEqual([]);
  });

  it("en draft admite vacías las claves de channels.web", () => {
    const raw = withValue(ecEs, "status", "draft") as { channels: { web: object } };
    expect(raw.channels.web).toEqual({
      recaptchaSiteKey: "",
      firebaseApiKey: "",
      firebaseAppId: "",
    });
    expect(InstanceConfig.safeParse(raw).success).toBe(true);
  });

  it.each(Object.keys(FAKE_WEB))("en pilot sin %s falla con esa ruta", (path) => {
    const result = InstanceConfig.safeParse(withValue(pilotReady(), path, ""));
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual([path]);
    expect(issuesAt(result, path)[0]?.message).toBe("obligatorio cuando status no es draft");
  });

  it("channels.web es obligatorio en el YAML y no admite claves desconocidas", () => {
    const raw = structuredClone(ecEs) as { channels: Record<string, unknown> };
    delete raw.channels.web;
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["channels.web"]);
    const extra = withValue(ecEs, "channels.web.measurementId", "x");
    expect(issuePaths(InstanceConfig.safeParse(extra))).toEqual(["channels.web"]);
  });

  it.each([
    ["channels.web.recaptchaSiteKey", "corta"],
    ["channels.web.firebaseApiKey", "no-es-una-api-key"],
    ["channels.web.firebaseAppId", "1:123:android:abc"],
  ])("rechaza %s con formato inválido", (path, value) => {
    expect(issuePaths(InstanceConfig.safeParse(withValue(ecEs, path, value)))).toEqual([path]);
  });

  it("rechaza un número de WhatsApp que no está en E.164", () => {
    const result = InstanceConfig.safeParse(
      withValue(ecEs, "channels.whatsapp.number", "600 000 000"),
    );
    expect(issuePaths(result)).toEqual(["channels.whatsapp.number"]);
  });
});

describe("InstanceConfig: channels.whatsapp.cloudApi", () => {
  /** Copia de `base` sin `channels.whatsapp.cloudApi`. */
  function withoutCloudApi(base: unknown): unknown {
    const raw = structuredClone(base) as { channels: { whatsapp: Record<string, unknown> } };
    delete raw.channels.whatsapp.cloudApi;
    return raw;
  }

  it("los YAML del repositorio usan meta_cloud con cloudApi y el secreto de la app de Meta", () => {
    for (const raw of [template, ecEs]) {
      const data = InstanceConfig.parse(raw);
      expect(data.channels.whatsapp.bsp).toBe("meta_cloud");
      expect(data.channels.whatsapp.webhookSecret).toBe("secret:META_APP_SECRET");
      expect(data.channels.whatsapp.cloudApi).toEqual({
        phoneNumberId: "",
        accessTokenSecret: "secret:WHATSAPP_ACCESS_TOKEN",
        verifyTokenSecret: "secret:WHATSAPP_VERIFY_TOKEN",
      });
    }
  });

  it("acepta un cloudApi válido con phoneNumberId relleno", () => {
    const raw = withValue(ecEs, "channels.whatsapp.cloudApi.phoneNumberId", FAKE_PHONE_NUMBER_ID);
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
  });

  it.each(["draft", "pilot"])("con meta_cloud y sin cloudApi falla en %s", (status) => {
    const raw = withoutCloudApi(withValue(pilotReady(), "status", status));
    const result = InstanceConfig.safeParse(raw);
    expect(issuePaths(result)).toEqual(["channels.whatsapp.cloudApi"]);
    expect(issuesAt(result, "channels.whatsapp.cloudApi")[0]?.message).toBe(
      "obligatorio cuando channels.whatsapp.bsp es meta_cloud",
    );
  });

  it.each(["respond_io", "360dialog", "other"])("con %s admite omitir cloudApi", (bsp) => {
    const draft = withoutCloudApi(withValue(ecEs, "channels.whatsapp.bsp", bsp));
    expect(issuePaths(InstanceConfig.safeParse(draft))).toEqual([]);
    const pilot = withoutCloudApi(withValue(pilotReady(), "channels.whatsapp.bsp", bsp));
    expect(issuePaths(InstanceConfig.safeParse(pilot))).toEqual([]);
  });

  it("con otro bsp no exige phoneNumberId fuera de draft", () => {
    let raw = withValue(pilotReady(), "channels.whatsapp.bsp", "respond_io");
    raw = withValue(raw, "channels.whatsapp.cloudApi.phoneNumberId", "");
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
  });

  it("phoneNumberId vacío vale en draft y falla fuera de draft", () => {
    expect(issuePaths(InstanceConfig.safeParse(ecEs))).toEqual([]);
    const path = "channels.whatsapp.cloudApi.phoneNumberId";
    const result = InstanceConfig.safeParse(withValue(pilotReady(), path, ""));
    expect(issuePaths(result)).toEqual([path]);
    expect(issuesAt(result, path)[0]?.message).toBe("obligatorio cuando status no es draft");
  });

  it("rechaza un phoneNumberId que no son solo dígitos", () => {
    const path = "channels.whatsapp.cloudApi.phoneNumberId";
    expect(issuePaths(InstanceConfig.safeParse(withValue(ecEs, path, "12-345")))).toEqual([path]);
  });

  it("cloudApi no admite claves desconocidas", () => {
    const raw = withValue(ecEs, "channels.whatsapp.cloudApi.wabaId", "1");
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual(["channels.whatsapp.cloudApi"]);
  });
});

describe("InstanceConfig: mapa de preguntas del formulario de Meta", () => {
  const FIELD_MAP = "channels.meta.leadForm.fieldMap";

  it("ec-es mapea «¿Cuándo quieres viajar?» a travelMonth", () => {
    const result = InstanceConfig.safeParse(ecEs);
    expect(result.success).toBe(true);
    if (!result.success) return;
    const mapping = result.data.channels.meta.leadForm?.fieldMap.cuando_quieres_viajar;
    expect(mapping).toMatchObject({ field: "travelMonth" });
  });

  it("leadForm es opcional y fieldMap vale {} por defecto", () => {
    const sinLeadForm = withValue(ecEs, "channels.meta.leadForm", undefined);
    expect(InstanceConfig.safeParse(sinLeadForm).success).toBe(true);
    const result = InstanceConfig.safeParse(withValue(ecEs, "channels.meta.leadForm", {}));
    expect(result.success && result.data.channels.meta.leadForm?.fieldMap).toEqual({});
  });

  it("acepta la forma corta y la forma con values para cada destino", () => {
    const fieldMap = {
      comentarios: "notes",
      adultos: "paxAdults",
      ninos: { field: "paxChildren", values: { ninguno: 0, dos: 2 } },
      presupuesto: { field: "budgetRange", values: { bajo: "<1000", medio: "1000-2000" } },
      tipo_viaje: { field: "segment", values: { pareja: "couple" } },
      ofertas: { field: "marketingConsent", values: { si: true, no: false } },
    };
    expect(InstanceConfig.safeParse(withValue(ecEs, FIELD_MAP, fieldMap)).success).toBe(true);
  });

  it("rechaza un campo destino desconocido", () => {
    const result = InstanceConfig.safeParse(withValue(ecEs, FIELD_MAP, { pregunta: "telefono" }));
    expect(result.success).toBe(false);
    expect(issuePaths(result).some((path) => path.startsWith(`${FIELD_MAP}.pregunta`))).toBe(true);
  });

  it.each([
    ["travelMonth", "marzo"],
    ["paxAdults", 0],
    ["paxChildren", 1.5],
    ["budgetRange", "barato"],
    ["segment", "familia"],
    ["notes", "  "],
    ["marketingConsent", "si"],
  ])("rechaza en values un valor inválido para %s", (field, value) => {
    const raw = withValue(ecEs, FIELD_MAP, { pregunta: { field, values: { respuesta: value } } });
    const result = InstanceConfig.safeParse(raw);
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain(`${FIELD_MAP}.pregunta.values.respuesta`);
  });

  it("rechaza claves desconocidas en el mapeo con values", () => {
    const raw = withValue(ecEs, FIELD_MAP, {
      pregunta: { field: "notes", values: {}, extra: true },
    });
    expect(InstanceConfig.safeParse(raw).success).toBe(false);
  });

  it("los valores de travelMonth y segment coinciden con los esquemas del lead", () => {
    expect(LeadFormFieldValue.segment.options).toEqual(LeadSegment.options);
    for (const sample of ["2027-03", "2027-3", "marzo", "2027-03-01"]) {
      expect(LeadFormFieldValue.travelMonth.safeParse(sample).success).toBe(
        TravelMonth.safeParse(sample).success,
      );
    }
    expect(Object.keys(LeadFormFieldValue).sort()).toEqual([...LeadFormField.options].sort());
  });
});

describe("InstanceConfig: channels.whatsapp.templates", () => {
  const welcome = { name: "confirmacion_solicitud", language: "es", fallbackName: "viajero" };

  it("ec-es configura templates.welcome y _template no", () => {
    expect(InstanceConfig.parse(ecEs).channels.whatsapp.templates).toEqual({ welcome });
    expect(InstanceConfig.parse(template).channels.whatsapp.templates).toBeUndefined();
  });

  it("templates y welcome son opcionales", () => {
    expect(
      issuePaths(InstanceConfig.safeParse(withValue(ecEs, "channels.whatsapp.templates", {}))),
    ).toEqual([]);
  });

  it.each(["es", "es_MX", "pt_BR", "fil"])("acepta el idioma %s", (language) => {
    const raw = withValue(ecEs, "channels.whatsapp.templates.welcome.language", language);
    expect(issuePaths(InstanceConfig.safeParse(raw))).toEqual([]);
  });

  it.each([
    ["name", "Bienvenida-Lead"],
    ["name", ""],
    ["language", "es-MX"], // hardcoding-ok: valor de prueba inválido
    ["language", ""],
    ["fallbackName", ""],
    ["fallbackName", "   "],
  ])("rechaza %s = %j", (field, value) => {
    const path = `channels.whatsapp.templates.welcome.${field}`;
    expect(issuePaths(InstanceConfig.safeParse(withValue(ecEs, path, value)))).toEqual([path]);
  });

  it("es estricto en templates y en welcome", () => {
    const extraTemplate = withValue(ecEs, "channels.whatsapp.templates.reminder", welcome);
    expect(InstanceConfig.safeParse(extraTemplate).success).toBe(false);
    const extraField = withValue(ecEs, "channels.whatsapp.templates.welcome.category", "UTILITY");
    expect(InstanceConfig.safeParse(extraField).success).toBe(false);
  });
});

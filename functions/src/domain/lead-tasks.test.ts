import { describe, expect, it } from "vitest";
import {
  activeLeadTasks,
  errorDetail,
  isStaleLeadCreatedEvent,
  LEAD_CREATED_MAX_AGE_MS,
  leadTaskTarget,
  type LeadTaskTarget,
  taskEventType,
  taskIdFor,
} from "./lead-tasks.js";

// ULID ficticio de pruebas.
const LEAD_ID = "01J0000000000000000000000A";
const withPixel = (pixelId: string) => ({ channels: { meta: { pixelId } } });

describe("activeLeadTasks", () => {
  it("con pixelId: crm.upsert, agency.notify y meta.capi.lead", () => {
    expect(activeLeadTasks(withPixel("123456"))).toEqual([
      "crm.upsert",
      "agency.notify",
      "meta.capi.lead",
    ]);
  });

  it.each(["", "  "])("sin pixelId (%j): solo crm.upsert y agency.notify", (pixelId) => {
    expect(activeLeadTasks(withPixel(pixelId))).toEqual(["crm.upsert", "agency.notify"]);
  });
});

describe("activeLeadTasks: whatsapp.welcome", () => {
  // Teléfono ficticio de pruebas.
  const PHONE = "+10000000000"; // hardcoding-ok: teléfono ficticio de prueba
  const WELCOME = { channels: { meta: { pixelId: "" } }, whatsappWelcome: true };
  const target = (source: LeadTaskTarget["source"], phoneE164?: string): LeadTaskTarget => ({
    source,
    contact: phoneE164 === undefined ? {} : { phoneE164 },
  });

  it.each(["landing", "meta_lead_ad"] as const)(
    "%s con teléfono y bienvenida configurada → se encola al final",
    (source) => {
      expect(activeLeadTasks(WELCOME, target(source, PHONE))).toEqual([
        "crm.upsert",
        "agency.notify",
        "whatsapp.welcome",
      ]);
      expect(
        activeLeadTasks({ ...WELCOME, ...withPixel("123456") }, target(source, PHONE)),
      ).toEqual(["crm.upsert", "agency.notify", "meta.capi.lead", "whatsapp.welcome"]);
    },
  );

  it.each(["whatsapp", "manual"] as const)("source %s → nunca se encola", (source) => {
    expect(activeLeadTasks(WELCOME, target(source, PHONE))).not.toContain("whatsapp.welcome");
  });

  it.each([undefined, ""])("sin teléfono (%j) → no se encola", (phone) => {
    expect(activeLeadTasks(WELCOME, target("landing", phone))).not.toContain("whatsapp.welcome");
  });

  it.each([false, undefined])("whatsappWelcome %j → no se encola", (whatsappWelcome) => {
    const config = { channels: { meta: { pixelId: "" } }, whatsappWelcome };
    expect(activeLeadTasks(config, target("landing", PHONE))).not.toContain("whatsapp.welcome");
  });

  it("sin datos del lead → no se encola", () => {
    expect(activeLeadTasks(WELCOME)).toEqual(["crm.upsert", "agency.notify"]);
  });

  it("leadTaskTarget lee source y contacto de un lead válido; si no, undefined", () => {
    const contact = { name: "Test", phoneE164: PHONE, country: "XX", language: "xx" };
    expect(leadTaskTarget({ source: "landing", contact, other: 1 })).toEqual({
      source: "landing",
      contact,
    });
    expect(leadTaskTarget({ source: "landing" })).toBeUndefined();
    expect(leadTaskTarget(undefined)).toBeUndefined();
  });
});

describe("activeLeadTasks: whatsapp.privacyNotice", () => {
  // Teléfono ficticio de pruebas.
  const PHONE = "+10000000000"; // hardcoding-ok: teléfono ficticio de prueba
  const PRIVACY = { channels: { meta: { pixelId: "" } }, whatsappPrivacyNotice: true };
  const target = (source: LeadTaskTarget["source"]): LeadTaskTarget => ({
    source,
    contact: { phoneE164: PHONE },
  });

  it("whatsapp con adaptador → se encola al final", () => {
    expect(activeLeadTasks(PRIVACY, target("whatsapp"))).toEqual([
      "crm.upsert",
      "agency.notify",
      "whatsapp.privacyNotice",
    ]);
    expect(
      activeLeadTasks({ ...PRIVACY, whatsappWelcome: true, ...withPixel("1") }, target("whatsapp")),
    ).toEqual(["crm.upsert", "agency.notify", "meta.capi.lead", "whatsapp.privacyNotice"]);
  });

  it.each(["landing", "meta_lead_ad", "manual"] as const)(
    "source %s → nunca se encola",
    (source) => {
      expect(activeLeadTasks({ ...PRIVACY, whatsappWelcome: true }, target(source))).not.toContain(
        "whatsapp.privacyNotice",
      );
    },
  );

  it.each([false, undefined])("whatsappPrivacyNotice %j (sin adaptador) → no se encola", (flag) => {
    const config = { channels: { meta: { pixelId: "" } }, whatsappPrivacyNotice: flag };
    expect(activeLeadTasks(config, target("whatsapp"))).not.toContain("whatsapp.privacyNotice");
  });

  it("sin datos del lead → no se encola", () => {
    expect(activeLeadTasks(PRIVACY)).toEqual(["crm.upsert", "agency.notify"]);
  });
});

describe("taskIdFor", () => {
  it.each([
    ["crm.upsert", `crm-upsert-${LEAD_ID}`],
    ["agency.notify", `agency-notify-${LEAD_ID}`],
    ["meta.capi.lead", `meta-capi-lead-${LEAD_ID}`],
    ["whatsapp.welcome", `whatsapp-welcome-${LEAD_ID}`],
    ["whatsapp.privacyNotice", `whatsapp-privacyNotice-${LEAD_ID}`],
  ] as const)("%s → %s", (action, expected) => {
    expect(taskIdFor(action, LEAD_ID)).toBe(expected);
  });

  it("es determinista y válido para Cloud Tasks", () => {
    const id = taskIdFor("crm.upsert", LEAD_ID);
    expect(taskIdFor("crm.upsert", LEAD_ID)).toBe(id);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,500}$/);
  });

  it.each(["", "L/1", "L 1", "L.1"])("rechaza un leadId no apto (%j)", (leadId) => {
    expect(() => taskIdFor("crm.upsert", leadId)).toThrow(/leadId inválido/);
  });
});

describe("taskEventType", () => {
  it("compone <acción>.<resultado>", () => {
    expect(taskEventType("crm.upsert", "failed")).toBe("crm.upsert.failed");
    expect(taskEventType("meta.capi.lead", "skipped")).toBe("meta.capi.lead.skipped");
  });
});

describe("errorDetail", () => {
  it("usa el nombre del error, nunca el mensaje", () => {
    class CrmUnavailableError extends Error {
      override name = "CrmUnavailableError";
    }
    expect(errorDetail(new CrmUnavailableError("persona ficticia"))).toBe("CrmUnavailableError");
    expect(errorDetail(new TypeError("x"))).toBe("TypeError");
  });

  it("usa Error si no es un Error o el nombre no es un código válido", () => {
    expect(errorDetail("texto")).toBe("Error");
    const odd = new Error("x");
    odd.name = "nombre con espacios";
    expect(errorDetail(odd)).toBe("Error");
  });
});

describe("isStaleLeadCreatedEvent", () => {
  const now = new Date("2030-01-15T10:00:00.000Z");
  it("acepta eventos recientes y rechaza los que superan la antigüedad máxima", () => {
    expect(isStaleLeadCreatedEvent(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(
      isStaleLeadCreatedEvent(new Date(now.getTime() - LEAD_CREATED_MAX_AGE_MS - 1), now),
    ).toBe(true);
  });
});

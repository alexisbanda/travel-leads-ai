import { describe, expect, it } from "vitest";
import { LeadMessage, WhatsappOutboundIndex, type LeadEvent } from "@tla/shared";
import type { CapiLeadEvent } from "../domain/capi-lead-event.js";
import { InMemoryCrmAdapter, type CrmAdapter } from "../integrations/crm/index.js";
import type {
  Notifier,
  NotifierResolution,
  NotifyMessage,
} from "../integrations/notifier/index.js";
import { MetaCapiError } from "../integrations/meta-capi.js";
import {
  WhatsappSendError,
  type WhatsappSendErrorInfo,
  type WhatsappTemplateMessage,
  type WhatsappTextMessage,
} from "../integrations/whatsapp/index.js";
import { fakeLeadDoc, TEST_LEAD_ID, TEST_NOW } from "./fake-lead.js";
import {
  createAgencyNotifyHandler,
  createCrmUpsertHandler,
  createMetaCapiLeadHandler,
  createWhatsappPrivacyNoticeHandler,
  createWhatsappWelcomeHandler,
  type LeadTaskDeps,
  type MetaCapiSender,
  type TaskLogFields,
} from "./handlers.js";
import type { LeadTaskStore, WhatsappOutboundWrite } from "./lead-task-store.js";

class CrmUnavailableError extends Error {
  override name = "CrmUnavailableError";
}

/** Store en memoria con un lead ficticio. */
function setup(
  leads: Record<string, Record<string, unknown>> = { [TEST_LEAD_ID]: fakeLeadDoc() },
  consents: Record<string, Record<string, unknown>> = {},
) {
  const events: { leadId: string; event: LeadEvent }[] = [];
  const crmIds: Record<string, unknown> = {};
  const outbound: { leadId: string; write: WhatsappOutboundWrite }[] = [];
  const failures = { saveWhatsappOutbound: false };
  const logs: { level: string; message: string; fields: TaskLogFields }[] = [];
  let seq = 0;
  const store: LeadTaskStore = {
    loadLead: async (leadId) => leads[leadId] ?? null,
    loadConsent: async (consentId) => consents[consentId] ?? null,
    addEvent: async (leadId, _eventId, event) => void events.push({ leadId, event }),
    saveCrmIds: async (leadId, ids, _eventId, event) => {
      crmIds[leadId] = ids;
      events.push({ leadId, event });
    },
    hasEvent: async (leadId, type) =>
      events.some((e) => e.leadId === leadId && e.event.type === type),
    saveWhatsappOutbound: async (leadId, write) => {
      if (failures.saveWhatsappOutbound) throw new TypeError("firestore caído");
      outbound.push({ leadId, write });
      events.push({ leadId, event: write.event });
    },
  };
  const log = (level: string) => (message: string, fields: TaskLogFields) =>
    logs.push({ level, message, fields });
  const deps: LeadTaskDeps = {
    store,
    newId: () => `evt-${++seq}`,
    now: () => TEST_NOW,
    log: { info: log("info"), warn: log("warn"), error: log("error") },
  };
  const types = () => events.map((e) => e.event.type);
  return { deps, events, crmIds, outbound, failures, logs, types };
}

const payload = { leadId: TEST_LEAD_ID };
const throwingCrm: CrmAdapter = {
  upsert: async () => {
    throw new CrmUnavailableError("detalle con datos que no deben salir");
  },
};
const okNotifier = () => {
  const notified: string[] = [];
  const notifier: Notifier = {
    notify: async (message) => {
      notified.push(message.lead.leadId);
      return { status: "sent" };
    },
  };
  const resolution: NotifierResolution = { status: "ready", channel: "email", notifier };
  return { notified, resolution };
};

describe("crm.upsert", () => {
  it("con el adaptador en memoria guarda los IDs y registra succeeded", async () => {
    const t = setup();
    const crm = new InMemoryCrmAdapter();
    await createCrmUpsertHandler({ ...t.deps, crm: () => crm })(payload);
    expect(t.crmIds[TEST_LEAD_ID]).toEqual({ contactId: "mem-contact-1", dealId: "mem-deal-1" });
    expect(t.events).toEqual([
      {
        leadId: TEST_LEAD_ID,
        event: { type: "crm.upsert.succeeded", actor: "system", at: TEST_NOW },
      },
    ]);
  });

  it("sin adaptador registra skipped not_implemented, sin IDs y sin lanzar", async () => {
    const t = setup();
    await createCrmUpsertHandler({ ...t.deps, crm: () => null })(payload);
    expect(t.crmIds).toEqual({});
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "crm.upsert.skipped", actor: "system", at: TEST_NOW, detail: "not_implemented" },
    ]);
  });

  it("si el CRM lanza registra failed con el nombre del error y re-lanza para reintentar", async () => {
    const t = setup();
    await expect(
      createCrmUpsertHandler({ ...t.deps, crm: () => throwingCrm })(payload),
    ).rejects.toBeInstanceOf(CrmUnavailableError);
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "crm.upsert.failed", actor: "system", at: TEST_NOW, detail: "CrmUnavailableError" },
    ]);
    expect(JSON.stringify(t.logs)).not.toContain("datos que no deben salir");
  });

  it("un lead que no cumple el esquema registra failed invalid_lead sin reintento", async () => {
    const t = setup({ [TEST_LEAD_ID]: { leadId: TEST_LEAD_ID } });
    await createCrmUpsertHandler({ ...t.deps, crm: () => new InMemoryCrmAdapter() })(payload);
    expect(t.events.map((e) => e.event.detail)).toEqual(["invalid_lead"]);
  });
});

describe("independencia de las tareas", () => {
  it("si crm.upsert falla, agency.notify se ejecuta igual y registra su evento", async () => {
    const t = setup();
    const { notified, resolution } = okNotifier();
    const crmTask = createCrmUpsertHandler({ ...t.deps, crm: () => throwingCrm });
    const notifyTask = createAgencyNotifyHandler({ ...t.deps, notifier: () => resolution });

    // Cada acción es su propia tarea en Cloud Tasks: se ejecutan por separado.
    const results = await Promise.allSettled([crmTask(payload), notifyTask(payload)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    expect(notified).toEqual([TEST_LEAD_ID]);
    expect(t.types().sort()).toEqual(["agency.notify.succeeded", "crm.upsert.failed"]);

    // El reintento de Cloud Tasks vuelve a ejecutar solo crm.upsert.
    await createCrmUpsertHandler({ ...t.deps, crm: () => new InMemoryCrmAdapter() })(payload);
    expect(t.types()).toContain("crm.upsert.succeeded");
    expect(notified).toHaveLength(1);
  });
});

describe("agency.notify", () => {
  it("sin agency.notify: logger.warn sin datos personales, skipped no_channel y no lanza", async () => {
    const t = setup();
    await createAgencyNotifyHandler({ ...t.deps, notifier: () => ({ status: "no_channel" }) })(
      payload,
    );
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "agency.notify.skipped", actor: "system", at: TEST_NOW, detail: "no_channel" },
    ]);
    const warn = t.logs.filter((l) => l.level === "warn");
    expect(warn).toHaveLength(1);
    expect(warn[0]?.fields).toEqual({ action: "agency.notify", leadId: TEST_LEAD_ID });
    expect(JSON.stringify(t.logs)).not.toMatch(/Ficticia|example\.test/);
  });

  it("canal sin implementación: skipped not_implemented", async () => {
    const t = setup();
    await createAgencyNotifyHandler({
      ...t.deps,
      notifier: () => ({ status: "not_implemented", channel: "slack" }),
    })(payload);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["agency.notify.skipped", "not_implemented"],
    ]);
  });

  it("pasa al notifier un mensaje lead_created con los datos del lead", async () => {
    const t = setup();
    const messages: NotifyMessage[] = [];
    const notifier: Notifier = {
      notify: async (message) => {
        messages.push(message);
        return { status: "sent" };
      },
    };
    await createAgencyNotifyHandler({
      ...t.deps,
      notifier: () => ({ status: "ready", channel: "email", notifier }),
    })(payload);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.kind).toBe("lead_created");
    expect(messages[0]?.lead.leadId).toBe(TEST_LEAD_ID);
    expect(t.types()).toEqual(["agency.notify.succeeded"]);
  });

  it("sin destinatarios: skipped no_recipients y aviso en logs sin datos personales", async () => {
    const t = setup();
    const notifier: Notifier = {
      notify: async () => ({ status: "skipped", reason: "no_recipients" }),
    };
    await createAgencyNotifyHandler({
      ...t.deps,
      notifier: () => ({ status: "ready", channel: "email", notifier }),
    })(payload);
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "agency.notify.skipped", actor: "system", at: TEST_NOW, detail: "no_recipients" },
    ]);
    const warn = t.logs.filter((l) => l.level === "warn");
    expect(warn).toHaveLength(1);
    expect(warn[0]?.fields).toEqual({
      action: "agency.notify",
      leadId: TEST_LEAD_ID,
      detail: "no_recipients",
    });
    expect(JSON.stringify(t.logs)).not.toMatch(/Ficticia|example\.test|@/);
  });

  it("si el notifier lanza: failed y re-lanza", async () => {
    const t = setup();
    const notifier: Notifier = {
      notify: async () => {
        throw new TypeError("x");
      },
    };
    await expect(
      createAgencyNotifyHandler({
        ...t.deps,
        notifier: () => ({ status: "ready", channel: "email", notifier }),
      })(payload),
    ).rejects.toBeInstanceOf(TypeError);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["agency.notify.failed", "TypeError"],
    ]);
  });
});

describe("meta.capi.lead", () => {
  // Datos ficticios: nunca datos reales de leads (AGENTS.md).
  const PHONE = "+9900000001"; // hardcoding-ok: teléfono ficticio de prueba
  const EMAIL_HASH = "603ba7ede2fef2a532e27f0bfcd60efbe67c1a0494f8756635779f4d8b56da7b";
  const PHONE_HASH = "5f0ba9fa3f1122ef13b944a40abfe44e7eba9e16934e64200913cb4c402ace14";
  const TOKEN = "token-capi-de-prueba";

  function capiLead(attribution: Record<string, unknown> = { eventId: "evt-ficticio-1" }) {
    const doc = fakeLeadDoc();
    return {
      ...doc,
      contact: { ...(doc.contact as Record<string, unknown>), phoneE164: PHONE },
      attribution,
    };
  }
  const marketing = {
    "consent-ficticio": { purposes: ["contact", "marketing"], grantedAt: TEST_NOW },
  };

  function recordingCapi(result: () => Promise<number>) {
    const sent: CapiLeadEvent[][] = [];
    const capi: MetaCapiSender = async (events) => {
      sent.push(events);
      return result();
    };
    return { sent, capi: () => capi };
  }

  function piiFree(logs: unknown, events: unknown) {
    const text = JSON.stringify({ logs, events });
    for (const forbidden of [
      EMAIL_HASH,
      PHONE_HASH,
      TOKEN,
      "example.test",
      "9900000001",
      "Ficticia",
    ]) {
      expect(text).not.toContain(forbidden);
    }
  }

  it("sin attribution.eventId: skipped no_event_id sin llamar a Meta", async () => {
    const t = setup({ [TEST_LEAD_ID]: capiLead({ fbp: "fb.1.1.123" }) }, marketing);
    const meta = recordingCapi(async () => 1);
    await createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload);
    expect(meta.sent).toEqual([]);
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "meta.capi.lead.skipped", actor: "system", at: TEST_NOW, detail: "no_event_id" },
    ]);
  });

  it("con consentimiento de marketing envía el evento con em/ph en SHA-256 y registra succeeded", async () => {
    const t = setup({ [TEST_LEAD_ID]: capiLead() }, marketing);
    const meta = recordingCapi(async () => 1);
    await createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload);
    expect(meta.sent).toEqual([
      [
        {
          event_name: "Lead",
          event_id: "evt-ficticio-1",
          event_time: Math.floor(TEST_NOW.getTime() / 1000),
          action_source: "website",
          user_data: { em: [EMAIL_HASH], ph: [PHONE_HASH] },
        },
      ],
    ]);
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "meta.capi.lead.succeeded", actor: "system", at: TEST_NOW },
    ]);
    piiFree(t.logs, t.events);
  });

  it("sin consentimiento de marketing (o sin documento de consentimiento) no envía em ni ph", async () => {
    const cases: Record<string, Record<string, unknown>>[] = [
      { "consent-ficticio": { purposes: ["contact"], grantedAt: TEST_NOW } },
      {},
    ];
    for (const consents of cases) {
      const t = setup(
        { [TEST_LEAD_ID]: capiLead({ eventId: "evt-ficticio-1", fbc: "fb.1.1.x" }) },
        consents,
      );
      const meta = recordingCapi(async () => 1);
      await createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload);
      expect(meta.sent[0]?.[0]?.user_data).toEqual({ fbc: "fb.1.1.x" });
      expect(t.types()).toEqual(["meta.capi.lead.succeeded"]);
    }
  });

  it.each([
    ["500", () => new MetaCapiError("status", { status: 500, fbtraceId: "Trace500" })],
    ["429", () => new MetaCapiError("status", { status: 429, code: 4 })],
    ["red", () => new MetaCapiError("network")],
    ["timeout", () => new MetaCapiError("timeout")],
  ])("un %s registra failed con el código y re-lanza para reintentar", async (_name, make) => {
    const t = setup({ [TEST_LEAD_ID]: capiLead() }, marketing);
    const error = make();
    const meta = recordingCapi(async () => {
      throw error;
    });
    await expect(createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload)).rejects.toBe(
      error,
    );
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["meta.capi.lead.failed", error.detail],
    ]);
    const logged = t.logs.filter((l) => l.level === "error");
    expect(logged).toHaveLength(1);
    expect(logged[0]?.fields).toMatchObject({ action: "meta.capi.lead", leadId: TEST_LEAD_ID });
    if (error.status !== undefined) expect(logged[0]?.fields.status).toBe(error.status);
    piiFree(t.logs, t.events);
  });

  it("un 400 registra failed con status, code, subcode y fbtrace_id, sin re-lanzar", async () => {
    const t = setup({ [TEST_LEAD_ID]: capiLead() }, marketing);
    const meta = recordingCapi(async () => {
      throw new MetaCapiError("status", {
        status: 400,
        code: 100,
        subcode: 2804003,
        fbtraceId: "AbCdEf123",
      });
    });
    await createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload);
    expect(t.events.map((e) => e.event)).toEqual([
      { type: "meta.capi.lead.failed", actor: "system", at: TEST_NOW, detail: "meta_capi_400" },
    ]);
    expect(t.logs).toEqual([
      {
        level: "error",
        message: "lead task",
        fields: {
          action: "meta.capi.lead",
          leadId: TEST_LEAD_ID,
          outcome: "failed",
          detail: "meta_capi_400",
          status: 400,
          code: 100,
          subcode: 2804003,
          fbtrace_id: "AbCdEf123",
        },
      },
    ]);
    piiFree(t.logs, t.events);
  });

  it("un error inesperado (p. ej. el secreto) registra failed con su nombre y re-lanza", async () => {
    const t = setup({ [TEST_LEAD_ID]: capiLead() }, marketing);
    const capi = () => {
      throw new TypeError(`sin token ${TOKEN}`);
    };
    await expect(createMetaCapiLeadHandler({ ...t.deps, capi })(payload)).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(t.events.map((e) => e.event.detail)).toEqual(["TypeError"]);
    piiFree(t.logs, t.events);
  });

  it("un lead que no cumple el esquema registra failed invalid_lead sin reintento", async () => {
    const t = setup({ [TEST_LEAD_ID]: { leadId: TEST_LEAD_ID } });
    const meta = recordingCapi(async () => 1);
    await createMetaCapiLeadHandler({ ...t.deps, capi: meta.capi })(payload);
    expect(meta.sent).toEqual([]);
    expect(t.events.map((e) => e.event.detail)).toEqual(["invalid_lead"]);
  });
});

const unusedCapi = () => {
  throw new Error("no debe llamarse");
};

describe("payload y lead ausente", () => {
  it.each([undefined, {}, { leadId: "no-ulid" }])(
    "payload inválido (%j): aviso sin evento y sin lanzar",
    async (bad) => {
      const t = setup();
      await createMetaCapiLeadHandler({ ...t.deps, capi: unusedCapi })(bad);
      expect(t.events).toEqual([]);
      expect(t.logs.map((l) => l.level)).toEqual(["warn"]);
    },
  );

  it("lead que ya no existe: aviso sin evento y sin lanzar", async () => {
    const t = setup({});
    await createCrmUpsertHandler({ ...t.deps, crm: () => new InMemoryCrmAdapter() })(payload);
    expect(t.events).toEqual([]);
    expect(t.logs.map((l) => l.level)).toEqual(["warn"]);
  });
});

describe("whatsapp.welcome", () => {
  // Datos ficticios: nunca datos reales de leads (AGENTS.md).
  const PHONE = "+9900000002"; // hardcoding-ok: teléfono ficticio de prueba
  const WAMID = "wamid.FICTICIO/abc=";
  const TEMPLATE = { name: "bienvenida_test", language: "xx", fallbackName: "viajero" };
  const withContact = {
    "consent-ficticio": { purposes: ["contact"], grantedAt: TEST_NOW },
  };

  function welcomeLead(contact: Record<string, unknown> = {}) {
    const doc = fakeLeadDoc();
    return {
      [TEST_LEAD_ID]: {
        ...doc,
        contact: { ...(doc.contact as Record<string, unknown>), phoneE164: PHONE, ...contact },
      },
    };
  }

  function fakeSender(
    result: () => Promise<{ messageId: string }> = async () => ({ messageId: WAMID }),
  ) {
    const sent: WhatsappTemplateMessage[] = [];
    const sender = {
      adapter: {
        sendTemplate: async (input: WhatsappTemplateMessage) => {
          sent.push(input);
          return result();
        },
      },
      template: TEMPLATE,
    };
    return { sent, whatsapp: () => sender };
  }

  const sendError = (kind: "status" | "network", info: WhatsappSendErrorInfo = {}) =>
    new WhatsappSendError(kind, info);

  function piiFree(logs: unknown, events: unknown) {
    const text = JSON.stringify({ logs, events });
    for (const forbidden of ["9900000002", "Persona", "Ficticia", "example.test"]) {
      expect(text).not.toContain(forbidden);
    }
  }

  it("envía la plantilla con el nombre de pila y escribe índice, mensaje y evento en un lote", async () => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender();
    await createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload);

    expect(wa.sent).toEqual([
      { to: PHONE, name: "bienvenida_test", language: "xx", bodyParams: ["Persona"] },
    ]);
    expect(t.outbound).toHaveLength(1);
    const { write } = t.outbound[0]!;
    expect(LeadMessage.parse(write.message)).toEqual({
      messageId: WAMID,
      direction: "out",
      author: "automation",
      type: "template",
      templateName: "bienvenida_test",
      at: TEST_NOW,
      status: "sent",
      statusAt: TEST_NOW,
    });
    expect(WhatsappOutboundIndex.parse(write.index)).toEqual({
      leadId: TEST_LEAD_ID,
      sentAt: TEST_NOW,
      expiresAt: new Date(TEST_NOW.getTime() + 30 * 24 * 60 * 60 * 1000),
    });
    expect(write.event).toEqual({
      type: "whatsapp.welcome.succeeded",
      actor: "system",
      at: TEST_NOW,
    });
    expect(t.types()).toEqual(["whatsapp.welcome.succeeded"]);
    expect(t.logs).toEqual([
      {
        level: "info",
        message: "lead task",
        fields: {
          action: "whatsapp.welcome",
          leadId: TEST_LEAD_ID,
          outcome: "succeeded",
          wamid: WAMID,
        },
      },
    ]);
    piiFree(t.logs, t.events);
  });

  it.each([PHONE, "1234 5678", "- -"])("nombre sin letras %j → fallbackName", async (name) => {
    const t = setup(welcomeLead({ name }), withContact);
    const wa = fakeSender();
    await createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent[0]?.bodyParams).toEqual(["viajero"]);
    piiFree(t.logs, t.events);
  });

  it("ya enviada (hay succeeded): no reenvía ni añade eventos", async () => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender();
    const handler = createWhatsappWelcomeHandler({ ...t.deps, ...wa });
    await handler(payload);
    await handler(payload);
    expect(wa.sent).toHaveLength(1);
    expect(t.types()).toEqual(["whatsapp.welcome.succeeded"]);
  });

  it.each([
    ["sin documento de consentimiento", {}],
    ["solo marketing", { "consent-ficticio": { purposes: ["marketing"], grantedAt: TEST_NOW } }],
    [
      "consentimiento retirado",
      { "consent-ficticio": { purposes: ["contact"], grantedAt: TEST_NOW, withdrawnAt: TEST_NOW } },
    ],
  ])("%s → skipped no_consent sin llamar al BSP", async (_case, consents) => {
    const t = setup(welcomeLead(), consents);
    const wa = fakeSender();
    await createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent).toEqual([]);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.skipped", "no_consent"],
    ]);
  });

  it("sin teléfono → skipped no_phone; sin bienvenida configurada → skipped not_configured", async () => {
    const t = setup(undefined, withContact);
    const wa = fakeSender();
    await createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent).toEqual([]);
    const u = setup(welcomeLead(), withContact);
    await createWhatsappWelcomeHandler({ ...u.deps, whatsapp: () => null })(payload);
    expect([...t.events, ...u.events].map((e) => e.event.detail)).toEqual([
      "no_phone",
      "not_configured",
    ]);
  });

  it("lead inválido → failed invalid_lead", async () => {
    const t = setup({ [TEST_LEAD_ID]: { leadId: TEST_LEAD_ID } }, withContact);
    await createWhatsappWelcomeHandler({ ...t.deps, ...fakeSender() })(payload);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.failed", "invalid_lead"],
    ]);
  });

  it("131030 (destinatario rechazado) → skipped con el código, sin reintento", async () => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender(async () => {
      throw sendError("status", {
        status: 400,
        code: 131030,
        recipientRejected: true,
        traceId: "Atrace",
      });
    });
    await expect(
      createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload),
    ).resolves.toBeUndefined();
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.skipped", "whatsapp_131030"],
    ]);
    expect(t.outbound).toEqual([]);
    expect(t.logs[0]?.fields).toEqual({
      action: "whatsapp.welcome",
      leadId: TEST_LEAD_ID,
      outcome: "skipped",
      detail: "whatsapp_131030",
      status: 400,
      code: 131030,
      fbtrace_id: "Atrace",
    });
    piiFree(t.logs, t.events);
  });

  it.each([
    ["HTTP 500", sendError("status", { status: 500 }), "whatsapp_http_500"],
    [
      "130429",
      sendError("status", { status: 400, code: 130429, rateLimited: true }),
      "whatsapp_130429",
    ],
    ["red caída", sendError("network"), "whatsapp_network"],
  ])("%s → failed y re-lanza para reintentar", async (_case, error, detail) => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender(async () => {
      throw error;
    });
    await expect(createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload)).rejects.toBe(error);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.failed", detail],
    ]);
    expect(t.logs.map((l) => l.level)).toEqual(["error"]);
  });

  it("otro 4xx de Meta → failed sin reintento", async () => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender(async () => {
      throw sendError("status", { status: 400, code: 132001 });
    });
    await expect(
      createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload),
    ).resolves.toBeUndefined();
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.failed", "whatsapp_132001"],
    ]);
  });

  it("error inesperado del adaptador → failed con el nombre y re-lanza", async () => {
    const t = setup(welcomeLead(), withContact);
    const wa = fakeSender(async () => {
      throw new RangeError(`detalle con ${PHONE}`);
    });
    await expect(createWhatsappWelcomeHandler({ ...t.deps, ...wa })(payload)).rejects.toThrow(
      RangeError,
    );
    expect(t.events.map((e) => e.event.detail)).toEqual(["RangeError"]);
    piiFree(t.logs, t.events);
  });

  it("enviada pero el lote falla: no re-lanza (no reenvía), log con wamid y succeeded not_recorded", async () => {
    const t = setup(welcomeLead(), withContact);
    t.failures.saveWhatsappOutbound = true;
    const wa = fakeSender();
    const handler = createWhatsappWelcomeHandler({ ...t.deps, ...wa });
    await expect(handler(payload)).resolves.toBeUndefined();
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.welcome.succeeded", "not_recorded"],
    ]);
    expect(t.logs[0]).toMatchObject({
      level: "error",
      fields: { leadId: TEST_LEAD_ID, wamid: WAMID, detail: "TypeError" },
    });
    await handler(payload);
    expect(wa.sent).toHaveLength(1);
    piiFree(t.logs, t.events);
  });
});

describe("whatsapp.privacyNotice", () => {
  // Datos ficticios: nunca datos reales de leads (AGENTS.md). Los textos legales salen del
  // pack de mercado en runtime.
  const PHONE = "+9900000004"; // hardcoding-ok: teléfono ficticio de prueba
  const WAMID = "wamid.FICTICIO/priv=";
  const NOTICE = "Aviso ficticio de privacidad.";
  const DOMAIN = "agencia.example.test";
  const URL = `https://${DOMAIN}/legal/politica-test`;
  const HOUR = 60 * 60 * 1000;

  /** Lead de WhatsApp; `lastInboundAt: null` lo deja sin `whatsapp.lastInboundAt`. */
  function whatsappLead(
    lastInboundAt: Date | null = TEST_NOW,
    contact: Record<string, unknown> = { phoneE164: PHONE },
  ) {
    const doc = fakeLeadDoc();
    const { email: _email, ...base } = doc.contact as Record<string, unknown>;
    return {
      [TEST_LEAD_ID]: {
        ...doc,
        source: "whatsapp",
        contact: { ...base, ...contact },
        ...(lastInboundAt !== null && { whatsapp: { lastInboundAt } }),
      },
    };
  }

  function fakeSender(
    domain = DOMAIN,
    result: () => Promise<{ messageId: string }> = async () => ({ messageId: WAMID }),
  ) {
    const sent: WhatsappTextMessage[] = [];
    const sender = {
      adapter: {
        sendText: async (input: WhatsappTextMessage) => {
          sent.push(input);
          return result();
        },
      },
      notice: { privacyNotice: NOTICE, domain, privacyPageSlug: "politica-test" },
      textVersion: "v-test-1",
    };
    return { sent, whatsapp: () => sender };
  }

  function piiFree(logs: unknown, events: unknown) {
    const text = JSON.stringify({ logs, events });
    for (const forbidden of ["9900000004", "Persona", "Ficticia", NOTICE]) {
      expect(text).not.toContain(forbidden);
    }
  }

  it("envía el aviso con el enlace y escribe índice, mensaje automation y evento con textVersion", async () => {
    const t = setup(whatsappLead(new Date(TEST_NOW.getTime() - HOUR)));
    const wa = fakeSender();
    await createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload);

    const text = `${NOTICE}\n\n${URL}`;
    expect(wa.sent).toEqual([{ to: PHONE, text }]);
    expect(t.outbound).toHaveLength(1);
    const { write } = t.outbound[0]!;
    expect(LeadMessage.parse(write.message)).toEqual({
      messageId: WAMID,
      direction: "out",
      author: "automation",
      type: "text",
      text,
      at: TEST_NOW,
      status: "sent",
      statusAt: TEST_NOW,
    });
    expect(WhatsappOutboundIndex.parse(write.index)).toEqual({
      leadId: TEST_LEAD_ID,
      sentAt: TEST_NOW,
      expiresAt: new Date(TEST_NOW.getTime() + 30 * 24 * HOUR),
    });
    expect(write.event).toEqual({
      type: "whatsapp.privacyNotice.succeeded",
      actor: "system",
      at: TEST_NOW,
      textVersion: "v-test-1",
    });
    expect(t.types()).toEqual(["whatsapp.privacyNotice.succeeded"]);
    expect(t.logs).toEqual([
      {
        level: "info",
        message: "lead task",
        fields: {
          action: "whatsapp.privacyNotice",
          leadId: TEST_LEAD_ID,
          outcome: "succeeded",
          wamid: WAMID,
        },
      },
    ]);
    piiFree(t.logs, t.events);
  });

  it("sin brand.domain: envía solo el aviso y registra detail no_privacy_url", async () => {
    const t = setup(whatsappLead());
    const wa = fakeSender("");
    await createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent).toEqual([{ to: PHONE, text: NOTICE }]);
    expect(t.outbound[0]?.write.message.text).toBe(NOTICE);
    expect(t.outbound[0]?.write.event).toEqual({
      type: "whatsapp.privacyNotice.succeeded",
      actor: "system",
      at: TEST_NOW,
      detail: "no_privacy_url",
      textVersion: "v-test-1",
    });
  });

  it.each([
    ["justo a las 24 h", new Date(TEST_NOW.getTime() - 24 * HOUR)],
    ["hace 3 días", new Date(TEST_NOW.getTime() - 72 * HOUR)],
    ["sin lastInboundAt", null],
  ])("ventana cerrada (%s) → skipped window_closed sin llamar al adaptador", async (_c, at) => {
    const t = setup(whatsappLead(at));
    const wa = fakeSender();
    await createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent).toEqual([]);
    expect(t.outbound).toEqual([]);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.privacyNotice.skipped", "window_closed"],
    ]);
  });

  it("ya enviado (hay succeeded): no reenvía ni añade eventos", async () => {
    const t = setup(whatsappLead());
    const wa = fakeSender();
    const handler = createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa });
    await handler(payload);
    await handler(payload);
    expect(wa.sent).toHaveLength(1);
    expect(t.types()).toEqual(["whatsapp.privacyNotice.succeeded"]);
  });

  it("sin teléfono → skipped no_phone; sin envío configurado → skipped not_configured", async () => {
    const t = setup(whatsappLead(TEST_NOW, { email: "qa@example.test" }));
    const wa = fakeSender();
    await createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload);
    expect(wa.sent).toEqual([]);
    const u = setup(whatsappLead());
    await createWhatsappPrivacyNoticeHandler({ ...u.deps, whatsapp: () => null })(payload);
    expect([...t.events, ...u.events].map((e) => e.event.detail)).toEqual([
      "no_phone",
      "not_configured",
    ]);
  });

  it("lead inválido → failed invalid_lead", async () => {
    const t = setup({ [TEST_LEAD_ID]: { leadId: TEST_LEAD_ID } });
    await createWhatsappPrivacyNoticeHandler({ ...t.deps, ...fakeSender() })(payload);
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.privacyNotice.failed", "invalid_lead"],
    ]);
  });

  it("131026 (destinatario rechazado) → skipped con el código, sin reintento", async () => {
    const t = setup(whatsappLead());
    const wa = fakeSender(DOMAIN, async () => {
      throw new WhatsappSendError("status", { status: 400, code: 131026, recipientRejected: true });
    });
    await expect(
      createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload),
    ).resolves.toBeUndefined();
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.privacyNotice.skipped", "whatsapp_131026"],
    ]);
    expect(t.outbound).toEqual([]);
    piiFree(t.logs, t.events);
  });

  it.each([
    ["HTTP 500", new WhatsappSendError("status", { status: 500 }), "whatsapp_http_500"],
    ["HTTP 429", new WhatsappSendError("status", { status: 429 }), "whatsapp_http_429"],
    ["red caída", new WhatsappSendError("network"), "whatsapp_network"],
  ])("%s → failed y re-lanza para reintentar", async (_case, error, detail) => {
    const t = setup(whatsappLead());
    const wa = fakeSender(DOMAIN, async () => {
      throw error;
    });
    await expect(createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload)).rejects.toBe(
      error,
    );
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.privacyNotice.failed", detail],
    ]);
  });

  it("otro 4xx de Meta → failed sin reintento", async () => {
    const t = setup(whatsappLead());
    const wa = fakeSender(DOMAIN, async () => {
      throw new WhatsappSendError("status", { status: 400, code: 132001 });
    });
    await expect(
      createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa })(payload),
    ).resolves.toBeUndefined();
    expect(t.events.map((e) => [e.event.type, e.event.detail])).toEqual([
      ["whatsapp.privacyNotice.failed", "whatsapp_132001"],
    ]);
  });

  it("enviado pero el lote falla: no re-lanza, log con wamid y succeeded not_recorded con textVersion", async () => {
    const t = setup(whatsappLead());
    t.failures.saveWhatsappOutbound = true;
    const wa = fakeSender();
    const handler = createWhatsappPrivacyNoticeHandler({ ...t.deps, ...wa });
    await expect(handler(payload)).resolves.toBeUndefined();
    expect(t.events.map((e) => e.event)).toEqual([
      {
        type: "whatsapp.privacyNotice.succeeded",
        actor: "system",
        at: TEST_NOW,
        detail: "not_recorded",
        textVersion: "v-test-1",
      },
    ]);
    expect(t.logs[0]).toMatchObject({
      level: "error",
      fields: { action: "whatsapp.privacyNotice", leadId: TEST_LEAD_ID, wamid: WAMID },
    });
    await handler(payload);
    expect(wa.sent).toHaveLength(1);
    piiFree(t.logs, t.events);
  });
});

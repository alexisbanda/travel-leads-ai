import { deleteApp, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  LEAD_MESSAGES_SUBCOLLECTION,
  WHATSAPP_OUTBOUND_COLLECTION,
  whatsappDocId,
} from "@tla/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ulid } from "../domain/ulid.js";
import { InMemoryCrmAdapter, type CrmAdapter } from "../integrations/crm/index.js";
import {
  CONSENTS_COLLECTION,
  LEAD_EVENTS_SUBCOLLECTION,
  LEADS_COLLECTION,
} from "../integrations/landing-lead-store.js";
import { createTaskQueueEnqueuer, type TaskQueueLike } from "../integrations/task-queue.js";
import { createOnLeadCreatedHandler } from "../triggers/on-lead-created.js";
import { fakeLeadDoc } from "./fake-lead.js";
import {
  createAgencyNotifyHandler,
  createCrmUpsertHandler,
  createMetaCapiLeadHandler,
  createWhatsappPrivacyNoticeHandler,
  createWhatsappWelcomeHandler,
  type LeadTaskDeps,
} from "./handlers.js";
import { createFirestoreLeadTaskStore } from "./lead-task-store.js";

/**
 * Integración con el emulador de Firestore: `pnpm --filter functions test:emulator`.
 * Sin `FIRESTORE_EMULATOR_HOST` se salta. Proyecto `demo-*`: nunca toca proyectos reales.
 * Cada test usa su propio lead (ULID nuevo) y no vacía la base: convive con otros tests.
 */
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? "";
const PROJECT_ID = process.env.GCLOUD_PROJECT?.startsWith("demo-")
  ? process.env.GCLOUD_PROJECT
  : "demo-tla-ingest";

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe.skipIf(EMULATOR_HOST === "")("tareas de un lead contra el emulador de Firestore", () => {
  let app: App;
  let db: Firestore;
  let deps: LeadTaskDeps;

  beforeAll(() => {
    app = initializeApp({ projectId: PROJECT_ID }, "lead-tasks-emulator-test");
    db = getFirestore(app);
    deps = {
      store: createFirestoreLeadTaskStore(() => db),
      newId: () => ulid(),
      now: () => new Date(),
      log: silent,
    };
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  async function createLead(): Promise<string> {
    const leadId = ulid();
    await db.collection(LEADS_COLLECTION).doc(leadId).create(fakeLeadDoc(leadId));
    return leadId;
  }

  async function eventTypes(leadId: string): Promise<string[]> {
    const events = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_EVENTS_SUBCOLLECTION)
      .get();
    return events.docs.map((doc) => doc.get("type") as string).sort();
  }

  it("al crear un lead se encola una tarea por acción activa; reencolar no duplica", async () => {
    const leadId = await createLead();
    const tasks: string[] = [];
    const queueFor = (queue: string): TaskQueueLike => ({
      async enqueue(_data, opts) {
        const key = `${queue}/${opts?.id ?? ""}`;
        if (tasks.includes(key)) {
          throw Object.assign(new Error("ya existe"), { code: "functions/task-already-exists" });
        }
        tasks.push(key);
      },
    });
    const run = (pixelId: string) =>
      createOnLeadCreatedHandler({
        config: { channels: { meta: { pixelId } } },
        enqueuer: () => createTaskQueueEnqueuer(queueFor, ""),
        now: () => new Date(),
        log: silent,
      });
    const event = { params: { leadId }, time: new Date().toISOString() };

    await run("123456")(event);
    await run("123456")(event); // entrega duplicada del trigger
    expect(tasks).toEqual([
      `crmUpsertTask/crm-upsert-${leadId}`,
      `agencyNotifyTask/agency-notify-${leadId}`,
      `metaCapiLeadTask/meta-capi-lead-${leadId}`,
    ]);

    const other = await createLead();
    tasks.length = 0;
    await run("")({ params: { leadId: other }, time: new Date().toISOString() });
    expect(tasks).toEqual([
      `crmUpsertTask/crm-upsert-${other}`,
      `agencyNotifyTask/agency-notify-${other}`,
    ]);
  });

  it("crm.upsert con el adaptador en memoria guarda crm.contactId y crm.dealId y el evento", async () => {
    const leadId = await createLead();
    const crm = new InMemoryCrmAdapter();
    await createCrmUpsertHandler({ ...deps, crm: () => crm })({ leadId });

    const lead = await db.collection(LEADS_COLLECTION).doc(leadId).get();
    expect(lead.get("crm")).toEqual({ contactId: "mem-contact-1", dealId: "mem-deal-1" });
    expect(lead.get("contact.name")).toBe("Persona Ficticia");
    expect(await eventTypes(leadId)).toEqual(["crm.upsert.succeeded"]);
  });

  it("cada tarea ejecutada añade su evento <acción>.<resultado> al lead", async () => {
    const leadId = await createLead();
    const failingCrm: CrmAdapter = {
      upsert: async () => {
        throw new RangeError("fallo simulado");
      },
    };
    await expect(
      createCrmUpsertHandler({ ...deps, crm: () => failingCrm })({ leadId }),
    ).rejects.toBeInstanceOf(RangeError);
    await createAgencyNotifyHandler({ ...deps, notifier: () => ({ status: "no_channel" }) })({
      leadId,
    });
    // El lead ficticio no trae attribution.eventId: skipped no_event_id, sin llamar a Meta.
    await createMetaCapiLeadHandler({
      ...deps,
      capi: () => {
        throw new Error("no debe llamarse");
      },
    })({ leadId });

    expect(await eventTypes(leadId)).toEqual([
      "agency.notify.skipped",
      "crm.upsert.failed",
      "meta.capi.lead.skipped",
    ]);
    const failed = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_EVENTS_SUBCOLLECTION)
      .where("type", "==", "crm.upsert.failed")
      .get();
    expect(failed.docs.map((doc) => [doc.get("actor"), doc.get("detail")])).toEqual([
      ["system", "RangeError"],
    ]);
    const lead = await db.collection(LEADS_COLLECTION).doc(leadId).get();
    expect(lead.get("crm")).toBeUndefined();
  });

  it("whatsapp.welcome: lead de landing con consentimiento → waOutbound, messages/ y evento succeeded", async () => {
    // Datos ficticios: teléfono y wamid de prueba.
    const PHONE = "+9900000003"; // hardcoding-ok: teléfono ficticio de prueba
    const leadId = ulid();
    const doc = fakeLeadDoc(leadId);
    const consentId = `consent-${leadId}`;
    await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .create({
        ...doc,
        consentId,
        contact: { ...(doc.contact as Record<string, unknown>), phoneE164: PHONE },
      });
    await db
      .collection(CONSENTS_COLLECTION)
      .doc(consentId)
      .create({ purposes: ["contact"], grantedAt: new Date() });
    const wamid = `wamid.FICTICIO/${leadId}=`;
    const sent: unknown[] = [];
    const handler = createWhatsappWelcomeHandler({
      ...deps,
      whatsapp: () => ({
        adapter: {
          sendTemplate: async (input) => {
            sent.push(input);
            return { messageId: wamid };
          },
        },
        template: { name: "bienvenida_test", language: "xx", fallbackName: "viajero" },
      }),
    });
    await handler({ leadId });
    await handler({ leadId }); // reintento tras un éxito: no reenvía

    expect(sent).toEqual([
      { to: PHONE, name: "bienvenida_test", language: "xx", bodyParams: ["Persona"] },
    ]);
    const docId = whatsappDocId(wamid);
    const index = await db.collection(WHATSAPP_OUTBOUND_COLLECTION).doc(docId).get();
    expect(index.get("leadId")).toBe(leadId);
    expect(index.get("sentAt")).toBeInstanceOf(Timestamp);
    const ttl = index.get("expiresAt").toMillis() - index.get("sentAt").toMillis();
    expect(ttl).toBe(30 * 24 * 60 * 60 * 1000);
    const message = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_MESSAGES_SUBCOLLECTION)
      .doc(docId)
      .get();
    expect(message.data()).toMatchObject({
      messageId: wamid,
      direction: "out",
      author: "automation",
      type: "template",
      templateName: "bienvenida_test",
      status: "sent",
    });
    expect(message.get("text")).toBeUndefined();
    expect(message.get("statusAt")).toBeInstanceOf(Timestamp);
    expect(await eventTypes(leadId)).toEqual(["whatsapp.welcome.succeeded"]);
  });
  it("whatsapp.privacyNotice: lead de whatsapp → waOutbound, messages/ automation y evento con textVersion; sigue new y sin sla", async () => {
    // Datos ficticios: teléfono, wamid y textos de prueba (en runtime salen del pack).
    const PHONE = "+9900000005"; // hardcoding-ok: teléfono ficticio de prueba
    const NOTICE = "Aviso ficticio de privacidad.";
    const leadId = ulid();
    const doc = fakeLeadDoc(leadId);
    const { email: _email, ...contact } = doc.contact as Record<string, unknown>;
    await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .create({
        ...doc,
        source: "whatsapp",
        contact: { ...contact, phoneE164: PHONE },
        whatsapp: { lastInboundAt: new Date(Date.now() - 60_000) },
      });
    const wamid = `wamid.FICTICIO/priv-${leadId}=`;
    const sent: unknown[] = [];
    const handler = createWhatsappPrivacyNoticeHandler({
      ...deps,
      whatsapp: () => ({
        adapter: {
          sendText: async (input) => {
            sent.push(input);
            return { messageId: wamid };
          },
        },
        notice: { privacyNotice: NOTICE, domain: "agencia.example.test", privacyPageSlug: "x" },
        textVersion: "v-test-1",
      }),
    });
    await handler({ leadId });
    await handler({ leadId }); // reintento tras un éxito: no reenvía

    const text = `${NOTICE}\n\nhttps://agencia.example.test/legal/x`;
    expect(sent).toEqual([{ to: PHONE, text }]);
    const docId = whatsappDocId(wamid);
    const index = await db.collection(WHATSAPP_OUTBOUND_COLLECTION).doc(docId).get();
    expect(index.get("leadId")).toBe(leadId);
    const message = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_MESSAGES_SUBCOLLECTION)
      .doc(docId)
      .get();
    expect(message.data()).toMatchObject({
      messageId: wamid,
      direction: "out",
      author: "automation",
      type: "text",
      text,
      status: "sent",
    });
    const events = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_EVENTS_SUBCOLLECTION)
      .get();
    expect(events.docs.map((d) => [d.get("type"), d.get("textVersion"), d.get("detail")])).toEqual([
      ["whatsapp.privacyNotice.succeeded", "v-test-1", undefined],
    ]);
    const lead = await db.collection(LEADS_COLLECTION).doc(leadId).get();
    expect(lead.get("status")).toBe("new");
    expect(lead.get("sla")).toBeUndefined();
    expect(lead.get("sla.firstResponseAt")).toBeUndefined();
  });

  it("whatsapp.privacyNotice: ventana cerrada → skipped window_closed, sin messages/ ni envío", async () => {
    const PHONE = "+9900000006"; // hardcoding-ok: teléfono ficticio de prueba
    const leadId = ulid();
    const doc = fakeLeadDoc(leadId);
    await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .create({
        ...doc,
        source: "whatsapp",
        contact: { ...(doc.contact as Record<string, unknown>), phoneE164: PHONE },
        whatsapp: { lastInboundAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
      });
    const sent: unknown[] = [];
    await createWhatsappPrivacyNoticeHandler({
      ...deps,
      whatsapp: () => ({
        adapter: {
          sendText: async (input) => {
            sent.push(input);
            return { messageId: "wamid.NO" };
          },
        },
        notice: { privacyNotice: "Aviso ficticio.", domain: "", privacyPageSlug: "x" },
        textVersion: "v-test-1",
      }),
    })({ leadId });
    expect(sent).toEqual([]);
    const messages = await db
      .collection(LEADS_COLLECTION)
      .doc(leadId)
      .collection(LEAD_MESSAGES_SUBCOLLECTION)
      .get();
    expect(messages.empty).toBe(true);
    expect(await eventTypes(leadId)).toEqual(["whatsapp.privacyNotice.skipped"]);
  });
});

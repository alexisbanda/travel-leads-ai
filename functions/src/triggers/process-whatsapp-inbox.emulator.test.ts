import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deleteApp, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { whatsappInboxId, type WhatsappInboundEvent } from "@tla/shared";
import type { WhatsappLeadSettings } from "../domain/whatsapp-lead.js";
import { ulid } from "../domain/ulid.js";
import { INBOX_COLLECTION, INBOX_TTL_MS } from "../http/meta-lead-webhook.js";
import {
  createWhatsappWebhookHandler,
  saveWhatsappInboxIfAbsent,
  type WhatsappWebhookResponse,
} from "../http/whatsapp-webhook.js";
import {
  CONSENTS_COLLECTION,
  LEAD_EVENTS_SUBCOLLECTION,
  LEADS_COLLECTION,
  runIngestTransaction,
} from "../integrations/landing-lead-store.js";
import type { EnqueueRequest } from "../integrations/task-queue.js";
import { createWhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import { createOnLeadCreatedHandler } from "./on-lead-created.js";
import { createFirestoreInboxErrorMarker } from "./process-meta-inbox.js";
import { createProcessWhatsappInboxHandler } from "./process-whatsapp-inbox.js";

/**
 * Integración con el emulador de Firestore: `pnpm --filter functions test:emulator`.
 * Sin `FIRESTORE_EMULATOR_HOST` se salta. Proyecto `demo-*`: nunca toca proyectos reales.
 * Solo corre el emulador de Firestore: los triggers se invocan a mano con el documento
 * escrito, como haría Firebase.
 */
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? "";
const PROJECT_ID = process.env.GCLOUD_PROJECT?.startsWith("demo-")
  ? process.env.GCLOUD_PROJECT
  : "demo-tla-ingest";

const APP_SECRET = "test-app-secret";
// Valores sintéticos: en runtime salen de la configuración resuelta.
const SETTINGS: WhatsappLeadSettings = {
  phoneDefaultRegion: "YY",
  marketCountry: "YY",
  locale: "xx-YY",
  dataRetentionMonths: 24,
  legalTextsVersion: "2026-01",
};
const NOW = new Date("2030-01-15T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
/** Dos transacciones en conflicto: el emulador hace esperar a una y la reintenta. */
const PARALLEL_TIMEOUT_MS = 30_000;
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

function fixture(): Buffer {
  return readFileSync(
    fileURLToPath(
      new URL("../../test/fixtures/whatsapp-cloud-delivery-inbound.json", import.meta.url),
    ),
  );
}

const [TEXT, IMAGE] = createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET })
  .parseDelivery(JSON.parse(fixture().toString("utf8")))
  .filter((e): e is WhatsappInboundEvent => e.kind === "inbound") as [
  WhatsappInboundEvent,
  WhatsappInboundEvent,
];

/** Mensaje de texto del mismo remitente, con otro `wamid`, `offsetMs` después del primero. */
function later(n: number, offsetMs: number): WhatsappInboundEvent {
  return {
    ...TEXT,
    messageId: `wamid.TEST10${n}`,
    timestamp: new Date(TEXT.timestamp.getTime() + offsetMs),
  };
}

describe.skipIf(EMULATOR_HOST === "")(
  "processWhatsappInbox contra el emulador de Firestore",
  () => {
    let app: App;
    let db: Firestore;
    let handler: ReturnType<typeof createProcessWhatsappInboxHandler>;

    beforeAll(() => {
      app = initializeApp({ projectId: PROJECT_ID }, "process-whatsapp-inbox-emulator-test");
      db = getFirestore(app);
      handler = createProcessWhatsappInboxHandler({
        settings: () => SETTINGS,
        newId: () => ulid(),
        now: () => NOW,
        runIngestTransaction: (request) => runIngestTransaction(db, request),
        markInboxError: createFirestoreInboxErrorMarker(() => db),
        log: silent,
      });
    });

    afterAll(async () => {
      await deleteApp(app);
    });

    beforeEach(async () => {
      const url = `http://${EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
      const response = await fetch(url, { method: "DELETE" });
      expect(response.ok).toBe(true);
    });

    /** Guarda el evento como el webhook y devuelve lo que recibe el trigger. */
    async function deliver(event: WhatsappInboundEvent) {
      const inboxId = whatsappInboxId(event);
      await saveWhatsappInboxIfAbsent(db, inboxId, {
        source: "whatsapp",
        event,
        receivedAt: NOW,
        expiresAt: new Date(NOW.getTime() + INBOX_TTL_MS),
      });
      return readInbox(inboxId);
    }

    async function readInbox(inboxId: string) {
      const snap = await db.collection(INBOX_COLLECTION).doc(inboxId).get();
      return { inboxId, after: snap.data() };
    }

    async function leadOf(inboxId: string) {
      const leadId = (await readInbox(inboxId)).after?.leadId as string;
      const ref = db.collection(LEADS_COLLECTION).doc(leadId);
      const [lead, events, messages] = await Promise.all([
        ref.get(),
        ref.collection(LEAD_EVENTS_SUBCOLLECTION).get(),
        ref.collection("messages").get(),
      ]);
      return {
        leadId,
        lead: lead.data() ?? {},
        events: events.docs.map((d) => d.data()),
        messages: new Map(messages.docs.map((d) => [d.id, d.data()])),
      };
    }

    const count = async (collection: string) => (await db.collection(collection).get()).size;

    /** Lead, consentimiento, atribución y mensajes que deja el fixture. */
    async function expectFixtureLead() {
      expect(await count(LEADS_COLLECTION)).toBe(1);
      expect(await count(CONSENTS_COLLECTION)).toBe(1);
      const first = await readInbox(whatsappInboxId(TEXT));
      const second = await readInbox(whatsappInboxId(IMAGE));
      expect(first.after).toMatchObject({ status: "processed" });
      expect(second.after).toMatchObject({ status: "processed", leadId: first.after?.leadId });

      const { leadId, lead, events, messages } = await leadOf(first.inboxId);
      expect(lead).toMatchObject({
        leadId,
        source: "whatsapp",
        status: "new",
        contact: { name: "Viajera Prueba", phoneE164: `+${TEXT.from}` },
        attribution: {
          ctwaClid: "ctwa-test-0001",
          metaAdId: "120000000000001",
          campaignCode: "GAL-01",
          firstTouchAt: Timestamp.fromDate(TEXT.timestamp),
        },
        whatsapp: { lastInboundAt: Timestamp.fromDate(IMAGE.timestamp) },
      });
      const consent = (
        await db
          .collection(CONSENTS_COLLECTION)
          .doc(lead.consentId as string)
          .get()
      ).data();
      expect(consent).toMatchObject({
        leadId,
        purposes: ["contact"],
        channel: "whatsapp",
        textVersion: "2026-01",
      });
      expect(events.map((e) => e.type)).toEqual(["created"]);
      expect(messages.size).toBe(2);
      expect(messages.get(TEXT.messageId)).toEqual({
        messageId: TEXT.messageId,
        direction: "in",
        author: "traveler",
        type: "text",
        text: "Hola, me interesa el viaje [GAL-01]",
        at: Timestamp.fromDate(TEXT.timestamp),
      });
      expect(messages.get(IMAGE.messageId)).toEqual({
        messageId: IMAGE.messageId,
        direction: "in",
        author: "traveler",
        type: "image",
        at: Timestamp.fromDate(IMAGE.timestamp),
      });
      return leadId;
    }

    it(
      "los dos mensajes del fixture en paralelo → un lead con CTWA, campaignCode y dos mensajes",
      async () => {
        const writes = await Promise.all([deliver(TEXT), deliver(IMAGE)]);
        const results = await Promise.all(writes.map((w) => handler(w)));
        expect(results.sort()).toEqual(["appended", "created"]);
        await expectFixtureLead();
      },
      PARALLEL_TIMEOUT_MS,
    );

    it("si la imagen crea el lead, el mensaje del anuncio completa la atribución", async () => {
      await expect(handler(await deliver(IMAGE))).resolves.toBe("created");
      await expect(handler(await deliver(TEXT))).resolves.toBe("appended");
      await expectFixtureLead();
    });

    it("el mismo inbox procesado dos veces no escribe nada la segunda vez", async () => {
      const write = await deliver(TEXT);
      await expect(handler(write)).resolves.toBe("created");
      const docs = async () => {
        const { leadId } = await leadOf(write.inboxId);
        const ref = db.collection(LEADS_COLLECTION).doc(leadId);
        const snaps = await Promise.all([
          db.collection(INBOX_COLLECTION).doc(write.inboxId).get(),
          ref.get(),
          ref.collection("messages").doc(TEXT.messageId).get(),
        ]);
        return {
          times: snaps.map((s) => s.updateTime?.toMillis()),
          leads: await count(LEADS_COLLECTION),
          events: (await ref.collection(LEAD_EVENTS_SUBCOLLECTION).get()).size,
        };
      };
      const before = await docs();

      // Entrega repetida del evento del trigger con el documento aún `pending` (la
      // transacción lo corta) y con el documento ya `processed` (lo corta el filtro).
      await expect(handler(write)).resolves.toBe("already_processed");
      await expect(handler(await readInbox(write.inboxId))).resolves.toBe("ignored");
      expect(await docs()).toEqual(before);
    });

    it("2 h después solo añade el mensaje; 30 h después, reengaged; fuera de orden no retrocede", async () => {
      await expect(handler(await deliver(TEXT))).resolves.toBe("created");
      const plus2h = later(1, 2 * HOUR);
      await expect(handler(await deliver(plus2h))).resolves.toBe("appended");
      let state = await leadOf(whatsappInboxId(TEXT));
      expect(state.messages.size).toBe(2);
      expect(state.events.map((e) => e.type)).toEqual(["created"]);
      expect(state.lead.whatsapp).toEqual({ lastInboundAt: Timestamp.fromDate(plus2h.timestamp) });

      const plus32h = later(2, 32 * HOUR); // 30 h después del último
      await expect(handler(await deliver(plus32h))).resolves.toBe("reengaged");
      state = await leadOf(whatsappInboxId(TEXT));
      expect(state.messages.size).toBe(3);
      expect(state.events.map((e) => e.type).sort()).toEqual(["created", "reengaged"]);
      expect(state.events.find((e) => e.type === "reengaged")).toMatchObject({
        actor: "system",
        attribution: { ctwaClid: "ctwa-test-0001", campaignCode: "GAL-01" },
      });

      // Llega tarde un mensaje anterior: se guarda, pero `lastInboundAt` no retrocede.
      const outOfOrder = later(3, 1 * HOUR);
      await expect(handler(await deliver(outOfOrder))).resolves.toBe("appended");
      state = await leadOf(whatsappInboxId(TEXT));
      expect(state.messages.size).toBe(4);
      expect(state.lead.whatsapp).toEqual({
        lastInboundAt: Timestamp.fromDate(plus32h.timestamp),
      });
      expect(await count(LEADS_COLLECTION)).toBe(1);
    });

    it("lead anterior lost → lead nuevo", async () => {
      await expect(handler(await deliver(TEXT))).resolves.toBe("created");
      const { leadId } = await leadOf(whatsappInboxId(TEXT));
      await db.collection(LEADS_COLLECTION).doc(leadId).update({ status: "lost" });

      const next = later(1, 2 * HOUR);
      await expect(handler(await deliver(next))).resolves.toBe("created");
      const fresh = await leadOf(whatsappInboxId(next));
      expect(fresh.leadId).not.toBe(leadId);
      expect(fresh.lead).toMatchObject({ source: "whatsapp", status: "new" });
      expect([...fresh.messages.keys()]).toEqual([next.messageId]);
      expect(await count(LEADS_COLLECTION)).toBe(2);
    });

    it("teléfono inválido → inbox error invalid_phone y nada creado", async () => {
      const write = await deliver({ ...TEXT, messageId: "wamid.BAD", from: "1" });
      await expect(handler(write)).resolves.toBe("error");
      expect((await readInbox(write.inboxId)).after).toMatchObject({
        status: "error",
        error: "invalid_phone",
        attempts: 1,
      });
      expect(await count(LEADS_COLLECTION)).toBe(0);
    });

    it(
      "recorrido: POST firmado a whatsappWebhook → processWhatsappInbox → onLeadCreated encola tareas",
      async () => {
        const webhook = createWhatsappWebhookHandler({
          verifyToken: () => "token-de-prueba",
          adapter: () => createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET }),
          saveInboxIfAbsent: (id, doc) => saveWhatsappInboxIfAbsent(db, id, doc),
          now: () => NOW,
          log: silent,
        });
        const body = fixture();
        let status = 0;
        const res: WhatsappWebhookResponse = {
          status(code) {
            status = code;
            return res;
          },
          set: () => res,
          send: () => undefined,
        };
        await webhook(
          {
            method: "POST",
            query: {},
            rawBody: body,
            headers: {
              "x-hub-signature-256":
                "sha256=" + createHmac("sha256", APP_SECRET).update(body).digest("hex"),
            },
          },
          res,
        );
        expect(status).toBe(200);

        // Firebase dispara `processWhatsappInbox` por cada documento escrito en `inbox/`.
        const inbox = await db.collection(INBOX_COLLECTION).get();
        expect(inbox.docs.map((d) => d.id).sort()).toEqual([
          whatsappInboxId(TEXT),
          whatsappInboxId(IMAGE),
        ]);
        await Promise.all(inbox.docs.map((d) => handler({ inboxId: d.id, after: d.data() })));
        const leadId = await expectFixtureLead();

        // Y `onLeadCreated` por el lead creado: encola sus tareas como con cualquier origen.
        const enqueued: EnqueueRequest[] = [];
        const onLeadCreated = createOnLeadCreatedHandler({
          config: { channels: { meta: { pixelId: "" } } },
          enqueuer: () => ({
            enqueue: async (request) => {
              enqueued.push(request);
              return "enqueued";
            },
          }),
          now: () => NOW,
          log: silent,
        });
        const leads = await db.collection(LEADS_COLLECTION).get();
        for (const lead of leads.docs) {
          await onLeadCreated({ params: { leadId: lead.id }, time: NOW.toISOString() });
        }
        expect(
          enqueued.map(({ functionName, id, payload }) => ({ functionName, id, payload })),
        ).toEqual([
          { functionName: "crmUpsertTask", id: `crm-upsert-${leadId}`, payload: { leadId } },
          { functionName: "agencyNotifyTask", id: `agency-notify-${leadId}`, payload: { leadId } },
        ]);
      },
      PARALLEL_TIMEOUT_MS,
    );
  },
);

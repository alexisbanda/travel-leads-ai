import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deleteApp, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import { INBOX_COLLECTION, INBOX_TTL_MS } from "./meta-lead-webhook.js";
import {
  createWhatsappWebhookHandler,
  saveWhatsappInboxIfAbsent,
  type WhatsappWebhookRequest,
  type WhatsappWebhookResponse,
} from "./whatsapp-webhook.js";

/**
 * Integración con el emulador de Firestore: `pnpm --filter functions test:emulator`
 * (lo lanza con `firebase emulators:exec`). Sin `FIRESTORE_EMULATOR_HOST` se salta.
 * Usa un proyecto `demo-*`: nunca toca proyectos reales ni credenciales.
 */
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? "";
const PROJECT_ID = process.env.GCLOUD_PROJECT?.startsWith("demo-")
  ? process.env.GCLOUD_PROJECT
  : "demo-tla-ingest";

const APP_SECRET = "test-app-secret";
const NOW = new Date("2030-01-15T10:00:00.000Z");

function fixture(): Buffer {
  return readFileSync(
    fileURLToPath(
      new URL("../../test/fixtures/whatsapp-cloud-delivery-inbound.json", import.meta.url),
    ),
  );
}

function signedPost(body: Buffer): WhatsappWebhookRequest {
  const signature = "sha256=" + createHmac("sha256", APP_SECRET).update(body).digest("hex");
  return {
    method: "POST",
    query: {},
    rawBody: body,
    headers: { "x-hub-signature-256": signature },
  };
}

async function send(
  handler: ReturnType<typeof createWhatsappWebhookHandler>,
  req: WhatsappWebhookRequest,
): Promise<number> {
  let statusCode = 0;
  const res: WhatsappWebhookResponse = {
    status(code) {
      statusCode = code;
      return res;
    },
    set: () => res,
    send: () => undefined,
  };
  await handler(req, res);
  return statusCode;
}

describe.skipIf(EMULATOR_HOST === "")("whatsappWebhook contra el emulador de Firestore", () => {
  let app: App;
  let db: Firestore;
  const clock = { now: NOW };

  const handler = () =>
    createWhatsappWebhookHandler({
      verifyToken: () => "token-de-prueba",
      adapter: () => createWhatsappBspAdapter("meta_cloud", { appSecret: APP_SECRET }),
      saveInboxIfAbsent: (id, doc) => saveWhatsappInboxIfAbsent(db, id, doc),
      now: () => clock.now,
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });

  const inboxSnapshot = async () =>
    (await db.collection(INBOX_COLLECTION).get()).docs.map((doc) => [doc.id, doc.data()]);

  beforeAll(() => {
    app = initializeApp({ projectId: PROJECT_ID }, "whatsapp-webhook-emulator-test");
    db = getFirestore(app);
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  beforeEach(async () => {
    clock.now = NOW;
    const url = `http://${EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
    const response = await fetch(url, { method: "DELETE" });
    expect(response.ok).toBe(true);
  });

  it("guarda un documento inbox/wa_in_* por mensaje y la repetición no cambia nada", async () => {
    const webhook = handler();
    expect(await send(webhook, signedPost(fixture()))).toBe(200);

    const first = await db.collection(INBOX_COLLECTION).doc("wa_in_wamid.TEST0001").get();
    const second = await db.collection(INBOX_COLLECTION).doc("wa_in_wamid.TEST0002").get();
    expect(first.exists && second.exists).toBe(true);
    expect(first.get("source")).toBe("whatsapp");
    expect(first.get("event")).toMatchObject({
      kind: "inbound",
      messageId: "wamid.TEST0001",
      type: "text",
      timestamp: Timestamp.fromMillis(1795000000 * 1000),
      referral: { sourceType: "ad", ctwaClid: "ctwa-test-0001" },
    });
    expect(second.get("event")).toMatchObject({ messageId: "wamid.TEST0002", type: "image" });
    expect(first.get("receivedAt")).toEqual(Timestamp.fromDate(NOW));
    expect(first.get("expiresAt")).toEqual(Timestamp.fromMillis(NOW.getTime() + INBOX_TTL_MS));

    const before = await inboxSnapshot();
    expect(before).toHaveLength(2);
    clock.now = new Date(NOW.getTime() + 60_000);
    expect(await send(webhook, signedPost(fixture()))).toBe(200);
    expect(await inboxSnapshot()).toEqual(before);
  });

  it("dos entregas iguales en paralelo dejan los mismos 2 documentos", async () => {
    const webhook = handler();
    const codes = await Promise.all([
      send(webhook, signedPost(fixture())),
      send(webhook, signedPost(fixture())),
    ]);
    expect(codes).toEqual([200, 200]);
    expect((await inboxSnapshot()).map(([id]) => id).sort()).toEqual([
      "wa_in_wamid.TEST0001",
      "wa_in_wamid.TEST0002",
    ]);
  });
});

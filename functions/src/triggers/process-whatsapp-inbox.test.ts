import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Timestamp, type Transaction } from "firebase-admin/firestore";
import { describe, expect, it, vi } from "vitest";
import type { WhatsappInboundEvent } from "@tla/shared";
import type {
  IngestOutcome,
  IngestTransactionContext,
  IngestTransactionRequest,
  ReusableLead,
} from "../integrations/landing-lead-store.js";
import { createWhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import {
  createProcessWhatsappInboxHandler,
  inboundEventOf,
  shouldProcessWhatsappInbox,
  type ProcessWhatsappInboxDeps,
  type ProcessWhatsappInboxLogFields,
} from "./process-whatsapp-inbox.js";

const NOW = new Date("2030-01-15T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;

/** Los dos mensajes del fixture, tal como los normaliza el adaptador (#53). */
function fixtureEvents(): WhatsappInboundEvent[] {
  const body = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("../../test/fixtures/whatsapp-cloud-delivery-inbound.json", import.meta.url),
      ),
      "utf8",
    ),
  ) as unknown;
  return createWhatsappBspAdapter("meta_cloud", { appSecret: "x" })
    .parseDelivery(body)
    .filter((e): e is WhatsappInboundEvent => e.kind === "inbound");
}

/** Documento de `inbox` como lo guarda el webhook (`timestamp` como `Timestamp`). */
function inboxDoc(event: WhatsappInboundEvent, extra: Record<string, unknown> = {}) {
  return {
    source: "whatsapp",
    event: { ...event, timestamp: Timestamp.fromDate(event.timestamp) },
    ...extra,
  };
}

const [TEXT, IMAGE] = fixtureEvents() as [WhatsappInboundEvent, WhatsappInboundEvent];
const write = (event: WhatsappInboundEvent, extra: Record<string, unknown> = {}) => ({
  inboxId: `wa_in_${event.messageId}`,
  after: inboxDoc(event, extra),
});

function setup(episode: IngestOutcome["episode"] = "new_lead", alreadyProcessed = false) {
  let n = 0;
  const logs: { level: string; message: string; fields: ProcessWhatsappInboxLogFields }[] = [];
  const record = (level: string) => (message: string, fields: ProcessWhatsappInboxLogFields) =>
    logs.push({ level, message, fields });
  const requests: IngestTransactionRequest[] = [];
  const deps: ProcessWhatsappInboxDeps = {
    settings: () => ({
      phoneDefaultRegion: "YY",
      marketCountry: "YY",
      locale: "xx-YY",
      dataRetentionMonths: 24,
      legalTextsVersion: "2026-01",
    }),
    newId: () => `01ARZ3NDEKTSV4RRFFQ69G5FA${n++}`,
    now: () => NOW,
    runIngestTransaction: vi.fn(async (request: IngestTransactionRequest) => {
      requests.push(request);
      return {
        leadId: episode === "new_lead" ? request.newLead.leadId : "L-EXISTENTE",
        deduplicated: episode !== "new_lead",
        ...(alreadyProcessed ? { alreadyProcessed } : { episode }),
      };
    }),
    markInboxError: vi.fn(async () => undefined),
    log: { info: record("info"), warn: record("warn"), error: record("error") },
  };
  return { deps, logs, requests, handler: createProcessWhatsappInboxHandler(deps) };
}

/** Transacción falsa para los ganchos: registra lecturas y escrituras en orden. */
function fakeTx(messageExists: boolean) {
  const ops: { op: string; path: string; data?: Record<string, unknown> }[] = [];
  const ref = (path: string) => ({
    path,
    collection: (c: string) => ({ doc: (id: string) => ref(`${path}/${c}/${id}`) }),
  });
  const tx = {
    get: async (r: { path: string }) => {
      ops.push({ op: "get", path: r.path });
      return { exists: messageExists };
    },
    create: (r: { path: string }, data: Record<string, unknown>) =>
      ops.push({ op: "create", path: r.path, data }),
    update: (r: { path: string }, data: Record<string, unknown>) =>
      ops.push({ op: "update", path: r.path, data }),
  };
  const ctx = (episode: IngestTransactionContext["episode"], existing?: ReusableLead) =>
    ({
      tx: tx as unknown as Transaction,
      leadRef: ref("leads/L1"),
      leadId: "L1",
      episode,
      existing,
    }) as unknown as IngestTransactionContext;
  return { ops, ctx };
}

function existing(data: Record<string, unknown> = {}): ReusableLead {
  return { leadId: "L1", status: "new", createdAt: new Date(NOW.getTime() - 24 * HOUR), data };
}

describe("shouldProcessWhatsappInbox", () => {
  it.each([
    ["wa_in_ pendiente sin status", "wa_in_wamid.X", { source: "whatsapp" }, true],
    ["wa_in_ pending", "wa_in_wamid.X", { source: "whatsapp", status: "pending" }, true],
    ["wa_in_ processed", "wa_in_wamid.X", { source: "whatsapp", status: "processed" }, false],
    ["wa_in_ error", "wa_in_wamid.X", { source: "whatsapp", status: "error" }, false],
    ["wa_st_ (para #80)", "wa_st_wamid.X_sent", { source: "whatsapp" }, false],
    ["meta_", "meta_000000000000001", { source: "meta" }, false],
    ["wa_in_ con otra source", "wa_in_wamid.X", { source: "meta" }, false],
  ])("%s", (_, inboxId, after, expected) => {
    expect(shouldProcessWhatsappInbox({ inboxId, after })).toBe(expected);
  });

  it("documento borrado", () => {
    expect(shouldProcessWhatsappInbox({ inboxId: "wa_in_wamid.X", after: undefined })).toBe(false);
  });
});

describe("inboundEventOf", () => {
  it("convierte el Timestamp a Date y valida el evento", () => {
    expect(inboundEventOf(inboxDoc(TEXT))).toEqual(TEXT);
  });

  it("rechaza eventos de estado o malformados", () => {
    expect(inboundEventOf({ event: { ...inboxDoc(TEXT).event, kind: "status" } })).toBeUndefined();
    expect(inboundEventOf({ event: "x" })).toBeUndefined();
    expect(inboundEventOf({})).toBeUndefined();
  });
});

describe("processWhatsappInbox", () => {
  it("ignora lo que no le toca sin escribir", async () => {
    const { handler, deps } = setup();
    await expect(handler({ inboxId: "wa_st_wamid.X_sent", after: inboxDoc(TEXT) })).resolves.toBe(
      "ignored",
    );
    await expect(handler(write(TEXT, { status: "processed" }))).resolves.toBe("ignored");
    expect(deps.runIngestTransaction).not.toHaveBeenCalled();
    expect(deps.markInboxError).not.toHaveBeenCalled();
  });

  it("teléfono inválido → inbox error invalid_phone y ninguna transacción", async () => {
    const { handler, deps } = setup();
    await expect(handler(write({ ...TEXT, from: "1" }))).resolves.toBe("error");
    expect(deps.markInboxError).toHaveBeenCalledWith(
      `wa_in_${TEXT.messageId}`,
      "invalid_phone",
      NOW,
    );
    expect(deps.runIngestTransaction).not.toHaveBeenCalled();
  });

  it("evento ilegible → inbox error invalid_event", async () => {
    const { handler, deps } = setup();
    await expect(handler({ inboxId: "wa_in_x", after: { source: "whatsapp" } })).resolves.toBe(
      "error",
    );
    expect(deps.markInboxError).toHaveBeenCalledWith("wa_in_x", "invalid_event", NOW);
  });

  it.each([
    ["new_lead", "created"],
    ["reengaged", "reengaged"],
    ["append", "appended"],
  ] as const)("episodio %s → %s, con el inbox como marcador", async (episode, result) => {
    const { handler, requests } = setup(episode);
    await expect(handler(write(TEXT))).resolves.toBe(result);
    expect(requests[0]).toMatchObject({
      now: NOW,
      inbox: { collection: "inbox", id: `wa_in_${TEXT.messageId}` },
      newLead: { lead: { source: "whatsapp" } },
    });
    expect(requests[0]?.decideReuse).toBeTypeOf("function");
    expect(requests[0]?.extraWrites).toBeTypeOf("function");
  });

  it("inbox ya procesado dentro de la transacción → already_processed", async () => {
    const { handler } = setup(undefined, true);
    await expect(handler(write(TEXT))).resolves.toBe("already_processed");
  });

  it("error inesperado en la transacción → internal_error", async () => {
    const { handler, deps } = setup();
    vi.mocked(deps.runIngestTransaction).mockRejectedValueOnce(new Error("boom"));
    await expect(handler(write(TEXT))).resolves.toBe("error");
    expect(deps.markInboxError).toHaveBeenCalledWith(expect.any(String), "internal_error", NOW);
  });

  it("los logs no llevan teléfono, nombre ni texto", async () => {
    const leaky = new Error(`${TEXT.profileName} +${TEXT.from} ${TEXT.text}`);
    const runs: (() => Promise<unknown>)[] = [];
    const ok = setup();
    runs.push(
      () => ok.handler(write(TEXT)),
      () => ok.handler(write(IMAGE)),
    );
    const failing = setup();
    vi.mocked(failing.deps.runIngestTransaction).mockRejectedValue(leaky);
    runs.push(() => failing.handler(write(TEXT)));
    const invalid = setup();
    runs.push(() => invalid.handler(write({ ...TEXT, from: "1" })));
    for (const run of runs) await run();

    const logged = JSON.stringify([ok.logs, failing.logs, invalid.logs]);
    expect(ok.logs.map((l) => l.fields)).toContainEqual(
      expect.objectContaining({ messageId: TEXT.messageId, result: "created" }),
    );
    for (const secret of [
      TEXT.from,
      "Viajera Prueba",
      "me interesa el viaje",
      "GAL-01",
      "ctwa-test-0001",
    ]) {
      expect(logged).not.toContain(secret);
    }
    const allowed = ["inboxId", "leadId", "messageId", "result", "error", "errorName"];
    for (const { fields } of [...ok.logs, ...failing.logs, ...invalid.logs]) {
      for (const key of Object.keys(fields)) expect(allowed).toContain(key);
    }
  });
});

describe("ganchos de la transacción", () => {
  async function hooks(event: WhatsappInboundEvent = TEXT) {
    const { handler, requests } = setup();
    await handler(write(event));
    const request = requests[0]!;
    return { decideReuse: request.decideReuse!, extraWrites: request.extraWrites! };
  }

  it("regla de 24 h con lastInboundAt del lead (Timestamp de Firestore)", async () => {
    const { decideReuse } = await hooks();
    const at = (ms: number) => ({
      whatsapp: { lastInboundAt: Timestamp.fromMillis(TEXT.timestamp.getTime() - ms) },
    });
    expect(decideReuse(existing())).toBe("reengaged");
    expect(decideReuse(existing(at(2 * HOUR)))).toBe("append");
    expect(decideReuse(existing(at(30 * HOUR)))).toBe("reengaged");
  });

  it("lead nuevo: crea el mensaje y no toca el lead", async () => {
    const { extraWrites } = await hooks();
    const { ops, ctx } = fakeTx(false);
    await extraWrites(ctx("new_lead"));
    expect(ops).toEqual([
      { op: "get", path: `leads/L1/messages/${TEXT.messageId}` },
      {
        op: "create",
        path: `leads/L1/messages/${TEXT.messageId}`,
        data: {
          messageId: TEXT.messageId,
          direction: "in",
          author: "traveler",
          type: "text",
          text: TEXT.text,
          at: TEXT.timestamp,
        },
      },
    ]);
  });

  it("mensaje ya guardado: no se sobrescribe", async () => {
    const { extraWrites } = await hooks();
    const { ops, ctx } = fakeTx(true);
    const later = {
      whatsapp: { lastInboundAt: Timestamp.fromMillis(TEXT.timestamp.getTime()) },
      attribution: { ctwaClid: "c", campaignCode: "X" },
    };
    await extraWrites(ctx("append", existing(later)));
    expect(ops.map((o) => o.op)).toEqual(["get"]);
  });

  it("lastInboundAt avanza y nunca retrocede", async () => {
    const { extraWrites } = await hooks();
    const older = existing({
      whatsapp: { lastInboundAt: Timestamp.fromMillis(TEXT.timestamp.getTime() - HOUR) },
      attribution: { ctwaClid: "c", campaignCode: "X" },
    });
    let fake = fakeTx(false);
    await extraWrites(fake.ctx("append", older));
    expect(fake.ops.at(-1)).toMatchObject({
      op: "update",
      data: { "whatsapp.lastInboundAt": TEXT.timestamp },
    });

    const newer = existing({
      whatsapp: { lastInboundAt: Timestamp.fromMillis(TEXT.timestamp.getTime() + HOUR) },
      attribution: { ctwaClid: "c", campaignCode: "X" },
    });
    fake = fakeTx(false);
    await extraWrites(fake.ctx("append", newer));
    expect(fake.ops.map((o) => o.op)).toEqual(["get", "create"]);
  });

  it("append completa la atribución que falta; reengaged no", async () => {
    const { extraWrites } = await hooks();
    const bare = () =>
      existing({ whatsapp: { lastInboundAt: Timestamp.fromDate(TEXT.timestamp) } });
    let fake = fakeTx(true);
    await extraWrites(fake.ctx("append", bare()));
    expect(fake.ops.at(-1)).toEqual({
      op: "update",
      path: "leads/L1",
      data: {
        "attribution.ctwaClid": "ctwa-test-0001",
        "attribution.metaAdId": "120000000000001",
        "attribution.firstTouchAt": TEXT.timestamp,
        "attribution.campaignCode": "GAL-01",
      },
    });
    fake = fakeTx(true);
    await extraWrites(fake.ctx("reengaged", bare()));
    expect(fake.ops.map((o) => o.op)).toEqual(["get"]);
  });

  it("la imagen se guarda sin texto", async () => {
    const { extraWrites } = await hooks(IMAGE);
    const { ops, ctx } = fakeTx(false);
    await extraWrites(ctx("new_lead"));
    expect(ops[1]?.data).toEqual({
      messageId: IMAGE.messageId,
      direction: "in",
      author: "traveler",
      type: "image",
      at: IMAGE.timestamp,
    });
  });
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FieldValue, Timestamp, type Firestore, type Transaction } from "firebase-admin/firestore";
import { describe, expect, it, vi } from "vitest";
import type {
  ResolvedInstanceConfig,
  WhatsappInboundEvent,
  WhatsappStatusEvent,
} from "@tla/shared";
import type {
  IngestOutcome,
  IngestTransactionContext,
  IngestTransactionRequest,
  ReusableLead,
} from "../integrations/landing-lead-store.js";
import { createWhatsappBspAdapter } from "../integrations/whatsapp/index.js";
import {
  applyWhatsappStatusInTransaction,
  createProcessWhatsappInboxHandler,
  inboundEventOf,
  shouldProcessWhatsappInbox,
  statusEventOf,
  type ApplyWhatsappStatusOutcome,
  type ApplyWhatsappStatusRequest,
  type ProcessWhatsappInboxDeps,
  type ProcessWhatsappInboxLogFields,
  whatsappLeadSettingsFrom,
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

/**
 * Configuración resuelta mínima con lo que leen los ajustes del mapeo. La versión
 * del consentimiento solo existe en `marketPack.legalTexts.version` (#87).
 */
function resolvedConfig(packVersion: string): ResolvedInstanceConfig {
  return {
    market: { country: "YY", locale: "xx-YY", phoneDefaultRegion: "YY" },
    compliance: { dataRetentionMonths: 24, internationalTransfer: "scc" },
    channels: { meta: {} },
    marketPack: { legalTexts: { version: packVersion } },
  } as unknown as ResolvedInstanceConfig;
}

function setup(
  episode: IngestOutcome["episode"] = "new_lead",
  alreadyProcessed = false,
  statusOutcome: ApplyWhatsappStatusOutcome = { result: "status_updated", leadId: "L1" },
) {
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
      consentTextVersion: "2026-01",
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
    applyStatus: vi.fn<(r: ApplyWhatsappStatusRequest) => Promise<ApplyWhatsappStatusOutcome>>(
      async () => statusOutcome,
    ),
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
    ["wa_st_ pendiente sin status", "wa_st_wamid.X_sent", { source: "whatsapp" }, true],
    ["wa_st_ pending", "wa_st_wamid.X_sent", { source: "whatsapp", status: "pending" }, true],
    ["wa_st_ processed", "wa_st_wamid.X_sent", { source: "whatsapp", status: "processed" }, false],
    ["wa_st_ error", "wa_st_wamid.X_sent", { source: "whatsapp", status: "error" }, false],
    ["wa_st_ con otra source", "wa_st_wamid.X_sent", { source: "meta" }, false],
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
    await expect(handler(write(TEXT, { status: "processed" }))).resolves.toBe("ignored");
    await expect(
      handler({ inboxId: "wa_st_wamid.X_sent", after: { source: "whatsapp", status: "error" } }),
    ).resolves.toBe("ignored");
    await expect(handler({ inboxId: "otro", after: { source: "whatsapp" } })).resolves.toBe(
      "ignored",
    );
    expect(deps.runIngestTransaction).not.toHaveBeenCalled();
    expect(deps.applyStatus).not.toHaveBeenCalled();
    expect(deps.markInboxError).not.toHaveBeenCalled();
  });

  it("crea el lead con la versión de legalTexts.version del pack de mercado (#87)", async () => {
    const base = setup();
    const settings = whatsappLeadSettingsFrom(resolvedConfig("draft"));
    expect(settings.consentTextVersion).toBe("draft");
    const deps = { ...base.deps, settings: () => settings };
    await expect(createProcessWhatsappInboxHandler(deps)(write(TEXT))).resolves.toBe("created");
    expect(deps.markInboxError).not.toHaveBeenCalled();
    expect(base.requests[0]?.newLead.lead.source).toBe("whatsapp");
    expect(base.requests[0]?.newLead.consent).toMatchObject({
      purposes: ["contact"],
      channel: "whatsapp",
      textVersion: "draft",
    });
  });

  it.each(["", "v 1"])(
    "legalTexts.version %j del pack → inbox error invalid_text_version sin lead",
    async (version) => {
      const base = setup();
      const deps = {
        ...base.deps,
        settings: () => whatsappLeadSettingsFrom(resolvedConfig(version)),
      };
      await expect(createProcessWhatsappInboxHandler(deps)(write(TEXT))).resolves.toBe("error");
      expect(deps.markInboxError).toHaveBeenCalledWith(
        `wa_in_${TEXT.messageId}`,
        "invalid_text_version",
        NOW,
      );
      expect(deps.runIngestTransaction).not.toHaveBeenCalled();
    },
  );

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

/** Estados del fixture, tal como los normaliza el adaptador (#53). */
function fixtureStatuses(): WhatsappStatusEvent[] {
  const body = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("../../test/fixtures/whatsapp-cloud-delivery-statuses.json", import.meta.url),
      ),
      "utf8",
    ),
  ) as unknown;
  return createWhatsappBspAdapter("meta_cloud", { appSecret: "x" })
    .parseDelivery(body)
    .filter((e): e is WhatsappStatusEvent => e.kind === "status");
}

const [SENT, DELIVERED, FAILED] = fixtureStatuses() as [
  WhatsappStatusEvent,
  WhatsappStatusEvent,
  WhatsappStatusEvent,
];
const statusWrite = (event: WhatsappStatusEvent, extra: Record<string, unknown> = {}) => ({
  inboxId: `wa_st_${event.messageId}_${event.status}`,
  after: {
    source: "whatsapp",
    event: { ...event, timestamp: Timestamp.fromDate(event.timestamp) },
    ...extra,
  },
});

describe("statusEventOf", () => {
  it("convierte el Timestamp a Date y valida el evento", () => {
    expect(statusEventOf(statusWrite(FAILED).after)).toEqual(FAILED);
    expect(FAILED).toMatchObject({ status: "failed", errorCode: 131030 });
  });

  it("rechaza eventos entrantes o malformados", () => {
    expect(statusEventOf(inboxDoc(TEXT))).toBeUndefined();
    expect(statusEventOf({ event: { ...SENT, status: "seen" } })).toBeUndefined();
    expect(statusEventOf({})).toBeUndefined();
  });
});

describe("processWhatsappInbox con estados (wa_st_*)", () => {
  it.each<ApplyWhatsappStatusOutcome>([
    { result: "status_updated", leadId: "L1" },
    { result: "stale_status", leadId: "L1" },
    { result: "unknown_message", leadId: "L1" },
    { result: "unknown_message" },
    { result: "already_processed", leadId: "L1" },
  ])("devuelve el resultado de la transacción: %o", async (outcome) => {
    const { handler, deps, logs } = setup("new_lead", false, outcome);
    await expect(handler(statusWrite(DELIVERED))).resolves.toBe(outcome.result);
    expect(deps.applyStatus).toHaveBeenCalledWith({
      inboxId: `wa_st_${DELIVERED.messageId}_delivered`,
      event: DELIVERED,
      now: NOW,
    });
    expect(deps.runIngestTransaction).not.toHaveBeenCalled();
    expect(deps.markInboxError).not.toHaveBeenCalled();
    expect(logs).toEqual([
      {
        level: "info",
        message: `processWhatsappInbox: ${outcome.result}`,
        fields: {
          inboxId: `wa_st_${DELIVERED.messageId}_delivered`,
          messageId: DELIVERED.messageId,
          status: "delivered",
          result: outcome.result,
          ...(outcome.leadId !== undefined && { leadId: outcome.leadId }),
        },
      },
    ]);
  });

  it("evento inválido → inbox error invalid_event y ninguna transacción", async () => {
    const { handler, deps } = setup();
    const bad = statusWrite(SENT);
    await expect(
      handler({ ...bad, after: { ...bad.after, event: { ...bad.after.event, messageId: "" } } }),
    ).resolves.toBe("error");
    // Un evento entrante bajo un ID wa_st_ tampoco es un estado válido.
    await expect(handler({ inboxId: "wa_st_wamid.X_sent", after: inboxDoc(TEXT) })).resolves.toBe(
      "error",
    );
    expect(deps.markInboxError).toHaveBeenCalledTimes(2);
    expect(deps.markInboxError).toHaveBeenCalledWith(
      `wa_st_${SENT.messageId}_sent`,
      "invalid_event",
      NOW,
    );
    expect(deps.applyStatus).not.toHaveBeenCalled();
  });

  it("error inesperado en la transacción → internal_error", async () => {
    const { handler, deps } = setup();
    vi.mocked(deps.applyStatus).mockRejectedValueOnce(new TypeError("boom"));
    await expect(handler(statusWrite(SENT))).resolves.toBe("error");
    expect(deps.markInboxError).toHaveBeenCalledWith(
      `wa_st_${SENT.messageId}_sent`,
      "internal_error",
      NOW,
    );
  });

  it("los logs llevan solo IDs y códigos: nunca el teléfono del destinatario", async () => {
    const { handler, logs } = setup("new_lead", false, { result: "unknown_message" });
    await handler(statusWrite(FAILED));
    await handler(statusWrite(SENT, { event: { messageId: "" } }));
    const allowed = ["inboxId", "leadId", "messageId", "result", "status", "errorCode", "error"];
    for (const { fields } of logs) {
      for (const key of Object.keys(fields)) expect(allowed).toContain(key);
    }
    expect(logs[0]?.fields).toMatchObject({ status: "failed", errorCode: 131030 });
    const text = JSON.stringify(logs);
    expect(text).not.toContain("12025550123");
    expect(text).not.toContain("15550002222");
  });
});

/** Firestore y transacción falsas: documentos por ruta; registra lecturas y escrituras. */
function fakeStatusDb(docs: Record<string, Record<string, unknown>>) {
  const ops: { op: string; path: string; data?: Record<string, unknown> }[] = [];
  const ref = (path: string) => ({
    path,
    collection: (c: string) => ({ doc: (id: string) => ref(`${path}/${c}/${id}`) }),
  });
  const db = { collection: (c: string) => ({ doc: (id: string) => ref(`${c}/${id}`) }) };
  const tx = {
    get: async (r: { path: string }) => {
      ops.push({ op: "get", path: r.path });
      const data = docs[r.path];
      return { exists: data !== undefined, get: (field: string) => data?.[field] };
    },
    update: (r: { path: string }, data: Record<string, unknown>) =>
      ops.push({ op: "update", path: r.path, data }),
  };
  const apply = (event: WhatsappStatusEvent) =>
    applyWhatsappStatusInTransaction(db as unknown as Firestore, tx as unknown as Transaction, {
      inboxId: `wa_st_${event.messageId}_${event.status}`,
      event,
      now: NOW,
    });
  return { ops, apply };
}

describe("applyWhatsappStatusInTransaction", () => {
  const id = DELIVERED.messageId; // sin caracteres que cambie whatsappDocId
  const inboxPath = (event: WhatsappStatusEvent) =>
    `inbox/wa_st_${event.messageId}_${event.status}`;
  const messagePath = `leads/L1/messages/${id}`;
  const withMessage = (status: string | undefined, inboxExtra: Record<string, unknown> = {}) => ({
    [inboxPath(DELIVERED)]: { source: "whatsapp", ...inboxExtra },
    [inboxPath(FAILED)]: { source: "whatsapp" },
    [`waOutbound/${id}`]: { leadId: "L1" },
    [messagePath]: { messageId: id, direction: "out", ...(status && { status }) },
  });
  const processed = (extra: Record<string, unknown>) => ({
    status: "processed",
    processedAt: NOW,
    error: FieldValue.delete(),
    ...extra,
  });

  it("sin índice waOutbound → unknown_message sin leadId y sin leer mensajes", async () => {
    const { ops, apply } = fakeStatusDb({ [inboxPath(FAILED)]: { source: "whatsapp" } });
    await expect(apply(FAILED)).resolves.toEqual({ result: "unknown_message" });
    expect(ops).toEqual([
      { op: "get", path: inboxPath(FAILED) },
      { op: "get", path: `waOutbound/${FAILED.messageId}` },
      { op: "update", path: inboxPath(FAILED), data: processed({ detail: "unknown_message" }) },
    ]);
  });

  it("índice sin mensaje → unknown_message con leadId", async () => {
    const docs = withMessage("sent");
    delete docs[messagePath];
    const { ops, apply } = fakeStatusDb(docs);
    await expect(apply(DELIVERED)).resolves.toEqual({ result: "unknown_message", leadId: "L1" });
    expect(ops.filter((o) => o.op === "update")).toEqual([
      {
        op: "update",
        path: inboxPath(DELIVERED),
        data: processed({ leadId: "L1", detail: "unknown_message" }),
      },
    ]);
  });

  it("sent → delivered: actualiza status y statusAt (hora del BSP) y marca el inbox", async () => {
    const { ops, apply } = fakeStatusDb(withMessage("sent"));
    await expect(apply(DELIVERED)).resolves.toEqual({ result: "status_updated", leadId: "L1" });
    expect(ops).toEqual([
      { op: "get", path: inboxPath(DELIVERED) },
      { op: "get", path: `waOutbound/${id}` },
      { op: "get", path: messagePath },
      {
        op: "update",
        path: messagePath,
        data: { status: "delivered", statusAt: DELIVERED.timestamp },
      },
      { op: "update", path: inboxPath(DELIVERED), data: processed({ leadId: "L1" }) },
    ]);
  });

  it("read y luego delivered → stale_status: el mensaje no retrocede", async () => {
    const { ops, apply } = fakeStatusDb(withMessage("read"));
    await expect(apply(DELIVERED)).resolves.toEqual({ result: "stale_status", leadId: "L1" });
    expect(ops.filter((o) => o.op === "update")).toEqual([
      {
        op: "update",
        path: inboxPath(DELIVERED),
        data: processed({ leadId: "L1", detail: "stale_status" }),
      },
    ]);
  });

  it("failed desde delivered avanza (sin guardar errorCode); nada pisa failed", async () => {
    const failedHere = { ...FAILED, messageId: id };
    const docs = withMessage("delivered");
    docs[inboxPath(failedHere)] = { source: "whatsapp" };
    const first = fakeStatusDb(docs);
    await expect(first.apply(failedHere)).resolves.toEqual({
      result: "status_updated",
      leadId: "L1",
    });
    expect(first.ops.find((o) => o.path === messagePath && o.op === "update")?.data).toEqual({
      status: "failed",
      statusAt: FAILED.timestamp,
    });

    const after = fakeStatusDb(withMessage("failed"));
    await expect(after.apply({ ...DELIVERED, status: "read" })).resolves.toMatchObject({
      result: "stale_status",
    });
  });

  it("mensaje sin status guardado → cualquier estado avanza", async () => {
    const { apply } = fakeStatusDb(withMessage(undefined));
    await expect(apply(DELIVERED)).resolves.toMatchObject({ result: "status_updated" });
  });

  it("inbox ya processed → already_processed sin escribir nada", async () => {
    const { ops, apply } = fakeStatusDb(withMessage("sent", { status: "processed", leadId: "L1" }));
    await expect(apply(DELIVERED)).resolves.toEqual({ result: "already_processed", leadId: "L1" });
    expect(ops).toEqual([{ op: "get", path: inboxPath(DELIVERED) }]);
  });
});

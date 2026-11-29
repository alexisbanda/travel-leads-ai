import type { Firestore } from "firebase-admin/firestore";
import { describe, expect, it, vi } from "vitest";
import type { LeadEvent } from "@tla/shared";
import type { NewLeadDocs } from "../domain/landing-lead.js";
import {
  runIngestTransaction,
  type IngestTransactionContext,
  type IngestTransactionRequest,
} from "./landing-lead-store.js";

/**
 * Firestore mínimo en memoria para la transacción. Como el real, falla si se lee después
 * de escribir, y las escrituras solo se aplican al terminar la función de la transacción.
 */
interface FakeRef {
  path: string;
  collection(name: string): { doc(id: string): FakeRef };
}

function ref(path: string): FakeRef {
  return {
    path,
    collection: (name) => ({ doc: (id) => ref(`${path}/${name}/${id}`) }),
  };
}

type Write = { op: "create" | "set" | "update"; path: string; data: Record<string, unknown> };

function fakeDb(initial: Record<string, Record<string, unknown>>) {
  const store = new Map(Object.entries(initial));
  const committed: Write[] = [];
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const writes: Write[] = [];
      const tx = {
        async get(r: FakeRef) {
          if (writes.length > 0) throw new Error("lectura después de una escritura");
          const data = store.get(r.path);
          return {
            exists: data !== undefined,
            get: (field: string) => data?.[field],
            data: () => data,
          };
        },
        create: (r: FakeRef, data: Record<string, unknown>) =>
          writes.push({ op: "create", path: r.path, data }),
        set: (r: FakeRef, data: Record<string, unknown>) =>
          writes.push({ op: "set", path: r.path, data }),
        update: (r: FakeRef, data: Record<string, unknown>) =>
          writes.push({ op: "update", path: r.path, data }),
      };
      const result = await fn(tx);
      for (const w of writes) {
        store.set(w.path, { ...(w.op === "update" ? store.get(w.path) : {}), ...w.data });
      }
      committed.push(...writes);
      return result;
    },
  };
  return { db: db as unknown as Firestore, store, committed };
}

const NOW = new Date("2030-01-15T10:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const KEY = "dedupe-key-de-prueba";

const reengagedEvent: LeadEvent = { type: "reengaged", actor: "system", at: NOW };
const newLead = {
  leadId: "L-NUEVO",
  lead: { leadId: "L-NUEVO" },
  consentId: "C-NUEVO",
  consent: { leadId: "L-NUEVO" },
  dedupe: { leadId: "L-NUEVO", createdAt: NOW },
  eventId: "E-CREATED",
  event: { type: "created", actor: "system", at: NOW },
} as unknown as NewLeadDocs;

function request(overrides: Partial<IngestTransactionRequest> = {}): IngestTransactionRequest {
  return {
    dedupeKey: KEY,
    now: NOW,
    newLead,
    reengaged: { eventId: "E-REENGAGED", event: reengagedEvent },
    inbox: { collection: "inbox", id: "wa_in_wamid.X" },
    ...overrides,
  };
}

/** Lead existente abierto (o con el estado pedido) y su entrada de `dedupe`. */
function withExisting(status = "new", createdAt = new Date(NOW.getTime() - DAY_MS)) {
  return fakeDb({
    [`dedupe/${KEY}`]: { leadId: "L-EXISTENTE" },
    "leads/L-EXISTENTE": { leadId: "L-EXISTENTE", status, createdAt, whatsapp: { x: 1 } },
    "inbox/wa_in_wamid.X": { source: "whatsapp" },
  });
}

const paths = (writes: Write[]) => writes.map((w) => `${w.op} ${w.path}`).sort();

describe("runIngestTransaction sin ganchos (landing y Meta Lead Ads)", () => {
  it("lead abierto y reciente → reengaged, como antes", async () => {
    const { db, committed } = withExisting();
    await expect(runIngestTransaction(db, request())).resolves.toEqual({
      leadId: "L-EXISTENTE",
      deduplicated: true,
      episode: "reengaged",
    });
    expect(paths(committed)).toEqual([
      "create leads/L-EXISTENTE/events/E-REENGAGED",
      "update inbox/wa_in_wamid.X",
    ]);
  });

  it("sin lead previo → crea lead, consentimiento, dedupe y created", async () => {
    const { db, committed } = fakeDb({});
    await expect(runIngestTransaction(db, request({ inbox: undefined }))).resolves.toEqual({
      leadId: "L-NUEVO",
      deduplicated: false,
      episode: "new_lead",
    });
    expect(paths(committed)).toEqual([
      "create consents/C-NUEVO",
      "create leads/L-NUEVO",
      "create leads/L-NUEVO/events/E-CREATED",
      `set dedupe/${KEY}`,
    ]);
  });
});

describe("runIngestTransaction con ganchos", () => {
  it("decideReuse recibe el lead existente y `append` no añade ningún evento", async () => {
    const { db, committed, store } = withExisting();
    const decideReuse = vi.fn(() => "append" as const);
    await expect(runIngestTransaction(db, request({ decideReuse }))).resolves.toEqual({
      leadId: "L-EXISTENTE",
      deduplicated: true,
      episode: "append",
    });
    expect(decideReuse).toHaveBeenCalledWith({
      leadId: "L-EXISTENTE",
      status: "new",
      createdAt: new Date(NOW.getTime() - DAY_MS),
      data: expect.objectContaining({ whatsapp: { x: 1 } }),
    });
    expect(paths(committed)).toEqual(["update inbox/wa_in_wamid.X"]);
    expect(store.get("inbox/wa_in_wamid.X")).toMatchObject({
      status: "processed",
      leadId: "L-EXISTENTE",
      deduplicated: true,
    });
  });

  it("decideReuse `reengaged` añade el evento", async () => {
    const { db, committed } = withExisting();
    await runIngestTransaction(db, request({ decideReuse: () => "reengaged" }));
    expect(paths(committed)).toContain("create leads/L-EXISTENTE/events/E-REENGAGED");
  });

  it("extraWrites lee antes de cualquier escritura y escribe en la misma transacción (lead existente)", async () => {
    const { db, committed } = withExisting();
    const seen: Omit<IngestTransactionContext, "db" | "tx">[] = [];
    const extraWrites = vi.fn(async (ctx: IngestTransactionContext) => {
      const { db: _db, tx, ...rest } = ctx;
      seen.push(rest);
      const msgRef = ctx.leadRef.collection("messages").doc("wamid.X");
      // Si alguna escritura del núcleo fuera antes, esta lectura fallaría.
      expect((await tx.get(msgRef)).exists).toBe(false);
      tx.create(msgRef, { messageId: "wamid.X" });
    });
    await runIngestTransaction(db, request({ decideReuse: () => "append", extraWrites }));
    expect(seen).toEqual([
      expect.objectContaining({
        leadId: "L-EXISTENTE",
        episode: "append",
        existing: expect.objectContaining({ leadId: "L-EXISTENTE" }),
      }),
    ]);
    expect(paths(committed)).toEqual([
      "create leads/L-EXISTENTE/messages/wamid.X",
      "update inbox/wa_in_wamid.X",
    ]);
  });

  it("extraWrites con lead nuevo recibe su leadId y ningún existente", async () => {
    const { db, committed } = fakeDb({});
    const extraWrites = vi.fn(async (ctx: IngestTransactionContext) => {
      await ctx.tx.get(ctx.leadRef.collection("messages").doc("wamid.X"));
      ctx.tx.create(ctx.leadRef.collection("messages").doc("wamid.X"), {});
    });
    await runIngestTransaction(db, request({ inbox: undefined, extraWrites }));
    expect(extraWrites).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: "L-NUEVO", episode: "new_lead" }),
    );
    expect(extraWrites.mock.calls[0]?.[0].existing).toBeUndefined();
    expect(paths(committed)).toContain("create leads/L-NUEVO/messages/wamid.X");
  });

  it("lead cerrado → lead nuevo sin preguntar a decideReuse", async () => {
    const { db } = withExisting("lost");
    const decideReuse = vi.fn(() => "append" as const);
    await expect(runIngestTransaction(db, request({ decideReuse }))).resolves.toMatchObject({
      leadId: "L-NUEVO",
      episode: "new_lead",
    });
    expect(decideReuse).not.toHaveBeenCalled();
  });

  it("inbox ya procesado → ni ganchos ni escrituras", async () => {
    const { db, committed } = fakeDb({
      "inbox/wa_in_wamid.X": { leadId: "L-EXISTENTE", deduplicated: true },
    });
    const decideReuse = vi.fn(() => "append" as const);
    const extraWrites = vi.fn(async () => undefined);
    await expect(runIngestTransaction(db, request({ decideReuse, extraWrites }))).resolves.toEqual({
      leadId: "L-EXISTENTE",
      deduplicated: true,
      alreadyProcessed: true,
    });
    expect(decideReuse).not.toHaveBeenCalled();
    expect(extraWrites).not.toHaveBeenCalled();
    expect(committed).toEqual([]);
  });
});

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getDestinationPack } from "@tla/destinations";
import { getMarketPack } from "@tla/markets";
import { InstanceConfig, readPromptLayersDir, RETIRED_INSTANCE_KEYS } from "@tla/shared";
import type { AgentPromptLayers, DestinationPack, InstancePacks, MarketPack } from "@tla/shared";
import { parse } from "yaml";
import type { ZodIssue } from "zod";

/** Archivo de configuración de cada instancia. */
export const INSTANCE_FILE = "instance.yaml";

/** Carpeta opcional con la capa de instancia de los prompts (`<agente>.v<N>.md`). */
export const PROMPTS_DIR = "prompts";

/** Carpeta `instances/` del repositorio. */
export const DEFAULT_INSTANCES_DIR = fileURLToPath(new URL("../../../instances", import.meta.url));

/** Origen de los packs; en los tests se sustituye por uno ficticio. */
export interface PackRegistry {
  market(country: string): MarketPack | undefined;
  destination(country: string): DestinationPack | undefined;
}

/** Registros de `@tla/markets` y `@tla/destinations`. */
export const defaultPackRegistry: PackRegistry = {
  market: getMarketPack,
  destination: getDestinationPack,
};

/** Las carpetas que empiezan por `_` (p. ej. `_template`) son plantillas, no instancias. */
export function isTemplateName(name: string): boolean {
  return name.startsWith("_");
}

export function hasInstanceFile(dir: string): boolean {
  return existsSync(join(dir, INSTANCE_FILE));
}

/** Carpetas de `instancesDir` con `instance.yaml`, ordenadas por nombre. */
export function listInstanceDirs(instancesDir: string): string[] {
  return readdirSync(instancesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(instancesDir, entry.name))
    .filter(hasInstanceFile)
    .sort();
}

/** Problema al leer o parsear `instance.yaml`. */
export interface LoadProblem {
  kind: "read" | "yaml" | "schema";
  /** Ruta con puntos del campo, o el nombre del archivo si no hay campo. */
  path: string;
  message: string;
}

export type LoadResult =
  | { ok: true; name: string; dir: string; config: InstanceConfig; prompts: AgentPromptLayers }
  | { ok: false; name: string; dir: string; problems: LoadProblem[] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Problemas de esquema de un issue de Zod. Una clave desconocida que figura en
 * `RETIRED_INSTANCE_KEYS` se informa con su ruta y el mensaje de retirada.
 */
function schemaProblems(issue: ZodIssue): LoadProblem[] {
  const base = issue.path.join(".");
  const path = base.length > 0 ? base : "(raíz)";
  if (issue.code !== "unrecognized_keys") return [{ kind: "schema", path, message: issue.message }];

  const problems: LoadProblem[] = [];
  const unknown: string[] = [];
  for (const key of issue.keys) {
    const keyPath = base.length > 0 ? `${base}.${key}` : key;
    const retired = RETIRED_INSTANCE_KEYS[keyPath];
    if (retired === undefined) unknown.push(key);
    else problems.push({ kind: "schema", path: keyPath, message: retired });
  }
  if (unknown.length === issue.keys.length)
    return [{ kind: "schema", path, message: issue.message }];
  if (unknown.length > 0) {
    const list = unknown.map((key) => `'${key}'`).join(", ");
    problems.unshift({ kind: "schema", path, message: `Unrecognized key(s) in object: ${list}` });
  }
  return problems;
}

/** Lee `<dir>/instance.yaml` y lo valida contra `InstanceConfig` (solo esquema). */
export function loadInstance(dir: string): LoadResult {
  const name = basename(dir);
  const fail = (problems: LoadProblem[]): LoadResult => ({ ok: false, name, dir, problems });

  let source: string;
  try {
    source = readFileSync(join(dir, INSTANCE_FILE), "utf8");
  } catch (error) {
    return fail([{ kind: "read", path: INSTANCE_FILE, message: errorMessage(error) }]);
  }

  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    return fail([{ kind: "yaml", path: INSTANCE_FILE, message: errorMessage(error) }]);
  }

  const result = InstanceConfig.safeParse(raw);
  if (!result.success) return fail(result.error.issues.flatMap(schemaProblems));

  let prompts: AgentPromptLayers;
  try {
    prompts = readPromptLayersDir(join(dir, PROMPTS_DIR));
  } catch (error) {
    return fail([{ kind: "read", path: PROMPTS_DIR, message: errorMessage(error) }]);
  }
  return { ok: true, name, dir, config: result.data, prompts };
}

/** Packs de mercado y destino que referencia la instancia. */
export function resolvePacks(config: InstanceConfig, registry: PackRegistry): InstancePacks {
  return {
    market: registry.market(config.market.country),
    destination: registry.destination(config.destination.country),
  };
}

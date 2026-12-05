import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { NonEmptyText } from "./primitives.js";

/**
 * Prompts por capas (doc 06, «Prompts por capas»). Cada agente compone su
 * prompt con: base del motor → mercado → destino → instancia. Este módulo
 * define la forma de una capa, cómo se leen sus versiones del nombre de
 * archivo (`<agente>.v<N>.md`) y cómo se carga una carpeta `prompts/`.
 */

/** Agentes del motor que tienen prompt por capas. */
export const AgentId = z.enum(["landing", "qualification"]);
export type AgentId = z.infer<typeof AgentId>;

/** Versión de una capa de prompt: `v1`, `v2`... */
export const PromptVersion = z.string().regex(/^v[1-9]\d*$/, {
  message: "versión de prompt inválida: usa v1, v2...",
});
export type PromptVersion = z.infer<typeof PromptVersion>;

/** Una capa de prompt con su versión. */
export const PromptLayer = z
  .object({
    version: PromptVersion,
    text: NonEmptyText,
  })
  .strict();
export type PromptLayer = z.infer<typeof PromptLayer>;

/** Capas de un pack o de una instancia, una por agente (todas opcionales). */
export const AgentPromptLayers = z
  .object({
    landing: PromptLayer.optional(),
    qualification: PromptLayer.optional(),
  })
  .strict();
export type AgentPromptLayers = z.infer<typeof AgentPromptLayers>;

const PROMPT_FILE = /^([a-z]+)\.(v[1-9]\d*)\.md$/;

/** Agente y versión de un archivo de capa (`landing.v2.md`), o `undefined` si el nombre no sigue el formato. */
export function parsePromptFileName(
  fileName: string,
): { agent: AgentId; version: PromptVersion } | undefined {
  const match = PROMPT_FILE.exec(fileName);
  if (match === null) return undefined;
  const agent = AgentId.safeParse(match[1]);
  if (!agent.success) return undefined;
  return { agent: agent.data, version: match[2] as PromptVersion };
}

function versionNumber(version: string): number {
  return Number(version.slice(1));
}

/**
 * Elige, para cada agente, la versión más alta de entre los archivos de una
 * carpeta `prompts/`. Ignora los archivos que no siguen el formato
 * `<agente>.v<N>.md` (p. ej. un README).
 */
export function pickLatestPromptLayers(
  files: readonly { name: string; text: string }[],
): AgentPromptLayers {
  const layers: AgentPromptLayers = {};
  for (const file of files) {
    const parsed = parsePromptFileName(file.name);
    if (parsed === undefined) continue;
    const current = layers[parsed.agent];
    if (current === undefined || versionNumber(parsed.version) > versionNumber(current.version)) {
      layers[parsed.agent] = PromptLayer.parse({ version: parsed.version, text: file.text.trim() });
    }
  }
  return layers;
}

/**
 * Lee las capas de una carpeta `prompts/` (de un pack o de una instancia) y
 * se queda con la versión más alta de cada agente. Sin carpeta, devuelve un
 * objeto vacío. Lanza un error si una capa está vacía.
 */
export function readPromptLayersDir(dir: string): AgentPromptLayers {
  if (!existsSync(dir)) return {};
  const files = readdirSync(dir)
    .filter((name) => parsePromptFileName(name) !== undefined)
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
  try {
    return pickLatestPromptLayers(files);
  } catch (error) {
    throw new Error(`capa de prompt inválida en ${dir}: ${String(error)}`);
  }
}

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { pickLatestPromptLayers, type AgentId, type PromptLayer } from "@tla/shared";

/** Carpeta de los agentes (`src/agents` o, compilado, `lib/agents`). */
export const AGENTS_DIR = fileURLToPath(new URL("..", import.meta.url));

const ENGINE_FILE = /^prompt\.(v[1-9]\d*)\.md$/;

/**
 * Capa base del motor de un agente: la versión más alta de
 * `<agents>/<agente>/prompt.v<N>.md`. El build copia estos archivos a `lib/`
 * (`scripts/copy-agent-prompts.mjs`). Lanza un error si no hay ninguna.
 */
export function loadEnginePrompt(agent: AgentId, agentsDir: string = AGENTS_DIR): PromptLayer {
  const dir = join(agentsDir, agent);
  const files = readdirSync(dir)
    .map((name) => ENGINE_FILE.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      name: `${agent}.${match[1]}.md`,
      text: readFileSync(join(dir, match[0]), "utf8"),
    }));
  const layer = pickLatestPromptLayers(files)[agent];
  if (layer === undefined)
    throw new Error(`no hay prompt base del motor para «${agent}» en ${dir}`);
  return layer;
}

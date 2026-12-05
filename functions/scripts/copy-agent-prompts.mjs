// Copia los prompts base del motor (src/agents/<agente>/prompt.v<N>.md) a lib/,
// junto al código compilado que los lee (src/agents/prompt/engine-prompts.ts).
import { cpSync, existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = join(root, "src", "agents");
const to = join(root, "lib", "agents");

let copied = 0;
for (const agent of existsSync(from) ? readdirSync(from) : []) {
  const dir = join(from, agent);
  if (!statSync(dir).isDirectory()) continue;
  for (const name of readdirSync(dir)) {
    if (!/^prompt\.v[1-9]\d*\.md$/.test(name)) continue;
    cpSync(join(dir, name), join(to, agent, name));
    copied++;
  }
}
console.log(`copy-agent-prompts: ${copied} archivo(s)`);

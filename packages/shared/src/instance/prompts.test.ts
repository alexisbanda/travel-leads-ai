import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentPromptLayers,
  parsePromptFileName,
  pickLatestPromptLayers,
  readPromptLayersDir,
} from "./prompts.js";

describe("parsePromptFileName", () => {
  it.each([
    ["landing.v1.md", { agent: "landing", version: "v1" }],
    ["qualification.v12.md", { agent: "qualification", version: "v12" }],
  ])("lee %s", (name, expected) => {
    expect(parsePromptFileName(name)).toEqual(expected);
  });

  it.each([
    "README.md",
    "landing.md",
    "landing.v0.md",
    "landing.v1.txt",
    "otro.v1.md",
    "landing.V1.md",
  ])("ignora %s", (name) => {
    expect(parsePromptFileName(name)).toBeUndefined();
  });
});

describe("pickLatestPromptLayers", () => {
  it("elige la versión más alta por agente (numérica, no alfabética) y recorta el texto", () => {
    const layers = pickLatestPromptLayers([
      { name: "landing.v2.md", text: "dos" },
      { name: "landing.v10.md", text: "  diez \n" },
      { name: "landing.v9.md", text: "nueve" },
      { name: "qualification.v1.md", text: "uno" },
      { name: "README.md", text: "no es una capa" },
    ]);
    expect(layers).toEqual({
      landing: { version: "v10", text: "diez" },
      qualification: { version: "v1", text: "uno" },
    });
  });

  it("rechaza una capa vacía", () => {
    expect(() => pickLatestPromptLayers([{ name: "landing.v1.md", text: "  \n" }])).toThrow();
  });
});

describe("readPromptLayersDir", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("devuelve {} si la carpeta no existe", () => {
    expect(readPromptLayersDir(join(tmpdir(), "no-existe-tla-prompts"))).toEqual({});
  });

  it("lee los archivos de la carpeta", () => {
    dir = mkdtempSync(join(tmpdir(), "tla-prompts-"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "landing.v1.md"), "capa de prueba\n");
    writeFileSync(join(dir, "notas.md"), "ignorado");
    expect(readPromptLayersDir(dir)).toEqual({
      landing: { version: "v1", text: "capa de prueba" },
    });
  });

  it("explica qué carpeta tiene una capa inválida", () => {
    dir = mkdtempSync(join(tmpdir(), "tla-prompts-"));
    writeFileSync(join(dir, "landing.v1.md"), "");
    expect(() => readPromptLayersDir(dir as string)).toThrow(/capa de prompt inválida en/);
  });
});

describe("AgentPromptLayers", () => {
  it("rechaza agentes desconocidos y versiones mal formadas", () => {
    expect(AgentPromptLayers.safeParse({ otro: { version: "v1", text: "x" } }).success).toBe(false);
    expect(AgentPromptLayers.safeParse({ landing: { version: "1", text: "x" } }).success).toBe(
      false,
    );
  });
});

import { describe, expect, it } from "vitest";
import { isServiceWindowOpen, WHATSAPP_SERVICE_WINDOW_MS } from "./service-window.js";

const LAST_INBOUND = new Date("2030-01-15T10:00:00.000Z");
const after = (ms: number) => new Date(LAST_INBOUND.getTime() + ms);

describe("isServiceWindowOpen", () => {
  it("la ventana dura 24 h", () => {
    expect(WHATSAPP_SERVICE_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
  });

  it.each([
    ["en el mismo instante", 0],
    ["1 minuto después", 60_000],
    ["1 ms antes de las 24 h", WHATSAPP_SERVICE_WINDOW_MS - 1],
  ])("abierta %s", (_case, ms) => {
    expect(isServiceWindowOpen(LAST_INBOUND, after(ms))).toBe(true);
  });

  it.each([
    ["justo a las 24 h", WHATSAPP_SERVICE_WINDOW_MS],
    ["1 ms después de las 24 h", WHATSAPP_SERVICE_WINDOW_MS + 1],
    ["días después", 3 * WHATSAPP_SERVICE_WINDOW_MS],
  ])("cerrada %s", (_case, ms) => {
    expect(isServiceWindowOpen(LAST_INBOUND, after(ms))).toBe(false);
  });

  it("sin lastInboundAt → cerrada", () => {
    expect(isServiceWindowOpen(undefined, LAST_INBOUND)).toBe(false);
  });

  it("fechas inválidas → cerrada", () => {
    expect(isServiceWindowOpen(new Date(Number.NaN), LAST_INBOUND)).toBe(false);
    expect(isServiceWindowOpen(LAST_INBOUND, new Date(Number.NaN))).toBe(false);
  });

  it("lastInboundAt algo posterior a now (relojes desfasados) → abierta", () => {
    expect(isServiceWindowOpen(after(5_000), LAST_INBOUND)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { ChatModelUnavailableError, type ChatTurnRequest } from "./chat-model.js";
import { echoResponder, FakeChatModel, FAKE_MODEL_ID } from "./fake-chat-model.js";

const request = (text: string): ChatTurnRequest => ({
  system: "Sistema",
  messages: [{ role: "user", content: text }],
  tools: [],
});

describe("FakeChatModel", () => {
  it("emite el texto guionizado y guarda las peticiones", async () => {
    const model = new FakeChatModel(() => ({ text: ["Ho", "la"] }));
    const deltas: string[] = [];
    const result = await model.openSession().streamTurn(request("Hola"), (d) => deltas.push(d));
    expect(deltas).toEqual(["Ho", "la"]);
    expect(result).toMatchObject({
      stopReason: "end_turn",
      model: FAKE_MODEL_ID,
      content: [{ type: "text", text: "Hola" }],
    });
    expect(model.requests).toEqual([request("Hola")]);
  });

  it("devuelve llamadas a herramientas y cuenta los turnos por sesión", async () => {
    const model = new FakeChatModel((_request, turn) =>
      turn === 0 ? { toolUses: [{ name: "offer_contact", input: {} }] } : { text: ["Fin"] },
    );
    const session = model.openSession();
    const first = await session.streamTurn(request("a"), () => undefined);
    expect(first.stopReason).toBe("tool_use");
    expect(first.content[0]).toMatchObject({ type: "tool_use", name: "offer_contact" });
    const second = await session.streamTurn(request("b"), () => undefined);
    expect(second.stopReason).toBe("end_turn");
    // Una sesión nueva empieza otra vez en el turno 0.
    const again = await model.openSession().streamTurn(request("c"), () => undefined);
    expect(again.stopReason).toBe("tool_use");
  });

  it("simula que el LLM no está disponible", async () => {
    const model = new FakeChatModel(() => ({ unavailable: true }));
    await expect(
      model.openSession().streamTurn(request("a"), () => undefined),
    ).rejects.toBeInstanceOf(ChatModelUnavailableError);
  });
});

describe("echoResponder", () => {
  it("repite el último mensaje del viajero marcado como simulado", () => {
    expect(echoResponder(request("Hola"), 0).text).toEqual(["[simulado] Hola"]);
    const blocks: ChatTurnRequest = {
      ...request(""),
      messages: [{ role: "user", content: [{ type: "text", text: "En marzo" }] }],
    };
    expect(echoResponder(blocks, 0).text).toEqual(["[simulado] En marzo"]);
  });
});

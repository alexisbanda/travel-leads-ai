import { describe, expect, it } from "vitest";
import {
  LandingChatAction,
  LandingChatStreamEvent,
  LandingChatTurn,
  travelerTurns,
} from "./landing-chat.js";
import {
  LANDING_CHAT_MAX_MESSAGES,
  LANDING_CHAT_TEXT_MAX,
  LandingLeadChat,
  LandingLeadInput,
} from "./lead.js";

// Sesión y textos ficticios.
const SESSION = "00000000-0000-4000-8000-000000000000";

const turn = (messages: { role: "traveler" | "assistant"; text: string }[]) => ({
  landingSlug: "viaje-de-ejemplo",
  sessionId: SESSION,
  messages,
});

describe("LandingChatTurn", () => {
  it("acepta un historial que termina con el viajero", () => {
    const parsed = LandingChatTurn.parse(
      turn([
        { role: "traveler", text: "Hola" },
        { role: "assistant", text: "¿Cuándo queréis viajar?" },
        { role: "traveler", text: " En marzo " },
      ]),
    );
    expect(parsed.messages.at(-1)?.text).toBe("En marzo");
    expect(travelerTurns(parsed)).toBe(2);
  });

  it.each([
    ["sin mensajes", turn([])],
    ["último mensaje del asistente", turn([{ role: "assistant", text: "Hola" }])],
    ["mensaje vacío", turn([{ role: "traveler", text: "   " }])],
    [
      "mensaje demasiado largo",
      turn([{ role: "traveler", text: "x".repeat(LANDING_CHAT_TEXT_MAX + 1) }]),
    ],
    [
      "demasiados mensajes",
      turn(
        Array.from({ length: LANDING_CHAT_MAX_MESSAGES + 1 }, () => ({
          role: "traveler" as const,
          text: "hola",
        })),
      ),
    ],
    [
      "sessionId que no es UUID",
      { ...turn([{ role: "traveler", text: "Hola" }]), sessionId: "abc" },
    ],
    ["rol desconocido", turn([{ role: "system" as "traveler", text: "Hola" }])],
    ["campos de más", { ...turn([{ role: "traveler", text: "Hola" }]), leadId: "x" }],
  ])("rechaza %s", (_case, body) => {
    expect(LandingChatTurn.safeParse(body).success).toBe(false);
  });
});

describe("LandingChatAction", () => {
  it("acepta las tres acciones", () => {
    for (const action of [
      {
        type: "note_trip_interest",
        travelMonth: "2027-03",
        pax: { adults: 2, children: 0 },
        interests: ["fauna"],
        tourIds: ["tour-ejemplo-4d"],
      },
      { type: "offer_contact" },
      { type: "handoff", reason: "pricing_request" },
    ]) {
      expect(LandingChatAction.safeParse(action).success).toBe(true);
    }
  });

  it.each([
    { type: "note_trip_interest", travelMonth: "marzo" },
    { type: "note_trip_interest", tourIds: ["a", "b", "c", "d", "e", "f"] },
    { type: "handoff", reason: "otra" },
    { type: "create_lead" },
    { type: "offer_contact", phone: "x" },
  ])("rechaza %j", (action) => {
    expect(LandingChatAction.safeParse(action).success).toBe(false);
  });
});

describe("LandingChatStreamEvent", () => {
  it("acepta texto, acción, fin y error", () => {
    for (const event of [
      { type: "text", delta: "Hola" },
      { type: "action", action: { type: "offer_contact" } },
      { type: "done" },
      { type: "error", code: "budget_exhausted" },
    ]) {
      expect(LandingChatStreamEvent.safeParse(event).success).toBe(true);
    }
    expect(LandingChatStreamEvent.safeParse({ type: "error", code: "otro" }).success).toBe(false);
  });
});

describe("LandingLeadInput.chat", () => {
  const base = {
    name: "Nombre Ficticio",
    phone: "600000000",
    landingSlug: "viaje-de-ejemplo",
    consent: { contact: true, textVersion: "draft" },
  };

  it("es opcional: los leads del formulario no cambian", () => {
    expect(LandingLeadInput.parse(base).chat).toBeUndefined();
  });

  it("acepta la transcripción y convierte las fechas", () => {
    const parsed = LandingLeadInput.parse({
      ...base,
      chat: {
        sessionId: SESSION,
        transcript: [
          { role: "traveler", text: "Hola", at: "2026-12-05T10:00:00Z" },
          { role: "assistant", text: "Hola, ¿en qué te ayudo?", at: "2026-12-05T10:00:02Z" },
        ],
      },
    });
    expect(parsed.chat?.transcript[0]?.at).toBeInstanceOf(Date);
  });

  it("rechaza una transcripción vacía o con campos de más", () => {
    expect(LandingLeadChat.safeParse({ sessionId: SESSION, transcript: [] }).success).toBe(false);
    expect(
      LandingLeadChat.safeParse({
        sessionId: SESSION,
        transcript: [{ role: "traveler", text: "Hola", at: "2026-12-05T10:00:00Z", author: "x" }],
      }).success,
    ).toBe(false);
  });
});

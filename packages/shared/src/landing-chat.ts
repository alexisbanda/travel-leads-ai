import { z } from "zod";
import {
  ChatRole,
  ChatSessionId,
  LANDING_CHAT_MAX_MESSAGES,
  LANDING_CHAT_TEXT_MAX,
  Pax,
  TravelMonth,
} from "./lead.js";

/**
 * Contratos del asistente de la landing (spec 008, «Contratos»): el turno que
 * envía el navegador a `POST /landingChat`, las acciones del agente y los
 * eventos de la respuesta en streaming.
 */

/** Un mensaje del historial que guarda el navegador. */
export const LandingChatMessage = z
  .object({
    role: ChatRole,
    text: z.string().trim().min(1).max(LANDING_CHAT_TEXT_MAX),
  })
  .strict();
export type LandingChatMessage = z.infer<typeof LandingChatMessage>;

/**
 * Petición de un turno. El navegador envía el historial completo (sin el aviso
 * de IA, que es fijo y lo pinta él) y el último mensaje es siempre del viajero.
 * El servidor aplica además los turnos máximos de la instancia
 * (`agents.landing.maxTurns`).
 */
export const LandingChatTurn = z
  .object({
    landingSlug: z.string().min(1),
    sessionId: ChatSessionId,
    messages: z.array(LandingChatMessage).min(1).max(LANDING_CHAT_MAX_MESSAGES),
  })
  .strict()
  .superRefine((turn, ctx) => {
    if (turn.messages.at(-1)?.role !== "traveler") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["messages"],
        message: "el último mensaje debe ser del viajero",
      });
    }
  });
export type LandingChatTurn = z.infer<typeof LandingChatTurn>;

/** Número de mensajes del viajero en el turno (lo que cuenta para `maxTurns`). */
export function travelerTurns(turn: Pick<LandingChatTurn, "messages">): number {
  return turn.messages.filter((message) => message.role === "traveler").length;
}

/** Motivos de derivación del asistente de la landing. */
export const LandingHandoffReason = z.enum([
  "out_of_scope",
  "pricing_request",
  "complaint",
  "sensitive_topic",
  "complex_itinerary",
]);
export type LandingHandoffReason = z.infer<typeof LandingHandoffReason>;

/** Máximo de intereses y de tours que el agente puede anotar. */
export const LANDING_CHAT_MAX_INTERESTS = 5;
export const LANDING_CHAT_MAX_TOUR_IDS = 5;

/**
 * Acciones del agente que vuelven al navegador. El servidor no las guarda:
 * el navegador las usa para rellenar el formulario y mostrarlo.
 */
export const LandingChatAction = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("note_trip_interest"),
      travelMonth: TravelMonth.optional(),
      pax: Pax.optional(),
      interests: z
        .array(z.string().trim().min(1).max(60))
        .max(LANDING_CHAT_MAX_INTERESTS)
        .optional(),
      /** Solo tours publicados del catálogo: el servidor descarta el resto antes de enviarla. */
      tourIds: z.array(z.string().min(1)).max(LANDING_CHAT_MAX_TOUR_IDS).optional(),
    })
    .strict(),
  z.object({ type: z.literal("offer_contact") }).strict(),
  z.object({ type: z.literal("handoff"), reason: LandingHandoffReason }).strict(),
]);
export type LandingChatAction = z.infer<typeof LandingChatAction>;

/** Errores que el navegador recibe dentro del stream; en todos muestra el formulario. */
export const LandingChatErrorCode = z.enum(["rate_limited", "budget_exhausted", "llm_unavailable"]);
export type LandingChatErrorCode = z.infer<typeof LandingChatErrorCode>;

/**
 * Eventos de la respuesta de `POST /landingChat`, uno por línea (NDJSON,
 * `application/x-ndjson`). El turno termina con `done` o con `error`.
 */
export const LandingChatStreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), delta: z.string().min(1) }).strict(),
  z.object({ type: z.literal("action"), action: LandingChatAction }).strict(),
  z.object({ type: z.literal("done") }).strict(),
  z.object({ type: z.literal("error"), code: LandingChatErrorCode }).strict(),
]);
export type LandingChatStreamEvent = z.infer<typeof LandingChatStreamEvent>;

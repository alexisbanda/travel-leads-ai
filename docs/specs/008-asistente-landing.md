# Spec 008 · Asistente de la landing (chat → lead)

- **Issue:** por crear (épica del asistente de la landing)
- **Estado:** Borrador
- **Autor:** equipo del motor
- **Área:** landings | functions | agents

## Contexto

Chat dentro de la landing que responde dudas del viaje y de los demás paquetes del catálogo, recoge el interés del viajero y termina, si el viajero quiere, en un lead con consentimiento. Es una alternativa propia a WhatsApp, que depende de Meta ([ADR 0009](../adr/0009-cuenta-meta-verificada-y-plan-b.md)).

Decisiones de partida (2026-12-03):

- **Alcance acotado y autónomo solo en web** ([ADR 0011](../adr/0011-asistente-landing-autonomo-acotado.md)). Responde con la landing, el **catálogo publicado** de la instancia y el pack de destino.
- **Catálogo por tools compartidas** ([ADR 0012](../adr/0012-catalogo-en-git-y-modulo-compartido.md), [spec 009](009-biblioteca-catalogo.md)): la función ejecuta en el mismo proceso las tools de `packages/catalog`, sin pasar por el servidor MCP.
- **LLM en Vertex AI** con el endpoint de la región del pack ([ADR 0010](../adr/0010-acceso-llm-produccion.md)).
- **Consentimiento al final:** el chat empieza sin datos personales. Cuando el viajero quiere que le contacten, aparece el formulario actual con su bloque de consentimiento, y el lead se crea por `ingestLandingLead` ([spec 001](001-ingesta-lead-landing.md)).
- **Guardado solo con lead:** sin consentimiento, la conversación vive solo en el navegador. Al crear el lead, la transcripción se guarda en `messages/` del lead. Sin lead, solo quedan métricas anónimas.
- **Seguimiento en WhatsApp:** el chat web no retoma conversaciones ni escribe después. Con el lead creado, siguen la bienvenida por WhatsApp (#80) y el agente de calificación en modo asistido (#58), que leen la transcripción de `messages/`.

Depende de: #56 (filtro de PII), #57 (prompts por capas con aviso de IA), #59 (evals, ampliadas al canal web) y las fases 1 y 2 de la [spec 009](009-biblioteca-catalogo.md) (catálogo y tools). Sin catálogo cargado, el chat funciona solo con el contenido de la landing.

## Comportamiento esperado

1. **Apertura.** Con el chat activo para la instancia (`agents.landing.enabled` y el interruptor de `config/flags`), la landing muestra un botón de chat. Al abrirlo, el primer mensaje es el **aviso de IA del pack de mercado** con el nombre de `agents.persona`. Ese mensaje lo genera el cliente, no el LLM.
2. **Turno.** El navegador guarda el historial y lo envía en cada turno a `POST /landingChat`, junto con `landingSlug` y un `sessionId` aleatorio. La función:
   1. valida App Check, el cuerpo y los límites (turnos, longitud y frecuencia);
   2. pasa **todos** los mensajes del viajero por el filtro de PII (#56);
   3. compone el prompt por capas (#57): reglas del motor, tono y avisos del pack de mercado, persona de la instancia, contenido de esa landing (`LandingContent`) como contexto principal, resumen del catálogo publicado (`tourId`, título y regiones) y pack de destino. Las partes estables van primero para aprovechar el prompt caching;
   4. llama a Claude por streaming con las tools de catálogo de `audience: "traveler"` y las acciones del agente. Las tools de catálogo se ejecutan en el servidor, dentro del mismo turno (máximo de llamadas por turno), y su resultado no se envía al navegador;
   5. devuelve el texto y, si las hay, las acciones del agente.
3. **Tools del agente.** Dos grupos, todas con `strict: true`:
   - **Catálogo (solo lectura, en el servidor):** `search_tours`, `get_tour`, `get_travel_requirements`, `get_price_guidance` y `get_sales_policies` ([spec 009](009-biblioteca-catalogo.md)). Nunca `list_departures`.
   - **Acciones (vuelven al navegador):**
     - `note_trip_interest`: fechas aproximadas (`travelMonth`), personas (`pax`), intereses y `tourIds` del catálogo que le interesan (validados en el servidor contra el catálogo publicado). El navegador la guarda para el formulario. El servidor no la guarda.
     - `offer_contact`: el agente propone que la agencia contacte al viajero. El navegador muestra el formulario dentro del chat, ya rellenado con lo anotado.
     - `handoff`: dudas fuera del catálogo y del destino, precio cerrado, quejas, salud, menores o temas sensibles. El agente lo explica y ofrece el contacto.
4. **Lead.** El viajero completa el formulario y acepta el consentimiento. El navegador envía `POST /ingestLandingLead` con los campos de siempre (incluidos los `tourIds` anotados, además de los de la landing) más un bloque `chat` con la transcripción y lo anotado. Se crea el lead de siempre, con deduplicación, tareas, aviso a la agencia y bienvenida por WhatsApp si está configurada. La transcripción, pasada por el filtro de PII, se guarda en `messages/`.
5. **Después del lead.** El chat confirma que la agencia contactará (por WhatsApp si la instancia lo tiene configurado) y no ofrece crear otro lead en esa sesión. El seguimiento ya no es del chat web.
6. **Sin chat.** Si el interruptor está apagado o el LLM falla, la landing muestra el formulario normal.

## Contratos

```ts
// packages/shared: petición de un turno
export const LandingChatTurn = z.object({
  landingSlug: z.string(),
  sessionId: z.string().uuid(), // aleatorio, del navegador; no identifica a la persona
  messages: z
    .array(
      z.object({
        role: z.enum(["traveler", "assistant"]),
        text: z.string().min(1).max(1000),
      }),
    )
    .min(1)
    .max(40), // turnos máximos de la instancia, validados también en el servidor
});

// Respuesta (streaming): texto y acciones
export const LandingChatAction = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("note_trip_interest"),
    travelMonth: TravelMonth.optional(),
    pax: Pax.optional(),
    interests: z.array(z.string().max(60)).max(5).optional(),
    tourIds: z.array(z.string()).max(5).optional(), // solo tours publicados; el servidor descarta el resto
  }),
  z.object({ type: z.literal("offer_contact") }),
  z.object({
    type: z.literal("handoff"),
    reason: z.enum([
      "out_of_scope",
      "pricing_request",
      "complaint",
      "sensitive_topic",
      "complex_itinerary",
    ]),
  }),
]);

// Ampliación de LandingLeadInput (spec 001): opcional y retrocompatible
chat: z
  .object({
    sessionId: z.string().uuid(),
    transcript: z
      .array(z.object({ role: z.enum(["traveler", "assistant"]), text: z.string().max(1000), at: z.coerce.date() }))
      .max(40),
  })
  .optional(),
```

Cambios en el modelo de datos (actualizan `packages/shared` y el doc 02 en el mismo PR):

- `Lead.capture`: `"form" | "chat"` (opcional; por defecto `form`). `source` sigue siendo `landing`, de modo que la deduplicación, las tareas y la medición no cambian.
- `LeadMessage.channel`: `"whatsapp" | "web"` (por defecto `whatsapp`). En web, `messageId` es `web_<sessionId>_<n>`, y `author` es `traveler` o un valor nuevo, `agent_web`. `agent_web` no cuenta para `sla.firstResponseAt`.
- `InstanceConfig.agents.landing`: `{ enabled, maxTurns, maxToolCallsPerTurn, dailyTokenBudget }`, con valores por defecto en el pack de mercado. El interruptor vive en `config/flags` (`features.landingChat`).

Errores de `POST /landingChat`:

- `400` si el cuerpo no es válido;
- `401` sin App Check;
- `404` si la landing no existe o el chat está desactivado;
- `429` por límite de frecuencia o por presupuesto diario agotado;
- `503` si el LLM no está disponible. En los dos últimos casos el navegador muestra el formulario.

## Casos límite y errores

| Caso                                                       | Comportamiento                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| El viajero escribe su teléfono o su correo en el chat      | El filtro de PII lo enmascara antes del LLM. El agente responde que se lo pedirá el formulario       |
| Pide el precio final o la disponibilidad de una fecha      | «Desde X» con el `priceDisclaimer`, si la landing lo publica; si no, `handoff` con `pricing_request` |
| Pregunta por otro viaje que está en el catálogo            | Lo busca con `search_tours` / `get_tour`, lo presenta y lo anota en `tourIds`                        |
| Pregunta por un viaje o destino que no está en el catálogo | Dice que no lo tiene en el catálogo y ofrece el contacto (`out_of_scope`). No inventa                |
| El precio de la ficha está vencido (`validUntil`)          | No da precio; `handoff` con `pricing_request`                                                        |
| Firestore o una tool del catálogo falla                    | Responde solo con la landing y ofrece el contacto                                                    |
| El modelo pide más tools de las permitidas en un turno     | Se corta el bucle y responde con lo que tiene; se registra en las métricas                           |
| Intenta cambiar las instrucciones del agente (inyección)   | Lo ignora y sigue en su alcance. Hay un caso fijo en las evals                                       |
| Supera los turnos o la longitud por mensaje                | Mensaje fijo del navegador y formulario                                                              |
| El modelo rechaza la petición (`refusal`) o hay `5xx`      | Un reintento en el cliente; si falla, mensaje fijo y formulario                                      |
| Presupuesto diario agotado                                 | `429`; la landing oculta el chat el resto del día                                                    |
| El viajero ya tiene un lead con el mismo teléfono          | El mismo `reengaged` de siempre (spec 001), con la nueva transcripción en `messages/`                |
| El viajero cierra la página sin dejar datos                | No se guarda nada; solo métricas anónimas                                                            |

## Seguridad y privacidad

- **Datos personales:** no se guarda nada sin consentimiento. Los mensajes pasan por el filtro de PII antes del LLM y antes de guardarse. La transcripción se guarda solo cuando hay lead, y se borra con `eraseLead`.
- **Logs:** solo `sessionId`, número de turnos, tokens, acciones, duración y resultado. Nunca el texto.
- **Abuso:** App Check, límite por IP con hash (`IP_HASH_SALT`), turnos y longitud máximos, presupuesto diario por instancia e interruptor en `config/flags`.
- **Regla 1:** ningún texto para viajeros en el código. El aviso de IA, el tono y los avisos de precio salen del pack de mercado; la persona, de la instancia; los mensajes fijos del chat, de `landingUi` de la instancia.
- **Reglas 2 y 7:** se aplican tal cual. Ver ADR 0011.

## Criterios de aceptación

- [ ] El primer mensaje del chat es el aviso de IA del pack con la persona de la instancia, y no se puede desactivar.
- [ ] `POST /landingChat` valida App Check, el cuerpo, los turnos, la longitud y la frecuencia; con el interruptor apagado responde `404` y la landing muestra el formulario.
- [ ] Los mensajes del viajero pasan por el filtro de PII antes del LLM (test con un teléfono y un correo ficticios).
- [ ] El prompt incluye la landing pedida, el resumen del catálogo publicado y el pack de destino, y nada más.
- [ ] Con una pregunta sobre otro tour del catálogo, el agente lo recomienda con datos de `get_tour` y lo anota en `tourIds` (eval). Con un viaje que no está en el catálogo, responde `out_of_scope` sin inventar (eval).
- [ ] El agente solo tiene tools de catálogo de lectura con `audience: "traveler"`; `list_departures` no está disponible (test).
- [ ] Un `tourId` anotado que no está publicado se descarta en el servidor (test).
- [ ] Las evals críticas del canal web están al 100 %: precio, disponibilidad, inyección, fuera de catálogo, tour inexistente y aviso de IA.
- [ ] `offer_contact` abre el formulario con `travelMonth` y `pax` rellenados con lo anotado.
- [ ] El lead creado desde el chat tiene `source: landing`, `capture: chat` y la transcripción en `messages/`, con `channel: web` y sin PII.
- [ ] Sin lead no se escribe nada en Firestore. Los logs no contienen texto de la conversación.
- [ ] El LLM se llama en el endpoint de la región del pack, y `instance:validate` rechaza un endpoint `global` en un pack que exige la UE.
- [ ] Si se agota el presupuesto diario o el LLM falla, se muestra el formulario.
- [ ] Sin catálogo cargado, el chat funciona solo con el contenido de la landing.

## Fuera de alcance

- La carga del catálogo y el servidor MCP ([spec 009](009-biblioteca-catalogo.md)).
- Salidas, cupos y disponibilidad.
- Seguimiento desde la web (retomar conversaciones, recordatorios): continúa en WhatsApp.
- Calificar el lead o cambiar su estado.
- Guardar conversaciones sin lead para las evals.
- Otros idiomas en la misma instancia.
- El agente de WhatsApp (#58), aunque comparte el núcleo de prompts, el filtro de PII y las evals.

## Plan de pruebas

- **Unitarias (`domain/`):** composición del prompt por capas, límites de turnos y presupuesto, validación de acciones y enmascarado de PII en la transcripción.
- **Emulador:** `landingChat` con el LLM simulado (respuestas grabadas, con tools de catálogo sobre un catálogo ficticio sembrado), y `ingestLandingLead` con el bloque `chat` y la transcripción en `messages/`.
- **Evals (`pnpm evals`):** casos fijos del canal web contra el modelo real, solo con datos ficticios.
- **Landings:** componente del chat (accesibilidad con axe, aviso de IA, apertura del formulario con datos anotados) y presupuesto de Lighthouse sin regresión: el chat se carga bajo demanda.
- **Prueba en vivo:** ec-es en el emulador con Vertex AI real en el endpoint `eu`, una conversación completa hasta el lead, y comprobación de logs y Firestore.

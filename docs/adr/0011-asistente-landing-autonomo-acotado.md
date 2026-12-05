# ADR 0011 · Asistente de la landing en modo autónomo acotado

- **Estado:** Aceptada (2026-12-05)
- **Fecha:** 2026-12-03 (revisada el 2026-12-05: alcance ampliado al catálogo publicado)
- **Decisores:** equipo del motor y responsable de la instancia

## Contexto

El [ADR 0005](0005-agentes-modo-asistido.md) obliga a que una persona apruebe cada mensaje del agente antes de enviarlo. Esa regla funciona en WhatsApp, donde la respuesta puede esperar unos minutos. En un chat dentro de la landing, el viajero espera la respuesta al momento, y nadie puede aprobarla a tiempo.

Queremos un asistente en la landing por dos motivos:

- **No depender solo de Meta.** WhatsApp y los anuncios pueden quedar bloqueados ([ADR 0009](0009-cuenta-meta-verificada-y-plan-b.md)). La landing es el único canal que controlamos de punta a punta.
- **Captar al viajero que tiene dudas** antes de rellenar el formulario, incluido el que llega a una landing y busca otro viaje de la misma agencia.

Riesgos que motivaron el ADR 0005 y que siguen vigentes: prometer precios, disponibilidad o reservas (regla 2), inventar información del viaje y tratar datos personales sin consentimiento.

## Opciones consideradas

1. **Mantener el modo asistido también en web.** Las respuestas las aprobaría una persona en minutos. Contras: un chat que tarda minutos no es un chat; el viajero se va.
2. **Calificación autónoma completa.** El agente califica y marca el lead como `qualified`. Contras: es exactamente el riesgo que el ADR 0005 quiere evitar sin tener datos.
3. **Asistente autónomo con alcance acotado.** Responde dudas con información verificada y recoge el interés del viaje. La primera respuesta comercial la sigue dando una persona.

Dentro de la opción 3, sobre qué información puede usar:

- **3a. Solo el contenido de la landing.** Muy seguro, pero el agente sabe poco y no puede ayudar a quien busca otro viaje.
- **3b. Los tours de la landing en el catálogo.** Más información, pero sigue sin poder recomendar otros paquetes.
- **3c. Todo el catálogo publicado de la instancia.** Puede recomendar el paquete adecuado aunque el viajero haya entrado por otra landing. Exige más evals.

## Decisión

Elegimos la **opción 3 con el alcance 3c**. Es una **excepción al ADR 0005 solo para el canal web**: WhatsApp sigue en modo asistido.

**Lo que el asistente puede hacer solo:**

- Responder dudas **únicamente** con información verificada:
  - el contenido de la landing en la que está (`LandingContent`), que es su contexto principal;
  - las **fichas publicadas del catálogo** de la instancia, por medio de las tools de solo lectura de `packages/catalog` ([ADR 0012](0012-catalogo-en-git-y-modulo-compartido.md), [spec 009](../specs/009-biblioteca-catalogo.md)): `search_tours`, `get_tour`, `get_travel_requirements`, `get_price_guidance` y `get_sales_policies`;
  - el pack de destino.
- Recomendar otros tours del catálogo cuando el viajero busca algo distinto del de la landing.
- Dar precios solo como «desde X», y solo si la ficha o la landing lo publican y no ha vencido, siempre con el `priceDisclaimer` del pack de mercado.
- Preguntar, de una en una, fechas aproximadas, número de personas, intereses y tours que le interesan.
- Ofrecer que la agencia contacte al viajero y mostrar el formulario con consentimiento. El lead se crea por `ingestLandingLead` ([spec 008](../specs/008-asistente-landing.md)).

**Lo que nunca hace:**

- Confirmar precio final, disponibilidad o reservas, ni pedir pagos (regla 2). No tiene acceso a `list_departures`.
- Pedir datos de contacto dentro de la conversación: los recoge el formulario.
- Cambiar el estado del lead ni marcarlo como calificado.
- Hablar de viajes que no estén en el catálogo publicado, de otros destinos o de otros temas: lo dice y ofrece el contacto con la agencia.
- Retomar conversaciones ni escribir al viajero después: el **seguimiento continúa en WhatsApp**. Al crear el lead, la transcripción pasa a `messages/` y la reciben la bienvenida por WhatsApp y el agente de calificación en modo asistido (#58).

**Controles obligatorios:**

1. **Aviso de IA del pack de mercado en el primer mensaje** (regla 7), sin opción de desactivarlo.
2. **Filtro de PII antes de cada llamada al LLM** (#56), aunque el viajero escriba datos personales antes de dar su consentimiento.
3. **LLM en la región del pack de mercado** ([ADR 0010](0010-acceso-llm-produccion.md)).
4. **Solo tools de catálogo de lectura** con `audience: "traveler"`. Las tools internas no se pueden registrar en este agente.
5. **Interruptor por instancia** en `config/flags`, que apaga el chat sin desplegar. Sin chat, la landing sigue mostrando el formulario.
6. **Límites:** turnos por sesión, longitud por mensaje, llamadas a tools por turno, frecuencia por IP (con hash) y presupuesto diario de tokens por instancia.
7. **Evals críticas al 100 % antes de activarlo en producción:** precios, disponibilidad, inyección de instrucciones, viajes fuera del catálogo, recomendación de un tour inexistente y aviso de IA (#59, ampliado al canal web).

## Consecuencias

- Positivas:
  - El viajero recibe respuesta al momento, sin depender de Meta.
  - Cualquier landing sirve de puerta de entrada a todo el catálogo.
  - Los leads que llegan por chat traen ya fechas, personas, intereses y tours.
  - Las conversaciones con lead alimentan las evals del agente de WhatsApp.
- Negativas / deuda aceptada:
  - Un error del modelo llega al viajero sin revisión humana. Lo mitigan las fichas revisadas, las evals y el interruptor.
  - Con todo el catálogo, el agente tiene más margen de equivocarse al recomendar: hacen falta evals de recomendación y no solo de rechazo.
  - El chat depende de que el catálogo esté cargado. Sin catálogo, se limita al contenido de la landing (alcance 3a).
  - Coste del LLM por cada conversación, también las que no acaban en lead, y algo más de tokens por las llamadas a tools.
  - Sin consentimiento no se guarda la conversación, así que las evals se nutren solo de las que terminan en lead.
- Cuándo revisar esta decisión:
  - si las evals o las conversaciones reales muestran promesas de precio o disponibilidad, o recomendaciones inventadas;
  - si se quiere ampliar el alcance (por ejemplo, a la calificación o al seguimiento desde la web);
  - al decidir el modo autónomo en WhatsApp, según los criterios del ADR 0005.

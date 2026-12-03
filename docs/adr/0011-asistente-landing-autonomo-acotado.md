# ADR 0011 · Asistente de la landing en modo autónomo acotado

- **Estado:** Propuesta
- **Fecha:** 2026-12-03
- **Decisores:** equipo del motor y responsable de la instancia

## Contexto

El [ADR 0005](0005-agentes-modo-asistido.md) obliga a que una persona apruebe cada mensaje del agente antes de enviarlo. Esa regla funciona en WhatsApp, donde la respuesta puede esperar unos minutos. En un chat dentro de la landing, el viajero espera la respuesta al momento, y nadie puede aprobarla a tiempo.

Queremos un asistente en la landing por dos motivos:

- **No depender solo de Meta.** WhatsApp y los anuncios pueden quedar bloqueados ([ADR 0009](0009-cuenta-meta-verificada-y-plan-b.md)). La landing es el único canal que controlamos de punta a punta.
- **Captar al viajero que tiene dudas** antes de rellenar el formulario.

Riesgos que motivaron el ADR 0005 y que siguen vigentes: prometer precios, disponibilidad o reservas (regla 2), inventar información del viaje y tratar datos personales sin consentimiento.

## Opciones consideradas

1. **Mantener el modo asistido también en web.** Las respuestas las aprobaría una persona en minutos. Contras: un chat que tarda minutos no es un chat; el viajero se va.
2. **Calificación autónoma completa.** El agente califica y marca el lead como `qualified`. Contras: es exactamente el riesgo que el ADR 0005 quiere evitar sin tener datos.
3. **Asistente autónomo con alcance acotado.** Responde dudas con información verificada y recoge el interés del viaje. La primera respuesta comercial la sigue dando una persona.

## Decisión

Elegimos la opción 3. Es una **excepción al ADR 0005 solo para el canal web**: WhatsApp sigue en modo asistido.

**Lo que el asistente puede hacer solo:**

- Responder dudas **únicamente** con el contenido de la landing en la que está (`LandingContent`) y con el pack de destino. Mientras no haya catálogo (épica #22), no conoce otros viajes.
- Dar precios solo como «desde X», si la landing los publica, siempre con el `priceDisclaimer` del pack de mercado.
- Preguntar, de una en una, fechas aproximadas, número de personas e intereses.
- Ofrecer que la agencia contacte al viajero y mostrar el formulario con consentimiento. El lead se crea por `ingestLandingLead` (spec 008).

**Lo que nunca hace:**

- Confirmar precio final, disponibilidad o reservas, ni pedir pagos (regla 2).
- Pedir datos de contacto dentro de la conversación: los recoge el formulario.
- Cambiar el estado del lead ni marcarlo como calificado.
- Hablar de otros temas: si la pregunta no tiene respuesta en la landing, lo dice y ofrece el contacto con la agencia.

**Controles obligatorios:**

1. **Aviso de IA del pack de mercado en el primer mensaje** (regla 7), sin opción de desactivarlo.
2. **Filtro de PII antes de cada llamada al LLM** (#56), aunque el viajero escriba datos personales antes de dar su consentimiento.
3. **LLM en la región del pack de mercado** ([ADR 0010](0010-acceso-llm-produccion.md)).
4. **Interruptor por instancia** en `config/flags`, que apaga el chat sin desplegar. Sin chat, la landing sigue mostrando el formulario.
5. **Límites:** turnos por sesión, longitud por mensaje, frecuencia por IP (con hash) y presupuesto diario de tokens por instancia.
6. **Evals críticas al 100 % antes de activarlo en producción:** precios, disponibilidad, inyección de instrucciones, preguntas fuera de la landing y aviso de IA (#59, ampliado al canal web).

## Consecuencias

- Positivas:
  - El viajero recibe respuesta al momento, sin depender de Meta.
  - Los leads que llegan por chat traen ya fechas, personas e intereses.
  - Las conversaciones con lead alimentan las evals del agente de WhatsApp.
- Negativas / deuda aceptada:
  - Un error del modelo llega al viajero sin revisión humana. Lo mitigan el alcance mínimo, las evals y el interruptor.
  - Coste del LLM por cada conversación, también las que no acaban en lead.
  - Sin consentimiento no se guarda la conversación, así que las evals se nutren solo de las que terminan en lead.
- Cuándo revisar esta decisión:
  - si las evals o las conversaciones reales muestran promesas de precio o disponibilidad;
  - si se quiere ampliar el alcance (por ejemplo, al catálogo completo o a la calificación);
  - al decidir el modo autónomo en WhatsApp, según los criterios del ADR 0005.

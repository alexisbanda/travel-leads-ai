# ADR 0010 · Acceso a los LLM en producción: Claude en Vertex AI con endpoint de la UE

- **Estado:** Aceptada (2026-12-05)
- **Fecha:** 2026-12-03
- **Decisores:** equipo del motor y responsable de la instancia
- **Issue:** #51

## Contexto

El agente de la landing y el agente de calificación (doc 06) necesitan un LLM en producción. Hoy solo lo usa el generador de landings (`instance:landing:generate`), en local, con la API de Anthropic y credenciales del desarrollador, y sin datos personales.

Restricciones:

- **Región de datos** (regla 5 de `AGENTS.md`): la fija el pack de mercado. El pack `es` solo admite regiones de la UE (`dataRegions`). Los mensajes de un viajero pueden contener datos personales aunque pasen por el filtro de PII (#56), así que la inferencia tiene que ocurrir en la UE.
- **Secretos** (regla 6): mejor sin claves que rotar. Si hacen falta, van en Secret Manager del proyecto de la instancia.
- **Facturación por instancia:** cada instancia tiene su propio proyecto de GCP.
- **Funciones que necesita el agente:** Messages API con tool use, streaming, salidas estructuradas y prompt caching. No necesita Batches, Files API ni herramientas de servidor.

## Opciones consideradas

| Criterio            | A. API de Anthropic directa                         | B. Claude en Vertex AI (gestionado por Google), endpoint multirregión `eu`                                                                          | C. Claude en Google Cloud (gestionado por Anthropic)   |
| ------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Inferencia en la UE | **No.** `inference_geo` solo admite `global` y `us` | **Sí.** El endpoint `eu` enruta solo por regiones de la UE (p. ej. `europe-west1` y `europe-west4`)                                                 | **No.** La ubicación es `global`; solo hay opción `us` |
| Datos en reposo     | Workspace geo: solo `us`                            | Los gobierna Google Cloud ([gobierno de datos de Vertex AI](https://cloud.google.com/vertex-ai/generative-ai/docs/data-governance))                 | Workspace geo fijo en `us`                             |
| Credenciales        | Clave de API en Secret Manager                      | **Sin claves:** la cuenta de servicio de Cloud Functions con `roles/aiplatform.user`                                                                | Credenciales de Google Cloud con `roles/claude.user`   |
| Facturación         | Cuenta de Anthropic, aparte de GCP                  | El proyecto de GCP de la instancia                                                                                                                  | El proyecto de GCP de la instancia                     |
| Precio              | Tarifa estándar                                     | Tarifa de Vertex AI **+10 %** por endpoint multirregión                                                                                             | Tarifa estándar                                        |
| Modelos             | Todos                                               | Los que Google publique en el endpoint `eu`. Los endpoints regionales solo sirven Claude Sonnet 4.6 y anteriores                                    | Todos                                                  |
| Funciones           | Todas                                               | Messages, streaming, tool use, salidas estructuradas y prompt caching. Sin Batches, Files API, herramientas de servidor ni `fallbacks` del servidor | Casi todas                                             |
| Cuotas              | Por organización de Anthropic                       | Por proyecto, gestionadas en Google Cloud                                                                                                           | Por workspace                                          |

## Decisión

Proponemos la **opción B** para todo uso de producción que pueda tocar datos personales:

1. **Claude se consume en Vertex AI desde el proyecto de la instancia**, con el SDK `@anthropic-ai/vertex-sdk` (`AnthropicVertex`) y la cuenta de servicio de las funciones. No hay claves de API en producción.
2. **El endpoint sale del pack de mercado.** Se añade al esquema un campo de ubicación del LLM (p. ej. `ai.vertexLocation`), con `eu` como valor por defecto en el pack `es`. `instance:validate` comprueba que la ubicación es compatible con `dataRegions`: el endpoint `global` no se admite en un pack que exija la UE.
3. **El modelo concreto se elige con evals** (#59), entre los que estén disponibles en el endpoint `eu` cuando se implemente. Antes de fijarlo, se comprueba su disponibilidad en Model Garden.
4. **Fuera de producción** (generador de landings en local, evals con datos ficticios), se puede seguir usando la API de Anthropic directa: no hay datos personales.
5. **Gemini**, si algún componente lo usa, sigue el mismo camino: Vertex AI en una región del pack.

## Consecuencias

- Positivas:
  - Inferencia en la UE y facturación en el proyecto de la instancia.
  - Sin secretos que rotar para el LLM.
  - El mismo patrón sirve para cualquier pack que exija otra región.
- Negativas / deuda aceptada:
  - Un 10 % más caro que el endpoint global.
  - Los modelos nuevos pueden llegar al endpoint `eu` más tarde que a la API de Anthropic.
  - Sin `fallbacks` del servidor: si el modelo rechaza una petición, el código hace el reintento en el cliente.
  - Las cuotas hay que pedirlas en Google Cloud antes del piloto.
- Cuándo revisar esta decisión:
  - si la API de Anthropic ofrece inferencia y almacenamiento en la UE;
  - si el endpoint `eu` no tiene un modelo que pase las evals;
  - si un mercado exige una región que Vertex AI no cubra.

Fuentes, consultadas el 2026-12-03:

- [Residencia de datos de la API de Anthropic](https://platform.claude.com/docs/en/manage-claude/data-residency)
- [Claude en Vertex AI: endpoints global, multirregión y regional](https://platform.claude.com/docs/en/build-with-claude/claude-on-vertex-ai)
- [Anuncio de los endpoints multirregión de Claude en Vertex AI, GA desde el 15 de mayo de 2026](https://cloud.google.com/blog/products/ai-machine-learning/multi-region-endpoints-for-claude-available-on-vertex-ai)
- [Precios de Claude en Vertex AI](https://cloud.google.com/vertex-ai/generative-ai/pricing#claude-models)

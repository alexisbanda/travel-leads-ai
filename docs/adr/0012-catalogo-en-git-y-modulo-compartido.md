# ADR 0012 · Catálogo: fuente en git, copia en Firestore y tools en un módulo compartido

- **Estado:** Propuesta
- **Fecha:** 2026-12-05
- **Decisores:** equipo del motor y responsable de la instancia
- **Complementa:** [ADR 0004](0004-catalogo-mcp.md) (no lo sustituye)

## Contexto

El [ADR 0004](0004-catalogo-mcp.md) decidió tener un catálogo estructurado expuesto por MCP, pero no dijo dos cosas:

1. **Dónde se edita y revisa el catálogo.** El doc 05 lo sitúa en Firestore (`catalog_tours`), con una «vista simple» de revisión que no existe. Las landings, en cambio, viven en git y se revisan por PR ([ADR 0008](0008-landings-sin-editor-visual.md)).
2. **Cómo lo leen los agentes que corren en Cloud Functions.** El asistente de la landing ([ADR 0011](0011-asistente-landing-autonomo-acotado.md)) responde en tiempo real y consulta el catálogo en cada turno. Si cada consulta pasa por el servidor MCP en Cloud Run, añadimos un salto de red y otro servicio que puede fallar en el camino crítico del chat.

Los socios (la agencia receptiva y sus operadores) entregan un **brief o programa por paquete**. Con eso hay que montar una biblioteca que sirva a la vez a:

- el generador de landings;
- el asistente de la landing;
- el agente de WhatsApp y el de propuestas;
- el equipo de la agencia desde Claude, y a futuro agentes externos, por MCP.

El catálogo no contiene datos personales. Sí contiene información comercial (precios orientativos, políticas) que no debe publicarse antes de revisarla.

## Opciones consideradas

### Dónde vive la versión fuente

1. **Solo Firestore** (lo que dice hoy el doc 05).
   - Pros: un único almacén, que los agentes leen directamente.
   - Contras: no hay historial ni revisión por PR, y hay que construir una pantalla de edición y publicación.
2. **Git como fuente y Firestore como copia de lectura.** Las fichas se guardan como JSON en `instances/<id>/catalog/`, se revisan por PR como las landings, y `instance:seed` copia las publicadas a Firestore.
   - Pros: historial, revisión y validación en CI. Es el mismo flujo que ya conocen el operador y el socio.
   - Contras: un cambio de precio requiere un PR y un seed, así que no se puede editar en caliente.
3. **Solo git, empaquetado en el despliegue de las funciones.**
   - Pros: sin Firestore.
   - Contras: cualquier cambio exige redesplegar las funciones, y el servidor MCP tendría que empaquetar su propia copia.

### Cómo leen el catálogo los agentes del backend

1. **Todo a través del servidor MCP por HTTP.**
   - Pros: un único camino.
   - Contras: latencia y un punto de fallo más en cada turno del chat, más autenticación entre servicios.
2. **Módulo compartido.** Las tools del catálogo (nombre, descripción, esquemas de entrada y salida y lógica de búsqueda) viven en un paquete común. Las funciones las ejecutan en el mismo proceso, y el servidor MCP las expone hacia fuera.
   - Pros: el chat no depende de Cloud Run, y hay un solo contrato para todos los consumidores.
   - Contras: dos adaptadores de lectura de Firestore (funciones y MCP) que hay que mantener iguales.

## Decisión

- **Fuente en git, copia en Firestore** (opción 2 del primer bloque).
  - Las fichas validadas viven en `instances/<id>/catalog/tours/<tourId>.json` y las políticas comerciales de la agencia, en `instances/<id>/catalog/policies.md`.
  - `instance:validate` las valida con el esquema Zod `Tour` de `packages/shared`.
  - `instance:seed` copia a `catalog_tours/` solo las fichas `published`.
  - Las salidas y los cupos (`departures`) se quedan solo en Firestore cuando se implementen, porque cambian a diario.
- **Módulo compartido** (opción 2 del segundo bloque).
  - Las tools del doc 05 se definen una sola vez en `packages/catalog`: descripción, esquemas Zod y lógica pura de búsqueda y filtrado.
  - El acceso a datos queda detrás de una interfaz `CatalogReader`, con adaptadores de Firestore en `functions/` y en `apps/mcp-catalog`.
  - Los agentes de las funciones llaman al módulo directamente.
  - El servidor MCP del ADR 0004 se mantiene, pero como **cara externa**: el equipo de la agencia desde Claude y, a futuro, agentes de terceros.
- **Los originales de los socios** (PDF o Word) no se suben al repositorio. La ficha guarda en `sourceDoc` una referencia al original (nombre, versión y fecha).

## Consecuencias

- Positivas:
  - Una sola biblioteca alimenta landings, agentes y MCP, sin duplicar textos.
  - Toda ficha pasa por revisión humana y CI antes de que un agente la use.
  - El chat de la landing no depende del servidor MCP para responder.
  - Las tools se prueban una vez y se comportan igual en todos los consumidores.
- Negativas / deuda aceptada:
  - Corregir un precio orientativo cuesta un PR y un seed. Es aceptable porque el precio no es vinculante y lleva `validUntil`.
  - Hay que vigilar que los dos adaptadores de Firestore no diverjan; lo cubren tests de contrato comunes en `packages/catalog`.
  - El generador de landings tendrá que aprender a leer fichas del catálogo además de briefs (spec 009).
- Cuándo revisar esta decisión:
  - si el socio necesita editar el catálogo sin pasar por git (por ejemplo, desde el panel web previsto en la spec 007);
  - si el volumen de cambios de precio hace del PR un cuello de botella;
  - si un agente externo necesita escribir en el catálogo.

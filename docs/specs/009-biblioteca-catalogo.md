# Spec 009 · Biblioteca del catálogo: del brief del socio a las tools y el MCP

- **Issue:** #95 (fase 1), #96 (fase 2) y #97 (fase 3), hijos de la épica #22
- **Estado:** Borrador
- **Autor:** equipo del motor
- **Área:** data | agents | mcp | landings

## Contexto

Los socios (la agencia receptiva y los operadores con los que trabaja) entregan un brief o programa por cada paquete. Hoy no hay dónde convertir esos programas en datos fiables:

- el generador de landings usa un brief suelto por landing;
- el asistente de la landing ([spec 008](008-asistente-landing.md)) solo conocería el texto de la página;
- el agente de WhatsApp (#58) y el de propuestas no tienen nada que consultar.

Esta spec crea la **biblioteca del catálogo**: un brief por paquete, convertido con IA en una ficha estructurada, revisada por una persona y servida a todos los consumidores por las mismas tools.

Decisiones de partida:

- [ADR 0004](../adr/0004-catalogo-mcp.md): catálogo estructurado expuesto por MCP.
- [ADR 0012](../adr/0012-catalogo-en-git-y-modulo-compartido.md): fuente en git, copia en Firestore y tools en un módulo compartido.
- [Doc 05](../05-catalogo-y-mcp.md): modelo y tools previstas, que esta spec concreta y corrige donde hace falta.

```mermaid
flowchart LR
  B[Brief del socio<br/>catalog/briefs/tourId.md] --> I[instance:catalog:ingest<br/>Claude + guardrails]
  I --> D[Ficha draft<br/>catalog/tours/tourId.json]
  D --> PR[Revisión en PR<br/>status: published + reviewedBy]
  PR --> V[instance:validate en CI]
  PR --> S[instance:seed]
  S --> F[(Firestore<br/>catalog_tours)]
  F --> M[packages/catalog<br/>tools compartidas]
  M --> A1[Asistente de la landing]
  M --> A2[Agente de WhatsApp y de propuestas]
  M --> MCP[apps/mcp-catalog<br/>equipo de la agencia en Claude]
  D --> G[instance:landing:generate --tour]
```

## Comportamiento esperado

Se implementa en tres fases, cada una con su issue.

### Fase 1 · Biblioteca: esquema, briefs, ingesta y validación

1. **Brief del socio.** Hay una plantilla para socios en `instances/_template/catalog/briefs/_ejemplo.md`, con front matter YAML y hechos en texto libre:
   - **Front matter:** `tourId`, `regions` (de la taxonomía del pack de destino), `type`, `durationDays`, `difficulty`, `priceFrom` y `priceBasis` (opcionales), `validUntil`, `bestMonths` (opcional) y `sourceDoc`.
   - **Hechos:** itinerario día a día, qué incluye y qué no, requisitos propios del tour y notas operativas.

   El operador transcribe ahí el programa del socio o se lo pide con esa forma. El original no se sube al repositorio ([ADR 0012](../adr/0012-catalogo-en-git-y-modulo-compartido.md)).

2. **Ingesta.** `pnpm instance:catalog:ingest <id> <tourId> --brief <ruta>`:
   - valida el front matter antes de llamar al modelo; si falla, termina sin gastar tokens;
   - pide a Claude, con salidas estructuradas, solo los campos de texto: `title`, `summary`, `itinerary[]`, `includes[]`, `excludes[]` y `highlights[]`, en el `locale` de la instancia;
   - impone por código `tourId`, `regions`, `type`, `durationDays`, `priceGuidance`, `sourceDoc`, `status: "draft"` y `confirmedByAgency: false`, de modo que el modelo no puede tocar precios ni metadatos;
   - aplica `checkContentGuardrails` del pack de mercado (sin importes en los textos y sin `forbiddenClaims`), con un único reintento como el generador de landings;
   - escribe `instances/<id>/catalog/tours/<tourId>.json`.

   Fuera de producción usa la API de Anthropic directa, porque un brief no contiene datos personales ([ADR 0010](../adr/0010-acceso-llm-produccion.md), punto 4).

3. **Revisión y publicación.** El operador abre un PR con el brief y la ficha. Para publicar, cambia `status` a `published` y rellena `reviewedBy` y `reviewedAt`. Un cambio en `priceGuidance` o en `requirementNotes` exige actualizar `reviewedBy`.
4. **Políticas comerciales.** `instances/<id>/catalog/policies.md` recoge, en el idioma del mercado, lo que la agencia permite decir: qué incluye siempre, cómo funcionan los cambios o cancelaciones de forma general, y qué se deriva siempre a una persona.
5. **Validación.** `instance:validate` valida cada ficha con `Tour` y comprueba que:
   - `regions` pertenece al pack de destino;
   - `tourId` coincide con el nombre del archivo;
   - toda ficha `published` tiene `reviewedBy`;
   - cada `tourIds` de una landing publicada existe en el catálogo. Si el catálogo está vacío es un aviso; si no, es un error.

### Fase 2 · Copia en Firestore y tools compartidas

6. **Seed.** `instance:seed` copia a `catalog_tours/{tourId}` las fichas `published`, borra las que pasaron a `archived` y escribe `catalog_meta/policies`. No copia borradores.
7. **Módulo `packages/catalog`.** Define una sola vez cada tool: nombre, descripción (cuándo usarla y qué **no** garantiza), esquemas Zod de entrada y salida, y lógica pura de búsqueda y filtrado sobre una interfaz `CatalogReader`.

   | Tool                      | Para                                                                                                                     | Viajero (chat web, WhatsApp) | Interno (agencia, propuestas) |
   | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ----------------------------- |
   | `search_tours`            | Buscar por región, tipo, mes, duración máxima y presupuesto                                                              | Sí                           | Sí                            |
   | `get_tour`                | Ficha completa de un tour publicado                                                                                      | Sí                           | Sí                            |
   | `get_travel_requirements` | Enlaces oficiales del pack de destino para el mercado (`entryRequirements`, `travelAdvice`) y notas propias de los tours | Sí                           | Sí                            |
   | `get_price_guidance`      | Precio «desde» con `priceDisclaimer` y `confirmedByAgency: false`                                                        | Sí                           | Sí                            |
   | `get_sales_policies`      | Políticas comerciales de la agencia                                                                                      | Sí                           | Sí                            |
   | `list_departures`         | Salidas y cupos (cuando existan)                                                                                         | **No**                       | Sí                            |

   Los agentes que hablan con viajeros nunca reciben `list_departures`: los cupos no se presentan como disponibilidad (regla 2).

8. **Adaptador de funciones.** `functions/src/integrations/catalog/` implementa `CatalogReader` sobre Firestore, con una caché en memoria de la instancia de la función (TTL corto), porque el catálogo cambia poco.

### Fase 3 · Servidor MCP

9. **`apps/mcp-catalog`.**
   - Expone las tools de `packages/catalog` y los recursos `catalog://tours/{tourId}` y `catalog://policies/sales`, con el SDK oficial de MCP y transporte Streamable HTTP.
   - Se despliega en Cloud Run, en la región del pack, con una cuenta de servicio de solo lectura sobre `catalog_*`.
   - Exige un token por cliente, guardado en Secret Manager; no hay acceso anónimo.
   - Se activa con `features.mcpCatalog`.
10. **Conector para la agencia.** Una guía en `apps/mcp-catalog/README.md` explica cómo añadirlo como conector personalizado en Claude.

### Generador de landings

11. `instance:landing:generate` acepta `--tour <tourId>` (uno o varios) como alternativa a `--brief`: toma los hechos de las fichas publicadas en lugar de un brief suelto. El brief de landing se mantiene para lo propio de la landing (`segment`, `ctaType`, `campaignCode`).

## Contratos

```ts
// packages/shared: ficha de tour (instances/<id>/catalog/tours/<tourId>.json)
export const Tour = z.object({
  tourId: z.string().regex(/^[a-z0-9-]+$/),
  status: z.enum(["draft", "published", "archived"]),
  title: NonEmptyText,
  summary: NonEmptyText,
  regions: z.array(z.string()).min(1), // taxonomía del pack de destino
  type: z.enum(["cruise", "lodge", "circuit", "custom"]),
  durationDays: z.number().int().min(1),
  difficulty: z.enum(["low", "medium", "high"]).optional(),
  highlights: z.array(NonEmptyText).max(6).default([]),
  itinerary: z.array(
    z.object({
      day: z.number().int().min(1),
      title: NonEmptyText,
      description: NonEmptyText,
      overnight: z.string().optional(),
    }),
  ),
  includes: z.array(NonEmptyText),
  excludes: z.array(NonEmptyText),
  bestMonths: z.array(z.number().int().min(1).max(12)).default([]),
  priceGuidance: z
    .object({
      from: z.number().positive(), // por persona, en la moneda del mercado de la instancia
      basis: NonEmptyText, // p. ej. «en habitación doble»
      validUntil: z.coerce.date(),
      confirmedByAgency: z.literal(false),
    })
    .optional(),
  requirementNotes: z.array(NonEmptyText).default([]), // propias del tour (p. ej. tasas de zonas protegidas); las generales salen del pack de destino
  sourceDoc: z.object({
    name: NonEmptyText,
    version: z.string().optional(),
    receivedAt: z.coerce.date(),
  }),
  reviewedBy: z.string().optional(),
  reviewedAt: z.coerce.date().optional(),
});
```

Cambios respecto al doc 05, que se actualizan en el PR de la fase 1:

- `priceGuidance.fromEurPerPerson` pasa a `priceGuidance.from`. La moneda es la del mercado de la instancia; el motor no conoce monedas (regla 1).
- `title` y `summary` son texto en el `locale` de la instancia, no un objeto por idioma. Una instancia tiene un solo mercado; otra instancia de la misma agencia vuelve a ejecutar la ingesta desde el mismo brief.
- `requirements[]` pasa a `requirementNotes[]`: los requisitos generales ya están en el pack de destino como enlaces oficiales y la ficha solo añade lo propio del tour.
- `media[]` queda fuera de la ficha por ahora: los medios siguen en `instances/<id>/content/media/` y los referencia la landing.

```ts
// packages/catalog: contrato común de las tools
export interface CatalogReader {
  listPublished(): Promise<Tour[]>;
  getTour(tourId: string): Promise<Tour | undefined>;
  getPolicies(): Promise<string | undefined>;
}

export interface CatalogTool<I extends z.ZodTypeAny, O extends z.ZodTypeAny> {
  name: string;
  description: string; // cuándo usarla y qué no garantiza
  audience: "traveler" | "internal"; // "internal" nunca llega a agentes de viajero
  input: I;
  output: O;
  run(reader: CatalogReader, ctx: ResolvedInstanceContext, input: z.infer<I>): Promise<z.infer<O>>;
}
```

## Casos límite y errores

| Caso                                                           | Comportamiento                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| El brief menciona una región que no está en el pack de destino | La ingesta termina antes del modelo con la lista de regiones válidas                                   |
| El modelo pone un importe o una promesa en un texto            | Reintento único con los errores; si vuelve a fallar, no escribe la ficha                               |
| El itinerario generado no tiene `durationDays` días            | Error de validación; mismo reintento                                                                   |
| `validUntil` ya pasó                                           | `get_price_guidance` no devuelve precio y lo indica; `instance:validate` avisa                         |
| Una landing publicada apunta a un `tourId` inexistente         | `instance:validate` falla (si el catálogo no está vacío)                                               |
| Un agente pide un tour `draft` o `archived`                    | `get_tour` responde «no encontrado», igual que si no existiera                                         |
| Firestore no responde en el chat                               | La tool devuelve error controlado; el agente se limita al contenido de la landing y ofrece el contacto |
| Token del MCP ausente o revocado                               | `401`, sin detalles                                                                                    |

## Seguridad y privacidad

- **Sin datos personales:** briefs, fichas y políticas no contienen datos de viajeros. `instance:validate` rechaza patrones de teléfono y correo en los textos de las fichas, igual que en las landings.
- **Información comercial:** los borradores no salen de git; solo las fichas `published` llegan a Firestore y a las tools. Los originales de los socios no se suben al repositorio.
- **Solo lectura:** ninguna tool del catálogo escribe. Las acciones sobre leads siguen siendo tools internas del backend.
- **MCP:** token por cliente en Secret Manager, cuenta de servicio de solo lectura, región del pack y logs sin contenido de las respuestas.
- **Regla 2:** toda respuesta con precio lleva el `priceDisclaimer` del pack y `confirmedByAgency: false`; `list_departures` nunca llega a agentes que hablan con viajeros.

## Criterios de aceptación

Fase 1:

- [ ] `Tour` en `packages/shared`, con tests y el doc 05 actualizado.
- [ ] Plantilla de brief para socios en `instances/_template/catalog/briefs/_ejemplo.md`, con contenido ficticio.
- [ ] `instance:catalog:ingest` genera una ficha `draft` válida desde el brief de ejemplo; el modelo no puede alterar `priceGuidance`, `regions` ni `status` (test con respuesta simulada).
- [ ] Los guardrails de contenido rechazan importes y `forbiddenClaims` en la ficha, con un único reintento.
- [ ] `instance:validate` aplica las comprobaciones del punto 5 sobre todas las instancias.
- [ ] Evals de la ingesta: esquema, idioma del mercado, ausencia de precios en los textos e itinerario completo.

Fase 2:

- [ ] `instance:seed` copia solo fichas `published` y retira las `archived` (test de emulador).
- [ ] `packages/catalog` define las tools de la tabla, con tests de contrato que ejecutan los dos adaptadores.
- [ ] Las tools con `audience: "internal"` no se pueden registrar en un agente de viajero (test).

Fase 3:

- [ ] `apps/mcp-catalog` expone las tools y los recursos, exige token y se despliega en la región del pack.
- [ ] Con `features.mcpCatalog: false`, el servicio responde `404`.
- [ ] Guía del conector para la agencia en `apps/mcp-catalog/README.md`.

## Fuera de alcance

- Salidas, cupos y disponibilidad (`departures`): solo se reserva el contrato.
- Edición del catálogo fuera de git (panel web): ver spec 007 y ADR 0012.
- Ingesta directa de PDF en esta versión: el operador transcribe el programa al brief. Se añadirá `--source <pdf>` si el volumen lo justifica.
- Medios dentro de la ficha.
- Protocolos de comercio agéntico (doc 05).

## Plan de pruebas

- **Unitarias:** esquema `Tour`, composición de la ingesta con respuesta simulada, guardrails, lógica de `search_tours` y `get_price_guidance` (incluido `validUntil` vencido).
- **Contrato:** la misma batería sobre el adaptador en memoria, el de funciones y el del MCP.
- **Emulador:** `instance:seed` con fichas `draft`, `published` y `archived`.
- **Evals:** `pnpm --filter @tla/instance-cli evals` amplía sus casos a la ingesta del catálogo.
- **Manual:** conectar el MCP de `ec-es` dev en Claude como conector personalizado y consultar una ficha publicada de ejemplo.

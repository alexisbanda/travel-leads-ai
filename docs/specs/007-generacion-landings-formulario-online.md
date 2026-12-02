# Spec 007 · Generación de landings desde formulario online (GitOps → PR + vista previa, escalable a panel web)

- **Issue:** #85 (evolución de #73 y [ADR 0008](../adr/0008-landings-sin-editor-visual.md))
- **Estado:** Borrador
- **Autor:** Tech lead
- **Área:** landings | infra

## Contexto

El generador de landings por CLI (`pnpm instance:landing:generate`, implementado en `packages/instance-cli/src/landing-generate.ts`) permite crear el JSON validado de una landing a partir de un brief en Markdown con front matter YAML (`LandingBriefFrontMatter` + `facts`). Sin embargo, requiere acceso a una terminal, uso de git y credenciales locales del modelo (`ANTHROPIC_API_KEY` o `ant auth login`).

Siguiendo el [ADR 0008](../adr/0008-landings-sin-editor-visual.md):

1. **Fase actual (Opción 2 del ADR 0008 · Flujo guiado GitOps):** el socio de marketing u operador rellena un **formulario online** (GitHub Issue Form o `workflow_dispatch`) sin tocar la terminal. Una GitHub Action valida los campos, construye el brief, ejecuta `pnpm instance:landing:generate`, abre un Pull Request con el borrador (`draft: true`) y publica un enlace a la **vista previa desplegada**.
2. **Escalabilidad prevista (Opción 3 del ADR 0008 · Panel web propio):** todo el contrato del formulario, la función pura de composición del brief y la fachada de lectura de `apps/landings` quedan desacoplados para que, cuando haya múltiples instancias u operadores sin cuenta de GitHub, el mismo flujo pueda exponerse como un formulario web en `apps/landings` o un panel `/studio` respaldado por una Cloud Function y Firestore en servidor (cumpliendo la regla 4 de `AGENTS.md`).

Documentos relacionados:

- [ADR 0006 · Motor genérico con instancias configurables](../adr/0006-motor-generico-instancias.md)
- [ADR 0008 · Landings: contenido en git y generador por CLI, sin editor visual por ahora](../adr/0008-landings-sin-editor-visual.md)
- [Doc 04 · Landings](../04-landings.md)
- [Doc 11 · Instancias y configuración](../11-instancias-y-configuracion.md)

## Comportamiento esperado

### Flujo de usuario (Operador / Socio de marketing)

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operador / Socio
  participant Form as Formulario Online (GitHub Issue Form / Dispatch)
  participant CI as GitHub Action (generate-landing)
  participant CLI as @tla/instance-cli (Claude + Guardrails)
  participant PR as Pull Request + Preview URL

  Op->>Form: Completa campos (instancia, slug, segmento, días, precio, CTA, hechos del tour)
  Form->>CI: Dispara workflow con payload estructurado
  CI->>CI: Serializa brief en instances/<id>/content/briefs/<slug>.md
  CI->>CLI: Ejecuta pnpm instance:landing:generate <id> <slug> --brief ...
  CLI-->>CI: Valida esquema Zod + Regla 2 (sin precios en copy ni frases prohibidas)
  CI->>PR: Crea rama feat/landing-<id>-<slug> y abre PR con JSON (draft: true)
  PR-->>Op: Comentario automático con resumen, checklist de medios y URL de vista previa
```

1. **Entrada en el formulario online:** el operador abre el formulario «Nueva landing de producto» y completa:
   - `instanceId` (p. ej. `ec-es`).
   - `slug` en kebab-case (p. ej. `quito-colonial-y-andes`).
   - `segment` (id de segmento válido en `instance.yaml`, p. ej. `adventure`, `couple`, `senior`, `diaspora`).
   - `tourIds` (uno o varios identificadores de tour separados por coma o salto de línea).
   - `days` (entero $\ge 1$).
   - `priceFrom` (opcional, entero o decimal positivo en la moneda del mercado, sin símbolo).
   - `ctaType` (`form` o `whatsapp`).
   - `campaignCode` (opcional, código alfanumérico con `-` o `_`, p. ej. `QUITO-01`).
   - `fromSlug` (opcional, slug de una landing existente de la misma instancia como referencia de estilo, p. ej. `galapagos-y-andes`).
   - `facts` (hechos del viaje en texto libre: itinerario día a día, qué incluye, qué no incluye, mejor época, notas operativas).
2. **Validación previa al modelo:** antes de invocar a Claude, el proceso valida el payload con `LandingBriefFrontMatter` y comprueba que la instancia se resuelve (`resolveInstanceById`), que el `slug` no colisiona con páginas legales ni con otra landing existente (salvo flag `force`), y que `segment` pertenece a `instance.segments`. Si falla, responde en el issue/ejecución con la lista exacta de errores y termina con código 1 sin gastar tokens.
3. **Persistencia del brief y generación del borrador:**
   - Se serializa el brief en `instances/<instanceId>/content/briefs/<slug>.md` para conservar la trazabilidad de qué hechos produjeron la landing.
   - Se ejecuta `runLandingGenerate` con el modelo configurado (`TLA_LANDING_MODEL` o el valor por defecto de `src/landing-generate/config.ts`).
   - Se aplican los guardrails del pack de mercado (`checkContentGuardrails`: ausencia de importes con moneda en textos libres y ausencia de `forbiddenClaims`). Si el primer intento falla, el generador hace su único reintento automático con los errores; si vuelve a fallar, aborta sin abrir PR y publica los motivos.
4. **Apertura del Pull Request y vista previa:**
   - Si la generación tiene éxito, la Action crea la rama `landing/<instanceId>/<slug>`, hace commit de:
     - `instances/<instanceId>/content/briefs/<slug>.md`
     - `instances/<instanceId>/content/landings/<slug>.json` (siempre con `"draft": true`)
   - Abre un PR contra `main` con:
     - Resumen de tokens consumidos y coste estimado en USD.
     - Checklist recordando añadir `hero.media` y `gallery` (3–12 imágenes en `instances/<instanceId>/content/media/`) antes de cambiar `draft` a `false`.
     - Enlace a la vista previa desplegada (`/<slug>`) una vez que el job de preview de la épica #24 termine.

## Contratos

### 1. Payload del formulario (`LandingFormInput`)

Para que el formulario GitOps (Opción 2) y el futuro formulario web propio (Opción 3) compartan validación, se define una función pura `serializeBriefFromForm(input)` en `packages/instance-cli/src/landing-generate/brief.ts`:

```ts
export const LandingFormInput = z
  .object({
    instanceId: z.string().regex(/^[a-z0-9-]+$/),
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    segment: z.string().trim().min(1),
    tourIds: z.array(z.string().trim().min(1)).min(1),
    days: z.number().int().min(1),
    priceFrom: z.number().positive().optional(),
    ctaType: LandingCtaType,
    campaignCode: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    fromSlug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .optional(),
    force: z.boolean().optional(),
    facts: z.string().trim().min(1),
  })
  .strict();
```

`serializeBriefFromForm(input)` produce un Markdown determinista con front matter YAML que pasa `parseBrief(markdown)` sin pérdida de información.

### 2. Plantilla de GitHub Issue Form (`.github/ISSUE_TEMPLATE/landing-generate.yml`) y `workflow_dispatch`

El workflow `.github/workflows/landing-generate.yml` se activa por:

- `workflow_dispatch` con los inputs equivalentes a `LandingFormInput`.
- `issues` (`types: [opened, labeled]`) cuando el issue lleva la etiqueta `landing:generate` creada por la plantilla `.github/ISSUE_TEMPLATE/landing-generate.yml`.

Ejemplo de entrada (datos ficticios):

```json
{
  "instanceId": "ec-es",
  "slug": "quito-colonial-y-andes",
  "segment": "couple",
  "tourIds": ["tour-demo-quito-andes-6d"],
  "days": 6,
  "priceFrom": 1490,
  "ctaType": "form",
  "campaignCode": "QUITO-01",
  "fromSlug": "galapagos-y-andes",
  "facts": "- Recorrido de 6 días por Quito colonial, Mitad del Mundo, mercado de Otavalo y Parque Nacional Cotopaxi.\n- Alojamiento en hotel boutique del centro histórico (5 noches) en habitación doble.\n- Guía local de habla hispana y traslados privados.\n- Incluye desayunos diarios, entradas a museos e iglesias del itinerario y excursión a Cotopaxi.\n- No incluye vuelos internacionales, seguro de viaje ni comidas no indicadas.\n- Mejor época: de junio a septiembre cielos más despejados en los volcanes; visitable todo el año."
}
```

### 3. Contrato de escalabilidad a Opción 3 (Panel web propio → Cloud Function + Firestore)

Para garantizar que la evolución futura a un formulario web propio (Opción 3 del ADR 0008) no requiera rehacer ni el generador ni la plantilla Next.js:

1. **Núcleo puro independiente de CLI y de sistema de archivos:**
   - `parseBrief`, `serializeBriefFromForm`, `buildSystemPrompt`, `buildUserPrompt`, `parseDraft`, `assembleLanding` y `checkContentGuardrails` no importan `node:fs` ni `process.exit`.
   - Pueden invocarse tanto desde la CLI / GitHub Action como desde una futura Cloud Function autenticada (`POST /api/studio/landings/generate`).
2. **Fachada única de carga de landings en `apps/landings/lib/content.ts`:**
   - `apps/landings` obtiene las landings exclusivamente a través de `loadLandings(instanceId, options)` en el servidor.
   - En la Opción 2 (GitOps), `loadLandings` lee `instances/<id>/content/landings/*.json`.
   - Si en el futuro se activa la Opción 3, `loadLandings` podrá combinar los JSON del repositorio con documentos de la colección `landings/{slug}` en Firestore leídos desde el servidor (Next.js Server Components / Admin SDK), manteniendo intactas las reglas de Firestore (`allow read, write: if false;` para clientes, regla 4).

## Casos límite y errores

| Caso                                                                                                   | Comportamiento                                                                                                                         |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `instanceId` no existe o es `_template`                                                                | Falla antes de llamar al modelo con mensaje claro en el resumen del workflow / comentario del issue; no abre PR.                       |
| `slug` no está en kebab-case o colisiona con una página legal (`legalTexts.pages`)                     | Falla en la validación previa (`validateLandingFiles`); no llama al modelo.                                                            |
| Ya existe `instances/<id>/content/landings/<slug>.json` y `force` no es `true`                         | Falla antes de llamar al modelo indicando que la landing ya existe.                                                                    |
| `segment` no existe en `instance.segments`                                                             | Falla antes de llamar al modelo listando los segmentos válidos de la instancia.                                                        |
| El usuario incluye datos que parecen PII (email o teléfono) en `facts`                                 | Un filtro preventivo antes de guardar el brief rechaza textos con patrones de email o teléfono para cumplir la regla 3 de `AGENTS.md`. |
| El modelo devuelve un precio con moneda en el texto o una frase de `forbiddenClaims` tras el reintento | Falla con código 1, publica las violaciones de `checkContentGuardrails` en el log/issue y no escribe archivos ni abre PR.              |
| Falta el secreto `ANTHROPIC_API_KEY` en GitHub Actions                                                 | El job termina de inmediato con el mensaje de credenciales ausentes sin modificar ramas.                                               |

## Seguridad y privacidad

- **Cero datos personales (Regla 3):** el formulario de generación de landings es solo para datos de producto (tours, itinerarios, temporadas). Incluye un aviso explícito en la interfaz («No introduzcas nombres, teléfonos ni correos reales») y una validación que rechaza direcciones de correo electrónico o teléfonos en `facts`.
- **Control de acceso y presupuesto de IA:**
  - En GitHub (Opción 2), solo colaboradores del repositorio con permisos de escritura o etiquetado (`landing:generate`) pueden disparar la ejecución que consume `ANTHROPIC_API_KEY`.
  - En una futura migración a panel web (Opción 3), el endpoint exigirá token de Firebase Auth con custom claim de operador de la instancia y tasa limitada.
- **Secretos (Regla 6):** `ANTHROPIC_API_KEY` vive en GitHub Actions Secrets (con límite de gasto mensual en la consola de Anthropic) y, cuando se escale a Cloud Functions, en Secret Manager del proyecto de la instancia.
- **Revisión humana obligatoria (Regla 2):** toda landing generada nace con `"draft": true` y en una rama separada. Nunca se publica en producción sin revisión y aprobación humana del PR.

## Criterios de aceptación

- [ ] `serializeBriefFromForm(input)` en `packages/instance-cli` valida `LandingFormInput` con Zod, rechaza emails/teléfonos en `facts` y genera un brief Markdown que pasa `parseBrief`.
- [ ] Existe la plantilla `.github/ISSUE_TEMPLATE/landing-generate.yml` con todos los campos de `LandingFormInput`.
- [ ] Existe el workflow `.github/workflows/landing-generate.yml` disparable por `workflow_dispatch` y por issue etiquetado con `landing:generate`.
- [ ] Al ejecutarse con un brief válido, el workflow guarda `instances/<id>/content/briefs/<slug>.md` y `instances/<id>/content/landings/<slug>.json` (`draft: true`), ejecuta `pnpm instance:validate <id>` y `./scripts/check-hardcoding.sh`, y abre un PR con el informe de generación.
- [ ] Si la validación previa o los guardrails fallan, el workflow no abre PR y publica la lista de errores en el resumen / comentario del issue.

## Fuera de alcance

- Subida y recorte de imágenes desde el formulario (en esta fase los medios se añaden al PR en `instances/<id>/content/media/` o se enlazan de los ya existentes en la instancia).
- Aplicación web propia con login de Firebase Auth y escritura de landings en Firestore (queda documentada como ruta de escalado a la Opción 3 del ADR 0008 cuando se cumplan sus disparadores de revisión).
- Publicación directa en producción sin `draft: true` ni revisión de PR.

## Plan de pruebas

- **Unitarias (`packages/instance-cli`):**
  - `serializeBriefFromForm` ida y vuelta con `parseBrief` para casos con `ctaType: "form"` y `ctaType: "whatsapp"`, con y sin `priceFrom` y `campaignCode`.
  - Rechazo de `facts` que contengan direcciones de email o números de teléfono.
  - Parseo del cuerpo de un Issue Form de GitHub hacia `LandingFormInput`.
- **Integración (CLI + modelo simulado):**
  - Ejecución del script del workflow en local con un `LandingModel` inyectado, verificando que escribe tanto el `.md` del brief como el `.json` de la landing y que `pnpm instance:validate ec-es` pasa con 0 errores.
- **Manual:**
  - Lanzar `workflow_dispatch` en GitHub con un brief de prueba para `ec-es` (p. ej. `quito-colonial-y-andes`) y verificar el PR generado.

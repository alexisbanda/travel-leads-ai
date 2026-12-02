# Spec 003 · Orquestación tras crear un lead (`onLeadCreated`)

- **Issue:** #15
- **Estado:** Implementada
- **Autor:** equipo del motor
- **Área:** functions

## Contexto

Cuando se crea un lead (spec 001, webhook de Meta) nadie se entera: no llega al CRM, no se avisa a la agencia ni se informa a Meta. Esta spec define cómo el motor reacciona al alta de `leads/{leadId}` encolando **tareas independientes con reintentos** en Cloud Tasks, una por acción. Ver [docs/02-modelo-de-datos.md](../02-modelo-de-datos.md) (eventos del lead), [docs/03-registro-de-leads.md](../03-registro-de-leads.md) y [docs/11-instancias-y-configuracion.md](../11-instancias-y-configuracion.md).

El proveedor de CRM aún no está decidido (ADR pendiente): el CRM se usa a través de la interfaz `CrmAdapter`, con un adaptador en memoria solo para desarrollo. El aviso por email llega en el ticket #16 y el evento a Meta CAPI en #17; aquí se deja el camino preparado.

## Comportamiento esperado

1. Se crea `leads/{leadId}`. El trigger `onLeadCreated` (`onDocumentCreated("leads/{leadId}")`, con `retry: true`) se dispara.
2. Si el evento tiene más de 50 minutos, el trigger lo registra como error y termina sin encolar (ver «Casos límite»).
3. Calcula las acciones activas a partir de la configuración resuelta de la instancia (`activeLeadTasks`):
   - `crm.upsert`: siempre (`channels.crm` es obligatorio).
   - `agency.notify`: siempre (el handler decide si hay canal).
   - `meta.capi.lead`: solo si `channels.meta.pixelId` no está vacío.
4. Encola una tarea por acción en la cola de su función (`crmUpsertTask`, `agencyNotifyTask`, `metaCapiLeadTask`), con payload `{ leadId }` y un **ID de idempotencia** derivado del `leadId`: `crm-upsert-<leadId>`, `agency-notify-<leadId>`, `meta-capi-lead-<leadId>`. Si Cloud Tasks responde que la tarea ya existe (`task-already-exists`), cuenta como éxito. Intenta encolar todas aunque falle alguna; si alguna falla, el trigger lanza para que se reintente (las que ya estaban encoladas no se duplican).
5. Cada tarea se ejecuta por separado, con su propio `retryConfig` (5 intentos, _backoff_ de 10 s a 300 s) y `rateLimits` modestos. El fallo de una no afecta a las demás.
6. Cada ejecución añade un evento al lead en `leads/{leadId}/events` con tipo `<acción>.<resultado>` (`succeeded`, `failed` o `skipped`), `actor: "system"` y, si aplica, `detail`.

### `crm.upsert`

- `crmAdapterFor(config)` devuelve el `CrmAdapter` del proveedor: `InMemoryCrmAdapter` si `channels.crm.provider` es `memory`; `null` para `hubspot` y `pipedrive` hasta que exista su adaptador.
- Con adaptador: `upsert(lead)` devuelve `{ contactId, dealId }`; se guardan en `lead.crm.contactId` y `lead.crm.dealId` (y `updatedAt`) junto al evento `crm.upsert.succeeded`, en un mismo _batch_.
- Sin adaptador: evento `crm.upsert.skipped` con `detail: "not_implemented"`; no lanza y **nunca** escribe IDs inventados.
- Si el adaptador lanza: evento `crm.upsert.failed` con `detail` = nombre del error y se re-lanza para que Cloud Tasks reintente.

### `agency.notify`

- `notifierFor(config, readTarget)` elige el `Notifier` según `agency.notify.channel`, a partir de un registro de implementaciones por canal (hoy solo `email`, #16).
- Notifier que devuelve `skipped` (p. ej. email sin destinatarios): evento `agency.notify.skipped` con el motivo (`no_recipients`) y aviso en logs sin datos personales.
- Sin `agency.notify` en la configuración: `logger.warn` (sin datos personales) y evento `agency.notify.skipped` con `detail: "no_channel"`. No falla.
- Canal configurado sin implementación: evento `agency.notify.skipped` con `detail: "not_implemented"`.
- Notifier que lanza: evento `agency.notify.failed` con el nombre del error y se re-lanza.
- Éxito: evento `agency.notify.succeeded`.

### `meta.capi.lead`

Envía el evento `Lead` a la Conversions API de Meta (#17): `POST /{versión}/{pixelId}/events` con el token de `channels.meta.capiTokenSecret` en la cabecera `Authorization`.

- Sin `attribution.eventId` (p. ej. leads de Lead Ads): `meta.capi.lead.skipped` con `detail: "no_event_id"`. Sin ese ID no se puede deduplicar con el Pixel.
- Evento: `event_name: "Lead"`, `event_id` = `attribution.eventId`, `event_time` = `createdAt` en segundos Unix y `action_source: "website"`.
- `user_data`: `fbc`/`fbp` si existen; `em` (email con trim y minúsculas) y `ph` (dígitos del E.164, sin `+`), en SHA-256 hex, **solo** con consentimiento de `marketing` concedido y no retirado (`consents/{consentId}`; si no consta, se trata como no concedido). Sin nada de eso, `user_data` va vacío (Meta exige el objeto). Nunca IP, _user agent_ ni nombre.
- Éxito: `meta.capi.lead.succeeded`.
- 5xx, 429, error de red o timeout: `meta.capi.lead.failed` con `detail` `meta_capi_<status>`, `meta_capi_network` o `meta_capi_timeout`, y reintento. El reintento no duplica el evento en Meta: lleva el mismo `event_id`.
- Otro 4xx: `meta.capi.lead.failed` con `meta_capi_<status>`, sin reintento.
- Logs: solo acción, `leadId`, resultado, `detail`, `status`, `code`, `subcode` y `fbtrace_id` de Meta. Nunca hashes, email, teléfono ni el token.
- `test_event_code`: del parámetro `META_CAPI_TEST_EVENT_CODE`, solo en dev ([doc 11](../11-instancias-y-configuracion.md#meta-conversions-api)).

## Contratos

- **Payload de tarea:** `{ "leadId": "01JC0000000000000000000000" }` (ULID).
- **`LeadTaskAction`** (`@tla/shared`): `crm.upsert` · `agency.notify` · `meta.capi.lead`. **`LeadTaskOutcome`**: `succeeded` · `failed` · `skipped`.
- **`LeadEventType`** se amplía con los 9 tipos `<acción>.<resultado>`, generados a partir de las dos listas.
- **`LeadEvent.detail`** (opcional): código corto sin datos personales (`^[A-Za-z0-9_.-]+$`, máx. 100), p. ej. `not_implemented`, `no_channel`, `invalid_lead` o el nombre del error (`TypeError`).
- **`CrmProvider`** admite `memory` (solo desarrollo, hasta el ADR de CRM). **`agency.notify`** pasa a ser opcional.
- **`CrmAdapter`**: `upsert(lead: CrmLeadInput): Promise<{ contactId: string; dealId: string }>`; `CrmLeadInput` = `leadId`, `dedupeKey`, `source`, `contact`, `interest` del lead.
- **`Notifier`**: `notify(message: NotifyMessage): Promise<NotifyResult>`, con `NotifyMessage = { kind: "lead_created"; lead: NotifyLeadInput }` (discriminado para añadir avisos de SLA en #18) y `NotifyResult = { status: "sent" } | { status: "skipped"; reason: "no_recipients" }`.
- **`TaskEnqueuer`**: `enqueue({ functionName, id, payload }) → "enqueued" | "already_exists"`. La implementación real usa `getFunctions().taskQueue("locations/<infra.region>/functions/<nombre>")` de `firebase-admin/functions` (sin la región, el SDK usaría una región por defecto que no es la de la instancia).

Ejemplo de evento:

```json
{
  "type": "crm.upsert.failed",
  "actor": "system",
  "at": "2030-01-15T10:00:05Z",
  "detail": "CrmUnavailableError"
}
```

## Casos límite y errores

| Caso                                     | Comportamiento                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trigger entregado dos veces              | Los IDs de tarea coinciden: `task-already-exists` cuenta como éxito; no hay tareas duplicadas                                                       |
| Falla el encolado de una acción          | Se intentan las demás; el trigger lanza y se reintenta. Las ya encoladas devuelven `already_exists`                                                 |
| Evento del trigger con más de 50 minutos | Se descarta con `logger.error`: Cloud Tasks solo deduplica IDs durante ~1 hora tras ejecutar la tarea, y reencolar más tarde podría duplicar avisos |
| Payload sin `leadId` válido              | `logger.warn` y fin, sin reintento (reintentar no lo arregla)                                                                                       |
| El lead ya no existe                     | `logger.warn` y fin, sin evento                                                                                                                     |
| El lead no cumple el esquema mínimo      | `crm.upsert` / `agency.notify` / `meta.capi.lead`: evento `failed` con `detail: "invalid_lead"`, sin reintento                                      |
| El CRM falla                             | `crm.upsert.failed` y reintento según `retryConfig`; `agency.notify` sigue su curso                                                                 |
| Proveedor de CRM sin adaptador           | `crm.upsert.skipped` (`not_implemented`)                                                                                                            |
| Sin canal de aviso                       | `agency.notify.skipped` (`no_channel`) + aviso en logs                                                                                              |
| Lead sin `attribution.eventId`           | `meta.capi.lead.skipped` (`no_event_id`)                                                                                                            |
| Meta CAPI responde 5xx/429, red, timeout | `meta.capi.lead.failed` y reintento; el `event_id` evita duplicados en Meta                                                                         |
| Meta CAPI responde otro 4xx              | `meta.capi.lead.failed` (`meta_capi_<status>`), sin reintento                                                                                       |

## Seguridad y privacidad

- Las tareas solo transportan el `leadId`; los datos se leen del lead en el servidor.
- Logs: solo `leadId`, acción, resultado y nombre del error. Nunca nombre, teléfono ni email.
- `detail` es un código validado por formato; el nombre del error se sanea antes de guardarlo (si no cumple el formato, se guarda `Error`).
- El adaptador en memoria no persiste nada fuera del proceso y solo se elige con `provider: memory`.

## Criterios de aceptación

- [x] Al crear un lead se encola una tarea por acción activa, cada una con su ID de idempotencia derivado del `leadId`.
- [x] Si `crm.upsert` falla, `agency.notify` se ejecuta igual y `crm.upsert` se reintenta según su política.
- [x] `crm.upsert` usa `CrmAdapter`; el adaptador en memoria guarda contacto y deal y el lead guarda los IDs devueltos.
- [x] `agency.notify` usa el `Notifier` elegido por la configuración; sin canal registra un aviso y no falla.
- [x] Cada tarea ejecutada añade un evento al lead con su resultado.

## Fuera de alcance

- Adaptador real de CRM (tras el ADR de CRM).
- Envío real del email (#16).
- Evento a Meta CAPI (#17).
- Arrancar el agente de calificación (épica WhatsApp).

## Plan de pruebas

- Unitarias (`domain/lead-tasks`): acciones activas según `pixelId`, formato de los IDs de tarea, nombre del evento, saneado del `detail`, antigüedad del evento.
- Unitarias (`triggers`, `tasks`, `integrations`): encolado con un `TaskEnqueuer` falso (3 o 2 tareas; reencolar no duplica), `task-already-exists` como éxito, handlers con dependencias falsas (CRM que lanza → `failed` + re-lanza; notify sin canal → `skipped` sin lanzar), `retryConfig` presente en la definición de cada tarea.
- Emulador de Firestore (`pnpm --filter functions test:emulator`): lead creado en el emulador → `crm.contactId`/`crm.dealId` escritos con el adaptador en memoria y eventos `<acción>.<resultado>` en `events/`.
- Flujo completo en local con `firebase emulators:start --only functions,firestore,tasks`: hacen falta los tres emuladores (`tasks` incluido) para que `onLeadCreated` pueda encolar. Como el emulador no expone credenciales de Google (`metadata.google.internal` no existe fuera de GCP), `createCloudTaskEnqueuer` detecta `FUNCTIONS_EMULATOR === "true"` y usa una app de admin con nombre propio, una credencial ficticia (`getAccessToken` fijo) y un `serviceAccountId` ficticio derivado del proyecto; fuera del emulador se usa la app por defecto sin cambios.

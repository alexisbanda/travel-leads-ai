# 02 · Modelo de datos

Fuente de verdad: los esquemas Zod de `packages/shared`. Este documento los describe; si discrepan, manda el código y se corrige este archivo en el mismo PR.

## Colecciones

```
leads/{leadId}
  events/{eventId}          # historial inmutable del lead
  messages/{messageId}      # resumen de la conversación de WhatsApp o del chat de la landing (LeadMessage, specs 006 y 008)
sales/{saleId}
consents/{consentId}
catalog_tours/{tourId}
  departures/{departureId}
agent_runs/{runId}          # trazas de ejecución de agentes (sin PII en claro)
config/{docId}              # sla, agents, flags (pnpm instance:seed)
waOutbound/{messageId}      # leadId de cada saliente de WhatsApp, TTL 30 días (WhatsappOutboundIndex, spec 006)
inbox/{deliveryId}          # payloads crudos de webhooks, TTL 7 días (doc 03); estado de proceso: spec 004
dedupe/{dedupeKey}          # índice para deduplicar personas en transacción (doc 03)
mail/{mailId}               # emails pendientes para la extensión Trigger Email, TTL 7 días
```

## `leads/{leadId}`

`leadId` = ULID generado en servidor. Es el identificador que se comparte con la agencia y el CRM.

| Campo                          | Tipo                  | Notas                                                                                                                                                                                                                                                    |
| ------------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leadId`                       | string                | ULID                                                                                                                                                                                                                                                     |
| `dedupeKey`                    | string                | `sha256(telefonoE164)` o `sha256(email)` si no hay teléfono                                                                                                                                                                                              |
| `source`                       | enum                  | `landing` · `meta_lead_ad` · `whatsapp` · `manual`                                                                                                                                                                                                       |
| `capture`                      | enum?                 | Solo en `source: landing`: `form` · `chat`. `chat` si el viajero dejó sus datos desde el asistente de la landing ([spec 008](specs/008-asistente-landing.md)); sin valor equivale a `form`. La deduplicación, las tareas y la medición no cambian        |
| `status`                       | enum                  | Ver máquina de estados                                                                                                                                                                                                                                   |
| `contact.name`                 | string                |                                                                                                                                                                                                                                                          |
| `contact.phoneE164`            | string?               | Normalizado con libphonenumber. Debe haber `phoneE164` o `email`                                                                                                                                                                                         |
| `contact.email`                | string?               | En minúsculas                                                                                                                                                                                                                                            |
| `contact.country`              | string                | ISO 3166-1 alfa-2. En la landing, el del teléfono; si no se deduce, `market.country`                                                                                                                                                                     |
| `contact.language`             | string                | Por defecto, el `locale` del mercado                                                                                                                                                                                                                     |
| `segment`                      | enum?                 | `adventure` · `couple` · `senior` · `diaspora` · `other`                                                                                                                                                                                                 |
| `interest.tourIds`             | string[]              | Referencias a `catalog_tours`                                                                                                                                                                                                                            |
| `interest.travelMonth`         | string?               | `YYYY-MM`                                                                                                                                                                                                                                                |
| `interest.flexibleDates`       | boolean?              |                                                                                                                                                                                                                                                          |
| `interest.pax`                 | { adults, children }? |                                                                                                                                                                                                                                                          |
| `interest.budgetRange`         | string?               | Uno de `pricing.budgetRanges` de la instancia, por persona en la moneda del mercado                                                                                                                                                                      |
| `interest.notes`               | string?               | Texto libre resumido, sin datos sensibles                                                                                                                                                                                                                |
| `attribution`                  | objeto                | Ver abajo                                                                                                                                                                                                                                                |
| `consentId`                    | string                | Referencia a `consents`                                                                                                                                                                                                                                  |
| `assignedTo`                   | string?               | Vendedor de la agencia                                                                                                                                                                                                                                   |
| `crm.contactId` / `crm.dealId` | string?               | IDs externos                                                                                                                                                                                                                                             |
| `sla.firstResponseAt`          | timestamp?            | Primer mensaje humano o aprobado                                                                                                                                                                                                                         |
| `sla.warnedAt`                 | timestamp?            | Aviso al socio del SLA enviado u omitido por falta de canal ([spec 005](specs/005-sla-watchdog.md))                                                                                                                                                      |
| `sla.breachedAt`               | timestamp?            | SLA incumplido: aviso a la agencia enviado u omitido ([spec 005](specs/005-sla-watchdog.md))                                                                                                                                                             |
| `whatsapp.lastInboundAt`       | timestamp?            | Hora del BSP del último mensaje entrante de WhatsApp. Es el máximo de las horas recibidas: nunca retrocede con mensajes fuera de orden. Decide el episodio (`reengaged` con 24 h o más) y la ventana de 24 h ([spec 006](specs/006-whatsapp-ingesta.md)) |
| `qualification.score`          | number?               | 0–100, generado por el agente                                                                                                                                                                                                                            |
| `qualification.summary`        | string?               | Resumen para el vendedor                                                                                                                                                                                                                                 |
| `createdAt` / `updatedAt`      | timestamp             | Servidor                                                                                                                                                                                                                                                 |
| `retentionUntil`               | timestamp             | Para borrado automático (ver doc 08). `createdAt` + `compliance.dataRetentionMonths` de la instancia (fijado por el pack de mercado)                                                                                                                     |

### `attribution`

Todos los campos son opcionales. La landing envía un subconjunto (`AttributionInput`: UTMs, `fbclid`, `fbc`, `fbp`, `gclid`, `eventId`).

| Campo                                                            | Notas                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm` |                                                                                                                                                                                                |
| `fbclid`, `fbc`, `fbp`                                           | Para Meta CAPI                                                                                                                                                                                 |
| `ctwaClid`                                                       | Click to WhatsApp: solo con `referral` de un anuncio                                                                                                                                           |
| `campaignCode`                                                   | Código de campaña que el viajero envía entre corchetes en su mensaje de WhatsApp (el `prefill` de las landings, p. ej. `[GAL-01]`), guardado sin corchetes. Cumple `^[A-Z0-9][A-Z0-9-]{0,19}$` |
| `gclid`                                                          | Si se usa Google Ads                                                                                                                                                                           |
| `landingSlug`                                                    |                                                                                                                                                                                                |
| `metaAdId`, `metaAdsetId`, `metaCampaignId`                      | Cuando lleguen por Lead Ads o referral (en WhatsApp, `metaAdId` = `referral.source_id`)                                                                                                        |
| `eventId`                                                        | Compartido entre Pixel y CAPI para deduplicar                                                                                                                                                  |
| `firstTouchAt`                                                   | En la landing, la fecha de alta del lead; en WhatsApp, la hora del mensaje con `referral` de anuncio                                                                                           |

### Máquina de estados

```mermaid
stateDiagram-v2
  [*] --> new
  new --> contacted: primer mensaje
  contacted --> qualified: fechas + pax + producto
  contacted --> unresponsive: sin respuesta 7 días
  qualified --> handed_off: enviado a agencia
  handed_off --> quoted: cotización enviada
  quoted --> won: venta
  quoted --> lost: perdida
  unresponsive --> contacted: retoma
  new --> invalid: spam / duplicado
  won --> [*]
  lost --> [*]
  invalid --> [*]
```

Cada transición crea un documento en `leads/{id}/events` con `{type, from, to, actor, at}`. `textVersion` (opcional) guarda la versión de los textos legales enviados (`legalTexts.version` del pack de mercado); hoy solo la lleva `whatsapp.privacyNotice.succeeded`. Los eventos **no se modifican nunca**. `from` y `to` son opcionales porque hay eventos que no son transiciones (p. ej. `created`, `reengaged`).

`type` es una lista cerrada (`LeadEventType`); un tipo nuevo se añade al esquema y a esta tabla en el mismo PR:

| `type`                                              | Cuándo                                                                                                                                                                                                                                                                                                                  | Campos propios                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `created`                                           | Alta del lead                                                                                                                                                                                                                                                                                                           | —                                                                                                                   |
| `reengaged`                                         | La misma persona vuelve con el lead abierto y creado hace menos de 90 días (doc 03). En WhatsApp, solo si `whatsapp.lastInboundAt` falta o es de hace 24 h o más; dentro de las 24 h no hay evento ([spec 006](specs/006-whatsapp-ingesta.md))                                                                          | `attribution`: atribución del nuevo envío (mismo esquema que la del lead). La del lead no se toca                   |
| `status_changed`                                    | Transición de la máquina de estados                                                                                                                                                                                                                                                                                     | `from`, `to`                                                                                                        |
| `crm.upsert.{succeeded,failed,skipped}`             | Ejecución de la tarea de alta o actualización en el CRM (spec 003). `succeeded` guarda además `crm.contactId` y `crm.dealId` en el lead                                                                                                                                                                                 | `detail` (opcional)                                                                                                 |
| `agency.notify.{succeeded,failed,skipped}`          | Ejecución de la tarea de aviso a la agencia (spec 003)                                                                                                                                                                                                                                                                  | `detail` (opcional)                                                                                                 |
| `meta.capi.lead.{succeeded,failed,skipped}`         | Ejecución de la tarea del evento `Lead` a Meta CAPI (spec 003)                                                                                                                                                                                                                                                          | `detail` (opcional)                                                                                                 |
| `whatsapp.welcome.{succeeded,failed,skipped}`       | Ejecución de la tarea de bienvenida por plantilla de WhatsApp ([spec 006](specs/006-whatsapp-ingesta.md)). `succeeded` escribe en el mismo lote el saliente en `messages/` y el índice `waOutbound/`                                                                                                                    | `detail` (opcional)                                                                                                 |
| `whatsapp.privacyNotice.{succeeded,failed,skipped}` | Ejecución de la tarea del aviso de privacidad por WhatsApp a un lead con `source: "whatsapp"` ([spec 006](specs/006-whatsapp-ingesta.md)). `succeeded` escribe en el mismo lote el saliente en `messages/` (`author: "automation"`) y el índice `waOutbound/`; no cuenta para `sla.firstResponseAt` ni cambia el estado | `textVersion` en `succeeded` (`legalTexts.version` enviada); `detail` (opcional): `no_privacy_url`, `window_closed` |
| `sla.warned` / `sla.breached`                       | `slaWatchdog` marcó un nivel del SLA de primera respuesta (spec 005). `actor: "system"`                                                                                                                                                                                                                                 | `detail` si el aviso se omitió: `no_channel`, `not_implemented` o `no_recipients`                                   |

`detail` es un código corto sin datos personales (letras, dígitos, `_`, `.` y `-`; máx. 100): el motivo de un `skipped` (`not_implemented`, `no_channel`, `no_event_id`, `no_consent`, `no_phone`, `window_closed`), `no_privacy_url` (aviso de privacidad enviado sin enlace), `invalid_lead`, el código de un fallo de Meta CAPI (`meta_capi_<status>`, `meta_capi_network`, `meta_capi_timeout`, `meta_capi_invalid_response`), el de un envío de WhatsApp (`whatsapp_<código de Meta>`, `whatsapp_http_<status>`, `whatsapp_network`, …) o el nombre del error de un `failed`. Los eventos de tareas usan `actor: "system"`.

### `leads/{leadId}/messages/{messageId}`

Resumen de la conversación de WhatsApp (`LeadMessage`, [spec 006](specs/006-whatsapp-ingesta.md)). El ID del documento es el `wamid` pasado por `whatsappDocId` (cada `/` se sustituye por `_`). Un documento que ya existe no se toca. **Contiene datos personales** (texto del viajero): `eraseLead` lo borra con el lead (doc 08).

| Campo                 | Tipo               | Notas                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messageId`           | string             | `wamid` original del BSP                                                                                                                                                                                                                                                                                 |
| `channel`             | enum?              | `whatsapp` · `web`. Sin valor equivale a `whatsapp`. En `web` ([spec 008](specs/008-asistente-landing.md)): `messageId` es `web_<sessionId>_<n>`, `type` siempre `text`, `author` `traveler` o `agent_web`, sin `status`; el texto llega ya pasado por el filtro de PII y solo se guarda cuando hay lead |
| `direction`           | enum               | `in` (escribe el viajero) · `out` (envía el motor o la agencia)                                                                                                                                                                                                                                          |
| `author`              | enum               | `traveler` · `automation` · `agent_draft` · `agent_approved` · `human` · `agent_web`. `traveler` solo en `in`; `agent_web` (asistente de la landing) solo en `out` y `channel: web`, y no cuenta para `sla.firstResponseAt`                                                                              |
| `type`                | enum               | `text` · `image` · `audio` · `video` · `document` · `location` · `button` · `interactive` · `other` · `template`                                                                                                                                                                                         |
| `text`                | string?            | Solo en `text`, `button` o `interactive`, recortado a 1 000 caracteres. No se guardan medios, ubicaciones ni contactos compartidos: solo el `type`                                                                                                                                                       |
| `templateName`        | string?            | Solo (y siempre) en `template`: las plantillas guardan su nombre, no el texto                                                                                                                                                                                                                            |
| `at`                  | timestamp          | Hora del BSP, no la de proceso. La conversación se ordena por `at`                                                                                                                                                                                                                                       |
| `status` / `statusAt` | enum? / timestamp? | Solo en `out`: `sent` · `delivered` · `read` · `failed`. Solo avanza (`sent < delivered < read`); `failed` es terminal y no llega tras `read`. `statusAt` es la hora del BSP del último estado aplicado                                                                                                  |

## `waOutbound/{messageId}`

Índice de los mensajes de WhatsApp que envía el motor (`WhatsappOutboundIndex`, [spec 006](specs/006-whatsapp-ingesta.md)): permite encontrar el lead de un evento de estado, que solo trae el `wamid`. El ID del documento es el `wamid` pasado por `whatsappDocId`. Se escribe en el mismo lote que el saliente en `leads/{leadId}/messages/`. No guarda teléfonos ni texto.

| Campo       | Tipo      | Notas                             |
| ----------- | --------- | --------------------------------- |
| `leadId`    | string    | ULID del lead                     |
| `sentAt`    | timestamp | Momento del envío                 |
| `expiresAt` | timestamp | `sentAt` + 30 días (política TTL) |

## `sales/{saleId}`

| Campo                                  | Notas                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| `leadId`                               |                                                                              |
| `tourIds`                              |                                                                              |
| `amount`, `currency`                   | Importe total vendido (ISO 4217; la agencia puede vender en su moneda local) |
| `pax`                                  |                                                                              |
| `travelDate`                           |                                                                              |
| `closedAt`                             |                                                                              |
| `commission.rate`, `commission.amount` | Según contrato vigente. `rate` es una fracción 0–1                           |
| `commission.status`                    | `pending` · `invoiced` · `paid`                                              |
| `crmDealId`                            | Opcional                                                                     |
| `metaOfflineSentAt`                    | Opcional. Cuándo se envió la conversión                                      |

## `consents/{consentId}`

Registro probatorio del consentimiento RGPD.

| Campo                 | Notas                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `leadId`              |                                                                                                                                                                                                                                                  |
| `purposes`            | Lista sin repetidos: `contact` (obligatorio), `marketing` (opcional)                                                                                                                                                                             |
| `textVersion`         | Versión del texto legal mostrado                                                                                                                                                                                                                 |
| `channel`             | `landing` · `meta_form` · `whatsapp`                                                                                                                                                                                                             |
| `grantedAt`           |                                                                                                                                                                                                                                                  |
| `ipHash`, `userAgent` | Evidencia mínima. Opcionales (no hay IP en `meta_form` ni `whatsapp`). `ipHash` = SHA-256 (hex) de la IP seguida del _salt_ `IP_HASH_SALT` (Secret Manager); la IP en claro no se guarda ni se registra. `userAgent` se recorta a 500 caracteres |
| `withdrawnAt`         | Opcional. Si se revoca                                                                                                                                                                                                                           |

## `dedupe/{dedupeKey}`

Índice para deduplicar personas dentro de la transacción de ingesta (doc 03). El ID es el `dedupeKey` del lead.

| Campo       | Notas                               |
| ----------- | ----------------------------------- |
| `leadId`    | Último lead creado para esa persona |
| `createdAt` | Fecha de alta de ese lead           |

Si el lead apuntado sigue abierto y se creó hace menos de 90 días, un nuevo envío añade un evento `reengaged`; si no, se crea un lead nuevo y este documento pasa a apuntar a él.

## `mail/{mailId}`

Emails que envía la extensión Trigger Email de Firebase ([doc 11](11-instancias-y-configuracion.md#email-extensión-trigger-email)). Los escribe solo el servidor: la tarea `agencyNotifyTask` (aviso de lead nuevo, `agency.notify.channel: email`) y `slaWatchdog` (avisos del SLA al socio y a la agencia, [spec 005](specs/005-sla-watchdog.md)). **Contiene datos personales** (nombre del viajero y direcciones de los destinatarios): no se exporta a BigQuery y se borra por TTL.

El ID es determinista por aviso (`lead-created-<leadId>`, `sla-warning-<leadId>`, `sla-breach-<leadId>`) y se crea con `create()`: un reintento no duplica el email.

| Campo                                 | Notas                                                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `to`                                  | Lista de direcciones, del secreto de `agency.notify.target` (o de `partner.notify.target` en el aviso de SLA al socio)                                          |
| `from`                                | Opcional. `channels.email.from` si no está vacío                                                                                                                |
| `message.subject` / `.text` / `.html` | Contenido del aviso, en el idioma de `agency.locale` o del mercado (el aviso al socio, siempre en el del mercado). El HTML lleva los valores del lead escapados |
| `expireAt`                            | Fecha de creación + 7 días. Política TTL de Firestore sobre este campo                                                                                          |
| `delivery`                            | Lo añade la extensión: estado del envío, intentos y error                                                                                                       |

## `catalog_tours/{tourId}`

Ver [05-catalogo-y-mcp.md](05-catalogo-y-mcp.md).

## `agent_runs/{runId}`

| Campo                                      | Notas                                                          |
| ------------------------------------------ | -------------------------------------------------------------- |
| `agent`                                    | `qualification` · `proposal`                                   |
| `leadId`                                   |                                                                |
| `model`                                    | Ej. `claude-sonnet-x`                                          |
| `promptVersion`                            | Hash o versión semántica del prompt                            |
| `toolCalls`                                | Nombre y duración, sin argumentos con PII                      |
| `outcome`                                  | `draft_approved` · `draft_edited` · `draft_rejected` · `error` |
| `latencyMs`, `inputTokens`, `outputTokens` | Coste y rendimiento                                            |
| `createdAt`                                |                                                                |

`outcome` es la señal clave para mejorar los prompts: un borrador editado o rechazado es un caso para las evals.

## `config/{docId}`

Valores operativos que se pueden ajustar sin redesplegar. `pnpm instance:seed <id> <env>` los escribe desde la configuración resuelta (`buildConfigDocs` en `packages/shared/src/instance/config-docs.ts`) con `set(..., { merge: true })`: volver a sembrar es idempotente y no borra campos añadidos a mano. Esquemas Zod: `ConfigSla`, `ConfigAgents`, `ConfigFlags`.

| Documento       | Campos                                                                                                             | Origen                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `config/sla`    | `warnAfterMinutes`, `breachAfterMinutes` (enteros > 0), `businessHours` `{ start, end, days }` y `timezone` (IANA) | `sla` de la instancia; horario y zona horaria del mercado resuelto (instancia o pack de mercado) |
| `config/agents` | `qualification { enabled, mode }`, `proposal { enabled }`, `persona { name }`                                      | `agents` de la instancia                                                                         |
| `config/flags`  | `mcpCatalog`                                                                                                       | `features` de la instancia                                                                       |

`businessHours` se interpreta en `timezone`. Los modelos de IA concretos (doc 06) se añadirán a `config/agents` cuando existan en el esquema.

## Exportación a BigQuery

Extensión oficial _Stream Firestore to BigQuery_ para `leads`, `sales` y `leads/*/events`. Las vistas de `docs/07-medicion.md` se construyen sobre estas tablas.

# functions

Backend en **Cloud Functions for Firebase (2ª gen) con Node 22 + TypeScript**. La región se toma de la configuración resuelta de la instancia (`setGlobalOptions`); nunca se escribe en el código.

> Estado: flujo de registro y orquestación de leads implementado (`ingestLandingLead`, `metaLeadWebhook`, `processMetaInbox`, `onLeadCreated`, `crmUpsertTask`, `agencyNotifyTask`, `metaCapiLeadTask` y `slaWatchdog`); quedan pendientes WhatsApp, el webhook del CRM y los agentes de IA.

## Funciones

| Función                                                   | Tipo                                  | Estado        | Propósito                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------- | ------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ingestLandingLead`                                       | HTTPS onRequest + App Check           | Implementada  | Recibe formularios de las landings ([spec 001](../docs/specs/001-ingesta-lead-landing.md))                                                                                                                                                                                                                                                                 |
| `metaLeadWebhook`                                         | HTTPS onRequest                       | Implementada  | Webhook de Meta Lead Ads: verificación + firma + `inbox/meta_{leadgen_id}`                                                                                                                                                                                                                                                                                 |
| `processMetaInbox`                                        | Trigger Firestore (`inbox/{inboxId}`) | Implementada  | Lee el lead de la Graph API (token `channels.meta.pageTokenSecret`), lo mapea y crea o reengancha el lead `meta_lead_ad`. Los errores quedan en el inbox (`status: "error"`); se reintenta volviendo a `pending` ([spec 004](../docs/specs/004-meta-lead-ads-ingesta.md)). En el emulador, `META_GRAPH_API_BASE_URL` apunta la Graph API a un _stub_ local |
| `whatsappWebhook`                                         | HTTPS onRequest                       | Pendiente     | Webhook del proveedor de WhatsApp (BSP)                                                                                                                                                                                                                                                                                                                    |
| `onLeadCreated`                                           | Trigger Firestore                     | Implementada  | Encola una tarea por acción activa con ID de idempotencia ([spec 003](../docs/specs/003-on-lead-created.md))                                                                                                                                                                                                                                               |
| `crmUpsertTask` · `agencyNotifyTask` · `metaCapiLeadTask` | Cloud Tasks (`onTaskDispatched`)      | Implementadas | Alta en el CRM (`CrmAdapter`), aviso a la agencia (`Notifier`) y evento CAPI, cada una con sus reintentos. El nombre de la función es el de su cola                                                                                                                                                                                                        |
| `slaWatchdog`                                             | Scheduler (cada 5 min)                | Implementada  | Alerta de leads sin respuesta dentro del horario del mercado ([spec 005](../docs/specs/005-sla-watchdog.md))                                                                                                                                                                                                                                               |
| `crmWebhook`                                              | HTTPS onRequest                       | Pendiente     | Cambios de etapa en el CRM → actualiza el lead y envía conversiones offline                                                                                                                                                                                                                                                                                |
| `qualificationAgent`                                      | Interno                               | Pendiente     | Agente de calificación (modo asistido)                                                                                                                                                                                                                                                                                                                     |
| `proposalAgent`                                           | Interno                               | Pendiente     | Borrador de propuesta para el vendedor de la agencia                                                                                                                                                                                                                                                                                                       |

## Estructura

```
functions/src/
├── index.ts                 # Solo exporta funciones
├── http/                    # Adaptadores HTTP y webhooks
├── triggers/                # Triggers de Firestore y scheduler
├── tasks/                   # Tareas de Cloud Tasks tras crear un lead (handlers testeables)
├── domain/                  # Lógica pura: dedupe, normalización, reglas SLA
├── integrations/            # meta/, whatsapp/, crm/, notifier/, task-queue, anthropic/, gemini/
└── agents/                  # Prompts, herramientas, guardrails y evals
```

`pnpm build` compila primero `@tla/shared` (`prebuild`) y luego `functions` a `lib/`, para que Node (y el emulador) puedan cargar `@tla/shared` sin un loader de TypeScript.

Regla: `domain/` no importa nada de Firebase ni de SDKs externos. Así se prueba con tests unitarios sin emuladores.

Documentación: [docs/03-registro-de-leads.md](../docs/03-registro-de-leads.md), [docs/06-agentes-ia.md](../docs/06-agentes-ia.md)

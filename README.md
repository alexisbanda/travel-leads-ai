# Travel Leads AI

> Nombre de trabajo del motor. Cada instancia tiene su propia marca.

Motor de **captación y calificación de leads para agencias de viajes receptivas**, potenciado con agentes de IA. Un socio de marketing en un **mercado emisor** (España, Alemania, EE. UU.…) capta viajeros para una agencia que vende y opera tours en un **país de destino** (Ecuador, Perú, Colombia…).

El código es genérico. Cada despliegue real es una **instancia** configurada para una combinación de agencia, destino y mercado:

| Instancia                   | Destino | Mercado | Estado |
| --------------------------- | ------- | ------- | ------ |
| [`ec-es`](instances/ec-es/) | Ecuador | España  | draft  |

Ver [docs/11-instancias-y-configuracion.md](docs/11-instancias-y-configuracion.md).

## Qué hace

1. **Genera landings por producto en minutos:** transforma los programas de la agencia en páginas de experiencia con IA (`instance:landing:generate`), adaptadas al idioma y tono del mercado, con guardrails legales y optimizadas para conversión, SEO y motores de IA (`JSON-LD`, `llms.txt`).
2. **Capta y atiende en redes sociales (Facebook, Instagram, TikTok):** publica contenido y campañas en Meta; atiende comentarios y mensajes directos (Instagram DM / Messenger) derivándolos con atribución a WhatsApp o a la landing (**Fase A**, escalable en **Fase B** a atención omnicanal asistida por IA directamente en los DMs).
3. **Registra** cada lead en un registro propio e independiente, con atribución completa y el consentimiento que exija el mercado.
4. **Califica** al interesado (fechas, personas, presupuesto, producto) por WhatsApp con un número local del mercado y un agente de IA en modo asistido, con una persona siempre al final.
5. **Entrega** el lead calificado a la agencia, con un resumen listo para cotizar, y vigila el tiempo de respuesta.
6. **Mide** el embudo completo hasta la venta y devuelve las ventas a Meta como conversiones offline.

### Modelo de negocio y límite legal

La agencia receptiva **cotiza, contrata y cobra** al viajero. El motor **no vende viajes**: solo informa, califica y deriva. Esta frontera está en el código: ningún agente puede confirmar precios, disponibilidad ni reservas. Las obligaciones concretas de cada mercado viven en su pack de mercado. Ver [docs/00-vision.md](docs/00-vision.md).

## Configuración por capas

```mermaid
flowchart LR
  M[Pack de mercado<br/>idioma, moneda, régimen legal,<br/>región de datos] --> R[Configuración resuelta]
  D[Pack de destino<br/>regiones, requisitos,<br/>temporadas] --> R
  I[instance.yaml<br/>agencia, canales, marca,<br/>segmentos, SLA] --> R
  R --> APP[Landings · Functions · Agentes · MCP]
```

## Arquitectura (por instancia)

```mermaid
flowchart LR
  subgraph Captacion
    IG[Instagram / Facebook / TikTok] --> ADS[Meta Ads]
    ADS -->|Lead Ads| WH1[metaLeadWebhook]
    ADS -->|Click to WhatsApp| WA[WhatsApp Business<br/>numero del mercado]
    ADS --> LP[Landings Next.js<br/>App Hosting]
    LP -->|formulario + App Check| F1[ingestLandingLead]
    WA --> BSP[Proveedor WhatsApp BSP]
    BSP --> WH2[whatsappWebhook]
  end

  subgraph Nucleo[Firebase de la instancia, region segun mercado]
    WH1 --> FS[(Firestore<br/>registro de leads)]
    F1 --> FS
    WH2 --> FS
    FS --> TR[onLeadCreated]
    TR --> AG[Agente de calificacion]
    AG <--> MCP[MCP catalogo]
    SLA[slaWatchdog] --> FS
  end

  TR --> CRM[CRM SaaS]
  TR --> AGY[Agencia receptiva]
  TR -->|CAPI| META[Meta Conversions API]
  CRM -->|venta| CW[crmWebhook] --> FS
  CW -->|conversion offline| META
  FS -->|extension| BQ[(BigQuery)] --> LS[Looker Studio]
```

Detalle en [docs/01-arquitectura.md](docs/01-arquitectura.md).

## Stack

| Capa               | Tecnología                                                      |
| ------------------ | --------------------------------------------------------------- |
| Lenguaje           | TypeScript en todo el monorepo                                  |
| Front              | Next.js (App Router) + React en Firebase App Hosting            |
| Backend            | Cloud Functions 2ª gen (Node 22)                                |
| Datos              | Firestore → BigQuery, en la región que exija el mercado         |
| Configuración      | `instance.yaml` + packs de mercado y destino, validados con Zod |
| IA                 | API de Claude (tool use) y Gemini; MCP para el catálogo         |
| Mensajería         | WhatsApp Business Platform vía proveedor (BSP)                  |
| CRM                | SaaS (HubSpot o Pipedrive), no se desarrolla                    |
| Analítica          | GTM, GA4, Meta Pixel + Conversions API, Looker Studio           |
| Gestor de paquetes | pnpm workspaces                                                 |

## Estructura del repositorio

```
.
├── apps/
│   ├── landings/        # Plantilla de landings Next.js
│   └── mcp-catalog/     # Servidor MCP del catálogo de la agencia
├── functions/           # Cloud Functions: webhooks, triggers, agentes
├── packages/
│   ├── shared/          # Tipos y esquemas Zod (incluido InstanceConfig)
│   ├── markets/         # Packs de mercado emisor (es, de, us…)
│   └── destinations/    # Packs de destino (ec, pe, co…)
├── instances/
│   ├── _template/       # Plantilla de instancia
│   └── ec-es/           # Ecuador → España
├── docs/                # Documentación técnica, ADRs y specs
├── scripts/             # Bootstrap de GitHub, validaciones
├── AGENTS.md            # Contexto común para agentes de IA
├── CLAUDE.md            # Entrada para Claude Code
├── GEMINI.md            # Entrada para Gemini CLI
└── firestore.rules      # Deniega todo acceso desde clientes
```

## Puesta en marcha

### Requisitos

- Node 22 (`nvm use`) y pnpm 10 (`corepack enable`).
- Firebase CLI (`npm i -g firebase-tools`) y Java 21 o superior para los emuladores.
- Acceso a los proyectos de Firebase de la instancia con la que vayas a trabajar.

### Primeros pasos

```bash
git clone <url-del-repo> && cd travel-leads-ai
nvm use                                    # usa la versión de .nvmrc (Node 22)
corepack enable
pnpm install
cp .env.example .env.local                 # solo valores de desarrollo
pnpm instance:validate ec-es               # valida la instancia contra el esquema y sus packs
pnpm instance:build ec-es                  # genera generated/instance.json (lo leen functions, landings y MCP)
firebase use ec-es-dev
pnpm --filter functions run build          # el emulador de Functions carga functions/lib/
firebase emulators:start                   # Functions + Firestore + UI en :4000
pnpm instance:seed ec-es local             # en otra terminal: siembra config/* en el emulador
INSTANCE=ec-es pnpm --filter landings dev  # arranca el sitio de landings en :3000
```

### Scripts

| Comando                                                  | Qué hace                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm instance:validate [id]`                            | Valida una instancia (o todas) contra el esquema, los packs y `content/landings/*.json`          |
| `pnpm instance:build <id>`                               | Resuelve mercado + destino + instancia en `generated/instance.json`                              |
| `pnpm instance:seed <id> local\|dev`                     | Siembra la configuración operativa en Firestore `config/*` (`prod` no está permitido)            |
| `pnpm instance:landing:generate <id> <slug> --brief <f>` | Genera con IA una landing en borrador (`draft: true`) desde un brief de producto, con guardrails |
| `pnpm test:emulator`                                     | Tests contra el emulador de Firestore y Functions (necesita Firebase CLI y Java)                 |
| `pnpm deploy:instance <id> <env>`                        | Despliega una instancia                                                                          |
| `pnpm dev`                                               | Arranca los paquetes en modo desarrollo (requiere `INSTANCE`)                                    |
| `pnpm lint` / `pnpm typecheck` / `pnpm test`             | Calidad estática y tests                                                                         |
| `pnpm format` / `pnpm format:check`                      | Formato con Prettier                                                                             |
| `pnpm evals`                                             | Evaluaciones de los agentes (motor + generador de landings + casos de la instancia)              |

> `instance:validate`, `instance:build`, `instance:seed`, `instance:landing:generate` y `apps/landings` (`INSTANCE=<id> pnpm --filter landings dev\|build\|lhci`) ya están disponibles. `deploy:instance` se implementa en la épica de Despliegue por instancia (ver roadmap).

### Configuración resuelta (`instance:build`)

Ejecuta `pnpm instance:build <id>` después de clonar, al cambiar de instancia y cada vez que cambien `instances/<id>/instance.yaml` o los packs de mercado o destino. Resuelve las tres capas (pack de mercado → pack de destino → instancia, que gana) y escribe `generated/instance.json`; functions, landings y MCP leen de ahí (functions falla al arrancar si no existe). Si la instancia incumple una regla de `instance:validate` (p. ej. sobrescribe una clave bloqueada), sale con 1 y no escribe nada. La salida es determinista (claves ordenadas, sin marcas de tiempo) y `--out <ruta>` cambia el destino.

`generated/` **no se versiona** (está en `.gitignore`): es un artefacto de cada máquina y de cada despliegue.

### Configuración operativa (`instance:seed`)

`pnpm instance:seed <id> <env>` escribe `config/sla`, `config/agents` y `config/flags` en Firestore a partir de la configuración resuelta (la calcula en memoria; no lee `generated/`). Es idempotente y conserva los campos añadidos a mano (`set` con `merge`).

| Entorno | Destino                                                                                                               | Credenciales                                                                             |
| ------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `local` | Emulador de Firestore (`FIRESTORE_EMULATOR_HOST`, por defecto `127.0.0.1:8080`) con el id del proyecto dev            | Ninguna                                                                                  |
| `dev`   | Proyecto `infra.firebaseProjects.dev` (`tla-ec-es-dev` en ec-es). Se niega si `FIRESTORE_EMULATOR_HOST` está definida | ADC: `gcloud auth application-default login` con una cuenta con acceso a `tla-ec-es-dev` |
| `prod`  | **Prohibido**: sale con 1 sin conectar a nada. Producción se siembra solo desde el pipeline de despliegue             | —                                                                                        |

```bash
firebase emulators:exec --only firestore "pnpm instance:seed ec-es local"   # contra el emulador
gcloud auth application-default login && pnpm instance:seed ec-es dev       # contra dev
```

## Entornos

Cada instancia tiene dos proyectos de Firebase propios:

| Entorno | Proyecto        | Despliegue                              |
| ------- | --------------- | --------------------------------------- |
| Local   | Emuladores      | Manual                                  |
| `dev`   | `tla-<id>-dev`  | Automático al fusionar en `main`        |
| `prod`  | `tla-<id>-prod` | Tag `<id>@vX.Y.Z` con aprobación manual |

Región de datos y plan Blaze con alerta de presupuesto en todos los proyectos.

## Documentación

| Documento                                                                | Contenido                                                                                                                                          |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [00 · Visión](docs/00-vision.md)                                         | Modelo de negocio, alcance, límites, métricas                                                                                                      |
| [01 · Arquitectura](docs/01-arquitectura.md)                             | Componentes, flujos y decisiones                                                                                                                   |
| [02 · Modelo de datos](docs/02-modelo-de-datos.md)                       | Colecciones de Firestore y esquemas                                                                                                                |
| [03 · Registro de leads](docs/03-registro-de-leads.md)                   | Ingesta, deduplicación, SLA, reenvío                                                                                                               |
| [04 · Landings](docs/04-landings.md)                                     | Plantilla, contenido, tracking, SEO y GEO                                                                                                          |
| [05 · Catálogo y MCP](docs/05-catalogo-y-mcp.md)                         | Catálogo estructurado y servidor MCP                                                                                                               |
| [06 · Agentes de IA](docs/06-agentes-ia.md)                              | Agentes, guardrails, evals, Claude y Gemini                                                                                                        |
| [07 · Medición](docs/07-medicion.md)                                     | Eventos, atribución, conversiones offline, KPIs                                                                                                    |
| [08 · Seguridad y cumplimiento](docs/08-seguridad-y-cumplimiento.md)     | Marco general y pack de mercado UE/España                                                                                                          |
| [09 · Flujo de trabajo](docs/09-flujo-de-trabajo.md)                     | Git, specs, trabajo con IA, onboarding junior                                                                                                      |
| [10 · Roadmap](docs/10-roadmap.md)                                       | Fases, hitos y dependencias                                                                                                                        |
| [11 · Instancias y configuración](docs/11-instancias-y-configuracion.md) | Motor genérico, packs, `instance.yaml`, despliegue                                                                                                 |
| [Presentación interactiva](docs/presentacion.html)                       | Pitch web interactivo para socios y agencias receptivas (simuladores de reloj/SLA, WhatsApp + IA/MCP, ficha de lead, multi-país y calculadora ROI) |
| [ADRs](docs/adr/)                                                        | Registro de decisiones de arquitectura                                                                                                             |
| [Specs](docs/specs/)                                                     | Especificaciones previas a cada desarrollo                                                                                                         |

## Equipo (por instancia)

| Rol                          | Responsabilidad                                                        |
| ---------------------------- | ---------------------------------------------------------------------- |
| Tech lead del motor          | Arquitectura, backend, integraciones, packs, revisión                  |
| Socio de marketing (mercado) | Contenido, campañas, primer contacto, operación de la instancia        |
| Junior                       | Componentes de landings, contenido, QA de punta a punta, documentación |
| Agencia receptiva (destino)  | Catálogo, material audiovisual, cotización, venta y operación          |

## Licencia

Privado. Todos los derechos reservados.

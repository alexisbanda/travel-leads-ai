# Registro de decisiones de arquitectura (ADR)

Cada decisión relevante y difícil de revertir se documenta aquí. Copia `_plantilla.md` con el siguiente número.

| ADR                                                 | Título                                                                      | Estado    |
| --------------------------------------------------- | --------------------------------------------------------------------------- | --------- |
| [0001](0001-firebase-typescript.md)                 | Firebase + TypeScript como stack único                                      | Aceptada  |
| [0002](0002-crm-saas.md)                            | CRM SaaS en lugar de CRM propio                                             | Aceptada  |
| [0003](0003-registro-leads-propio.md)               | Registro de leads propio como fuente de verdad                              | Aceptada  |
| [0004](0004-catalogo-mcp.md)                        | Catálogo estructurado expuesto por MCP                                      | Aceptada  |
| [0005](0005-agentes-modo-asistido.md)               | Agentes en modo asistido al inicio                                          | Aceptada  |
| [0006](0006-motor-generico-instancias.md)           | Motor genérico con instancias configurables                                 | Aceptada  |
| [0007](0007-whatsapp-cloud-api-adaptador.md)        | WhatsApp: Cloud API de Meta detrás de un adaptador de BSP                   | Aceptada  |
| [0008](0008-landings-sin-editor-visual.md)          | Landings: contenido en git y generador por CLI, sin editor visual por ahora | Aceptada  |
| [0009](0009-cuenta-meta-verificada-y-plan-b.md)     | Meta: portfolio verificado antes de producción y plan B de proveedor        | Aceptada  |
| [0010](0010-acceso-llm-produccion.md)               | Acceso a los LLM en producción: Claude en Vertex AI con endpoint de la UE   | Aceptada  |
| [0011](0011-asistente-landing-autonomo-acotado.md)  | Asistente de la landing en modo autónomo acotado                            | Aceptada  |
| [0012](0012-catalogo-en-git-y-modulo-compartido.md) | Catálogo: fuente en git, copia en Firestore y tools en un módulo compartido | Propuesta |

Pendientes de decidir: bandeja del modo asistido de WhatsApp (ADR 0007, con #58); HubSpot o Pipedrive.

# ADR 0009 · Meta: portfolio verificado antes de producción y plan B de proveedor

- **Estado:** Propuesta
- **Fecha:** 2026-12-03
- **Decisores:** equipo del motor y responsable de la instancia

## Contexto

El motor depende de Meta en cuatro puntos: Meta Lead Ads, Click to WhatsApp, la API de conversiones (CAPI) y WhatsApp Cloud API ([ADR 0007](0007-whatsapp-cloud-api-adaptador.md)). Si Meta restringe el portfolio comercial, se paran a la vez la captación pagada y la conversación con el viajero.

En diciembre de 2026, durante la prueba real de WhatsApp, el portfolio de pruebas sufrió dos bloqueos:

1. **Restricción por «automatización que no cumple nuestras normas»** (Normas de publicidad, integridad de la cuenta), sin haber lanzado anuncios. Se revisó y se levantó el mismo día.
2. **WhatsApp sin poder enviar.** Meta aceptaba los envíos de la Cloud API, pero los entregaba con estado `failed` y código `131031` (cuenta bloqueada). El panel pedía verificar el negocio. Los mensajes entrantes seguían llegando.

No se encontró ninguna infracción concreta. Los foros de developers de Meta muestran una ola de restricciones por «automatización» que afecta incluso a portfolios verificados de proveedores oficiales y a portfolios nuevos que nunca lanzaron anuncios. Aun así, el portfolio de pruebas reunía señales de riesgo: era nuevo, no estaba verificado, tenía un nombre de prueba, se usó la API desde el primer día y se autenticaba con tokens personales temporales.

Restricciones:

- **Producción exige verificar el negocio.** Sin verificación, un portfolio solo puede iniciar 250 conversaciones al día. Desde octubre de 2025, los límites se aplican por portfolio y no por número.
- **La verificación se liga a una entidad legal real.** Hay que decidir qué entidad opera cada instancia.
- **No se pueden esquivar bloqueos** creando portfolios nuevos. Meta lo trata como evasión y empeora el caso.
- **Modo asistido** ([ADR 0005](0005-agentes-modo-asistido.md)): una persona tiene que poder atender al viajero aunque falle la automatización.

## Opciones consideradas

1. **Cloud API directa desde un portfolio verificado** (lo que ya decide el ADR 0007, añadiendo reglas de operación).
   - Pros: sin intermediarios ni cuota fija, y sin cambios en el código.
   - Contras: si Meta bloquea, solo queda la apelación estándar, sin nadie a quien escalar.
2. **Proveedor oficial (BSP) desde el principio** (360dialog, Twilio, Infobip…).
   - Pros: soporte con vía de escalado ante Meta; algunos gestionan la verificación del negocio (_partner-led_).
   - Contras: cuota por número, otro sitio donde se guardan datos personales, y la ola de restricciones también les ha afectado.
   - Con el adaptador del ADR 0007, el cambio queda acotado a un adaptador nuevo.
3. **Híbrido.** Cloud API directa desde un portfolio verificado y bien configurado, con un **plan B** preparado: activadores claros para pasar a un BSP y un canal manual de respaldo.

## Decisión

Proponemos la opción 3:

1. **Ningún uso de producción sin un portfolio verificado.** Cada instancia opera desde un portfolio a nombre de una entidad legal real, con los datos del negocio completos, al menos dos administradores con verificación en dos pasos y un _System User_ con permisos mínimos. Las APIs se conectan **después** de verificar. El alta sigue el runbook [`docs/runbooks/meta-alta-cuenta.md`](../runbooks/meta-alta-cuenta.md).
2. **Un solo portfolio, el de la empresa operadora del motor, verificado.** Para `ec-es`, el dueño es la empresa operadora: se completa con sus datos reales el portfolio que ya existe y se verifica, que es lo que Meta pidió. No se crea otro, porque con el actual bloqueado podría leerse como evasión. Desarrollo y producción se separan dentro del portfolio, **con dos apps y dos números**: la app y el número de prueba para desarrollo, y una app y un número real para producción. Desde la app de desarrollo no se lanzan anuncios ni se atiende tráfico real. Las pruebas que envían a números ficticios usan la Graph API simulada en el emulador (`META_GRAPH_API_BASE_URL`), nunca la API real.
3. **Se mantiene la Cloud API directa (ADR 0007) para el piloto.** Se pasa a un BSP si ocurre cualquiera de estas cosas:
   - una segunda restricción del portfolio de producción en 90 días;
   - una apelación sin respuesta en más de 7 días;
   - el paso a más de una agencia u operador.
4. **Respaldo manual siempre disponible.** La agencia mantiene la app WhatsApp Business con saludo y mensaje de ausencia, y la landing enlaza a ese número con `wa.me` si el canal automático cae. El motor no ve esas conversaciones: es un modo degradado y no sustituye al flujo normal.
5. **Revisión de salud semanal** de la app, el portfolio y la WABA de producción, con la lista del runbook.

Decidido el 2026-12-03: para `ec-es`, el portfolio es el de la empresa operadora (opción de completar y verificar el existente).

Quedan abiertas:

- **Agencias siguientes:** si cada nueva agencia usa una WABA dentro del portfolio de la operadora o su propio portfolio. Afecta a la verificación, a la facturación y a quién puede apelar. Se decide al dar de alta la segunda instancia.
- **Coexistencia:** si el número de la agencia funciona a la vez en la app Business y en la Cloud API. Antes hay que comprobar que Meta la admite para el país del número.

## Consecuencias

- Positivas:
  - Menos señales de riesgo en producción y un procedimiento repetible para cada agencia nueva.
  - Si Meta bloquea, la agencia sigue atendiendo por la app y sabemos cuándo cambiar de proveedor.
  - Sin cambios de código: el adaptador del ADR 0007 ya permite cambiar de BSP.
- Negativas / deuda aceptada:
  - La verificación tarda días y necesita documentos de una entidad real. Hasta entonces, la demo no puede enviar por WhatsApp.
  - El respaldo manual pierde atribución y SLA mientras dure.
  - La revisión de salud es manual y depende de una persona.
- Cuándo revisar esta decisión: si se cumple algún activador del punto 3, al decidir la bandeja del modo asistido (#58), o si Meta cambia sus requisitos de verificación o sus límites.

Fuentes, consultadas el 2026-12-03: [límites de mensajería de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits), [códigos de error de WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes), [integridad de la cuenta](https://transparency.meta.com/policies/community-standards/account-integrity), [hilo de restricciones a Tech Providers](https://developers.facebook.com/community/threads/891379180714484/), [portfolio restringido sin anuncios](https://communityforums.atmeta.com/questions-and-discussions-26/business-portfolio-1573388007780788-restricted-for-automation-a-week-after-creation-never-ran-ads-now-blocks-whatsapp-coexistence-182743) y [coexistencia en 360dialog](https://docs.360dialog.com/docs/hub/embedded-signup/whatsapp-coexistence).

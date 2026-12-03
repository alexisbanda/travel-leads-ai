# Runbook: alta y salud de la cuenta de Meta

Cómo preparar el portfolio comercial, la app y WhatsApp de una instancia para que Meta no los restrinja, y qué hacer si aun así lo hace. Decisión de fondo: [ADR 0009](../adr/0009-cuenta-meta-verificada-y-plan-b.md).

> Las rutas de menú son las de diciembre de 2026. Meta cambia los nombres a menudo: si una no coincide, busca la pantalla por su función.

## 0. Por qué importa el orden

Meta vigila sobre todo **cuentas nuevas sin historial** que empiezan a usar la API enseguida. Un portfolio recién creado, sin verificar, con un nombre de prueba y con actividad por API desde el primer día tiene el mismo aspecto que una cuenta automatizada, aunque no incumpla ninguna norma. Por eso:

1. primero va la identidad (entidad, datos, administradores);
2. después la verificación;
3. y solo al final la app, la API y los anuncios.

## 1. Antes de empezar: decisiones y material

| Qué                               | Quién decide                | Notas                                                                                    |
| --------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
| Entidad legal dueña del portfolio | Responsable de la instancia | La operadora del motor o la agencia. La verificación queda ligada a ella                 |
| Dominio propio con web publicada  | Responsable de la instancia | La web debe mostrar el nombre del negocio y un contacto                                  |
| Correo en ese dominio             | Responsable de la instancia | Meta puede enviar ahí el código de verificación                                          |
| Teléfono del negocio              | Responsable de la instancia | Puede ser el mismo número de WhatsApp o otro                                             |
| Documentos de la entidad          | Responsable de la instancia | Registro mercantil o documento fiscal; a veces una factura de servicios con la dirección |
| Dos administradores               | Responsable de la instancia | Personas reales, con cuentas personales de Facebook con historial                        |

No empieces hasta tenerlo todo. Completar los datos poco a poco durante varios días también es señal de cuenta poco fiable.

## 2. Portfolio comercial

1. **Si ya existe un portfolio** (por ejemplo, el que se creó para pruebas), no crees otro: complétalo con los datos reales de la entidad y verifícalo. Crear un portfolio nuevo mientras el anterior tiene una restricción puede leerse como evasión. **Si no existe**, créalo en <https://business.facebook.com/> con el **nombre comercial real**. En ambos casos, nada de «Pruebas» ni nombres provisionales.
2. En **Configuración del negocio → Información del negocio**, rellena el nombre legal, la dirección, el teléfono, la web y el correo del dominio.
3. En **Configuración del negocio → Usuarios → Personas**, añade al segundo administrador.
4. En **Centro de seguridad**, activa la **verificación en dos pasos obligatoria** para todo el portfolio.

## 3. Verificación del negocio

1. Ve a **Configuración del negocio → Centro de seguridad → Verificación del negocio → Iniciar verificación**.
2. Usa los mismos datos del paso 2, idénticos a los de los documentos: nombre legal, dirección y dominio.
3. Espera a que Meta lo apruebe. Suele tardar unos días.

Mientras tanto **no crees apps ni conectes APIs** a este portfolio. Mirar las pantallas sí se puede.

## 4. App de developers

1. En <https://developers.facebook.com/apps/>, crea la app con el caso de uso de WhatsApp y vincúlala al portfolio verificado. El nombre no puede incluir «WhatsApp», «Meta» ni «Facebook».
2. En **Configuración de la app → Básica**, rellena:
   - la URL de la política de privacidad (la de la instancia, `https://<dominio>/legal/privacidad`);
   - la categoría, el icono y el correo de contacto.
3. Pide **solo los permisos que usa el motor**: `whatsapp_business_messaging` y `whatsapp_business_management`. Añade `leads_retrieval` y `ads_management` solo cuando la instancia use Lead Ads o CAPI.
4. En **Configuración del negocio → Usuarios → Usuarios del sistema**, crea un _System User_ con rol de empleado. Asígnale únicamente la app y la WABA, y genera un token **permanente**.
5. Guarda el token en Secret Manager del proyecto de la instancia (regla 6 de `AGENTS.md`). Nunca uses tokens personales de 24 h fuera del desarrollo.

## 5. WhatsApp

1. **Número.** Añade un número real que no esté dado de alta en WhatsApp. Si la agencia quiere seguir usando la app Business con ese número, consulta antes si Meta admite la coexistencia para el país del número (ADR 0009).
2. **Nombre visible.** Usa el mismo nombre comercial que el portfolio y la web. Meta lo revisa.
3. **Local storage.** Actívalo en la región que exige el pack de mercado (UE para `es`) **antes del primer mensaje** (ADR 0007).
4. **Webhook.** Pon la URL de producción y el campo `messages`, y suscribe la app a la WABA (`subscribed_apps`).
5. **Plantillas.** Sube cada una **bien a la primera**:
   - el idioma correcto **antes** de escribir el cuerpo (no se puede cambiar mientras está en revisión);
   - categoría Utilidad solo si el texto se limita a confirmar o gestionar lo que pidió el viajero. Sin invitaciones a conversar, sin promoción y sin texto de baja: cualquiera de esas cosas hace que Meta la reclasifique como Marketing;
   - el número exacto de variables que usa el motor;
   - un texto de ejemplo realista.

   No borres una plantilla rechazada o mal registrada, porque su nombre queda bloqueado: crea otra con un nombre nuevo. Si Meta reclasifica una plantilla, avisa y da 24 horas para pedir revisión; pídela solo si el texto cumple de verdad las reglas de utilidad. Las reglas y los textos de cada instancia están en `instances/<id>/content/whatsapp-templates.md`.

6. **Ritmo.** Durante las dos primeras semanas, haz pocas acciones al día y prefiere la interfaz a la API para las tareas de configuración.

## 6. Anuncios (Lead Ads, Click to WhatsApp)

1. Lanza los anuncios **solo desde el portfolio verificado**, con un método de pago a nombre de la entidad y páginas de Facebook e Instagram reales y con contenido.
2. Empieza con presupuestos pequeños y súbelos poco a poco.
3. Nunca gestiones anuncios con extensiones de navegador ni con herramientas no oficiales. El motor solo usa APIs oficiales (Graph API y CAPI).

## 7. Revisión de salud semanal

Con el portfolio de la instancia seleccionado:

| #   | Dónde                                                              | Qué mirar                                                                                            |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| 1   | <https://developers.facebook.com/apps/> → la app                   | Avisos en la portada, modo de la app, **Comprobación del uso de datos** y **Revisión de la app**     |
| 2   | <https://business.facebook.com/accountquality>                     | Activos restringidos (portfolio, WABA, app, páginas, cuentas publicitarias) y su motivo              |
| 3   | <https://business.facebook.com/business-support-home>              | Infracciones abiertas y apelaciones en curso                                                         |
| 4   | WhatsApp Manager (<https://business.facebook.com/wa/manage/home/>) | Estado de la cuenta; **Números de teléfono** (estado y calidad); **Plantillas** (estado y categoría) |
| 5   | **Configuración del negocio**                                      | Datos del negocio vigentes, administradores y verificación en dos pasos                              |

Anota el resultado en el canal del equipo **sin datos personales** (por ejemplo: «4: calidad media, plantilla X pausada»). Si algo cambia, aplica la sección 8.

## 8. Si Meta restringe algo

**Haz:**

1. Lee el motivo en **Calidad de la cuenta** o en **Business Support Home** y solicita una revisión **una sola vez**, explicando el uso real (atención a viajeros de una agencia, API oficial).
2. Activa el respaldo: la agencia atiende desde la app WhatsApp Business, y la landing muestra el enlace `wa.me` y el formulario. El formulario sigue registrando leads porque no depende de Meta.
3. Comprueba si se cumple algún activador del ADR 0009 para pasar a un BSP.
4. En los envíos, distingue «Meta lo aceptó» (hay `wamid`) de «llegó» (estado `delivered`). Un `failed` con `131031` significa que la cuenta está bloqueada, no que el código falle.

**No hagas:**

- No crees otro portfolio, otra app u otro número para esquivar la restricción. Meta lo considera evasión y puede bloquear también a las personas administradoras.
- No apeles en bucle ni repitas la misma acción que provocó el bloqueo.
- No automatices el navegador sobre las pantallas de Meta (tampoco con asistentes ni extensiones).

## 9. Reglas para desarrollo y pruebas

- Desarrollo y producción comparten el portfolio verificado, pero cada uno tiene **su app y su número**. Desde la app y el número de prueba no se lanzan anuncios ni se atiende tráfico real.
- Las pruebas que envían a teléfonos ficticios usan la Graph API simulada en el emulador (`META_GRAPH_API_BASE_URL`, solo con `FUNCTIONS_EMULATOR=true`). Nunca se envía a la API real un número que no sea de alguien del equipo con su consentimiento.
- Los tokens temporales se copian con el botón de copiar, ya que un token cortado da el error `190`. Se guardan en `functions/.secret.local` (ignorado por git) y nunca se pegan en chats, tickets ni commits.

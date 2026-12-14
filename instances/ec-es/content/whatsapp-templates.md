# Plantillas de WhatsApp de ec-es

Plantillas que el motor envía por la Cloud API de Meta ([spec 006](../../../docs/specs/006-whatsapp-ingesta.md)). El texto vive aquí y se registra a mano en WhatsApp Manager; el motor solo conoce el nombre, el idioma y los parámetros (`channels.whatsapp.templates` en `instance.yaml`). Si cambias el texto, vuelve a enviarlo a aprobación con el mismo nombre.

Reglas para cualquier plantilla de esta instancia:

- No menciona precios, disponibilidad ni confirmaciones de reserva.
- No la redacta un agente de IA. El aviso de IA lo da el agente en su primer mensaje.
- Elige la categoría según el contenido, no según lo que convenga:
  - **Utilidad:** solo confirma o gestiona algo que pidió el viajero (su solicitud, su consulta). Sin invitaciones a conversar, sin promoción, sin marca como gancho y **sin texto de baja**: no es una comunicación comercial y esa línea hace que Meta la reclasifique como marketing.
  - **Marketing:** cualquier mensaje que promocione o reactive. Exige que el viajero haya aceptado recibir mensajes por WhatsApp e **incluye cómo darse de baja**.
- Antes de escribir el cuerpo en WhatsApp Manager, elige el idioma: no se puede cambiar mientras la plantilla está en revisión.
- Una plantilla rechazada o mal registrada no se borra (su nombre queda bloqueado): se crea otra con un nombre nuevo.

## `confirmacion_solicitud`

Confirmación a los leads de landing y de Meta Lead Ads con teléfono (tarea `whatsapp.welcome`).

| Campo           | Valor                                                                         |
| --------------- | ----------------------------------------------------------------------------- |
| Nombre          | `confirmacion_solicitud`                                                      |
| Categoría       | `UTILITY`                                                                     |
| Idioma          | Español, código `es`                                                          |
| Encabezado      | Ninguno                                                                       |
| Pie             | Ninguno                                                                       |
| Botones         | Ninguno                                                                       |
| Parámetros      | `{{1}}`: nombre de pila del viajero; si no lo hay, `fallbackName` (`viajero`) |
| Ejemplo `{{1}}` | `Ana` (ficticio; Meta lo pide para revisar la plantilla)                      |

Cuerpo:

```text
Hola, {{1}}. Hemos recibido tu solicitud de información sobre tu viaje a Ecuador. Una persona de nuestro equipo te escribirá por este chat para atenderla.
```

**Por qué este texto.** Solo confirma la solicitud que hizo el viajero en el formulario y dice qué pasará después. Es lo que Meta admite como utilidad. Si aun así Meta la reclasifica como marketing, no se acepta tal cual: o se pide revisión, o se añade el consentimiento de WhatsApp al formulario y el texto de baja (decisión de la operación, #23).

### Registrarla en WhatsApp Manager

1. En el Administrador de WhatsApp de la cuenta de WhatsApp Business, abre **Plantillas de mensajes** → **Crear plantilla**.
2. Elige la categoría `Utilidad` y el nombre `confirmacion_solicitud`, y **antes de escribir nada**, el idioma `Español` (`es`). Comprueba que el idioma no dice «English».
3. Pega el cuerpo tal cual, con `{{1}}` como variable, y escribe `Ana` como ejemplo. Sin encabezado, pie ni botones.
4. Envíala a revisión y espera el estado **Activa**. Comprueba que la categoría sigue siendo Utilidad.
5. Comprueba que `instance.yaml` tiene `channels.whatsapp.templates.welcome` con el mismo `name` y `language`. Mientras la plantilla no esté activa, Meta rechaza los envíos y la tarea `whatsapp.welcome` los registra con el código de error de Meta.

## `bienvenida_lead` (en desuso)

Primera versión de la bienvenida. Quedó registrada por error en inglés (`en`) y Meta la reclasificó como Marketing por la invitación a conversar y el texto de baja. El motor no la usa; se conserva en WhatsApp Manager porque borrarla bloquearía su nombre.

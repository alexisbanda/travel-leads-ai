# Plantillas de WhatsApp de ec-es

Plantillas que el motor envía por la Cloud API de Meta ([spec 006](../../../docs/specs/006-whatsapp-ingesta.md)). El texto vive aquí y se registra a mano en WhatsApp Manager; el motor solo conoce el nombre, el idioma y los parámetros (`channels.whatsapp.templates` en `instance.yaml`). Si cambias el texto, vuelve a enviarlo a aprobación con el mismo nombre.

Reglas para cualquier plantilla de esta instancia:

- No menciona precios, disponibilidad ni confirmaciones de reserva.
- No la redacta un agente de IA. El aviso de IA lo da el agente en su primer mensaje.
- Incluye cómo darse de baja.

## `bienvenida_lead`

Bienvenida a los leads de landing y de Meta Lead Ads con teléfono (tarea `whatsapp.welcome`).

| Campo           | Valor                                                                         |
| --------------- | ----------------------------------------------------------------------------- |
| Nombre          | `bienvenida_lead`                                                             |
| Categoría       | `UTILITY` (ver nota)                                                          |
| Idioma          | Español, código `es`                                                          |
| Encabezado      | Ninguno                                                                       |
| Pie             | Ninguno                                                                       |
| Botones         | Ninguno                                                                       |
| Parámetros      | `{{1}}`: nombre de pila del viajero; si no lo hay, `fallbackName` (`viajero`) |
| Ejemplo `{{1}}` | `Ana` (ficticio; Meta lo pide para revisar la plantilla)                      |

Cuerpo:

```text
Hola, {{1}}. Somos Ecuador Vivo y hemos recibido tu solicitud de información para viajar a Ecuador.

Una persona de nuestro equipo local te escribirá por este chat para conocer tus planes y resolver tus dudas. Si quieres, puedes contarnos ya qué te gustaría vivir en el viaje.

Si prefieres no recibir mensajes nuestros por WhatsApp, responde BAJA.
```

`Ecuador Vivo` es la marca provisional de la demo (`brand.displayName`). Cámbiala por la definitiva de la agencia antes de registrar la plantilla en producción (#23).

**Nota sobre la categoría.** Es una respuesta a una solicitud que inició el viajero (formulario de la landing o de Lead Ads) y no promociona nada, así que encaja en `UTILITY`. Meta puede reclasificarla como `MARKETING` al revisarla; si lo hace, se acepta: el envío sigue siendo válido, cuesta más y exige que el viajero haya aceptado recibir mensajes por WhatsApp en el formulario (requisito de la lista de operación, #23).

### Registrarla en WhatsApp Manager

1. En el Administrador de WhatsApp de la cuenta de WhatsApp Business, abre **Plantillas de mensajes** → **Crear plantilla**.
2. Elige la categoría `Utilidad`, el nombre `bienvenida_lead` y el idioma `Español` (`es`).
3. Pega el cuerpo tal cual, con `{{1}}` como variable, y escribe `Ana` como ejemplo. Sin encabezado, pie ni botones.
4. Envíala a revisión y espera el estado **Activa**.
5. Comprueba que `instance.yaml` tiene `channels.whatsapp.templates.welcome` con el mismo `name` y `language`. Mientras la plantilla no esté activa, Meta rechaza los envíos y la tarea `whatsapp.welcome` los registra con el código de error de Meta.

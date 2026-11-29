// Parámetro de la plantilla de bienvenida de WhatsApp (docs/specs/006-whatsapp-ingesta.md, sección 3).

const LETTER = /\p{L}/u;

/**
 * Nombre de pila para la plantilla de bienvenida: la primera palabra de `contact.name`.
 * Usa `fallbackName` (de `templates.welcome`) si el nombre está vacío o su primera palabra
 * no tiene letras: p. ej. el teléfono E.164 que guarda un lead de WhatsApp sin nombre.
 */
export function welcomeFirstName(name: string | undefined, fallbackName: string): string {
  const first = name?.trim().split(/\s+/u)[0] ?? "";
  return LETTER.test(first) ? first : fallbackName.trim();
}

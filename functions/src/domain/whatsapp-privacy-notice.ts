// Texto del aviso de privacidad que recibe quien escribe primero por WhatsApp
// (docs/specs/006-whatsapp-ingesta.md, sección 4). El código no escribe ningún texto:
// el aviso sale del pack de mercado y el enlace, de la instancia.

/** Lo que se lee de la configuración resuelta para el aviso. */
export interface PrivacyNoticeSource {
  /** `marketPack.legalTexts.privacyNotice`. */
  privacyNotice: string;
  /** `brand.domain`: vacío en una instancia en `draft`. */
  domain: string;
  /** `marketPack.legalTexts.privacyPageSlug`: la página se publica en `/legal/<slug>`. */
  privacyPageSlug: string;
}

export interface WhatsappPrivacyNotice {
  /** Texto a enviar: el aviso y, si hay dominio, el enlace a la política. */
  text: string;
  /** Enlace a la política de privacidad, si la instancia tiene dominio. */
  url?: string;
  /** `no_privacy_url` si se envía sin enlace (sin `brand.domain`). */
  detail?: "no_privacy_url";
}

/** Separa el aviso del enlace: una línea en blanco. */
export const PRIVACY_NOTICE_URL_SEPARATOR = "\n\n";

/**
 * Construye el aviso: `privacyNotice` seguido de `https://{domain}/legal/{slug}`. Con
 * `domain` vacío, solo el aviso y `detail: "no_privacy_url"`.
 */
export function buildWhatsappPrivacyNotice(source: PrivacyNoticeSource): WhatsappPrivacyNotice {
  const notice = source.privacyNotice.trim();
  const domain = source.domain.trim();
  if (domain === "") return { text: notice, detail: "no_privacy_url" };
  const url = `https://${domain}/legal/${source.privacyPageSlug.trim()}`;
  return { text: `${notice}${PRIVACY_NOTICE_URL_SEPARATOR}${url}`, url };
}

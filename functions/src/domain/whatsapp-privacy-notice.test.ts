import { describe, expect, it } from "vitest";
import {
  buildWhatsappPrivacyNotice,
  PRIVACY_NOTICE_URL_SEPARATOR,
} from "./whatsapp-privacy-notice.js";

// Textos y dominio ficticios: en runtime salen del pack de mercado y de la instancia.
const NOTICE = "Aviso ficticio de privacidad para pruebas.";
const DOMAIN = "agencia.example.test";

describe("buildWhatsappPrivacyNotice", () => {
  it("aviso del pack seguido del enlace https://{domain}/legal/{slug}", () => {
    const url = `https://${DOMAIN}/legal/politica-test`;
    expect(
      buildWhatsappPrivacyNotice({
        privacyNotice: NOTICE,
        domain: DOMAIN,
        privacyPageSlug: "politica-test",
      }),
    ).toEqual({ text: `${NOTICE}${PRIVACY_NOTICE_URL_SEPARATOR}${url}`, url });
  });

  it.each(["", "   "])("sin dominio (%j) → solo el aviso y detail no_privacy_url", (domain) => {
    expect(
      buildWhatsappPrivacyNotice({ privacyNotice: NOTICE, domain, privacyPageSlug: "politica" }),
    ).toEqual({ text: NOTICE, detail: "no_privacy_url" });
  });

  it("recorta espacios del aviso y del dominio", () => {
    const result = buildWhatsappPrivacyNotice({
      privacyNotice: `  ${NOTICE}\n`,
      domain: ` ${DOMAIN} `,
      privacyPageSlug: "politica",
    });
    expect(result.text).toBe(
      `${NOTICE}${PRIVACY_NOTICE_URL_SEPARATOR}https://${DOMAIN}/legal/politica`,
    );
    expect(result.detail).toBeUndefined();
  });

  it("el texto sale entero de la configuración: otro aviso, otro texto", () => {
    const other = "Otro aviso ficticio.";
    expect(
      buildWhatsappPrivacyNotice({ privacyNotice: other, domain: "", privacyPageSlug: "x" }).text,
    ).toBe(other);
  });
});

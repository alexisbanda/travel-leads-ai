# ADR 0008 · Landings: contenido en git y generador por CLI, sin editor visual por ahora

- **Estado:** Aceptada
- **Fecha:** 2026-11-29
- **Decisores:** Tech lead

## Contexto

El generador de landings con IA (`pnpm instance:landing:generate`, #73) ya funciona: a partir de un brief crea el JSON de una landing en `instances/<id>/content/landings/`, validado contra los guardrails legales. La landing nace en `draft: true`, se le añaden medios reales y se publica con un PR. La pregunta es si hace falta una interfaz para que las agencias o los operadores creen landings sin usar el CLI ni git.

Restricciones:

- **Usuarios reales hoy:** el tech lead y el socio de marketing ([brief de producto](../product/BRIEF.md)). El piloto de `ec-es` necesita 2 landings.
- **Papeles:** el contenido y las campañas son del socio de marketing. La agencia receptiva aporta programas, precios orientativos y material real ([doc 00](../00-vision.md)).
- **Límite legal:** ninguna landing puede presentar precios cerrados, disponibilidad ni reservas (regla 2 de `AGENTS.md`). Hoy lo garantizan los guardrails del generador, las evals y la revisión del PR.
- **Arquitectura vigente:** cada instancia tiene su propio despliegue y la web se compila desde `generated/instance.json` y el contenido versionado ([ADR 0006](0006-motor-generico-instancias.md)). Firestore solo se usa desde el servidor (regla 4).
- **Lo que falta:** no hay despliegue automático ni vistas previas (épica #24), ni proyecto `dev` de `ec-es`.

## Opciones consideradas

1. **Seguir con el CLI y la revisión por PR.** Pros: ya funciona y no cuesta nada más. Historial, revisión, CI (guardrails, Lighthouse, `check-hardcoding`) y vuelta atrás vienen gratis con git. Contras: hace falta saber usar git y una terminal, así que solo el tech lead puede crear landings.
2. **Flujo guiado sobre GitHub, sin interfaz propia.** El brief se rellena en un formulario de issue o en un `workflow_dispatch`. Una GitHub Action ejecuta el generador y abre un PR con la landing en `draft` y una vista previa desplegada, y se aprueba en el PR. Pros: da autonomía a un operador que no programa, reutiliza toda la cadena de guardrails y cuesta poco. Contras: necesita vistas previas por PR (#24) y las credenciales del modelo en CI, y el operador necesita una cuenta de GitHub con acceso al repositorio.
3. **Panel interno de operador.** Una aplicación web con login donde el operador crea, edita y publica landings. Pros: la mejor experiencia para quien no es técnico. Contras: el contenido sale de git y pasa a Firestore o a un CMS, lo que exige login, permisos por instancia, reconstrucción y despliegue al guardar, y su propio historial y revisión. Choca con la regla 4 y con la compilación desde contenido versionado (ADR 0006). Es mucho trabajo para dos usuarios.
4. **Editor para las agencias.** Como la opción 3, pero abierto a cada agencia. Contras: además de los de la opción 3, saca la autoría del contenido del socio, que es quien responde de él en el mercado. Aumenta el riesgo de textos con precios cerrados o promesas de disponibilidad, y obliga a gestionar usuarios externos por instancia.

## Decisión

1. **Ahora: opción 1.** Las landings se generan con `pnpm instance:landing:generate`, viven como JSON en `instances/<id>/content/landings/` y se publican con un PR. El contenido sigue en git.
2. **Siguiente paso: opción 2**, solo cuando un operador que no usa git tenga que crear landings por su cuenta. Requiere antes las vistas previas por PR de la épica #24.
3. **Opción 3 aplazada.** Se reabre con un ADR nuevo si se cumple alguna de las condiciones de «Cuándo revisar».
4. **Opción 4 descartada.** Las agencias no escriben landings. Su participación es aportar programas y medios, y en su momento aprobar el resultado. Esa entrada encaja en la ingesta del catálogo (épica #22), no en un editor de landings.

## Consecuencias

- Positivas:
  - Ningún desarrollo de interfaz durante el piloto: el esfuerzo va a WhatsApp, medición y despliegue.
  - Toda landing pasa por los mismos guardrails, evals y revisión, sea quien sea quien la pida.
  - El contenido conserva historial y vuelta atrás, y la web sigue siendo estática y rápida.
- Negativas / deuda aceptada:
  - Mientras no exista la opción 2, el tech lead es el cuello de botella para crear y publicar landings.
  - La opción 2 añade a la épica #24 un requisito que hoy no figura en su alcance: una vista previa desplegada por PR que toque contenido de landings.
  - Para la opción 2, la clave del modelo tiene que estar disponible en CI como secreto del repositorio, con un límite de gasto.
- Cuándo revisar esta decisión:
  - Hay más de una instancia activa, o más de un socio u operador creando landings.
  - Un operador sin acceso a git necesita publicar landings sin pasar por el tech lead, y la opción 2 no le basta.
  - El ritmo pasa de unas pocas landings al mes por instancia, o se necesitan cambios de contenido en minutos (por ejemplo, ajustar una oferta en plena campaña).
  - Una agencia pide editar su contenido directamente. Antes de aceptar, se revisa el límite legal con el pack de mercado.

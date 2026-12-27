<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/html5.svg" alt="HTML No-Bundler" height="44" />
</p>

# Zero-Bundler HTML UI Host (`ui-html`)

Render complete server-driven admin panels without Vite, webpack, Node build pipelines, or SPA hydration. Backends render semantic HTML directly from the same authorized snapshot (`HtmlPanelRenderer` in PHP, Twig in Symfony, `HtmlPanelRendererNode` in Node/Bun, Django templates, or Jinja2 in Flask), enhanced progressively in the browser by the prebuilt `@ftpsofts/panel-suite-ui-html` script.

- **Package:** `@ftpsofts/panel-suite-ui-html` (prebuilt `dist/panel-suite-html.min.js` + `dist/panel-suite-html.css`)
- **Verified JS budget:** `<= 20 KiB` gzip (actual M2 measured bundle under budget)
- **Strict CSP:** Zero `eval()`, zero `new Function()`, nonce-compatible inline protection, and native HTML POST fallback when JS is disabled
- **Verified across all 7 backends:** Laravel, Symfony, Slim, WordPress, Django, Flask, Fastify
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + Zero-Bundler HTML Assets)

**1. Backend runtime package:** Install your chosen backend adapter from Packagist (`ftpsofts/panel-suite-adapter-{laravel,symfony,slim,wordpress}`), PyPI (`ftpsofts-panel-suite-{django,flask}`), or npm (`@ftpsofts/panel-suite-adapter-fastify`).

**2. HTML progressive-enhancement assets & optional CLI (no Vite/webpack/JS bundler needed):**
```bash
# Current RC (0.1.0-rc.1)
pnpm add @ftpsofts/panel-suite-ui-html@rc
npm i -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
pnpm add @ftpsofts/panel-suite-ui-html
npm i -g @ftpsofts/panel-suite-cli
```

## 1. How It Works

1. Your backend renders the initial document via `HtmlPanelRenderer::renderDocument(...)` (or framework equivalent).
2. `@ftpsofts/panel-suite-ui-html` intercepts `field.update` and form/table intents over `fetch()`, preserving cursor caret position, active IME composition, focus state, and scroll offset while applying patched HTML fragments cleanly.
3. No Redis or Docker is required for single-node SQLite deployments.

See a runnable zero-bundler server in [examples/html-nobundler-m2/index.php](../../examples/html-nobundler-m2/index.php).

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)

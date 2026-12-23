# Panel Suite — Getting Started & Clean Consumer Install Guide

This guide walks through installing Panel Suite cleanly into an empty directory or existing PHP, Node.js/TypeScript, or Python application without requiring Redis, Docker, or a Node bundler in HTML mode.

## 1. Prerequisites
- PHP `>= 8.4.1` (for Laravel, Symfony, Slim, or WordPress backends; SQLite included)
- Node.js `>= 24.15.0` & `pnpm` (or prebuilt `@panel-suite/ui-html` static assets for zero-bundler HTML mode)
- Python `>= 3.12` (for Django or Flask backends)

## 2. Quickstart (CLI Noninteractive & Dry-Run Safe)

Every scaffolding command refuses to overwrite existing user-modified files unless you inspect the diff and pass `--force`.

```bash panel-suite:doc-bash
node packages/cli/dist/bin.js init . --panel=ops --route-prefix=/ops-admin --ui-host=html --language=typescript --state-store=database
node packages/cli/dist/bin.js make:resource OrderItem . --language=typescript
node packages/cli/dist/bin.js make:page SystemHealth . --language=typescript
node packages/cli/dist/bin.js make:widget ActiveTenants . --kind=stats --language=typescript
node packages/cli/dist/bin.js manifest:sync .
node packages/cli/dist/bin.js manifest:check .
node packages/cli/dist/bin.js ai:context . --ide=cursor --force
node packages/cli/dist/bin.js ai:check .
node packages/cli/dist/bin.js doctor .
```

## 3. Zero-Bundler HTML Mode (No Redis, No Docker, No Node Bundler)
When `ui_host` is `"html"` and `state_store` is `"database"`, Panel Suite stores panel session instances, CAS revisions, idempotency keys, and outbox rows in SQLite/database tables and renders HTML via `HtmlPanelRenderer` enhanced by prebuilt `@panel-suite/ui-html` (`<= 20 KiB` gzip).

## 4. Non-Default Subpaths & Multiple Panels
Register multiple isolated `PanelDefinition` instances in `PanelRegistry` (`id: 'admin'` at `/panels/admin`, `id: 'partner'` at `/partner-portal`). Neither sessions, state stores, nor AI context files leak across panels.

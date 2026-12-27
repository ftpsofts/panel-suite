# Panel Suite — Getting Started & Clean Consumer Install Guide

This guide walks through installing Panel Suite cleanly into an empty directory or existing PHP, Node.js/TypeScript, or Python application without requiring Redis, Docker, or a Node bundler in HTML mode.

## 1. Prerequisites
- PHP `>= 8.4.1` (for Laravel, Symfony, Slim, or WordPress backends; SQLite included)
- Node.js `>= 24.15.0` & `pnpm` (or prebuilt `@ftpsofts/panel-suite-ui-html` static assets for zero-bundler HTML mode)
- Python `>= 3.12` (for Django or Flask backends)

## 2. Global CLI Installation (`panel-suite` / `psuite`)

Installing `@ftpsofts/panel-suite-cli` globally registers two identical commands: **`panel-suite`** and the short **`psuite`** alias.

```bash
# Current release candidate (0.1.0-rc.1)
npm install -g @ftpsofts/panel-suite-cli@rc
pnpm add -g @ftpsofts/panel-suite-cli@rc
bun add -g @ftpsofts/panel-suite-cli@rc

# Upcoming stable (0.1.x)
npm install -g @ftpsofts/panel-suite-cli
pnpm add -g @ftpsofts/panel-suite-cli
bun add -g @ftpsofts/panel-suite-cli
yarn global add @ftpsofts/panel-suite-cli
```

Install your **backend runtime package(s)** from your ecosystem's native registry (see [Package Registry Matrix](../../README.md#package-registry-matrix) for all stacks):

```bash
# PHP (Packagist) — RC vs stable
composer require ftpsofts/panel-suite-adapter-laravel:^0.1.0-rc.1   # stable: ^0.1

# Python (PyPI) — RC (PEP 440) vs stable
pip install --pre ftpsofts-panel-suite-django==0.1.0rc1             # stable: "ftpsofts-panel-suite-django>=0.1,<0.2"

# Node.js / Bun (npm) — RC vs stable
pnpm add @ftpsofts/panel-suite-adapter-fastify@rc                   # stable: @ftpsofts/panel-suite-adapter-fastify
```

Verify either binary works on your `PATH`:

```bash
psuite --version
panel-suite doctor
```

> **Framework-native CLI notes:**
> - **PHP (Laravel / Symfony):** Pair global `psuite` scaffolding with native `php artisan ...` or `php bin/console ...` framework commands.
> - **Python (Django / Flask):** Pair global `psuite` scaffolding with native `python manage.py panel_suite_doctor` (Django) or `flask panel-suite doctor` (Flask).
> - **From this monorepo checkout:** Invoke `node packages/cli/dist/bin.js <command>` directly without publishing or overwriting global installs.

## 3. Quickstart (CLI Noninteractive & Dry-Run Safe)

Every scaffolding command refuses to overwrite existing user-modified files unless you inspect the diff and pass `--force` (both `psuite` and `panel-suite` work interchangeably).

```bash panel-suite:doc-bash
psuite init . --panel=ops --route-prefix=/ops-admin --ui-host=html --language=typescript --state-store=database
psuite make:resource OrderItem . --language=typescript
psuite make:page SystemHealth . --language=typescript
psuite make:widget ActiveTenants . --kind=stats --language=typescript
psuite manifest:sync .
psuite manifest:check .
psuite ai:context . --ide=cursor --force
psuite ai:check .
psuite doctor .
```

## 4. Updating the CLI

Use `psuite update` (or `panel-suite update`) to update the `@ftpsofts/panel-suite-cli` binary itself cleanly through your detected package manager (`npm`, `pnpm`, `yarn`, or `bun`)—no `curl | sh` scripts are ever executed.

```bash
# Check whether a newer CLI release is available (no changes)
psuite update --check

# Preview the exact package manager command without executing
psuite update --dry-run

# Update to the latest release (or pin an exact SemVer release)
psuite update
psuite update --version 0.2.0
```

Manual package-manager global updates are equally supported:

```bash
npm install -g @ftpsofts/panel-suite-cli@latest
pnpm add -g @ftpsofts/panel-suite-cli@latest
bun add -g @ftpsofts/panel-suite-cli@latest
yarn global add @ftpsofts/panel-suite-cli@latest
```

> **`psuite update` vs `psuite upgrade`:**
> - **`psuite update`** updates the global **`@ftpsofts/panel-suite-cli` binary** (`panel-suite` and `psuite`).
> - **`psuite upgrade`** reconciles **your project's** `config/panel-suite.json`, manifests, and AI context after upgrading project dependencies.

## 5. Zero-Bundler HTML Mode (No Redis, No Docker, No Node Bundler)
When `ui_host` is `"html"` and `state_store` is `"database"`, Panel Suite stores panel session instances, CAS revisions, idempotency keys, and outbox rows in SQLite/database tables and renders HTML via `HtmlPanelRenderer` enhanced by prebuilt `@ftpsofts/panel-suite-ui-html` (`<= 20 KiB` gzip).

## 6. Non-Default Subpaths & Multiple Panels
Register multiple isolated `PanelDefinition` instances in `PanelRegistry` (`id: 'admin'` at `/panels/admin`, `id: 'partner'` at `/partner-portal`). Neither sessions, state stores, nor AI context files leak across panels.

#!/usr/bin/env bash
set -euo pipefail

# Repeatable bootstrap script to create read-only public Packagist mirror repos
# under github.com/ftpsofts for all 11 PHP Composer packages.
# Requires: gh CLI authenticated with repo creation permission under `ftpsofts`.

ORG="${PANEL_SUITE_GH_ORG:-ftpsofts}"

declare -a PACKAGES=(
  "adapter-laravel|Laravel HTTP, CSRF, Auth, Tenancy, and Octane/OpenSwoole adapter for Panel Suite (read-only mirror).|MIT"
  "adapter-slim|Slim 4 PSR-7/PSR-15 middleware and native HTML adapter for Panel Suite (read-only mirror).|MIT"
  "adapter-symfony|Symfony FrameworkBundle, Security Voter, CSRF, and Twig adapter for Panel Suite (read-only mirror).|MIT"
  "adapter-wordpress|WordPress Admin, REST, wpdb persistence, and Multisite adapter for Panel Suite (read-only mirror, GPL-2.0-or-later).|GPL-2.0-or-later"
  "backend-php-core|Framework-agnostic PHP core for Panel Suite protocol and schemas (read-only mirror).|MIT"
  "persistence-doctrine|Doctrine ORM and DBAL persistence adapter for Panel Suite (read-only mirror).|MIT"
  "persistence-eloquent|Eloquent persistence adapter for Panel Suite (read-only mirror).|MIT"
  "persistence-pdo|Lightweight PDO persistence adapter for Panel Suite (read-only mirror).|MIT"
  "render-html-php|Native PHP HTML template renderer for Panel Suite (read-only mirror).|MIT"
  "state-database|Database/SQLite CAS state store and idempotency ledger for Panel Suite (read-only mirror).|MIT"
  "state-redis|Redis distributed state store and lock adapter for Panel Suite (read-only mirror).|MIT"
)

for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r pkg desc license <<< "$entry"
  repo="${ORG}/panel-suite-${pkg}"
  if gh repo view "$repo" >/dev/null 2>&1; then
    echo "Exists: https://github.com/${repo} (${license})"
  else
    echo "Creating: https://github.com/${repo} (${license})"
    gh repo create "$repo" \
      --public \
      --description "$desc" \
      --homepage "https://github.com/${ORG}/panel-suite" \
      --disable-issues \
      --disable-wiki
  fi
  gh api -X PATCH "repos/${repo}" \
    -f has_issues=false \
    -f has_wiki=false \
    -f has_projects=false \
    >/dev/null
done

echo ""
echo "Done. All ${#PACKAGES[@]} PHP mirror repos ready under https://github.com/${ORG}/panel-suite-*"
echo "Next: push main / v* tag to trigger .github/workflows/split-php-packages.yml, then submit each URL on https://packagist.org/packages/submit"

<?php

declare(strict_types=1);

namespace PanelSuite\RenderHtml;

use Symfony\Component\HtmlSanitizer\HtmlSanitizer;
use Symfony\Component\HtmlSanitizer\HtmlSanitizerConfig;

/**
 * Native PHP HTML template renderer consuming the exact authorized JSON view model (PRD §2 & §5).
 * Enforces contextual HTML escaping, URL scheme sanitization, allowlisted rich-text sanitization,
 * non-root subpath asset URLs, CSP nonces, CSRF tokens, and progressive enhancement attributes.
 */
final class HtmlPanelRenderer
{
    private HtmlSanitizer $sanitizer;

    public function __construct(?HtmlSanitizer $sanitizer = null)
    {
        $this->sanitizer = $sanitizer ?? new HtmlSanitizer(
            (new HtmlSanitizerConfig)
                ->allowSafeElements()
                ->allowRelativeLinks()
                ->allowRelativeMedias()
                ->dropAttribute('id', '*')
                ->allowAttribute('class', allowedElements: '*')
                ->withMaxInputLength(500_000),
        );
    }

    public static function e(string $value): string
    {
        return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }

    public static function sanitizeUrl(?string $url): ?string
    {
        if ($url === null || $url === '') {
            return null;
        }
        $decoded = html_entity_decode($url, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (preg_match('/[\x00-\x20\x7F]/', $decoded) === 1) {
            return null;
        }
        if (str_starts_with($decoded, '/') && ! str_starts_with($decoded, '//')) {
            return $url;
        }
        $scheme = parse_url($decoded, PHP_URL_SCHEME);
        if (is_string($scheme) && in_array(strtolower($scheme), ['http', 'https'], true)) {
            return $url;
        }

        return null;
    }

    public function sanitizeRichHtml(string $html): string
    {
        return $this->sanitizer->sanitize($html);
    }

    /**
     * @param  array<string, mixed>  $envelope  Authorized IntentResponse envelope from PanelDispatcher
     * @param  array{
     *   basePath?: string,
     *   assetBaseUrl?: string,
     *   csrfToken?: string,
     *   cspNonce?: string,
     *   user?: string,
     *   tenant?: string,
     *   locale?: string,
     *   bannerHtml?: string,
     * }  $options
     */
    public function renderDocument(array $envelope, array $options = []): string
    {
        $basePath = rtrim((string) ($options['basePath'] ?? ''), '/');
        $assetBase = rtrim((string) ($options['assetBaseUrl'] ?? ($basePath . '/assets')), '/');
        $nonce = (string) ($options['cspNonce'] ?? '');
        $nonceAttr = $nonce !== '' ? ' nonce="' . self::e($nonce) . '"' : '';
        $snap = is_array($envelope['snapshot'] ?? null) ? $envelope['snapshot'] : [];
        $brand = (string) ($snap['panel']['brand_name'] ?? 'Panel Suite');
        $title = $brand . ' — ' . (string) ($snap['resource']['plural_label'] ?? 'Panel');

        $fragment = $this->renderPanelFragment($envelope, $options);

        return "<!doctype html>\n<html lang=\"" . self::e((string) ($snap['panel']['locale'] ?? 'en')) . "\">\n"
            . "<head>\n"
            . "  <meta charset=\"UTF-8\">\n"
            . "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n"
            . '  <title>' . self::e($title) . "</title>\n"
            . '  <link rel="stylesheet" href="' . self::e($assetBase . '/panel-suite-html.css') . '"' . $nonceAttr . ">\n"
            . "</head>\n"
            . "<body>\n"
            . $fragment . "\n"
            . '  <script src="' . self::e($assetBase . '/panel-suite-html.min.js') . '"' . $nonceAttr . " defer></script>\n"
            . "</body>\n</html>\n";
    }

    /**
     * @param  array<string, mixed>  $envelope
     * @param  array<string, mixed>  $options
     */
    public function renderPanelFragment(array $envelope, array $options = []): string
    {
        $basePath = rtrim((string) ($options['basePath'] ?? ''), '/');
        $csrfToken = (string) ($options['csrfToken'] ?? '');
        $user = (string) ($options['user'] ?? ($envelope['snapshot']['panel']['actor']['id'] ?? 'u-admin'));
        $tenantSlug = (string) ($options['tenant'] ?? ($envelope['snapshot']['panel']['tenant']['slug'] ?? 'acme-north'));
        $locale = (string) ($options['locale'] ?? ($envelope['snapshot']['panel']['locale'] ?? 'en-US'));

        $snap = is_array($envelope['snapshot'] ?? null) ? $envelope['snapshot'] : [];
        $panelId = (string) ($snap['panel']['id'] ?? 'admin');
        $instanceId = (string) ($envelope['instance_id'] ?? '');
        $revision = (int) ($envelope['revision'] ?? 0);
        $schemaVersion = (string) ($envelope['schema_definition_version'] ?? '1.0.0');

        $validationErrors = is_array($envelope['validation_errors'] ?? null) ? $envelope['validation_errors'] : [];
        $effects = is_array($envelope['effects'] ?? null) ? $envelope['effects'] : [];
        $error = is_array($envelope['error'] ?? null) ? $envelope['error'] : null;

        $queryPrefix = 'user=' . rawurlencode($user) . '&tenant=' . rawurlencode($tenantSlug) . '&locale=' . rawurlencode($locale);

        $html = '<div id="ps-html-root" class="ps-shell"'
            . ' data-ps-panel="' . self::e($panelId) . '"'
            . ' data-ps-instance="' . self::e($instanceId) . '"'
            . ' data-ps-revision="' . $revision . '"'
            . ' data-ps-schema-version="' . self::e($schemaVersion) . '"'
            . ' data-ps-base-path="' . self::e($basePath) . '"'
            . ' data-ps-csrf="' . self::e($csrfToken) . '"'
            . ' data-ps-user="' . self::e($user) . '"'
            . ' data-ps-tenant="' . self::e($tenantSlug) . '"'
            . ' data-ps-locale="' . self::e($locale) . '"'
            . '>';

        // Sidebar
        $brand = (string) ($snap['panel']['brand_name'] ?? 'Panel Suite');
        $html .= '<aside class="ps-sidebar" aria-label="Primary navigation">';
        $html .= '<div class="ps-brand" data-testid="panel-brand">' . self::e($brand) . '</div>';

        // Tenant switcher form (native GET works even without JS)
        $html .= '<form method="GET" action="' . self::e($basePath . '/') . '" class="ps-tenant-switcher">';
        $html .= '<input type="hidden" name="user" value="' . self::e($user) . '">';
        $html .= '<input type="hidden" name="locale" value="' . self::e($locale) . '">';
        $html .= '<input type="hidden" name="route" value="customers.list">';
        $html .= '<label for="ps-tenant-select">Tenant</label>';
        $html .= '<select id="ps-tenant-select" name="tenant" data-testid="tenant-switcher" data-ps-nav-select="tenant">';
        foreach (['acme-north' => 'Acme North', 'beta-south' => 'Beta South'] as $slug => $label) {
            $sel = $slug === $tenantSlug ? ' selected' : '';
            $html .= '<option value="' . self::e($slug) . '"' . $sel . '>' . self::e($label) . '</option>';
        }
        $html .= '</select>';
        $html .= '<noscript><button type="submit">Switch</button></noscript>';
        $html .= '</form>';

        // Navigation links
        $html .= '<nav class="ps-nav">';
        foreach ($snap['navigation'] ?? [] as $item) {
            $slug = (string) ($item['slug'] ?? '');
            $label = (string) ($item['label'] ?? '');
            $routeId = (string) ($item['route_id'] ?? '');
            $active = (bool) ($item['active'] ?? false);
            $href = $basePath . '/?' . $queryPrefix . '&route=' . rawurlencode($routeId);
            $cls = $active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item';
            $cur = $active ? ' aria-current="page"' : '';
            $html .= '<a href="' . self::e($href) . '" class="' . $cls . '" data-testid="nav-' . self::e($slug) . '"' . $cur . '>'
                . self::e($label) . '</a>';
        }
        $html .= '</nav></aside>';

        // Main panel area
        $html .= '<main class="ps-main" tabindex="-1">';

        if (is_string($options['bannerHtml'] ?? null) && $options['bannerHtml'] !== '') {
            $html .= '<div class="ps-banner" data-testid="sanitized-banner">'
                . $this->sanitizeRichHtml($options['bannerHtml'])
                . '</div>';
        }

        if ($error !== null) {
            $html .= '<div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner">'
                . '<strong>' . self::e((string) ($error['code'] ?? 'ERROR')) . ':</strong> '
                . self::e((string) ($error['message'] ?? 'Request failed'))
                . '</div>';
        }

        $toasts = array_values(array_filter($effects, static fn (array $ef): bool => ($ef['type'] ?? '') === 'toast'));
        if ($toasts !== []) {
            $html .= '<div class="ps-toasts" aria-live="polite" data-testid="toast-list">';
            foreach ($toasts as $t) {
                $html .= '<div class="ps-toast" data-ps-key="' . self::e((string) ($t['effect_id'] ?? '')) . '">'
                    . self::e((string) ($t['payload']['title'] ?? 'Done'))
                    . '</div>';
            }
            $html .= '</div>';
        }

        $mode = (string) ($snap['resource']['mode'] ?? 'page');
        if (! is_array($snap['resource'] ?? null)) {
            $pageLabel = (string) ($snap['page']['label'] ?? ($snap['widget']['label'] ?? 'Dashboard'));
            $html .= '<section class="ps-card" data-testid="page-view"><h2>' . self::e($pageLabel) . '</h2>';
            if (is_array($snap['widget'] ?? null)) {
                $html .= '<div data-testid="widget-' . self::e((string) ($snap['widget']['id'] ?? 'widget')) . '">'
                    . self::e(json_encode($snap['widget']['data'] ?? [], JSON_UNESCAPED_SLASHES) ?: '{}')
                    . '</div>';
            }
            foreach ($snap['widgets'] ?? [] as $w) {
                if (is_array($w)) {
                    $html .= '<div data-testid="widget-' . self::e((string) ($w['id'] ?? 'widget')) . '">'
                        . '<strong>' . self::e((string) ($w['label'] ?? '')) . '</strong> '
                        . self::e(json_encode($w['data'] ?? [], JSON_UNESCAPED_SLASHES) ?: '{}')
                        . '</div>';
                }
            }
            $html .= '</section>';
        } elseif ($mode === 'list' && is_array($snap['table'] ?? null)) {
            $html .= $this->renderTable($snap, $basePath, $queryPrefix);
        } else {
            $html .= $this->renderForm($snap, $basePath, $queryPrefix, $csrfToken, $instanceId, $revision, $validationErrors, $user, $tenantSlug, $locale);
        }

        $html .= '</main></div>';

        return $html;
    }

    /**
     * @param  array<string, mixed>  $snap
     */
    private function renderTable(array $snap, string $basePath, string $queryPrefix): string
    {
        $slug = (string) ($snap['resource']['slug'] ?? 'customers');
        $canCreate = (bool) ($snap['resource']['can_create'] ?? false);
        $table = $snap['table'];
        $columns = is_array($table['columns'] ?? null) ? $table['columns'] : [];
        $rows = is_array($table['rows'] ?? null) ? $table['rows'] : [];
        $query = is_array($table['query'] ?? null) ? $table['query'] : [];
        $search = (string) ($query['search'] ?? '');
        $sort = (string) ($query['sort'] ?? 'id');
        $dir = (string) ($query['direction'] ?? 'asc');
        $total = (int) ($table['total'] ?? 0);

        $html = '<section class="ps-card" data-testid="table-view">';
        $html .= '<div class="ps-toolbar">';
        $html .= '<form method="GET" action="' . self::e($basePath . '/') . '" class="ps-search-form" data-ps-search-form="1">';
        $html .= '<input type="search" name="search" aria-label="Search records" data-testid="table-search" data-ps-key="table-search" value="' . self::e($search) . '" placeholder="Search...">';
        $html .= '<button type="submit" class="ps-btn-secondary">Search</button>';
        $html .= '</form>';
        if ($canCreate) {
            $createHref = $basePath . '/?' . $queryPrefix . '&route=' . rawurlencode("{$slug}.create");
            $html .= '<a href="' . self::e($createHref) . '" class="ps-btn-primary" data-testid="btn-create">New Record</a>';
        }
        $html .= '</div>';

        $html .= '<table class="ps-table"><thead><tr>';
        foreach ($columns as $col) {
            $colName = (string) ($col['name'] ?? '');
            $colLabel = (string) ($col['label'] ?? '');
            $sortable = (bool) ($col['sortable'] ?? false);
            $nextDir = ($sort === $colName && $dir === 'asc') ? 'desc' : 'asc';
            $arrow = $sort === $colName ? ($dir === 'asc' ? ' ↑' : ' ↓') : '';
            if ($sortable) {
                $html .= '<th><button type="button" class="ps-sort-btn" data-ps-sort="' . self::e($colName) . '" data-ps-direction="' . self::e($nextDir) . '">'
                    . self::e($colLabel . $arrow) . '</button></th>';
            } else {
                $html .= '<th>' . self::e($colLabel) . '</th>';
            }
        }
        $html .= '<th>Actions</th></tr></thead><tbody>';

        if ($rows === []) {
            $html .= '<tr><td colspan="' . (count($columns) + 1) . '" data-testid="empty-state">No records found.</td></tr>';
        } else {
            foreach ($rows as $row) {
                $rowId = (string) ($row['id'] ?? '');
                $html .= '<tr data-testid="row-' . self::e($rowId) . '" data-ps-key="row-' . self::e($rowId) . '">';
                foreach ($columns as $col) {
                    $colName = (string) ($col['name'] ?? '');
                    // Render canonical server-formatted display text verbatim (PRD §4)
                    $display = (string) ($row['cells'][$colName]['display'] ?? '');
                    $html .= '<td data-testid="cell-' . self::e($rowId . '-' . $colName) . '">' . self::e($display) . '</td>';
                }
                $html .= '<td class="ps-row-actions">';
                if ((bool) ($row['can_edit'] ?? false)) {
                    $editHref = $basePath . '/?' . $queryPrefix . '&route=' . rawurlencode("{$slug}.edit") . '&record_id=' . rawurlencode($rowId);
                    $html .= '<a href="' . self::e($editHref) . '" class="ps-btn-secondary" data-testid="edit-' . self::e($rowId) . '">Edit</a>';
                }
                $html .= '</td></tr>';
            }
        }

        $html .= '</tbody></table>';
        $html .= '<div class="ps-table-footer" data-testid="table-total">Total: ' . $total . '</div>';
        $html .= '</section>';

        return $html;
    }

    /**
     * @param  array<string, mixed>  $snap
     * @param  array<string, list<string>>  $validationErrors
     */
    private function renderForm(
        array $snap,
        string $basePath,
        string $queryPrefix,
        string $csrfToken,
        string $instanceId,
        int $revision,
        array $validationErrors,
        string $user,
        string $tenantSlug,
        string $locale,
    ): string {
        $slug = (string) ($snap['resource']['slug'] ?? 'customers');
        $label = (string) ($snap['resource']['label'] ?? 'Record');
        $mode = (string) ($snap['resource']['mode'] ?? 'create');
        $recordId = $snap['resource']['record_id'] ?? null;
        $canDelete = (bool) ($snap['resource']['can_delete'] ?? false);
        $fields = is_array($snap['fields'] ?? null) ? $snap['fields'] : [];
        $schema = is_array($snap['schema'] ?? null) ? $snap['schema'] : [];

        $heading = match ($mode) {
            'create' => "Create {$label}",
            'view' => "View {$label}",
            default => "Edit {$label}",
        };

        $actionTarget = $mode === 'create' ? 'page/actions/create' : 'page/actions/save';
        $postUrl = $basePath . '/html/submit';
        $cancelHref = $basePath . '/?' . $queryPrefix . '&route=' . rawurlencode("{$slug}.list");

        $html = '<form method="POST" action="' . self::e($postUrl) . '" class="ps-card ps-form" data-testid="resource-form" data-ps-form="1" data-ps-action="' . self::e($actionTarget) . '">';
        $html .= '<input type="hidden" name="_csrf" value="' . self::e($csrfToken) . '">';
        $html .= '<input type="hidden" name="_instance_id" value="' . self::e($instanceId) . '">';
        $html .= '<input type="hidden" name="_revision" value="' . $revision . '">';
        $html .= '<input type="hidden" name="_target_id" value="' . self::e($actionTarget) . '">';
        $html .= '<input type="hidden" name="_user" value="' . self::e($user) . '">';
        $html .= '<input type="hidden" name="_tenant" value="' . self::e($tenantSlug) . '">';
        $html .= '<input type="hidden" name="_locale" value="' . self::e($locale) . '">';
        if (is_string($recordId) && $recordId !== '') {
            $html .= '<input type="hidden" name="_record_id" value="' . self::e($recordId) . '">';
        }

        $html .= '<h2>' . self::e($heading) . '</h2>';
        $html .= '<div class="ps-form-fields">';

        foreach ($schema as $node) {
            $nodeId = (string) ($node['node_id'] ?? '');
            $name = (string) ($node['name'] ?? '');
            $fLabel = (string) ($node['label'] ?? $name);
            $type = (string) ($node['type'] ?? 'text');
            $required = (bool) ($node['required'] ?? false);
            $readonly = (bool) ($node['readonly'] ?? false);
            $live = (bool) ($node['live'] ?? false);
            $masked = (bool) ($node['masked'] ?? false);
            $options = is_array($node['options'] ?? null) ? $node['options'] : [];
            $formatted = is_array($node['formatted'] ?? null) ? $node['formatted'] : [];
            $val = $fields[$nodeId] ?? ($formatted['raw'] ?? '');
            $strVal = is_scalar($val) ? (string) $val : '';
            $inputId = 'field-' . $name;

            $html .= '<div class="ps-field" data-testid="field-wrap-' . self::e($name) . '" data-ps-wrap="' . self::e($nodeId) . '">';
            $html .= '<label for="' . self::e($inputId) . '">' . self::e($fLabel)
                . ($required ? ' <span aria-hidden="true">*</span>' : '') . '</label>';

            $liveAttr = $live ? ' data-ps-live="1"' : '';
            $roAttr = $readonly ? ' readonly disabled' : '';

            if ($masked) {
                $html .= '<div id="' . self::e($inputId) . '" class="ps-masked-val" data-testid="masked-' . self::e($name) . '">'
                    . self::e((string) ($formatted['display'] ?? '')) . '</div>';
            } elseif ($type === 'select') {
                $html .= '<select id="' . self::e($inputId) . '" name="data[' . self::e($name) . ']" data-testid="input-' . self::e($name) . '" data-ps-node="' . self::e($nodeId) . '"' . $liveAttr . ($readonly ? ' disabled' : '') . '>';
                $html .= '<option value="">Select...</option>';
                foreach ($options as $optVal => $optLabel) {
                    $sel = (string) $optVal === $strVal ? ' selected' : '';
                    $html .= '<option value="' . self::e((string) $optVal) . '"' . $sel . '>' . self::e((string) $optLabel) . '</option>';
                }
                $html .= '</select>';
            } elseif ($type === 'textarea') {
                $html .= '<textarea id="' . self::e($inputId) . '" name="data[' . self::e($name) . ']" data-testid="input-' . self::e($name) . '" data-ps-node="' . self::e($nodeId) . '"' . $liveAttr . $roAttr . '>'
                    . self::e($strVal) . '</textarea>';
            } else {
                $inputType = match ($type) {
                    'email' => 'email',
                    'date' => 'date',
                    default => 'text',
                };
                $html .= '<input id="' . self::e($inputId) . '" type="' . $inputType . '" name="data[' . self::e($name) . ']" data-testid="input-' . self::e($name) . '" data-ps-node="' . self::e($nodeId) . '" value="' . self::e($strVal) . '"' . $liveAttr . $roAttr . '>';
            }

            if ($type === 'decimal' && isset($formatted['display']) && $formatted['display'] !== '') {
                $html .= '<div class="ps-helper" data-testid="display-hint-' . self::e($name) . '">Formatted: '
                    . self::e((string) $formatted['display']) . '</div>';
            }

            $errs = $validationErrors["data.{$name}"] ?? [];
            if ($errs !== []) {
                $html .= '<div class="ps-field-errors" role="alert" data-testid="error-' . self::e($name) . '">';
                foreach ($errs as $err) {
                    $html .= '<div>' . self::e((string) $err) . '</div>';
                }
                $html .= '</div>';
            }

            $html .= '</div>';
        }

        $html .= '</div>';
        $html .= '<div class="ps-form-actions">';
        if ($mode !== 'view') {
            $btnLabel = $mode === 'create' ? 'Create' : 'Save Changes';
            $html .= '<button type="submit" class="ps-btn-primary" data-testid="btn-save">' . $btnLabel . '</button>';
        }
        $html .= '<a href="' . self::e($cancelHref) . '" class="ps-btn-secondary" data-testid="btn-cancel">Back</a>';
        if ($mode === 'edit' && $canDelete) {
            $html .= '<button type="submit" formaction="' . self::e($basePath . '/html/delete') . '" class="ps-btn-danger" data-testid="btn-delete">Delete</button>';
        }
        $html .= '</div></form>';

        return $html;
    }
}

<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\View;

use Twig\Environment;
use Twig\Loader\ArrayLoader;

/**
 * Native Twig 3 HTML renderer consuming strictly the authorized view-model envelope.
 * Auto-escapes all outputs and emits progressive enhancement attributes matching @ftpsofts/panel-suite-ui-html.
 */
final class TwigHtmlPanelRenderer
{
    private Environment $twig;

    public function __construct(?Environment $twig = null)
    {
        if ($twig !== null) {
            $this->twig = $twig;

            return;
        }

        $loader = new ArrayLoader([
            'document.html.twig' => <<<'TWIG'
<!doctype html>
<html lang="{{ snap.panel.locale|default('en') }}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{ snap.panel.brand_name|default('Panel Suite') }} — {{ snap.resource.plural_label|default('Panel') }}</title>
  <link rel="stylesheet" href="{{ asset_base }}/panel-suite-html.css"{% if csp_nonce %} nonce="{{ csp_nonce }}"{% endif %}>
</head>
<body>
{{ include('fragment.html.twig') }}
  <script src="{{ asset_base }}/panel-suite-html.min.js"{% if csp_nonce %} nonce="{{ csp_nonce }}"{% endif %} defer></script>
</body>
</html>
TWIG,
            'fragment.html.twig' => <<<'TWIG'
<div id="ps-html-root" class="ps-shell" data-ps-root="1" data-ps-base-path="{{ base_path }}" data-ps-panel="{{ snap.panel.id|default('admin') }}" data-ps-instance="{{ envelope.instance_id|default('') }}" data-ps-revision="{{ envelope.revision|default(1) }}" data-ps-route="{{ snap.route_id|default('customers.list') }}" data-ps-csrf="{{ csrf_token }}" data-ps-user="{{ user }}" data-ps-tenant="{{ tenant }}" data-ps-locale="{{ locale }}">
<aside class="ps-sidebar" aria-label="Panel Navigation">
  <div class="ps-brand">{{ snap.panel.brand_name|default('Panel Suite') }}</div>
  <nav><ul class="ps-nav-list">
    {% for item in snap.navigation|default([]) %}
      <li><a class="ps-nav-link" href="{{ base_path }}/?user={{ user|url_encode }}&amp;tenant={{ tenant|url_encode }}&amp;locale={{ locale|url_encode }}&amp;route={{ item.route_id|url_encode }}" data-ps-nav="{{ item.route_id }}">{{ item.label }}</a></li>
    {% endfor %}
  </ul></nav>
</aside>
<main class="ps-main">
  {% if envelope.error is defined and envelope.error %}
    <div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>{{ envelope.error.code }}:</strong> {{ envelope.error.message }}</div>
  {% endif %}
  {% for eff in envelope.effects|default([]) %}
    {% if eff.type == 'toast' %}
      <div class="ps-alert ps-alert-{{ eff.payload.status|default('info') }}" role="status" data-testid="toast-banner">{{ eff.payload.title|default('') }}</div>
    {% endif %}
  {% endfor %}
  {% if snap.page is defined and snap.page %}
    <section data-testid="page-view">
      <header class="ps-header"><h1>{{ snap.page.label|default('Dashboard') }}</h1></header>
      {% if snap.widgets is defined and snap.widgets %}
        <div class="ps-widgets-grid">
          {% for w in snap.widgets %}
            <article class="ps-widget-card" data-testid="widget-{{ w.id }}"><strong>{{ w.label }}</strong><span> ({{ w.kind }})</span></article>
          {% endfor %}
        </div>
      {% endif %}
    </section>
  {% endif %}
  {% if snap.table is defined and snap.table and snap.resource %}
    <section data-testid="table-view">
      <header class="ps-header">
        <h1>{{ snap.resource.plural_label }}</h1>
        <a class="ps-btn ps-btn-primary" href="{{ base_path }}/?user={{ user|url_encode }}&amp;tenant={{ tenant|url_encode }}&amp;locale={{ locale|url_encode }}&amp;route={{ (snap.resource.slug ~ '.create')|url_encode }}" data-testid="create-link">New {{ snap.resource.label }}</a>
      </header>
      <table class="ps-table">
        <thead><tr>{% for c in snap.table.columns %}<th scope="col">{{ c.label }}</th>{% endfor %}<th scope="col">Actions</th></tr></thead>
        <tbody>
          {% for r in snap.table.rows %}
            <tr data-row-id="{{ r.id }}">
              {% for c in snap.table.columns %}
                {% set cell = r.cells[c.name]|default({}) %}
                <td data-testid="cell-{{ r.id }}-{{ c.name }}">{{ cell.display|default('') }}</td>
              {% endfor %}
              <td><a href="{{ base_path }}/?user={{ user|url_encode }}&amp;tenant={{ tenant|url_encode }}&amp;locale={{ locale|url_encode }}&amp;route={{ (snap.resource.slug ~ '.edit')|url_encode }}&amp;record_id={{ r.id|url_encode }}">Edit</a></td>
            </tr>
          {% endfor %}
        </tbody>
      </table>
    </section>
  {% endif %}
  {% if snap.schema is defined and snap.schema|length > 0 and snap.resource %}
    {% set mode = snap.resource.mode|default('edit') %}
    {% set target_id = mode == 'create' ? 'page/actions/create' : 'page/actions/save' %}
    <section data-testid="form-view">
      <header class="ps-header"><h1>{{ mode == 'create' ? 'Create' : 'Edit' }} {{ snap.resource.label }}</h1></header>
      <form method="post" action="{{ base_path }}/html/submit" data-ps-form="1" data-ps-action="{{ target_id }}">
        <input type="hidden" name="_csrf" value="{{ csrf_token }}">
        <input type="hidden" name="_user" value="{{ user }}">
        <input type="hidden" name="_tenant" value="{{ tenant }}">
        <input type="hidden" name="_locale" value="{{ locale }}">
        <input type="hidden" name="_instance_id" value="{{ envelope.instance_id|default('') }}">
        <input type="hidden" name="_revision" value="{{ envelope.revision|default(1) }}">
        <input type="hidden" name="_target_id" value="{{ target_id }}">
        {% for node in snap.schema %}
          {% if node.type != 'repeater' and node.type != 'richtext' %}
            {% set fname = node.name %}
            {% set nid = node.node_id %}
            {% set fval = snap.fields[nid] is defined and snap.fields[nid] is not null ? snap.fields[nid] : (node.formatted.raw|default('')) %}
            <div class="ps-field" data-ps-node="{{ nid }}">
              <label for="field-{{ fname }}">{{ node.label }}</label>
              {% if node.options is iterable %}
                <select id="field-{{ fname }}" name="data[{{ fname }}]" data-testid="input-{{ fname }}" data-ps-node="{{ nid }}" data-ps-live="{{ node.live ? '1' : '0' }}">
                  {% for ov, ol in node.options %}
                    <option value="{{ ov }}"{% if (fval ~ '') == (ov ~ '') %} selected{% endif %}>{{ ol }}</option>
                  {% endfor %}
                </select>
              {% else %}
                <input id="field-{{ fname }}" type="text" name="data[{{ fname }}]" data-testid="input-{{ fname }}" value="{{ fval }}" data-ps-node="{{ nid }}"{% if node.readonly %} readonly{% endif %}>
              {% endif %}
              {% if envelope.validation_errors['data.' ~ fname] is defined %}
                <div class="ps-error">{{ envelope.validation_errors['data.' ~ fname]|join('; ') }}</div>
              {% endif %}
            </div>
          {% endif %}
        {% endfor %}
        <button type="submit" class="ps-btn ps-btn-primary" data-testid="btn-save">Save</button>
      </form>
    </section>
  {% endif %}
</main>
</div>
TWIG,
        ]);

        $this->twig = new Environment($loader, ['autoescape' => 'html', 'strict_variables' => false]);
    }

    /**
     * @param  array<string, mixed>  $envelope
     * @param  array<string, mixed>  $options
     */
    public function renderDocument(array $envelope, array $options = []): string
    {
        return $this->twig->render('document.html.twig', $this->templateVars($envelope, $options));
    }

    /**
     * @param  array<string, mixed>  $envelope
     * @param  array<string, mixed>  $options
     */
    public function renderPanelFragment(array $envelope, array $options = []): string
    {
        return $this->twig->render('fragment.html.twig', $this->templateVars($envelope, $options));
    }

    /**
     * @param  array<string, mixed>  $envelope
     * @param  array<string, mixed>  $options
     * @return array<string, mixed>
     */
    private function templateVars(array $envelope, array $options): array
    {
        $basePath = rtrim((string) ($options['basePath'] ?? ''), '/');
        $assetBase = rtrim((string) ($options['assetBaseUrl'] ?? ($basePath . '/assets')), '/');

        return [
            'envelope' => $envelope,
            'snap' => is_array($envelope['snapshot'] ?? null) ? $envelope['snapshot'] : [],
            'base_path' => $basePath,
            'asset_base' => $assetBase,
            'csrf_token' => (string) ($options['csrfToken'] ?? ''),
            'csp_nonce' => (string) ($options['cspNonce'] ?? ''),
            'user' => (string) ($options['user'] ?? ''),
            'tenant' => (string) ($options['tenant'] ?? ''),
            'locale' => (string) ($options['locale'] ?? 'en-US'),
        ];
    }
}

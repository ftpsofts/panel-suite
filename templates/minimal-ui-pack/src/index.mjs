export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Minimal UI pack adhering to canonical `{raw, display}` verbatim rendering & zero eval().
 */
export function createMinimalUiPack(overrides = {}) {
  const required = ['PanelShell', 'TableView', 'FormContainer', 'FieldControl'];
  const pack = {
    id: '@example/minimal-ui-pack',
    PanelShell: (brand, body) => `<section data-pack="@example/minimal-ui-pack"><h1>${escapeHtml(brand)}</h1>${body}</section>`,
    TableView: (rows) =>
      rows
        .map((r) => `<tr><td>${escapeHtml(r.cells.credit_limit?.display ?? '')}</td></tr>`)
        .join(''),
    FormContainer: (title, fieldsHtml) => `<form><h2>${escapeHtml(title)}</h2>${fieldsHtml}</form>`,
    FieldControl: (name, value) => `<input name="${escapeHtml(name)}" value="${escapeHtml(value)}" />`,
    ...overrides,
  };
  for (const key of required) {
    if (typeof pack[key] !== 'function') {
      throw new Error(`Missing required UI component adapter: ${key}`);
    }
  }
  return pack;
}

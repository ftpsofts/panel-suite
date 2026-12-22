import { describe, expect, it } from 'vitest';
import { HtmlPanelRendererNode } from '../src/index.js';

describe('HtmlPanelRendererNode unit checks', () => {
  it('renders strict-escaped HTML document with CSP nonce, CSRF hidden inputs, and table rows', () => {
    const renderer = new HtmlPanelRendererNode();
    const html = renderer.renderDocument(
      {
        instance_id: 'inst-render-1',
        revision: 3,
        snapshot: {
          panel: { id: 'admin', brand_name: 'Acme <Admin>', locale: 'en-US' },
          route_id: 'customers.list',
          navigation: [{ route_id: 'customers.list', label: 'Customers' }],
          resource: { slug: 'customers', label: 'Customer', plural_label: 'Customers', mode: 'list' },
          table: {
            columns: [{ name: 'name', label: 'Name' }, { name: 'tax_id', label: 'Tax ID' }],
            rows: [{ id: 'c-1', cells: { name: { display: 'Alex Rivera' }, tax_id: { display: '***-001' } } }],
          },
        },
        effects: [{ type: 'toast', payload: { status: 'success', title: 'Loaded <ok>' } }],
      },
      { basePath: '/admin-proxy', csrfToken: 'csrf-tok-1', cspNonce: 'nonce-123', user: 'u-viewer', tenant: 'acme-north' },
    );
    expect(html).toContain('nonce="nonce-123"');
    expect(html).toContain('Acme &lt;Admin&gt;');
    expect(html).toContain('Loaded &lt;ok&gt;');
    expect(html).toContain('***-001');
    expect(html).toContain('data-ps-csrf="csrf-tok-1"');
  });

  it('rejects javascript: URLs and dangerous HTML banner tags', () => {
    expect(HtmlPanelRendererNode.sanitizeUrl('javascript:alert(1)')).toBeNull();
    expect(HtmlPanelRendererNode.sanitizeUrl('/admin/customers')).toBe('/admin/customers');
    expect(HtmlPanelRendererNode.sanitizeUrl('https://example.test/ok')).toBe('https://example.test/ok');
    expect(HtmlPanelRendererNode.sanitizeBannerHtml('<strong>Ok</strong><script>evil()</script><img onerror=x src=x>')).toBe('<strong>Ok</strong>');
  });
});

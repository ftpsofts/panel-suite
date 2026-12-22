<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\M2Shared\M2PanelFactory;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Formatting\DisplayFormatter;
use PanelSuite\Core\Formatting\InputParser;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/html-nobundler-m2/M2PanelFactory.php';

final class M2FormattingAndHtmlTest extends TestCase
{
    public function testLocalizedInputParsingAndCanonicalDisplayRoundTrip(): void
    {
        $parser = new InputParser;
        $formatter = new DisplayFormatter;
        $clock = new FixedClock('2026-12-22T12:00:00Z');

        $arCtx = new RequestContext(
            correlationId: 'cor-ar',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 's1',
            tenant: new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'),
            locale: 'ar-EG',
            timezone: 'Africa/Cairo',
            currency: 'USD',
            clock: $clock,
        );

        $parsedAr = $parser->parseDecimal('١٬٢٣٤٫٥٠', $arCtx, 2);
        self::assertSame('1234.50', $parsedAr);

        $formattedAr = $formatter->formatValue($parsedAr, 'decimal', $arCtx, precision: 2);
        self::assertSame('١٬٢٣٤٫٥٠', $formattedAr['display']);
        self::assertSame('1234.50', $formattedAr['raw']);

        $deCtx = new RequestContext(
            correlationId: 'cor-de',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 's1',
            tenant: new TenantContext('t-acme', 'acme-north', 'Acme North', 'EUR'),
            locale: 'de-DE',
            timezone: 'Europe/Berlin',
            currency: 'EUR',
            clock: $clock,
        );

        $parsedDe = $parser->parseDecimal('1.234,50', $deCtx, 2);
        self::assertSame('1234.50', $parsedDe);

        // Negative zero canonicalizes cleanly
        self::assertSame('0.00', $parser->parseDecimal('-0.00', $deCtx, 2));

        // Invalid localized input rejected deterministically
        $this->expectException(ProtocolException::class);
        $parser->parseDecimal('not-a-number', $arCtx, 2);
    }

    public function testHtmlPanelRendererEscapingUrlSanitizationCspNonceAndSubpath(): void
    {
        $repoRoot = dirname(__DIR__, 2);
        $db = M2PanelFactory::connectSqlite(':memory:', $repoRoot);
        $dispatcher = M2PanelFactory::dispatcher($db, withMixedComponents: false);
        $renderer = new HtmlPanelRenderer;

        $ctx = new RequestContext(
            correlationId: 'cor-html',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 's-html',
            tenant: new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'),
            locale: 'en-US',
            timezone: 'America/New_York',
            currency: 'USD',
        );

        $boot = $dispatcher->bootstrap($ctx, 'customers.list');
        $html = $renderer->renderDocument($boot, [
            'basePath' => '/admin-proxy',
            'assetBaseUrl' => '/admin-proxy/assets',
            'csrfToken' => 'csrf-xyz',
            'cspNonce' => 'nonce-123',
            'user' => 'u-viewer',
            'tenant' => 'acme-north',
            'locale' => 'en-US',
            'bannerHtml' => '<p>System <strong>OK</strong><script>alert(1)</script><img src="javascript:alert(1)" onerror="alert(2)"></p>',
        ]);

        self::assertStringContainsString('/admin-proxy/assets/panel-suite-html.min.js', $html);
        self::assertStringContainsString('nonce="nonce-123"', $html);
        self::assertStringContainsString('***-001', $html);
        self::assertStringContainsString('$1,234.57', $html);
        self::assertStringNotContainsString('<script>alert(1)</script>', $html);
        self::assertStringNotContainsString('onerror=', $html);
        self::assertNull(HtmlPanelRenderer::sanitizeUrl('javascript:alert(1)'));
        self::assertSame('https://panel-suite.dev/docs', HtmlPanelRenderer::sanitizeUrl('https://panel-suite.dev/docs'));
    }
}

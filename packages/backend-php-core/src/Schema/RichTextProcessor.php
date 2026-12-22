<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Rich text structured document AST sanitizer & attachment ownership verifier (PRD §7.1, PS-FORMS-003).
 */
final class RichTextProcessor
{
    private const int MAX_AST_DEPTH = 16;

    /** @var list<string> */
    private const array ALLOWED_NODES = [
        'doc', 'paragraph', 'heading', 'text', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'attachmentImage',
    ];

    /** @var list<string> */
    private const array ALLOWED_MARKS = ['bold', 'italic', 'strike', 'code', 'link'];

    public function __construct(private readonly PersistencePort $persistence) {}

    /**
     * @param  array<string, mixed>  $doc
     * @return array<string, mixed>
     */
    public function sanitizeAndVerify(RequestContext $ctx, array $doc): array
    {
        if (($doc['type'] ?? '') !== 'doc') {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Rich text document root must be type "doc".');
        }

        return $this->sanitizeNode($ctx, $doc, 0);
    }

    /**
     * @param  array<string, mixed>  $node
     * @return array<string, mixed>
     */
    private function sanitizeNode(RequestContext $ctx, array $node, int $depth): array
    {
        if ($depth > self::MAX_AST_DEPTH) {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Rich text document exceeds maximum nesting depth.');
        }

        $type = (string) ($node['type'] ?? '');
        if (! in_array($type, self::ALLOWED_NODES, true)) {
            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, "Disallowed rich text node type: {$type}");
        }

        $out = ['type' => $type];

        if ($type === 'text') {
            $out['text'] = (string) ($node['text'] ?? '');
            if (is_array($node['marks'] ?? null)) {
                $safeMarks = [];
                foreach ($node['marks'] as $mark) {
                    if (! is_array($mark) || ! in_array((string) ($mark['type'] ?? ''), self::ALLOWED_MARKS, true)) {
                        continue;
                    }
                    $mOut = ['type' => (string) $mark['type']];
                    if ($mOut['type'] === 'link') {
                        $href = (string) ($mark['attrs']['href'] ?? '');
                        if (! self::isSafeHref($href)) {
                            throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Unsafe URL scheme in rich text link.');
                        }
                        $mOut['attrs'] = ['href' => $href];
                    }
                    $safeMarks[] = $mOut;
                }
                if ($safeMarks !== []) {
                    $out['marks'] = $safeMarks;
                }
            }

            return $out;
        }

        if ($type === 'attachmentImage') {
            $attId = (string) ($node['attrs']['attachment_id'] ?? '');
            if ($attId === '') {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Attachment image missing attachment_id.');
            }
            $record = $this->persistence->findScopedRecord($ctx, 'attachments', $attId);
            if ($record === null || ! in_array((string) ($record['state'] ?? ''), ['verified', 'attached'], true)) {
                throw new ProtocolException(ErrorCode::VALIDATION_FAILED, 'Referenced attachment is unauthorized.');
            }
            $out['attrs'] = ['attachment_id' => $attId];

            return $out;
        }

        if ($type === 'heading' && isset($node['attrs']['level'])) {
            $lvl = max(1, min(6, (int) $node['attrs']['level']));
            $out['attrs'] = ['level' => $lvl];
        }

        if (is_array($node['content'] ?? null)) {
            $children = [];
            foreach ($node['content'] as $child) {
                if (is_array($child)) {
                    $children[] = $this->sanitizeNode($ctx, $child, $depth + 1);
                }
            }
            $out['content'] = $children;
        }

        return $out;
    }

    public static function isSafeHref(string $href): bool
    {
        if ($href === '') {
            return false;
        }
        $decoded = html_entity_decode($href, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (preg_match('/[\x00-\x20\x7F]/', $decoded) === 1) {
            return false;
        }
        if (str_starts_with($decoded, '/') && ! str_starts_with($decoded, '//')) {
            return true;
        }
        $scheme = parse_url($decoded, PHP_URL_SCHEME);

        return is_string($scheme) && in_array(strtolower($scheme), ['http', 'https', 'mailto'], true);
    }
}

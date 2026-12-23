<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Http;

use Symfony\Component\Security\Csrf\CsrfToken;
use Symfony\Component\Security\Csrf\CsrfTokenManagerInterface;
use Symfony\Component\Security\Csrf\TokenStorage\TokenStorageInterface;
use Symfony\Component\Security\Csrf\TokenGenerator\TokenGeneratorInterface;
use Symfony\Component\Security\Csrf\CsrfTokenManager;

/**
 * Isolated CSRF adapter backed by Symfony Security CSRF (ADR-0001 / PRD §7).
 */
final class SymfonyCsrfGuard
{
    public const string TOKEN_ID = 'panel_suite_intent';

    private CsrfTokenManagerInterface $manager;

    public function __construct(?CsrfTokenManagerInterface $manager = null, string $secret = 'panel-suite-symfony-csrf-secret')
    {
        $this->manager = $manager ?? new CsrfTokenManager(
            new class($secret) implements TokenGeneratorInterface {
                public function __construct(private readonly string $secret) {}

                public function generateToken(): string
                {
                    return hash_hmac('sha256', SymfonyCsrfGuard::TOKEN_ID, $this->secret);
                }
            },
            new class($secret) implements TokenStorageInterface {
                public function __construct(private readonly string $secret) {}

                public function getToken(string $tokenId): string
                {
                    return hash_hmac('sha256', $tokenId, $this->secret);
                }

                public function setToken(string $tokenId, #[\SensitiveParameter] string $token): void
                {
                }

                public function removeToken(string $tokenId): string
                {
                    return hash_hmac('sha256', $tokenId, $this->secret);
                }

                public function hasToken(string $tokenId): bool
                {
                    return true;
                }
            },
        );
    }

    public function getTokenValue(): string
    {
        return $this->manager->getToken(self::TOKEN_ID)->getValue();
    }

    public function isTokenValid(?string $submittedToken): bool
    {
        if (! is_string($submittedToken) || $submittedToken === '') {
            return false;
        }

        return $this->manager->isTokenValid(new CsrfToken(self::TOKEN_ID, $submittedToken));
    }
}

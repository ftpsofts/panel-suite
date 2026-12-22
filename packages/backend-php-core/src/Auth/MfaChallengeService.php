<?php

declare(strict_types=1);

namespace PanelSuite\Core\Auth;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PayloadGuard;
use PanelSuite\Core\Protocol\ProtocolException;

/**
 * Panel authentication, TOTP MFA challenge replay protection, and atomic recovery-code verification (PS-PANELS-002).
 */
final class MfaChallengeService
{
    /** @var array<string, int> last accepted TOTP timestep per scoped principal */
    private array $acceptedTimesteps = [];

    /** @var array<string, int> rate limit attempts per principal+session */
    private array $attempts = [];

    public const int MAX_ATTEMPTS = 5;

    /**
     * Scoped principal identifier binding guard + model + user + session (ADR-0002).
     */
    public static function scopedPrincipalKey(RequestContext $ctx): string
    {
        if ($ctx->principal === null) {
            throw new ProtocolException(ErrorCode::UNAUTHENTICATED, 'Authentication required for MFA.');
        }

        return implode(':', [
            $ctx->panelId,
            $ctx->principal->guard,
            $ctx->principal->modelType,
            $ctx->principal->id,
            $ctx->sessionId ?? 'no-session',
        ]);
    }

    /**
     * Pure RFC 6238 TOTP code computation for a 30s timestep.
     */
    public static function computeTotp(string $base32Secret, int $timestampSec, int $digits = 6, int $period = 30): string
    {
        $key = self::base32Decode($base32Secret);
        $counter = intdiv($timestampSec, $period);
        $binCounter = pack('N*', 0) . pack('N*', $counter);
        $hash = hash_hmac('sha1', $binCounter, $key, true);
        $offset = ord($hash[19]) & 0x0F;
        $truncated = (
            ((ord($hash[$offset]) & 0x7F) << 24) |
            ((ord($hash[$offset + 1]) & 0xFF) << 16) |
            ((ord($hash[$offset + 2]) & 0xFF) << 8) |
            (ord($hash[$offset + 3]) & 0xFF)
        );

        return str_pad((string) ($truncated % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
    }

    public function verifyTotp(RequestContext $ctx, string $secret, string $code, int $windowSteps = 1): bool
    {
        $key = self::scopedPrincipalKey($ctx);
        $this->checkAndHitRateLimit($key);

        $nowSec = (int) floor($ctx->clock->nowMillis() / 1000);
        $currentStep = intdiv($nowSec, 30);
        $lastStep = $this->acceptedTimesteps[$key] ?? -1;

        for ($offset = -$windowSteps; $offset <= $windowSteps; $offset++) {
            $step = $currentStep + $offset;
            if ($step <= $lastStep) {
                continue; // Replay & backwards-timestep protection
            }
            $expected = self::computeTotp($secret, $step * 30);
            if (hash_equals($expected, trim($code))) {
                $this->acceptedTimesteps[$key] = $step;
                unset($this->attempts[$key]);

                return true;
            }
        }

        return false;
    }

    /**
     * Atomically verifies and consumes a one-time recovery code inside a DB transaction.
     *
     * @param  callable(string): list<string>  $loadHashes
     * @param  callable(string, list<string>): void  $saveHashes
     */
    public function consumeRecoveryCode(
        RequestContext $ctx,
        PersistencePort $persistence,
        string $submittedCode,
        callable $loadHashes,
        callable $saveHashes,
    ): bool {
        $key = self::scopedPrincipalKey($ctx);
        $this->checkAndHitRateLimit($key);
        $actorId = $ctx->actorId();
        $codeHash = hash('sha256', trim($submittedCode));

        return (bool) $persistence->transaction(function () use ($actorId, $codeHash, $loadHashes, $saveHashes, $key): bool {
            $hashes = $loadHashes($actorId);
            $idx = array_search($codeHash, $hashes, true);
            if ($idx === false) {
                return false;
            }
            unset($hashes[$idx]);
            $saveHashes($actorId, array_values($hashes));
            unset($this->attempts[$key]);

            return true;
        });
    }

    private function checkAndHitRateLimit(string $key): void
    {
        $count = ($this->attempts[$key] ?? 0) + 1;
        $this->attempts[$key] = $count;
        if ($count > self::MAX_ATTEMPTS) {
            throw new ProtocolException(ErrorCode::RATE_LIMITED, 'Too many MFA verification attempts.');
        }
    }

    private static function base32Decode(string $b32): string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $b32 = strtoupper(preg_replace('/[^A-Z2-7]/', '', $b32) ?? '');
        $bits = '';
        for ($i = 0, $len = strlen($b32); $i < $len; $i++) {
            $val = strpos($alphabet, $b32[$i]);
            if ($val !== false) {
                $bits .= str_pad(decbin($val), 5, '0', STR_PAD_LEFT);
            }
        }
        $out = '';
        for ($i = 0; $i + 8 <= strlen($bits); $i += 8) {
            $out .= chr((int) bindec(substr($bits, $i, 8)));
        }

        return $out;
    }
}

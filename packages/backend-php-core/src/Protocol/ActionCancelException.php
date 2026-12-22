<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use RuntimeException;

/**
 * Cancels the active mounted action, aborts transaction work, and pops/closes the active modal cleanly.
 */
final class ActionCancelException extends RuntimeException
{
}

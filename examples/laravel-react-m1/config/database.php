<?php

$basePath = dirname(__DIR__);
$dbFile = getenv('PANEL_SUITE_DB') ?: ($basePath . '/storage/database.sqlite');
if ($dbFile !== ':memory:' && ! is_dir(dirname($dbFile))) {
    mkdir(dirname($dbFile), 0775, true);
}
if ($dbFile !== ':memory:' && ! file_exists($dbFile)) {
    touch($dbFile);
}

return [
    'default' => 'sqlite',
    'connections' => [
        'sqlite' => [
            'driver' => 'sqlite',
            'database' => $dbFile,
            'prefix' => '',
            'foreign_key_constraints' => true,
        ],
    ],
];

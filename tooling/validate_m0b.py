#!/usr/bin/env python3
"""Executable M0b specification, OpenAPI, SQL DDL, and conformance fixture validator."""

from __future__ import annotations

import json
import pathlib
import re
import sqlite3
import sys

import jsonschema
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate as validate_openapi
from referencing import Registry, Resource

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load_json(rel_path: str) -> dict:
    return json.loads((ROOT / rel_path).read_text(encoding="utf-8"))


def main() -> int:
    passed = 0
    failed = 0

    schema_paths = [
        "protocol/features/schema.json",
        "protocol/schemas/capability-manifest.schema.json",
        "protocol/schemas/envelope.schema.json",
        "protocol/schemas/conformance-fixture.schema.json",
        "protocol/schemas/plugin-manifest.schema.json",
        "protocol/schemas/ai-context.schema.json",
        "protocol/ws/messages.schema.json",
    ]

    resources: dict[str, Resource] = {}
    schemas: dict[str, dict] = {}
    for rel in schema_paths:
        doc = load_json(rel)
        Draft202012Validator.check_schema(doc)
        schemas[rel] = doc
        res = Resource.from_contents(doc)
        resources[doc["$id"]] = res
        # Register basename aliases for relative $ref resolution
        name = pathlib.Path(rel).name
        resources[name] = res
        resources[f"https://panel-suite.dev/schemas/{name}"] = res
        passed += 1
        print(f"[PASS] Draft 2020-12 meta-schema valid: {rel}")

    registry = Registry().with_resources(resources.items())
    fmt_checker = FormatChecker()

    # Validate OpenAPI 3.1.0 specification
    openapi_path = ROOT / "protocol/openapi/panel-suite.openapi.json"
    openapi_doc = json.loads(openapi_path.read_text(encoding="utf-8"))
    validate_openapi(openapi_doc, base_uri=openapi_path.as_uri())
    passed += 1
    print("[PASS] OpenAPI 3.1.0 specification valid: protocol/openapi/panel-suite.openapi.json")

    # Validate feature registry
    feat_reg = load_json("protocol/features/registry.json")
    Draft202012Validator(schemas["protocol/features/schema.json"], registry=registry, format_checker=fmt_checker).validate(feat_reg)
    feature_ids = {f["id"] for f in feat_reg["features"]}
    for f in feat_reg["features"]:
        for dep in f["dependencies"]:
            if dep not in feature_ids:
                raise AssertionError(f"Broken feature dependency {dep} in {f['id']}")
    passed += 1
    print(f"[PASS] Feature registry valid ({len(feature_ids)} features, 0 broken deps)")

    # Validate conformance fixtures against conformance-fixture.schema.json
    fixture_files = [
        "protocol/conformance/seed.json",
        "protocol/conformance/scenarios/15-core-scenarios.json",
        "protocol/conformance/fixtures/display-formatting.json",
        "protocol/conformance/fixtures/draft-reconciliation.json",
        "protocol/conformance/fixtures/upload-gc-and-faults.json",
    ]
    fixture_validator = Draft202012Validator(
        schemas["protocol/schemas/conformance-fixture.schema.json"],
        registry=registry,
        format_checker=fmt_checker,
    )
    for rel in fixture_files:
        doc = load_json(rel)
        fixture_validator.validate(doc)
        if rel.endswith("15-core-scenarios.json"):
            for scn in doc["scenarios"]:
                for fid in scn["feature_ids"]:
                    if fid not in feature_ids:
                        raise AssertionError(f"Unknown feature_id {fid} in {scn['scenario_id']}")
        passed += 1
        print(f"[PASS] Conformance fixture valid: {rel}")

    # Negative security schema tests (prototype pollution & unknown operation must fail)
    env_validator = Draft202012Validator(
        schemas["protocol/schemas/envelope.schema.json"],
        registry=registry,
        format_checker=fmt_checker,
    )
    negative_envelopes = [
        (
            "reject-proto-payload",
            {
                "protocol_version": "1.0.0",
                "request_id": "neg-1",
                "panel_id": "admin",
                "instance_id": "inst-negative-1",
                "schema_definition_version": "1.0.0",
                "base_revision": 0,
                "operation": "field.update",
                "target_id": "form/name",
                "payload": {"__proto__": {"admin": True}},
            },
        ),
        (
            "reject-proto-patch-path",
            {
                "protocol_version": "1.0.0",
                "request_id": "neg-2",
                "instance_id": "inst-negative-2",
                "revision": 2,
                "schema_definition_version": "1.0.0",
                "sync_mode": "patch",
                "patch": [{"op": "replace", "path": "/__proto__/polluted", "value": True}],
                "validation_errors": {},
                "server_mutations": [],
                "effects": [],
            },
        ),
        (
            "reject-constructor-patch-path",
            {
                "protocol_version": "1.0.0",
                "request_id": "neg-2b",
                "instance_id": "inst-negative-2b",
                "revision": 2,
                "schema_definition_version": "1.0.0",
                "sync_mode": "patch",
                "patch": [{"op": "replace", "path": "/fields/constructor/prototype", "value": {}}],
                "validation_errors": {},
                "server_mutations": [],
                "effects": [],
            },
        ),
        (
            "reject-arbitrary-rpc-operation",
            {
                "protocol_version": "1.0.0",
                "request_id": "neg-3",
                "panel_id": "admin",
                "instance_id": "inst-negative-3",
                "schema_definition_version": "1.0.0",
                "base_revision": 0,
                "operation": "arbitrary.eval",
                "target_id": "form/name",
                "payload": {},
            },
        ),
    ]
    for label, invalid_doc in negative_envelopes:
        errors = list(env_validator.iter_errors(invalid_doc))
        if not errors:
            failed += 1
            print(f"[FAIL] Negative envelope test unexpectedly passed: {label}", file=sys.stderr)
        else:
            passed += 1
            print(f"[PASS] Negative envelope rejected ({label})")

    # Validate portable SQL DDL executes cleanly in SQLite in-memory
    sql_text = (ROOT / "protocol/conformance/schema.sql").read_text(encoding="utf-8")
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.executescript(sql_text)
    tables = {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    expected_tables = {
        "tenants",
        "users",
        "memberships",
        "customers",
        "products",
        "tags",
        "product_tags",
        "orders",
        "order_items",
        "variants",
        "attachments",
        "notifications",
        "ps_idempotency_ledger",
        "ps_outbox",
    }
    if not expected_tables.issubset(tables):
        missing = expected_tables - tables
        raise AssertionError(f"Missing SQL tables: {missing}")
    conn.close()
    passed += 1
    print(f"[PASS] Portable SQL DDL executed in SQLite ({len(expected_tables)} tables verified)")

    # Verify zero TODO/FIXME/TBD stubs across M0b deliverables
    m0b_files = [
        "docs/threat-model/README.md",
        "docs/delivery/benchmarks-and-budgets.md",
        "docs/delivery/runtime-launchers-and-ci.md",
        "docs/delivery/contributor-sdk-and-certification.md",
        "protocol/conformance/reference-domain.md",
        "protocol/conformance/schema.sql",
        "LICENSE",
        "LICENSING.md",
        "CONTRIBUTING.md",
        "CODE_OF_CONDUCT.md",
        "SECURITY.md",
        "GOVERNANCE.md",
        "SUPPORT.md",
        "AGENTS.md",
        ".github/workflows/spec-validation.yml",
    ] + schema_paths + fixture_files + ["protocol/openapi/panel-suite.openapi.json"]
    for rel in m0b_files:
        txt = (ROOT / rel).read_text(encoding="utf-8")
        if re.search(r"\b(TODO|FIXME|TBD)\b", txt):
            raise AssertionError(f"Found forbidden TODO/FIXME/TBD marker in {rel}")
    passed += 1
    print(f"[PASS] Zero TODO/FIXME/TBD stubs across {len(m0b_files)} M0b files")

    print(f"\nSUMMARY: passed={passed} failed={failed} skipped=0")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

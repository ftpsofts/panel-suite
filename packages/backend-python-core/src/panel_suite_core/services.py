from __future__ import annotations

import json
import re
from typing import Any, Callable

from .contracts import (
    IdempotencyLedgerPort,
    LockPort,
    PersistenceCapabilities,
    PersistencePort,
    PolicyPort,
    RequestContext,
    StateStorePort,
    StoragePort,
)
from .errors import ProtocolException
from .payload import PayloadGuard, random_hex, sha256_hex


class QueryBuilderValidator:
    MAX_DEPTH = 3
    MAX_RULES = 20

    @classmethod
    def assert_valid(
        cls,
        ast: dict[str, Any],
        allowed_constraints: list[str],
        caps: PersistenceCapabilities,
    ) -> None:
        if "combinator" not in ast or str(ast.get("combinator", "")).lower() not in ("and", "or"):
            raise ProtocolException("INVALID_PAYLOAD", "QueryBuilder combinator must be and/or.")
        counter = [0]
        cls._walk(ast, allowed_constraints, caps, 1, counter)

    @classmethod
    def _walk(
        cls,
        node: dict[str, Any],
        allowed: list[str],
        caps: PersistenceCapabilities,
        depth: int,
        counter: list[int],
    ) -> None:
        if depth > cls.MAX_DEPTH:
            raise ProtocolException("INVALID_PAYLOAD", "QueryBuilder nesting depth exceeded.")
        rules = node.get("rules")
        if isinstance(rules, list):
            for ch in rules:
                if not isinstance(ch, dict):
                    raise ProtocolException("INVALID_PAYLOAD", "Invalid QueryBuilder rule node.")
                if "rules" in ch:
                    cls._walk(ch, allowed, caps, depth + 1, counter)
                else:
                    counter[0] += 1
                    if counter[0] > cls.MAX_RULES:
                        raise ProtocolException("INVALID_PAYLOAD", "QueryBuilder max rule budget exceeded.")
                    c = str(ch.get("constraint", ""))
                    if allowed and c not in allowed:
                        raise ProtocolException("INVALID_PAYLOAD", f"Disallowed QueryBuilder constraint: {c}")
                    if "." in c and not caps.has_capability_key("persistence.operations.nested_relation_predicates"):
                        raise ProtocolException("CAPABILITY_MISSING", "Nested relation predicate requires relational adapter capability.")


class RichTextSanitizer:
    ALLOWED_NODE_TYPES = frozenset({"doc", "paragraph", "text", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "attachmentImage"})
    ALLOWED_MARKS = frozenset({"bold", "italic", "code", "link"})

    @classmethod
    def assert_valid_url(cls, url: str | None) -> None:
        if not url or re.search(r"[\x00-\x20\x7f]", url):
            raise ProtocolException("VALIDATION_FAILED", "Unsafe URL rejected in rich text.")
        if url.startswith("/") and not url.startswith("//"):
            return
        lower = url.lower()
        if not (lower.startswith("http://") or lower.startswith("https://") or lower.startswith("mailto:")):
            raise ProtocolException("VALIDATION_FAILED", "Disallowed URL scheme in rich text.")

    @classmethod
    def extract_attachment_ids(cls, ast: dict[str, Any]) -> list[str]:
        found: list[str] = []

        def _walk(node: Any) -> None:
            if not isinstance(node, dict):
                return
            t = str(node.get("type", ""))
            if t not in cls.ALLOWED_NODE_TYPES:
                raise ProtocolException("INVALID_PAYLOAD", f"Disallowed rich text node type: {t}")
            if t == "attachmentImage":
                att_id = (node.get("attrs") or {}).get("attachment_id")
                if isinstance(att_id, str) and att_id:
                    found.append(att_id)
            for mk in node.get("marks") or []:
                if not isinstance(mk, dict) or str(mk.get("type", "")) not in cls.ALLOWED_MARKS:
                    raise ProtocolException("INVALID_PAYLOAD", "Disallowed rich text mark.")
                if mk.get("type") == "link":
                    cls.assert_valid_url((mk.get("attrs") or {}).get("href"))
            for child in node.get("content") or []:
                _walk(child)

        _walk(ast)
        return found


class UploadLifecycleService:
    MAX_BYTES = 5_242_880
    ALLOWED_MIMES = frozenset({"image/png", "image/jpeg", "application/pdf", "text/csv"})

    def __init__(
        self,
        persistence: PersistencePort,
        storage: StoragePort,
        idempotency: IdempotencyLedgerPort,
        lock: LockPort | None = None,
    ) -> None:
        self.persistence = persistence
        self.storage = storage
        self.idempotency = idempotency
        self.lock = lock
        self.scanner_available = True

    def initiate_grant(
        self,
        ctx: RequestContext,
        original_filename: str,
        declared_size: int,
        declared_mime: str,
        ttl_seconds: int = 300,
    ) -> dict[str, Any]:
        if not ctx.principal or not ctx.tenant:
            raise ProtocolException("UNAUTHENTICATED", "Authenticated tenant context required for upload grant.")
        if declared_size <= 0 or declared_size > self.MAX_BYTES:
            raise ProtocolException("VALIDATION_FAILED", "Declared upload size exceeds quota.")
        if declared_mime not in self.ALLOWED_MIMES:
            raise ProtocolException("VALIDATION_FAILED", f"Disallowed upload MIME type: {declared_mime}")

        grant_id = f"att-{random_hex(8)}"
        opaque_key = f"quarantine/{ctx.tenant.id}/{ctx.principal.id}/{grant_id}.bin"
        from datetime import timedelta

        expires_at = (ctx.clock.now_utc() + timedelta(seconds=ttl_seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")
        return self.persistence.create_record(
            ctx,
            "attachments",
            {
                "id": grant_id,
                "owner_user_id": ctx.principal.id,
                "resource_type": None,
                "resource_id": None,
                "state": "initiated",
                "object_key": opaque_key,
                "mime_type": declared_mime,
                "byte_size": declared_size,
                "sha256": "0" * 64,
                "fencing_token": 0,
                "expires_at": expires_at,
            },
        )

    def upload_to_quarantine(self, ctx: RequestContext, grant_id: str, data: bytes) -> dict[str, Any]:
        grant = self.persistence.find_scoped_record(ctx, "attachments", grant_id)
        actor_id = ctx.actor_id
        if not grant or str(grant.get("owner_user_id")) != actor_id:
            raise ProtocolException("FORBIDDEN", "Upload grant unauthorized or missing.")
        if str(grant.get("state")) != "initiated":
            raise ProtocolException("INVALID_PAYLOAD", "Upload grant is no longer in initiated state.")

        size = len(data)
        preview = data[:4096].decode("utf-8", errors="ignore")
        if size == 0 or size > self.MAX_BYTES or data[:4] == b"PK\x03\x04" or data[:2] == b"\x1f\x8b" or re.search(r"<script", preview, re.I):
            self._update_state(ctx, grant_id, {"state": "initiated"}, {"state": "rejected"})
            raise ProtocolException("VALIDATION_FAILED", "Rejected unsafe or oversized upload.")

        self._update_state(ctx, grant_id, {"state": "initiated"}, {"state": "transferring"})
        digest = sha256_hex(data)
        self.storage.put_quarantine(str(grant["object_key"]), data)
        return self._update_state(
            ctx,
            grant_id,
            {"state": "transferring"},
            {"state": "quarantined", "byte_size": size, "sha256": digest},
        )

    def finalize(
        self,
        ctx: RequestContext,
        grant_id: str,
        idempotency_key: str,
        resource_type: str,
        resource_id: str,
        fencing_token: int | None = None,
    ) -> dict[str, Any]:
        scope_key = ":".join([ctx.panel_id, ctx.tenant.id if ctx.tenant else "global", ctx.actor_id, f"upload.finalize:{grant_id}"])
        payload_hash = PayloadGuard.canonical_hash({"grant_id": grant_id, "resource_type": resource_type, "resource_id": resource_id})

        def _tx() -> dict[str, Any]:
            lookup = self.idempotency.acquire_or_replay(scope_key, idempotency_key, payload_hash)
            if lookup.status == "payload_mismatch":
                raise ProtocolException("IDEMPOTENCY_PAYLOAD_MISMATCH", "Upload finalize idempotency key mismatch.")
            if lookup.status == "committed" and lookup.outcome is not None:
                return lookup.outcome
            grant = self.persistence.find_scoped_record(ctx, "attachments", grant_id)
            if not grant or str(grant.get("owner_user_id")) != ctx.actor_id:
                raise ProtocolException("FORBIDDEN", "Attachment finalize unauthorized.")
            if str(grant.get("state")) == "attached":
                return grant
            stored_token = int(grant.get("fencing_token") or 0)
            if fencing_token is not None and fencing_token < stored_token:
                raise ProtocolException("STALE_FENCING_TOKEN", f"Stale fencing token {fencing_token} < {stored_token}.")
            if not self.scanner_available:
                raise ProtocolException("SERVICE_UNAVAILABLE", "Malware scanner unavailable.")
            q_key = str(grant["object_key"])
            if not self.storage.exists_quarantine(q_key):
                raise ProtocolException("NOT_FOUND", "Quarantined upload bytes missing.")
            self._update_state(ctx, grant_id, {"state": str(grant["state"])}, {"state": "verified"})
            durable_key = f"tenants/{ctx.tenant.id if ctx.tenant else 'global'}/{resource_type}/{resource_id}/{grant_id}.bin"
            self.storage.promote_to_durable(q_key, durable_key)
            updated = self._update_state(
                ctx,
                grant_id,
                {"state": "verified"},
                {
                    "state": "attached",
                    "resource_type": resource_type,
                    "resource_id": resource_id,
                    "object_key": durable_key,
                    "fencing_token": fencing_token if fencing_token is not None else stored_token + 1,
                },
            )
            self.idempotency.commit_outcome(scope_key, idempotency_key, 1, updated)
            return updated

        return self.persistence.transaction(_tx)

    def sweep_expired_quarantine(self, ctx: RequestContext, candidates: list[dict[str, Any]]) -> list[str]:
        now_iso = ctx.clock.now_utc().strftime("%Y-%m-%dT%H:%M:%SZ")
        deleted: list[str] = []
        for att in candidates:
            att_id = str(att["id"])
            fresh = self.persistence.find_scoped_record(ctx, "attachments", att_id) or att
            state = str(fresh.get("state", ""))
            if state in ("attached", "verified"):
                continue
            exp = fresh.get("expires_at")
            if not isinstance(exp, str) or exp > now_iso:
                continue
            self.storage.delete_quarantine(str(fresh["object_key"]))
            self._update_state(ctx, att_id, {"state": state}, {"state": "expired"})
            deleted.append(att_id)
        return deleted

    def _update_state(self, ctx: RequestContext, grant_id: str, expected: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
        updater = getattr(self.persistence, "update_record_conditional", None)
        if not callable(updater):
            raise ProtocolException("CAPABILITY_MISSING", "Conditional attachment state transitions required.")
        res = updater(ctx, "attachments", grant_id, expected, patch)
        if res is None:
            raise ProtocolException("REVISION_CONFLICT", "Upload state changed concurrently.")
        return res


class ExtensionHookRegistry:
    def __init__(self) -> None:
        self._hooks: dict[str, list[Callable[..., Any]]] = {}

    def register(self, hook_point: str, callback: Callable[..., Any]) -> None:
        self._hooks.setdefault(hook_point, []).append(callback)

    def run(self, hook_point: str, payload: dict[str, Any]) -> list[Any]:
        return [cb(payload) for cb in self._hooks.get(hook_point, [])]


class ReadinessChecker:
    def __init__(
        self,
        persistence: PersistencePort,
        state_store: StateStorePort,
        lock: LockPort | None = None,
    ) -> None:
        self.persistence = persistence
        self.state_store = state_store
        self.lock = lock

    def check(self) -> dict[str, Any]:
        checks: dict[str, str] = {}
        ok = True
        if self.persistence.health_check():
            checks["persistence"] = "ok"
        else:
            checks["persistence"] = "fail"
            ok = False
        if self.state_store.health_check():
            checks["state_store"] = "ok"
        else:
            checks["state_store"] = "fail"
            ok = False
        if self.lock is not None:
            if self.lock.health_check():
                checks["lock"] = "ok"
            else:
                checks["lock"] = "fail"
                ok = False
        return {
            "status": "ready" if ok else "unavailable",
            "http_status": 200 if ok else 503,
            "checks": checks,
        }


def sanitize_csv_cell(value: Any) -> str:
    s = "" if value is None else str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{s}"
    return s

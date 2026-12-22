from __future__ import annotations

import hashlib
import json
import secrets
from typing import Any

from .errors import ProtocolException


def random_hex(byte_length: int) -> str:
    return secrets.token_hex(byte_length)


def sha256_hex(data: str | bytes) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return hashlib.sha256(raw).hexdigest()


class PayloadGuard:
    MAX_DEPTH = 16
    MAX_KEYS = 2000
    MAX_BYTES = 1_048_576
    BANNED_KEYS = frozenset({"__proto__", "constructor", "prototype"})

    @classmethod
    def sanitize_and_validate(cls, payload: Any, depth: int = 0) -> Any:
        if depth == 0:
            raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
            if len(raw.encode("utf-8")) > cls.MAX_BYTES:
                raise ProtocolException("PAYLOAD_TOO_LARGE", "Payload exceeds maximum allowed size.")
            counter = [0]
            return cls._walk(payload, depth, counter)
        raise ProtocolException("INVALID_PAYLOAD", "Invalid sanitize call.")

    @classmethod
    def _walk(cls, val: Any, depth: int, counter: list[int]) -> Any:
        if depth > cls.MAX_DEPTH:
            raise ProtocolException("INVALID_PAYLOAD", "Payload nesting depth limit exceeded.")
        if isinstance(val, dict):
            counter[0] += len(val)
            if counter[0] > cls.MAX_KEYS:
                raise ProtocolException("INVALID_PAYLOAD", "Payload key budget exceeded.")
            out: dict[str, Any] = {}
            for k, v in val.items():
                sk = str(k)
                if sk in cls.BANNED_KEYS or any(ord(c) < 32 or ord(c) == 127 for c in sk):
                    raise ProtocolException("INVALID_PAYLOAD", f"Disallowed payload key: {sk}")
                out[sk] = cls._walk(v, depth + 1, counter)
            return out
        if isinstance(val, list):
            counter[0] += len(val)
            if counter[0] > cls.MAX_KEYS:
                raise ProtocolException("INVALID_PAYLOAD", "Payload key budget exceeded.")
            return [cls._walk(item, depth + 1, counter) for item in val]
        if isinstance(val, str) and "\x00" in val:
            raise ProtocolException("INVALID_PAYLOAD", "Null byte rejected in string payload.")
        return val

    @classmethod
    def canonical_hash(cls, value: Any) -> str:
        return sha256_hex(cls.canonical_json(value))

    @classmethod
    def canonical_json(cls, value: Any) -> str:
        def _sort(v: Any) -> Any:
            if isinstance(v, dict):
                return {str(k): _sort(v[k]) for k in sorted(v.keys(), key=str)}
            if isinstance(v, list):
                return [_sort(x) for x in v]
            return v

        return json.dumps(_sort(value), separators=(",", ":"), ensure_ascii=False)


class JsonPatch:
    @staticmethod
    def escape_pointer_token(token: str) -> str:
        return token.replace("~", "~0").replace("/", "~1")

    @classmethod
    def _deep_eq(cls, a: Any, b: Any) -> bool:
        if type(a) is bool or type(b) is bool:
            return type(a) is type(b) and a == b
        if isinstance(a, (int, float)) and isinstance(b, (int, float)):
            return a == b
        if type(a) is not type(b):
            return False
        if isinstance(a, dict):
            return len(a) == len(b) and all(k in b and cls._deep_eq(v, b[k]) for k, v in a.items())
        if isinstance(a, list):
            return len(a) == len(b) and all(cls._deep_eq(x, y) for x, y in zip(a, b))
        return a == b

    @classmethod
    def diff(cls, before: Any, after: Any, path: str = "") -> list[dict[str, Any]]:
        if cls._deep_eq(before, after):
            return []
        if isinstance(before, dict) and isinstance(after, dict):
            ops: list[dict[str, Any]] = []
            for k, old_v in before.items():
                child_path = f"{path}/{cls.escape_pointer_token(str(k))}"
                if k not in after:
                    ops.append({"op": "remove", "path": child_path})
                elif not cls._deep_eq(old_v, after[k]):
                    if isinstance(old_v, dict) and isinstance(after[k], dict):
                        ops.extend(cls.diff(old_v, after[k], child_path))
                    else:
                        ops.append({"op": "replace", "path": child_path, "value": after[k]})
            for k, new_v in after.items():
                if k not in before:
                    ops.append({"op": "add", "path": f"{path}/{cls.escape_pointer_token(str(k))}", "value": new_v})
            return ops

        return [{"op": "replace", "path": path or "/", "value": after}]

    @classmethod
    def apply(cls, doc: Any, ops: list[dict[str, Any]]) -> Any:
        cur = json.loads(json.dumps(doc))
        for op in ops:
            p = str(op.get("path", ""))
            if p == "" or p == "/":
                if op.get("op") in ("replace", "add"):
                    cur = json.loads(json.dumps(op.get("value")))
                continue
            segs = [s.replace("~1", "/").replace("~0", "~") for s in p.lstrip("/").split("/")]
            parent = cur
            for seg in segs[:-1]:
                if isinstance(parent, dict):
                    if seg not in parent or not isinstance(parent[seg], (dict, list)):
                        parent[seg] = {}
                    parent = parent[seg]
                elif isinstance(parent, list):
                    parent = parent[int(seg)]
            last = segs[-1]
            kind = op.get("op")
            if isinstance(parent, dict):
                if kind == "remove":
                    parent.pop(last, None)
                elif kind in ("add", "replace"):
                    parent[last] = json.loads(json.dumps(op.get("value")))
            elif isinstance(parent, list):
                idx = int(last)
                if kind == "remove":
                    parent.pop(idx)
                elif kind == "add":
                    parent.insert(idx, json.loads(json.dumps(op.get("value"))))
                elif kind == "replace":
                    parent[idx] = json.loads(json.dumps(op.get("value")))
        return cur

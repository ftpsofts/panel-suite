from __future__ import annotations

from importlib import import_module
from typing import Any

_EXPORTS: dict[str, tuple[str, str]] = {
    "Attachment": (".models", "Attachment"),
    "Customer": (".models", "Customer"),
    "Membership": (".models", "Membership"),
    "Notification": (".models", "Notification"),
    "Order": (".models", "Order"),
    "OrderItem": (".models", "OrderItem"),
    "Product": (".models", "Product"),
    "ProductTag": (".models", "ProductTag"),
    "PsIdempotencyLedger": (".models", "PsIdempotencyLedger"),
    "PsOutbox": (".models", "PsOutbox"),
    "PsPanelInstance": (".models", "PsPanelInstance"),
    "Tag": (".models", "Tag"),
    "Tenant": (".models", "Tenant"),
    "User": (".models", "User"),
    "Variant": (".models", "Variant"),
    "DjangoIdempotencyLedger": (".persistence", "DjangoIdempotencyLedger"),
    "DjangoMembershipPolicy": (".persistence", "DjangoMembershipPolicy"),
    "DjangoOutboxStore": (".persistence", "DjangoOutboxStore"),
    "DjangoPersistenceAdapter": (".persistence", "DjangoPersistenceAdapter"),
    "DjangoStateStore": (".persistence", "DjangoStateStore"),
    "LocalStorageAdapterPython": (".persistence", "LocalStorageAdapterPython"),
    "migrate_and_seed_django": (".persistence", "migrate_and_seed_django"),
    "HtmlPanelRendererPython": (".renderer", "HtmlPanelRendererPython"),
    "DjangoPanelSuiteConfig": (".views", "DjangoPanelSuiteConfig"),
    "build_django_router": (".views", "build_django_router"),
    "wrap_asgi_with_websocket": (".views", "wrap_asgi_with_websocket"),
}

__all__ = list(_EXPORTS.keys())


def __getattr__(name: str) -> Any:
    if name not in _EXPORTS:
        raise AttributeError(name)
    mod_name, attr = _EXPORTS[name]
    mod = import_module(mod_name, __name__)
    return getattr(mod, attr)

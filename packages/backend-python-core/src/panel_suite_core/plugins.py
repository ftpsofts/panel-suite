from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from typing import Any, Callable, Protocol

from .errors import ProtocolException
from .schema import PageDefinition, PanelDefinition, ResourceDefinition, WidgetDefinition

ALLOWED_PLUGIN_KINDS = (
    "panel-plugin",
    "persistence-adapter",
    "state-adapter",
    "ui-pack",
    "framework-adapter",
)

_SEMVER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
_ID_RE = re.compile(r"^[a-z0-9@][a-z0-9._/@-]{1,127}$")


def parse_semver(version: str) -> tuple[int, int, int, str]:
    m = _SEMVER_RE.match(version.strip())
    if not m:
        raise ProtocolException("INVALID_PAYLOAD", f"Invalid SemVer version: {version}")
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4) or ""


def compare_semver(a: str, b: str) -> int:
    ma, mia, pa, pre_a = parse_semver(a)
    mb, mib, pb, pre_b = parse_semver(b)
    if (ma, mia, pa) != (mb, mib, pb):
        return 1 if (ma, mia, pa) > (mb, mib, pb) else -1
    if pre_a == pre_b:
        return 0
    if pre_a == "":
        return 1
    if pre_b == "":
        return -1
    return 1 if pre_a > pre_b else -1


def satisfies_semver(version: str, constraint: str) -> bool:
    c = constraint.strip()
    if c in ("", "*"):
        parse_semver(version)
        return True
    for branch in c.split("||"):
        tokens = [t for t in branch.strip().split() if t]
        if all(_matches_token(version, tok) for tok in tokens):
            return True
    return False


def _matches_token(version: str, token: str) -> bool:
    maj, mn, pat, _ = parse_semver(version)
    if token.startswith("^"):
        bmaj, bmin, bpat, _ = parse_semver(token[1:])
        if compare_semver(version, f"{bmaj}.{bmin}.{bpat}") < 0:
            return False
        if bmaj > 0:
            return maj == bmaj
        if bmin > 0:
            return maj == 0 and mn == bmin
        return maj == 0 and mn == 0 and pat == bpat
    if token.startswith("~"):
        bmaj, bmin, bpat, _ = parse_semver(token[1:])
        return compare_semver(version, f"{bmaj}.{bmin}.{bpat}") >= 0 and maj == bmaj and mn == bmin
    for op in (">=", "<=", ">", "<", "="):
        if token.startswith(op):
            cmp = compare_semver(version, token[len(op) :].strip())
            if op == ">=":
                return cmp >= 0
            if op == "<=":
                return cmp <= 0
            if op == ">":
                return cmp > 0
            if op == "<":
                return cmp < 0
            return cmp == 0
    return compare_semver(version, token) == 0


@dataclass(frozen=True)
class PluginManifest:
    schema_version: str
    id: str
    version: str
    kind: str
    license: str
    panel_suite_range: str
    protocol_range: str
    entry_points: dict[str, str]
    dependencies: dict[str, str] = field(default_factory=dict)
    peer_dependencies: dict[str, str] = field(default_factory=dict)
    migrations: list[dict[str, Any]] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.schema_version != "1.0.0":
            raise ProtocolException("INVALID_PAYLOAD", f"Unsupported plugin manifest schema_version: {self.schema_version}")
        if not _ID_RE.match(self.id):
            raise ProtocolException("INVALID_PAYLOAD", f"Invalid plugin ID format: {self.id}")
        parse_semver(self.version)
        if self.kind not in ALLOWED_PLUGIN_KINDS:
            raise ProtocolException("INVALID_PAYLOAD", f"Invalid plugin kind: {self.kind}")
        if not self.entry_points:
            raise ProtocolException("INVALID_PAYLOAD", f"Plugin '{self.id}' must declare entry_points.")


@dataclass
class PluginRegistrationContext:
    resources: dict[str, ResourceDefinition] = field(default_factory=dict)
    pages: dict[str, PageDefinition] = field(default_factory=dict)
    widgets: dict[str, WidgetDefinition] = field(default_factory=dict)
    hooks: dict[str, Callable[[Any], Any]] = field(default_factory=dict)
    component_overrides: dict[str, str] = field(default_factory=dict)

    def add_resource(self, resource: ResourceDefinition) -> PluginRegistrationContext:
        if resource.slug in self.resources:
            raise ProtocolException("INVALID_PAYLOAD", f"Plugin resource collision on slug: {resource.slug}")
        self.resources[resource.slug] = resource
        return self

    def add_page(self, page: PageDefinition) -> PluginRegistrationContext:
        if page.slug in self.pages:
            raise ProtocolException("INVALID_PAYLOAD", f"Plugin page collision on slug: {page.slug}")
        self.pages[page.slug] = page
        return self

    def add_widget(self, widget: WidgetDefinition) -> PluginRegistrationContext:
        if widget.id in self.widgets:
            raise ProtocolException("INVALID_PAYLOAD", f"Plugin widget collision on ID: {widget.id}")
        self.widgets[widget.id] = widget
        return self

    def add_hook(self, name: str, fn: Callable[[Any], Any]) -> PluginRegistrationContext:
        if name in self.hooks:
            raise ProtocolException("INVALID_PAYLOAD", f"Duplicate hook registration: {name}")
        self.hooks[name] = fn
        return self

    def override_component(self, key: str, adapter_id: str) -> PluginRegistrationContext:
        if key in self.component_overrides:
            raise ProtocolException("INVALID_PAYLOAD", f"Component override collision on key: {key}")
        self.component_overrides[key] = adapter_id
        return self

    def apply_to_panel(self, base: PanelDefinition) -> PanelDefinition:
        resources = dict(base.resources)
        for slug, res in self.resources.items():
            if slug in resources:
                raise ProtocolException("INVALID_PAYLOAD", f"Panel '{base.id}' resource collision on '{slug}'.")
            resources[slug] = res

        pages = list(base.pages)
        existing_slugs = {p.slug for p in pages}
        for slug, pg in self.pages.items():
            if slug in existing_slugs:
                raise ProtocolException("INVALID_PAYLOAD", f"Panel '{base.id}' page collision on '{slug}'.")
            pages.append(pg)

        widgets = list(base.widgets) + list(self.widgets.values())
        return replace(base, resources=resources, pages=pages, widgets=widgets)


class PanelPluginContract(Protocol):
    @property
    def manifest(self) -> PluginManifest: ...

    def register(self, ctx: PluginRegistrationContext) -> None: ...

    def teardown(self) -> None: ...


class PluginManager:
    CORE_VERSION = "0.1.0"
    PROTOCOL_VERSION = "1.0.0"

    def __init__(self, core_version: str = CORE_VERSION, protocol_version: str = PROTOCOL_VERSION) -> None:
        self._core_version = core_version
        self._protocol_version = protocol_version
        self._plugins: dict[str, tuple[PanelPluginContract, dict[str, Callable[[Any], Any]]]] = {}
        self._merged = PluginRegistrationContext()

    def register(self, plugin: PanelPluginContract) -> PluginManager:
        m = plugin.manifest
        if m.id in self._plugins:
            raise ProtocolException("INVALID_PAYLOAD", f"Duplicate plugin ID: {m.id}")
        if not satisfies_semver(self._core_version, m.panel_suite_range):
            raise ProtocolException(
                "VALIDATION_FAILED",
                f"Plugin '{m.id}@{m.version}' requires panel_suite '{m.panel_suite_range}', running '{self._core_version}'.",
            )
        if not satisfies_semver(self._protocol_version, m.protocol_range):
            raise ProtocolException(
                "VALIDATION_FAILED",
                f"Plugin '{m.id}@{m.version}' requires protocol '{m.protocol_range}', running '{self._protocol_version}'.",
            )

        local = PluginRegistrationContext()
        plugin.register(local)
        for res in local.resources.values():
            self._merged.add_resource(res)
        for pg in local.pages.values():
            self._merged.add_page(pg)
        for w in local.widgets.values():
            self._merged.add_widget(w)
        for k, v in local.component_overrides.items():
            self._merged.override_component(k, v)

        self._plugins[m.id] = (plugin, local.hooks)
        return self

    def resolved_order(self) -> list[str]:
        in_degree: dict[str, int] = {pid: 0 for pid in self._plugins}
        edges: dict[str, list[str]] = {pid: [] for pid in self._plugins}

        for pid, (plugin, _) in self._plugins.items():
            for dep_id, dep_range in plugin.manifest.dependencies.items():
                if dep_id not in self._plugins:
                    raise ProtocolException("NOT_FOUND", f"Plugin '{pid}' depends on missing plugin '{dep_id}'.")
                dep_ver = self._plugins[dep_id][0].manifest.version
                if not satisfies_semver(dep_ver, dep_range):
                    raise ProtocolException(
                        "VALIDATION_FAILED",
                        f"Plugin '{pid}' requires '{dep_id}:{dep_range}', found '{dep_ver}'.",
                    )
                edges[dep_id].append(pid)
                in_degree[pid] += 1

        queue = sorted(pid for pid, deg in in_degree.items() if deg == 0)
        ordered: list[str] = []
        while queue:
            curr = queue.pop(0)
            ordered.append(curr)
            for nxt in edges[curr]:
                in_degree[nxt] -= 1
                if in_degree[nxt] == 0:
                    queue.append(nxt)
                    queue.sort()

        if len(ordered) != len(self._plugins):
            raise ProtocolException("VALIDATION_FAILED", "Cyclic plugin dependency detected.")
        return ordered

    def apply_to_panel(self, panel: PanelDefinition) -> PanelDefinition:
        self.resolved_order()
        return self._merged.apply_to_panel(panel)

    def component_overrides(self) -> dict[str, str]:
        return dict(self._merged.component_overrides)

    def dispatch_hook(self, hook_name: str, payload: Any) -> Any:
        cur = payload
        for pid in self.resolved_order():
            fn = self._plugins[pid][1].get(hook_name)
            if fn is not None:
                cur = fn(cur)
        return cur

    def teardown_all(self) -> None:
        for pid in reversed(self.resolved_order()):
            self._plugins[pid][0].teardown()

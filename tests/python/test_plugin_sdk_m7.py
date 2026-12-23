from __future__ import annotations

import pathlib
import sys

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
PY_CORE_SRC = REPO_ROOT / "packages" / "backend-python-core" / "src"
if str(PY_CORE_SRC) not in sys.path:
    sys.path.insert(0, str(PY_CORE_SRC))

from panel_suite_core import (  # noqa: E402
    PanelDefinition,
    PluginManager,
    PluginManifest,
    PluginRegistrationContext,
    ProtocolException,
    ResourceDefinition,
    satisfies_semver,
)


class _DemoRbacPlugin:
    @property
    def manifest(self) -> PluginManifest:
        return PluginManifest(
            schema_version="1.0.0",
            id="@ftpsofts/panel-suite-plugin-rbac-ui-py",
            version="0.1.0",
            kind="panel-plugin",
            license="MIT",
            panel_suite_range="^0.1.0",
            protocol_range="^1.0.0",
            entry_points={"python": "./plugin.py"},
        )

    def register(self, ctx: PluginRegistrationContext) -> None:
        self.active = True
        ctx.add_resource(ResourceDefinition(slug="roles", label="Role", plural_label="Roles", table="roles"))
        ctx.override_component("rbac:matrix", "@ftpsofts/panel-suite-plugin-rbac-ui/matrix")
        ctx.add_hook("rbac.roles", lambda payload: [*payload, "admin"])

    def teardown(self) -> None:
        self.active = False


def test_python_plugin_manager_semver_order_and_collision_rejection() -> None:
    assert satisfies_semver("0.1.3", "^0.1.0")
    assert not satisfies_semver("0.2.0", "^0.1.0")

    mgr = PluginManager("0.1.0", "1.0.0")
    plugin = _DemoRbacPlugin()
    mgr.register(plugin)

    base = PanelDefinition(id="admin", brand_name="Python RBAC", route_prefix="/admin")
    extended = mgr.apply_to_panel(base)
    assert "roles" in extended.resources
    assert mgr.component_overrides()["rbac:matrix"] == "@ftpsofts/panel-suite-plugin-rbac-ui/matrix"
    assert mgr.dispatch_hook("rbac.roles", []) == ["admin"]

    mgr.teardown_all()
    assert plugin.active is False

    with pytest.raises(ProtocolException, match="Duplicate plugin ID"):
        mgr.register(plugin)

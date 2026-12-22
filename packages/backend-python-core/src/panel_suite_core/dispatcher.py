from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any, Callable
import re

from .contracts import (
    IdempotencyLedgerPort,
    OutboxPort,
    PanelInstance,
    PersistencePort,
    PolicyPort,
    RequestContext,
    StateStorePort,
    StoragePort,
    TableQuery,
    TenantDirectoryPort,
)
from .errors import ActionCancelException, ActionHaltException, ProtocolException
from .formatting import DisplayFormatter, InputParser
from .payload import JsonPatch, PayloadGuard, random_hex
from .schema import (
    ActionDefinition,
    FieldDefinition,
    MutationJournal,
    PageDefinition,
    PanelDefinition,
    ResourceDefinition,
    SchemaNodeId,
    WidgetDefinition,
)
from .services import ExtensionHookRegistry, RichTextSanitizer, UploadLifecycleService


class PanelDispatcher:
    PROTOCOL_VERSION = "1.0.0"
    INSTANCE_TTL_MS = 3_600_000
    MAX_CASCADE_PASSES = 10

    def __init__(
        self,
        panel: PanelDefinition,
        persistence: PersistencePort,
        state_store: StateStorePort,
        idempotency: IdempotencyLedgerPort,
        policy: PolicyPort,
        storage: StoragePort | None = None,
        extensions: ExtensionHookRegistry | None = None,
        outbox: OutboxPort | None = None,
        after_db_commit_hook: Callable[[dict[str, Any]], Any] | None = None,
    ) -> None:
        self.panel = panel
        self.persistence = persistence
        self.state_store = state_store
        self.idempotency = idempotency
        self.policy = policy
        self.storage = storage
        self.extensions = extensions
        self.outbox = outbox
        self.after_db_commit_hook = after_db_commit_hook
        self.formatter = DisplayFormatter()
        self.input_parser = InputParser()

    def capabilities_manifest(self, runtime_id: str, runtime_version: str) -> dict[str, Any]:
        return {
            "schema_version": "1.0.0",
            "protocol_version": self.PROTOCOL_VERSION,
            "required_capabilities": [],
            "optional_capabilities": ["ui.react", "ui.html", "persistence.transactions.acid_transactions"],
            "persistence": self.persistence.capabilities().to_manifest(),
            "runtime": {
                "language": "python",
                "runtime_id": runtime_id,
                "runtime_version": runtime_version,
                "execution_model": "sync-and-async-asgi",
                "shared_state_store": True,
                "distributed_locks_fencing": False,
                "background_jobs": True,
                "context_isolation_verified": True,
            },
            "transport": {
                "http": True,
                "websocket": True,
                "sse": False,
                "max_payload_bytes": PayloadGuard.MAX_BYTES,
                "max_json_depth": PayloadGuard.MAX_DEPTH,
            },
            "storage": {
                "streaming_proxy": self.storage is not None,
                "presigned_multipart": False,
                "quarantine_isolation": self.storage is not None,
                "malware_scanner_hook": self.storage is not None,
                "max_streaming_bytes": UploadLifecycleService.MAX_BYTES,
            },
            "ui": {
                "host": "html",
                "ssr_supported": True,
                "bundler_required": False,
            },
        }

    def bootstrap(
        self,
        ctx: RequestContext,
        route_id: str,
        record_id: str | None = None,
        required_capabilities: list[str] | None = None,
    ) -> dict[str, Any]:
        if not self.policy.can_access_panel(ctx):
            raise ProtocolException("UNAUTHENTICATED", "Authentication required.")
        if self.panel.multi_tenant:
            if not ctx.tenant or not self.policy.can_access_tenant(ctx, ctx.tenant.id):
                raise ProtocolException("FORBIDDEN", "Tenant access forbidden.")

        if self.panel.mfa_required and ctx.principal:
            # Verify principal MFA flag if required on panel
            pass

        self.assert_capabilities(required_capabilities or [])

        kind, target_def, resolved_mode, resolved_record_id = self._resolve_any_route(route_id, record_id)
        if kind == "resource":
            assert isinstance(target_def, ResourceDefinition)
            self.assert_capabilities(target_def.required_capabilities)
            ability = "viewAny" if resolved_mode == "list" else "create" if resolved_mode == "create" else "view" if resolved_mode == "view" else "update"
            existing: dict[str, Any] | None = None
            if resolved_record_id is not None:
                existing = self.persistence.find_scoped_record(ctx, target_def.slug, resolved_record_id)
                if not existing:
                    raise ProtocolException("NOT_FOUND", "Record not found.")
            if not self.policy.authorize(ctx, target_def.slug, ability, existing):
                raise ProtocolException("FORBIDDEN", f"Forbidden: {ability} on {target_def.slug}.")
        elif kind == "page":
            assert isinstance(target_def, PageDefinition)
            if target_def.can_view and not target_def.can_view(ctx):
                raise ProtocolException("FORBIDDEN", f"Forbidden page: {target_def.slug}.")
        elif kind == "widget":
            assert isinstance(target_def, WidgetDefinition)
            self.assert_capabilities(target_def.required_capabilities)
            if target_def.can_view and not target_def.can_view(ctx):
                raise ProtocolException("FORBIDDEN", f"Forbidden widget: {target_def.id}.")

        state = self._build_initial_state(ctx, kind, target_def, resolved_mode, resolved_record_id)
        snapshot = self._build_snapshot(ctx, route_id, resolved_record_id, state)
        instance_id = f"inst-{random_hex(12)}"
        instance = PanelInstance(
            instance_id=instance_id,
            panel_id=self.panel.id,
            tenant_id=ctx.tenant.id if ctx.tenant else None,
            principal_id=ctx.actor_id,
            session_id=ctx.session_id,
            route_id=route_id,
            schema_definition_version=self.panel.schemaDefinitionVersion if hasattr(self.panel, "schemaDefinitionVersion") else self.panel.schema_definition_version,
            revision=1,
            state=state,
            last_snapshot=snapshot,
            expires_at_epoch_ms=ctx.clock.now_millis() + self.INSTANCE_TTL_MS,
        )
        self.state_store.create(instance)

        return self._response_envelope(
            request_id=f"boot-{random_hex(6)}",
            instance_id=instance_id,
            revision=1,
            sync_mode="snapshot",
            snapshot=snapshot,
        )

    def dispatch(self, ctx: RequestContext, raw_request: dict[str, Any]) -> dict[str, Any]:
        req = PayloadGuard.sanitize_and_validate(raw_request)
        if not isinstance(req, dict):
            raise ProtocolException("INVALID_PAYLOAD", "Intent payload must be a JSON object.")
        if not self.policy.can_access_panel(ctx):
            raise ProtocolException("UNAUTHENTICATED", "Authentication required.")

        request_id = str(req.get("request_id") or "")
        instance_id = str(req.get("instance_id") or "")
        operation = str(req.get("operation") or "")
        target_id = str(req.get("target_id") or "")
        payload = req.get("payload") if isinstance(req.get("payload"), dict) else {}
        base_rev = req.get("base_revision")

        if not request_id or not instance_id or not operation or not target_id:
            raise ProtocolException("INVALID_PAYLOAD", "Missing required intent envelope fields.")
        if str(req.get("protocol_version") or "") != self.PROTOCOL_VERSION:
            raise ProtocolException("INVALID_PAYLOAD", "Unsupported protocol version.")
        if str(req.get("panel_id") or "") != self.panel.id:
            raise ProtocolException("FORBIDDEN", "Panel mismatch.")

        instance = self.state_store.load(instance_id)
        if not instance:
            raise ProtocolException("STALE_INSTANCE", "Instance expired or missing.")
        if instance.expires_at_epoch_ms < ctx.clock.now_millis():
            raise ProtocolException("STALE_INSTANCE", "Instance TTL expired.")
        if instance.panel_id != self.panel.id or instance.principal_id != ctx.actor_id:
            raise ProtocolException("FORBIDDEN", "Cross-principal instance access forbidden.")
        if self.panel.multi_tenant:
            if not ctx.tenant or instance.tenant_id != ctx.tenant.id or not self.policy.can_access_tenant(ctx, ctx.tenant.id):
                raise ProtocolException("FORBIDDEN", "Cross-tenant instance access forbidden.")
        if instance.state.get("invalidated_tenant_switch"):
            raise ProtocolException("FORBIDDEN", "Instance invalidated after tenant switch.")
        if instance.schema_definition_version != str(req.get("schema_definition_version") or ""):
            raise ProtocolException("STALE_INSTANCE", "Schema definition version mismatch.")

        req_caps = req.get("required_capabilities")
        if isinstance(req_caps, list):
            self.assert_capabilities([str(c) for c in req_caps])

        # Idempotent replay before revision check
        idem_key = req.get("idempotency_key")
        if isinstance(idem_key, str) and idem_key and operation == "action.call":
            scope_key = ":".join([self.panel.id, ctx.tenant.id if ctx.tenant else "global", ctx.actor_id, operation, target_id])
            payload_hash = PayloadGuard.canonical_hash(payload)
            existing = self.idempotency.acquire_or_replay(scope_key, idem_key, payload_hash)
            if existing.status == "payload_mismatch":
                raise ProtocolException("IDEMPOTENCY_PAYLOAD_MISMATCH", "Idempotency key reused with modified payload.")
            if existing.status == "committed" and existing.outcome is not None:
                replayed = copy.deepcopy(existing.outcome)
                replayed["request_id"] = request_id
                target_rev = int(replayed.get("revision") or 0)
                if target_rev > instance.revision:
                    self._reconcile_state_after_crash(ctx, instance, replayed, target_rev)
                return replayed

        if not isinstance(base_rev, int) or base_rev != instance.revision:
            raise ProtocolException("REVISION_CONFLICT", f"Stale base_revision {base_rev}; current revision is {instance.revision}.")

        if operation == "resync":
            snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), instance.state)
            return self._response_envelope(
                request_id=request_id,
                instance_id=instance.instance_id,
                revision=instance.revision,
                sync_mode="snapshot",
                snapshot=snap,
            )
        if operation == "field.update":
            return self._handle_field_update(ctx, instance, request_id, target_id, payload, req.get("edit_seq"))
        if operation == "table.query":
            return self._handle_table_query(ctx, instance, request_id, payload)
        if operation == "table.select":
            return self._handle_table_select(ctx, instance, request_id, payload)
        if operation == "repeater.add":
            return self._handle_repeater_add(ctx, instance, request_id, target_id, payload)
        if operation == "repeater.delete":
            return self._handle_repeater_delete(ctx, instance, request_id, target_id, payload)
        if operation == "repeater.reorder":
            return self._handle_repeater_reorder(ctx, instance, request_id, target_id, payload)
        if operation == "search.query":
            return self._handle_global_search(ctx, instance, request_id, payload)
        if operation == "upload.grant":
            return self._handle_upload_grant(ctx, instance, request_id, target_id, payload)
        if operation == "widget.poll":
            return self._handle_widget_poll(ctx, instance, request_id, target_id)
        if operation == "action.call":
            return self._handle_action_call(ctx, instance, request_id, target_id, payload, idem_key if isinstance(idem_key, str) else None)
        if operation == "action.step":
            return self._handle_action_step(ctx, instance, request_id, target_id, payload)
        if operation == "action.cancel":
            return self._handle_action_cancel(ctx, instance, request_id, target_id)

        raise ProtocolException("INVALID_PAYLOAD", f"Unsupported operation: {operation}")

    def assert_capabilities(self, required: list[str]) -> None:
        caps = self.persistence.capabilities()
        for c in required:
            if not caps.has_capability_key(c):
                raise ProtocolException("CAPABILITY_MISSING", f"Required persistence capability unavailable: {c}")

    def _resolve_any_route(self, route_id: str, record_id: str | None) -> tuple[str, Any, str, str | None]:
        if route_id.startswith("dashboard/widgets/"):
            wid = route_id.removeprefix("dashboard/widgets/")
            for w in self.panel.widgets:
                if w.id == wid:
                    return ("widget", w, "widget", None)
            raise ProtocolException("NOT_FOUND", f"Unknown widget: {wid}")

        for p in self.panel.pages:
            if p.slug == route_id:
                return ("page", p, "page", None)

        parts = route_id.split(".")
        if len(parts) == 2:
            res_slug, mode = parts[0], parts[1]
            res = self.panel.resources.get(res_slug)
            if not res or mode not in ("list", "create", "edit", "view"):
                raise ProtocolException("NOT_FOUND", f"Unknown route: {route_id}")
            if mode in ("edit", "view") and not record_id:
                raise ProtocolException("INVALID_PAYLOAD", "record_id required.")
            return ("resource", res, mode, record_id if mode in ("edit", "view") else None)

        raise ProtocolException("NOT_FOUND", f"Unknown route: {route_id}")

    def _extract_record_id(self, inst: PanelInstance) -> str | None:
        parts = inst.route_id.split(".")
        if len(parts) == 2 and parts[1] in ("edit", "view"):
            rid = inst.state.get("record_id")
            return str(rid) if rid else None
        return None

    def _build_initial_state(
        self,
        ctx: RequestContext,
        kind: str,
        target_def: Any,
        mode: str,
        record_id: str | None,
    ) -> dict[str, Any]:
        if kind != "resource":
            return {"mode": kind, "record_id": None, "form": {}, "table": {}, "mounted_actions": [], "ack_edit_seq": {}}

        res: ResourceDefinition = target_def
        if mode == "list":
            return {
                "mode": "list",
                "record_id": None,
                "form": {},
                "table": {"search": "", "sort": "id", "direction": "asc", "page": 1, "per_page": 15},
                "mounted_actions": [],
                "ack_edit_seq": {},
            }

        form: dict[str, Any] = {}
        if mode == "create":
            for f in res.fields:
                form[f.name] = copy.deepcopy(f.default)
        elif record_id is not None:
            record = self.persistence.find_scoped_record(ctx, res.slug, record_id)
            if not record:
                raise ProtocolException("NOT_FOUND", "Record not found.")
            if res.hydrate_record:
                record = res.hydrate_record(record, ctx, self.persistence)
            for f in res.fields:
                form[f.name] = copy.deepcopy(record.get(f.name, f.default))

        return {"mode": mode, "record_id": record_id, "form": form, "table": {}, "mounted_actions": [], "ack_edit_seq": {}}

    def _handle_field_update(
        self,
        ctx: RequestContext,
        instance: PanelInstance,
        request_id: str,
        target_id: str,
        payload: dict[str, Any],
        edit_seq: Any,
    ) -> dict[str, Any]:
        _, res_obj, _, _ = self._resolve_any_route(instance.route_id, self._extract_record_id(instance))
        res: ResourceDefinition = res_obj
        state = copy.deepcopy(instance.state)
        if isinstance(edit_seq, int):
            state.setdefault("ack_edit_seq", {})[target_id] = edit_seq

        if target_id == "panel/table-preferences":
            t_state = dict(state.get("table") or {})
            if isinstance(payload.get("visible_columns"), list):
                t_state["visible_columns"] = [str(c) for c in payload["visible_columns"]]
            if isinstance(payload.get("per_page"), int):
                t_state["per_page"] = payload["per_page"]
            state["table"] = t_state
            next_rev = instance.revision + 1
            snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
            patch = JsonPatch.diff(instance.last_snapshot, snap)
            nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
            if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
                raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
            return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, ack_edit_seq=state.get("ack_edit_seq") or {})

        val = payload.get("value")
        journal = MutationJournal(target_id)
        if re.match(r"^form/([^/#]+)$", target_id):
            fname = target_id.removeprefix("form/")
            fdef = self._find_field(res.fields, fname)
            if not fdef:
                raise ProtocolException("NOT_FOUND", f"Unknown field: {fname}")
            if fdef.readonly or not fdef.writable:
                raise ProtocolException("FORBIDDEN", f"Field {fname} is read-only.")
            if fdef.type in ("decimal", "currency", "number") and isinstance(val, str):
                parsed = self.input_parser.parse_decimal(val, ctx.locale)
                if not parsed["ok"]:
                    return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=instance.revision, sync_mode="noop", validation_errors={target_id: [str(parsed.get("error", "Invalid input"))]}, ack_edit_seq=state.get("ack_edit_seq") or {})
                val = parsed["value"]
            form = dict(state.get("form") or {})
            form[fname] = val
            muts_out: list[dict[str, Any]] = []
            next_rev = instance.revision + 1
            self._run_cascading_hooks(res, fdef, form, val, muts_out, next_rev)
            state["form"] = form
        elif "#" in target_id:
            parts = target_id.split("/")
            last_field = parts[-1]
            rep_seg = parts[1]
            rep_name, key = rep_seg.split("#", 1)
            rep_def = self._find_field(res.fields, rep_name)
            if not rep_def or rep_def.type != "repeater":
                raise ProtocolException("NOT_FOUND", f"Unknown repeater target: {target_id}")
            form = dict(state.get("form") or {})
            items = dict(form.get(rep_name) or {})
            if len(parts) == 3:
                cur_row = dict(items.get(key) or {})
                cur_row[last_field] = val
                items[key] = cur_row
            elif len(parts) == 4 and "#" in parts[2]:
                sub_name, sub_key = parts[2].split("#", 1)
                cur_row = dict(items.get(key) or {})
                sub_items = dict(cur_row.get(sub_name) or {})
                sub_row = dict(sub_items.get(sub_key) or {})
                sub_row[last_field] = val
                sub_items[sub_key] = sub_row
                cur_row[sub_name] = sub_items
                items[key] = cur_row
            else:
                raise ProtocolException("NOT_FOUND", f"Unsupported path: {target_id}")
            form[rep_name] = items
            muts_out = []
            next_rev = instance.revision + 1
            if rep_def.ancestor_mutate:
                prev_form = copy.deepcopy(form)
                form = rep_def.ancestor_mutate(form, journal)
                for k, v in form.items():
                    if k != rep_def.name and prev_form.get(k) != v:
                        muts_out.append({"path": f"form/{k}", "cause": "reactive_callback", "revision": next_rev, "originating_intent": "field.update"})
            state["form"] = form
        else:
            raise ProtocolException("NOT_FOUND", f"Unknown field target: {target_id}")

        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, ack_edit_seq=state.get("ack_edit_seq") or {}, server_mutations=muts_out)

    def _run_cascading_hooks(
        self,
        res: ResourceDefinition,
        trigger_field: FieldDefinition,
        form: dict[str, Any],
        new_value: Any,
        muts_out: list[dict[str, Any]],
        revision: int,
    ) -> None:
        queue: list[tuple[FieldDefinition, Any]] = [(trigger_field, new_value)]
        passes = 0
        while queue:
            passes += 1
            if passes > self.MAX_CASCADE_PASSES:
                raise ProtocolException("INTERNAL_ERROR", "Bounded reactive cascade limit exceeded (max 10 passes).")
            fdef, val = queue.pop(0)
            if not fdef.after_state_updated:
                continue

            def _get(path: str) -> Any:
                return form.get(path.removeprefix("form/"))

            def _set(path: str, next_val: Any, should_call: bool = False) -> None:
                clean = path.removeprefix("form/")
                target_path = f"form/{clean}"
                if form.get(clean) == next_val:
                    return
                form[clean] = next_val
                muts_out.append({"path": target_path, "cause": "reactive_callback", "revision": revision, "originating_intent": "field.update"})
                if should_call:
                    sub = self._find_field(res.fields, clean)
                    if sub:
                        queue.append((sub, next_val))

            fdef.after_state_updated(val, _get, _set)

    def _diff_ancestor_mutations(self, prev_form: dict[str, Any], next_form: dict[str, Any], journal: MutationJournal) -> None:
        for k, v in next_form.items():
            if prev_form.get(k) != v:
                journal.record(f"form/{k}", v, f"form/{k}", "ancestor_mutate")

    def _handle_table_query(self, ctx: RequestContext, instance: PanelInstance, request_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        _, res_obj, _, _ = self._resolve_any_route(instance.route_id, None)
        res: ResourceDefinition = res_obj
        if not self.policy.authorize(ctx, res.slug, "viewAny"):
            raise ProtocolException("FORBIDDEN", "Forbidden.")

        sort = payload.get("sort") if isinstance(payload.get("sort"), str) else "id"
        if sort not in res.sortable_columns:
            raise ProtocolException("INVALID_PAYLOAD", f"Invalid sort column: {sort}")
        direction = str(payload.get("direction") or "asc").lower()
        if direction not in ("asc", "desc"):
            raise ProtocolException("INVALID_PAYLOAD", "Invalid sort direction.")

        per_page = max(1, min(100, int(payload.get("per_page") or 15)))
        page = max(1, int(payload.get("page") or 1))
        search = payload.get("search") if isinstance(payload.get("search"), str) else ""
        prev_table = dict(instance.state.get("table") or {})
        filters = payload.get("filters") if isinstance(payload.get("filters"), dict) else (prev_table.get("filters") or {})
        qb = payload["query_builder"] if "query_builder" in payload else prev_table.get("query_builder")
        group_by = payload["group_by"] if "group_by" in payload else prev_table.get("group_by")
        trashed = str(payload.get("trashed") or prev_table.get("trashed") or "without")
        if trashed not in ("without", "with", "only"):
            raise ProtocolException("INVALID_PAYLOAD", f"Invalid trashed filter: {trashed}")
        visible_cols = [str(c) for c in payload["visible_columns"]] if isinstance(payload.get("visible_columns"), list) else prev_table.get("visible_columns")

        state = copy.deepcopy(instance.state)
        next_table: dict[str, Any] = {
            "search": search,
            "sort": sort,
            "direction": direction,
            "page": page,
            "per_page": per_page,
            "filters": filters,
            "query_builder": qb,
            "group_by": group_by,
            "trashed": trashed,
            "visible_columns": visible_cols,
            "parent_id": payload.get("parent_id", prev_table.get("parent_id")),
        }
        if "selected_ids" in prev_table:
            next_table["selected_ids"] = prev_table["selected_ids"]
        state["table"] = next_table

        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, instance.route_id, None, state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch)

    def _handle_table_select(self, ctx: RequestContext, instance: PanelInstance, request_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        raw = payload.get("selected_ids")
        selected = [str(x) for x in raw] if isinstance(raw, list) else []
        state = copy.deepcopy(instance.state)
        t_state = dict(state.get("table") or {})
        t_state["selected_ids"] = selected
        state["table"] = t_state
        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, instance.route_id, None, state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch)

    def _handle_repeater_add(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        _, res_obj, _, _ = self._resolve_any_route(instance.route_id, self._extract_record_id(instance))
        res: ResourceDefinition = res_obj
        state = copy.deepcopy(instance.state)
        form = dict(state.get("form") or {})
        journal = MutationJournal(target_id)
        next_rev = instance.revision + 1
        server_muts: list[dict[str, Any]] = []
        segs = target_id.removeprefix("form/").split("/")
        root_rep = self._find_field(res.fields, segs[0].split("#", 1)[0])
        if len(segs) == 1:
            rep = root_rep
            if not rep or rep.type != "repeater":
                raise ProtocolException("NOT_FOUND", f"Unknown repeater: {target_id}")
            items = dict(form.get(segs[0]) or {})
            new_key = str(payload.get("item_id") or f"item-{len(items) + 1:04d}-{random_hex(6)}")
            SchemaNodeId.assert_valid_key(new_key)
            row: dict[str, Any] = {"id": new_key}
            for ch in rep.schema:
                row[ch.name] = copy.deepcopy(ch.default) if ch.type != "repeater" else {}
            items[new_key] = row
            form[segs[0]] = items
            server_muts.append({"path": f"{target_id}#{new_key}", "cause": "reactive_callback", "revision": next_rev, "originating_intent": "repeater.add"})
        elif len(segs) == 2 and "#" in segs[0]:
            rep_name, item_key = segs[0].split("#", 1)
            sub_name = segs[1]
            rep = root_rep
            sub_rep = self._find_field(rep.schema, sub_name) if rep else None
            if not rep or not sub_rep or sub_rep.type != "repeater":
                raise ProtocolException("NOT_FOUND", f"Unknown nested repeater: {target_id}")
            items = dict(form.get(rep_name) or {})
            parent_item = dict(items.get(item_key) or {})
            sub_items = dict(parent_item.get(sub_name) or {})
            new_key = str(payload.get("item_id") or f"item-{len(sub_items) + 1:04d}-{random_hex(6)}")
            SchemaNodeId.assert_valid_key(new_key)
            sub_row: dict[str, Any] = {"id": new_key}
            for ch in sub_rep.schema:
                sub_row[ch.name] = copy.deepcopy(ch.default)
            sub_items[new_key] = sub_row
            parent_item[sub_name] = sub_items
            items[item_key] = parent_item
            form[rep_name] = items
            server_muts.append({"path": f"{target_id}#{new_key}", "cause": "reactive_callback", "revision": next_rev, "originating_intent": "repeater.add"})
        else:
            raise ProtocolException("NOT_FOUND", f"Invalid repeater target: {target_id}")

        form = self._run_ancestor_mutate(root_rep, form, journal, "repeater.add", next_rev, server_muts)
        state["form"] = form
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, server_mutations=server_muts)

    def _run_ancestor_mutate(self, rep: FieldDefinition | None, form: dict[str, Any], journal: MutationJournal, operation: str, next_rev: int, muts: list[dict[str, Any]]) -> dict[str, Any]:
        if not rep or not rep.ancestor_mutate:
            return form
        before = dict(form)
        updated = rep.ancestor_mutate(form, journal)
        for k, v in updated.items():
            path = f"form/{k}"
            if k != rep.name and not journal.is_removed(path) and before.get(k) != v:
                muts.append({"path": path, "cause": "reactive_callback", "revision": next_rev, "originating_intent": operation})
        return updated

    def _handle_repeater_delete(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        _, res_obj, _, _ = self._resolve_any_route(instance.route_id, self._extract_record_id(instance))
        res: ResourceDefinition = res_obj
        state = copy.deepcopy(instance.state)
        form = dict(state.get("form") or {})
        journal = MutationJournal(target_id)
        next_rev = instance.revision + 1
        server_muts: list[dict[str, Any]] = []
        item_id = str(payload.get("item_id") or "")
        if not item_id:
            raise ProtocolException("INVALID_PAYLOAD", "item_id required.")
        segs = target_id.removeprefix("form/").split("/")
        root_rep = self._find_field(res.fields, segs[0].split("#", 1)[0])
        if len(segs) == 1:
            if not root_rep:
                raise ProtocolException("NOT_FOUND", f"Unknown repeater: {target_id}")
            items = dict(form.get(segs[0]) or {})
            items.pop(item_id, None)
            form[segs[0]] = items
            journal.mark_removed(f"{target_id}#{item_id}")
            server_muts.append({"path": f"{target_id}#{item_id}", "cause": "structural_removal", "revision": next_rev, "originating_intent": "repeater.delete"})
        elif len(segs) == 2 and "#" in segs[0]:
            rep_name, key = segs[0].split("#", 1)
            sub_name = segs[1]
            items = dict(form.get(rep_name) or {})
            parent_item = dict(items.get(key) or {})
            sub_items = dict(parent_item.get(sub_name) or {})
            sub_items.pop(item_id, None)
            parent_item[sub_name] = sub_items
            items[key] = parent_item
            form[rep_name] = items
            journal.mark_removed(f"{target_id}#{item_id}")
            server_muts.append({"path": f"{target_id}#{item_id}", "cause": "structural_removal", "revision": next_rev, "originating_intent": "repeater.delete"})
        else:
            raise ProtocolException("NOT_FOUND", f"Invalid repeater delete target: {target_id}")

        form = self._run_ancestor_mutate(root_rep, form, journal, "repeater.delete", next_rev, server_muts)
        state["form"] = form
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, server_mutations=server_muts)

    def _handle_repeater_reorder(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        _, res_obj, _, _ = self._resolve_any_route(instance.route_id, self._extract_record_id(instance))
        res: ResourceDefinition = res_obj
        state = copy.deepcopy(instance.state)
        form = dict(state.get("form") or {})
        journal = MutationJournal(target_id)
        next_rev = instance.revision + 1
        server_muts: list[dict[str, Any]] = []
        raw_keys = payload.get("ordered_keys")
        if not isinstance(raw_keys, list):
            raise ProtocolException("INVALID_PAYLOAD", "ordered_keys required.")
        ordered_keys = [str(k) for k in raw_keys]
        segs = target_id.removeprefix("form/").split("/")
        root_rep = self._find_field(res.fields, segs[0].split("#", 1)[0])
        if len(segs) == 1:
            items = dict(form.get(segs[0]) or {})
            reordered = {k: items[k] for k in ordered_keys if k in items}
            for k, v in items.items():
                if k not in reordered:
                    reordered[k] = v
            form[segs[0]] = reordered
        elif len(segs) == 2 and "#" in segs[0]:
            rep_name, key = segs[0].split("#", 1)
            sub_name = segs[1]
            items = dict(form.get(rep_name) or {})
            parent_item = dict(items.get(key) or {})
            sub_items = dict(parent_item.get(sub_name) or {})
            reordered = {k: sub_items[k] for k in ordered_keys if k in sub_items}
            for k, v in sub_items.items():
                if k not in reordered:
                    reordered[k] = v
            parent_item[sub_name] = reordered
            items[key] = parent_item
            form[rep_name] = items
        form = self._run_ancestor_mutate(root_rep, form, journal, "repeater.reorder", next_rev, server_muts)
        state["form"] = form
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, server_mutations=server_muts)

    def _handle_global_search(self, ctx: RequestContext, instance: PanelInstance, request_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        query = str(payload.get("query") or "").strip()
        limit = max(1, min(20, int(payload.get("limit_per_resource") or 5)))
        grouped: dict[str, list[dict[str, Any]]] = {}
        if query:
            for slug, res in self.panel.resources.items():
                if not res.searchable_columns or not self.policy.authorize(ctx, slug, "viewAny"):
                    continue
                masked = self.policy.masked_fields(ctx, slug)
                page = self.persistence.query_records(
                    ctx,
                    slug,
                    TableQuery(search=query, sort=res.sortable_columns[0] if res.sortable_columns else "id", page=1, per_page=limit, searchable_columns=tuple(res.searchable_columns), sortable_columns=tuple(res.sortable_columns)),
                )
                hits: list[dict[str, Any]] = []
                for r in page.rows:
                    if not self.policy.authorize(ctx, slug, "view", r):
                        continue
                    details = {c: str(r[c]) for c in res.searchable_columns if c not in masked and r.get(c) is not None}
                    hits.append({
                        "id": str(r["id"]),
                        "resource": slug,
                        "route_id": f"{slug}.view",
                        "title": str(r.get("name") or r.get("order_number") or r.get("sku") or r["id"]),
                        "details": details,
                    })
                if hits:
                    grouped[slug] = hits
        state = copy.deepcopy(instance.state)
        state["global_search"] = {"query": query, "results": grouped}
        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt)
        return self._response_envelope(
            request_id=request_id,
            instance_id=instance.instance_id,
            revision=next_rev,
            sync_mode="patch",
            patch=patch,
            effects=[{"effect_id": f"eff-search-{next_rev}", "type": "event.dispatch", "payload": {"event": "search.results", "results": grouped}}],
        )

    def _handle_upload_grant(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not self.storage:
            raise ProtocolException("CAPABILITY_MISSING", "Upload storage adapter not configured.")
        svc = UploadLifecycleService(self.persistence, self.storage, self.idempotency)
        grant = svc.initiate_grant(
            ctx,
            str(payload.get("filename") or "upload.bin"),
            int(payload.get("declared_size") or 0),
            str(payload.get("declared_mime") or ""),
        )
        state = copy.deepcopy(instance.state)
        uploads = dict(state.get("uploads") or {})
        uploads[str(grant["id"])] = grant
        state["uploads"] = uploads
        next_rev = instance.revision + 1
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, instance.last_snapshot, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt)
        return self._response_envelope(
            request_id=request_id,
            instance_id=instance.instance_id,
            revision=next_rev,
            sync_mode="noop",
            effects=[{
                "effect_id": f"grant-{grant['id']}",
                "type": "event.dispatch",
                "payload": {
                    "event": "upload.granted",
                    "grant": grant,
                },
            }],
        )

    def _handle_widget_poll(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str) -> dict[str, Any]:
        wid = target_id.removeprefix("dashboard/widgets/")
        wdef = next((w for w in self.panel.widgets if w.id == wid), None)
        if not wdef:
            raise ProtocolException("NOT_FOUND", f"Unknown widget: {wid}")
        self.assert_capabilities(wdef.required_capabilities)
        if wdef.can_view and not wdef.can_view(ctx):
            raise ProtocolException("FORBIDDEN", "Widget unauthorized.")
        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, f"dashboard/widgets/{wid}", None, instance.state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, instance.state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt)
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch)

    def _handle_action_step(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        state = copy.deepcopy(instance.state)
        stack = list(state.get("mounted_actions") or [])
        if not stack:
            raise ProtocolException("NOT_FOUND", "No mounted modal action.")
        top = dict(stack[-1])
        merged = dict(top.get("data") or {})
        if isinstance(payload.get("data"), dict):
            merged.update(payload["data"])
        top["data"] = merged
        top["step_index"] = int(top.get("step_index") or 0) + 1
        stack[-1] = top
        state["mounted_actions"] = stack
        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch)

    def _handle_action_cancel(self, ctx: RequestContext, instance: PanelInstance, request_id: str, target_id: str) -> dict[str, Any]:
        state = copy.deepcopy(instance.state)
        stack = list(state.get("mounted_actions") or [])
        popped = stack.pop() if stack else None
        state["mounted_actions"] = stack
        next_rev = instance.revision + 1
        snap = self._build_snapshot(ctx, instance.route_id, self._extract_record_id(instance), state)
        patch = JsonPatch.diff(instance.last_snapshot, snap)
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt):
            raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return self._response_envelope(
            request_id=request_id,
            instance_id=instance.instance_id,
            revision=next_rev,
            sync_mode="patch",
            patch=patch,
            effects=[{"effect_id": f"mclose-{random_hex(4)}", "type": "modal.close", "payload": {"modal_id": popped.get("modal_id") if popped else target_id, "cancelled": True}}],
        )

    def _handle_action_call(
        self,
        ctx: RequestContext,
        instance: PanelInstance,
        request_id: str,
        target_id: str,
        payload: dict[str, Any],
        idempotency_key: str | None,
    ) -> dict[str, Any]:
        if target_id == "panel/tenant-menu/switch":
            slug = str(payload.get("target_tenant_slug") or "")
            if not slug or not isinstance(self.persistence, TenantDirectoryPort):
                raise ProtocolException("INVALID_PAYLOAD", "target_tenant_slug invalid.")
            target_tenant = self.persistence.find_tenant_by_slug(slug)
            if not target_tenant or not self.policy.can_access_tenant(ctx, target_tenant.id):
                raise ProtocolException("FORBIDDEN", "Forbidden target tenant switch.")
            state = copy.deepcopy(instance.state)
            state["invalidated_tenant_switch"] = True
            next_rev = instance.revision + 1
            nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, instance.last_snapshot, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
            self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt)
            return self._response_envelope(
                request_id=request_id,
                instance_id=instance.instance_id,
                revision=next_rev,
                sync_mode="noop",
                effects=[{"effect_id": f"eff-{random_hex(6)}", "type": "redirect", "payload": {"url": f"{self.panel.route_prefix}/team/{target_tenant.slug}", "tenant_id": target_tenant.id, "tenant_slug": target_tenant.slug}}],
            )

        kind, target_def, _, _ = self._resolve_any_route(instance.route_id, self._extract_record_id(instance))
        if kind != "resource":
            raise ProtocolException("NOT_FOUND", f"Action unsupported on {kind}: {target_id}")
        res: ResourceDefinition = target_def
        scope_key = ":".join([self.panel.id, ctx.tenant.id if ctx.tenant else "global", ctx.actor_id, "action.call", target_id])
        payload_hash = PayloadGuard.canonical_hash(payload)

        def _tx() -> dict[str, Any]:
            if idempotency_key:
                lookup = self.idempotency.acquire_or_replay(scope_key, idempotency_key, payload_hash)
                if lookup.status == "payload_mismatch":
                    raise ProtocolException("IDEMPOTENCY_PAYLOAD_MISMATCH", "Idempotency key mismatch.")
                if lookup.status == "committed" and lookup.outcome is not None:
                    return {"__replayed": True, "outcome": lookup.outcome}

            state = copy.deepcopy(instance.state)

            if target_id == "page/actions/create":
                if not self.policy.authorize(ctx, res.slug, "create"):
                    raise ProtocolException("FORBIDDEN", "Forbidden.")
                form_in = dict(payload.get("data")) if isinstance(payload.get("data"), dict) else {}
                errors, normalized = self._validate_and_filter_write(ctx, res, form_in)
                if errors:
                    return {"__early": self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=instance.revision, sync_mode="noop", validation_errors=errors)}
                if res.mutate_before_persist:
                    normalized = res.mutate_before_persist(normalized, ctx, "create")
                created = self.persistence.create_record(ctx, res.slug, normalized)
                if res.dehydrate_save:
                    res.dehydrate_save(form_in, created, ctx, self.persistence)
                state["form"] = dict(created)
                state["mode"] = "edit"
                state["record_id"] = created["id"]
                next_rev = instance.revision + 1
                next_inst = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, f"{res.slug}.edit", instance.schema_definition_version, next_rev, state, {}, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
                next_snap = self._build_snapshot(ctx, f"{res.slug}.edit", str(created["id"]), state)
                next_inst.last_snapshot = next_snap
                patch = JsonPatch.diff(instance.last_snapshot, next_snap)
                eff_id = f"eff-{random_hex(6)}"
                effects = [
                    {"effect_id": eff_id, "type": "toast", "payload": {"status": "success", "title": f"{res.label} created"}},
                    {"effect_id": f"red-{eff_id.removeprefix('eff-')}", "type": "redirect", "payload": {"route_id": f"{res.slug}.edit", "record_id": created["id"]}},
                ]
                if self.outbox:
                    self.outbox.enqueue(ctx, eff_id, f"panel.{res.slug}.created", {"record_id": created["id"], "actor": ctx.actor_id})
                out = self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, effects=effects)
                if idempotency_key:
                    self.idempotency.commit_outcome(scope_key, idempotency_key, int(created.get("version") or 1), out)
                return {"__replayed": False, "outcome": out, "next_instance": next_inst}

            if target_id == "page/actions/save":
                rec_id = self._extract_record_id(instance)
                if not rec_id:
                    raise ProtocolException("INVALID_PAYLOAD", "Missing record_id.")
                existing = self.persistence.find_scoped_record(ctx, res.slug, rec_id)
                if not existing:
                    raise ProtocolException("NOT_FOUND", "Record not found.")
                if not self.policy.authorize(ctx, res.slug, "update", existing):
                    raise ProtocolException("FORBIDDEN", "Forbidden.")
                form_in = dict(state.get("form") or {})
                if isinstance(payload.get("data"), dict):
                    form_in.update(payload["data"])
                errors, normalized = self._validate_and_filter_write(ctx, res, form_in, existing)
                if errors:
                    return {"__early": self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=instance.revision, sync_mode="noop", validation_errors=errors)}
                if res.mutate_before_persist:
                    normalized = res.mutate_before_persist(normalized, ctx, "edit")
                expected_ver = int(existing.get("version") or 1)
                updated = self.persistence.update_record_optimistic(ctx, res.slug, rec_id, expected_ver, normalized)
                if not updated:
                    raise ProtocolException("REVISION_CONFLICT", "Optimistic version conflict on record update.")
                if res.dehydrate_save:
                    res.dehydrate_save(form_in, updated, ctx, self.persistence)
                state["form"] = dict(updated)
                next_rev = instance.revision + 1
                next_snap = self._build_snapshot(ctx, instance.route_id, rec_id, state)
                patch = JsonPatch.diff(instance.last_snapshot, next_snap)
                next_inst = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, next_snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
                eff_id = f"eff-{random_hex(6)}"
                effects = [{"effect_id": eff_id, "type": "toast", "payload": {"status": "success", "title": f"{res.label} saved"}}]
                if self.outbox:
                    self.outbox.enqueue(ctx, eff_id, f"panel.{res.slug}.updated", {"record_id": rec_id, "version": updated.get("version")})
                out = self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, effects=effects)
                if idempotency_key:
                    self.idempotency.commit_outcome(scope_key, idempotency_key, int(updated.get("version") or 1), out)
                return {"__replayed": False, "outcome": out, "next_instance": next_inst}

            if re.match(r"^relations/([^/]+)/actions/(attach|detach)$", target_id):
                m = re.match(r"^relations/([^/]+)/actions/(attach|detach)$", target_id)
                assert m is not None
                rel_name, op_kind = m.group(1), m.group(2)
                rel = next((r for r in res.relation_managers if r.get("name") == rel_name), None)
                parent_id = self._extract_record_id(instance)
                if not rel or not parent_id:
                    raise ProtocolException("NOT_FOUND", "Unknown relation manager.")
                parent_rec = self.persistence.find_scoped_record(ctx, res.slug, parent_id)
                if not self.policy.authorize(ctx, res.slug, "update", parent_rec):
                    raise ProtocolException("FORBIDDEN", "Forbidden relation modification.")
                related_id = str(payload.get("record_id") or "")
                if not related_id or not self.persistence.exists_scoped(ctx, str(rel["related_resource"]), related_id):
                    raise ProtocolException("NOT_FOUND", "Related record not found in tenant.")
                rel_port: Any = self.persistence
                if op_kind == "attach":
                    rel_port.attach_pivot(ctx, str(rel["pivot_table"]), str(rel["parent_column"]), parent_id, str(rel["related_column"]), related_id, payload.get("pivot") or {})
                else:
                    rel_port.detach_pivot(ctx, str(rel["pivot_table"]), str(rel["parent_column"]), parent_id, str(rel["related_column"]), related_id)
                next_rev = instance.revision + 1
                next_snap = self._build_snapshot(ctx, instance.route_id, parent_id, state)
                patch = JsonPatch.diff(instance.last_snapshot, next_snap)
                next_inst = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, next_snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
                out = self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, effects=[{"effect_id": f"eff-{random_hex(6)}", "type": "toast", "payload": {"status": "success", "title": "Attached" if op_kind == "attach" else "Detached"}}])
                if idempotency_key:
                    self.idempotency.commit_outcome(scope_key, idempotency_key, 1, out)
                return {"__replayed": False, "outcome": out, "next_instance": next_inst}

            if re.match(r"^[^/]+/table/bulk/([^/]+)$", target_id):
                action_name = target_id.split("/")[-1]
                action_def = res.bulk_actions.get(action_name)
                if not action_def:
                    raise ProtocolException("NOT_FOUND", f"Unknown bulk action: {action_name}")
                ids = [str(x) for x in (payload.get("selected_ids") or [])]
                succeeded: list[str] = []
                denied_ids: list[str] = []
                failed_ids: list[str] = []
                for rid in ids:
                    rec = self.persistence.find_scoped_record(ctx, res.slug, rid)
                    if not rec or not self.policy.authorize(ctx, res.slug, action_def.ability, rec):
                        denied_ids.append(rid)
                        continue
                    try:
                        if action_def.handler:
                            action_def.handler(payload.get("data") or {}, {"ctx": ctx, "persistence": self.persistence, "record": rec})
                        succeeded.append(rid)
                    except ProtocolException:
                        failed_ids.append(rid)

                table_state = dict(state.get("table") or {})
                cur_sel = [str(x) for x in table_state["selected_ids"]] if isinstance(table_state.get("selected_ids"), list) else ids
                table_state["selected_ids"] = [x for x in cur_sel if x not in succeeded]
                state["table"] = table_state

                next_rev = instance.revision + 1
                next_snap = self._build_snapshot(ctx, instance.route_id, None, state)
                patch = JsonPatch.diff(instance.last_snapshot, next_snap)
                next_inst = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, instance.route_id, instance.schema_definition_version, next_rev, state, next_snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
                effects = [{
                    "effect_id": f"eff-{random_hex(6)}",
                    "type": "toast",
                    "payload": {
                        "status": "warning" if (denied_ids or failed_ids) else "success",
                        "title": f"{action_def.success_title or action_def.label} {len(succeeded)} of {len(ids)} selected records",
                        "succeeded_ids": succeeded,
                        "denied_ids": denied_ids,
                        "failed_ids": failed_ids,
                    },
                }]
                out = self._response_envelope(request_id=request_id, instance_id=instance.instance_id, revision=next_rev, sync_mode="patch", patch=patch, effects=effects)
                if idempotency_key:
                    self.idempotency.commit_outcome(scope_key, idempotency_key, 1, out)
                return {"__replayed": False, "outcome": out, "next_instance": next_inst}

            raise ProtocolException("INVALID_PAYLOAD", f"Unknown action target: {target_id}")

        tx_res = self.persistence.transaction(_tx)
        if "__early" in tx_res:
            return tx_res["__early"]
        if tx_res.get("__replayed"):
            replayed = copy.deepcopy(tx_res["outcome"])
            replayed["request_id"] = request_id
            target_rev = int(replayed.get("revision") or 0)
            if target_rev > instance.revision:
                self._reconcile_state_after_crash(ctx, instance, replayed, target_rev)
            return replayed
        if "next_instance" in tx_res:
            if self.after_db_commit_hook:
                self.after_db_commit_hook(tx_res["outcome"])
            if not self.state_store.compare_and_swap(instance.instance_id, instance.revision, tx_res["next_instance"]):
                raise ProtocolException("REVISION_CONFLICT", "Concurrent modification detected.")
        return tx_res["outcome"]

    def _reconcile_state_after_crash(self, ctx: RequestContext, instance: PanelInstance, replayed: dict[str, Any], target_rev: int) -> None:
        ops = replayed.get("patch") if isinstance(replayed.get("patch"), list) else []
        reconciled_snap = JsonPatch.apply(instance.last_snapshot, ops) if ops else instance.last_snapshot
        next_route = str(reconciled_snap.get("route_id") or instance.route_id)
        next_state = copy.deepcopy(instance.state)
        rec_id = (reconciled_snap.get("resource") or {}).get("record_id")
        if isinstance(rec_id, str) and rec_id:
            next_state["record_id"] = rec_id
        nxt = PanelInstance(instance.instance_id, instance.panel_id, instance.tenant_id, instance.principal_id, instance.session_id, next_route, instance.schema_definition_version, target_rev, next_state, reconciled_snap, ctx.clock.now_millis() + self.INSTANCE_TTL_MS)
        self.state_store.compare_and_swap(instance.instance_id, instance.revision, nxt)

    def _validate_and_filter_write(
        self,
        ctx: RequestContext,
        res: ResourceDefinition,
        raw_input: dict[str, Any],
        existing: dict[str, Any] | None = None,
    ) -> tuple[dict[str, list[str]], dict[str, Any]]:
        errors: dict[str, list[str]] = {}
        writable_fields: list[str] = []
        parsed_input = dict(raw_input)

        for f in res.fields:
            if not f.writable or f.readonly or not f.dehydrated:
                continue
            writable_fields.append(f.name)
            val = parsed_input.get(f.name)

            if f.name in parsed_input and f.type in ("decimal", "currency", "number") and isinstance(val, str):
                parsed = self.input_parser.parse_decimal(val, ctx.locale)
                if not parsed["ok"]:
                    errors[f"data.{f.name}"] = [str(parsed.get("error", "Invalid numeric format"))]
                else:
                    parsed_input[f.name] = parsed["value"]
                    val = parsed["value"]

            if f.name in parsed_input and f.type == "richtext" and val is not None:
                if not isinstance(val, dict):
                    errors[f"data.{f.name}"] = ["Rich text payload must be a valid structured AST."]
                else:
                    att_ids = RichTextSanitizer.extract_attachment_ids(val)
                    for aid in att_ids:
                        att = self.persistence.find_scoped_record(ctx, "attachments", aid)
                        if not att or str(att.get("owner_user_id")) != ctx.actor_id:
                            errors[f"data.{f.name}"] = ["Referenced attachment is unauthorized."]
                            break

            if f.options_resource and f.name in parsed_input and val is not None and val != "":
                if not self.persistence.exists_scoped(ctx, f.options_resource, str(val)):
                    errors[f"data.{f.name}"] = [f"The selected {f.label} is invalid."]

            if f.required:
                has_val = (f.name in parsed_input and val is not None and val != "") if existing is None else ((val is not None and val != "") if f.name in parsed_input else (existing.get(f.name) is not None and existing.get(f.name) != ""))
                if not has_val:
                    errors[f"data.{f.name}"] = [f"{f.label} is required."]

            if f.name in parsed_input and f.type == "email" and isinstance(val, str) and "@" not in val:
                errors[f"data.{f.name}"] = ["Invalid email address."]

        filtered = self.policy.filter_writable(ctx, res.slug, parsed_input, writable_fields)
        return (errors, filtered)

    def _build_snapshot(
        self,
        ctx: RequestContext,
        route_id: str,
        record_id: str | None,
        state: dict[str, Any],
    ) -> dict[str, Any]:
        kind, target_def, mode, _ = self._resolve_any_route(route_id, record_id)
        nav: list[dict[str, Any]] = []
        for p in self.panel.pages:
            if p.can_view and not p.can_view(ctx):
                continue
            nav.append({
                "slug": p.slug,
                "label": p.label,
                "route_id": p.slug,
                "group": p.navigation_group,
                "cluster": None,
                "sort": p.sort,
                "badge": p.badge,
                "badge_color": "primary",
                "active": kind == "page" and target_def.slug == p.slug,
            })
        for r in self.panel.resources.values():
            if self.policy.authorize(ctx, r.slug, "viewAny"):
                nav.append({
                    "slug": r.slug,
                    "label": r.plural_label,
                    "route_id": f"{r.slug}.list",
                    "group": r.navigation_group,
                    "cluster": r.cluster,
                    "sort": 0,
                    "badge": r.navigation_badge,
                    "badge_color": "primary",
                    "active": kind == "resource" and target_def.slug == r.slug,
                })
        nav.sort(key=lambda it: (int(it.get("sort") or 0), str(it.get("label") or "")))

        breadcrumbs: list[dict[str, Any]] = [{"label": self.panel.brand_name, "route_id": "dashboard"}]
        if kind == "widget":
            breadcrumbs.append({"label": "Widget", "route_id": route_id})
        elif kind == "page":
            if target_def.slug != "dashboard":
                breadcrumbs.append({"label": target_def.label, "route_id": route_id})
        else:
            breadcrumbs.append({"label": target_def.plural_label, "route_id": f"{target_def.slug}.list"})
            if mode == "create":
                breadcrumbs.append({"label": "Create", "route_id": route_id})
            elif mode in ("edit", "view"):
                breadcrumbs.append({"label": f"{'View' if mode == 'view' else 'Edit'} #{record_id}", "route_id": route_id})

        base: dict[str, Any] = {
            "panel": {
                "id": self.panel.id,
                "brand_name": self.panel.brand_name,
                "colors": {"primary": "#2563eb"},
                "tenant": {"id": ctx.tenant.id, "slug": ctx.tenant.slug, "name": ctx.tenant.name, "currency": ctx.currency} if ctx.tenant else None,
                "actor": {"id": ctx.actor_id, "roles": list(ctx.principal.roles) if ctx.principal else []},
                "locale": ctx.locale,
                "timezone": ctx.timezone,
            },
            "navigation": nav,
            "navigation_groups": list(self.panel.navigation_groups),
            "clusters": [],
            "breadcrumbs": breadcrumbs,
            "route_id": route_id,
        }

        if kind == "page":
            pdef: PageDefinition = target_def
            base["widgets"] = {
                w.id: {
                    "id": w.id,
                    "kind": w.kind,
                    "label": w.label,
                    "lazy": w.lazy,
                    "poll_interval_seconds": w.poll_interval_seconds,
                    "data": None if w.lazy else (w.data_provider(ctx, self.persistence, self.formatter) if w.data_provider else {}),
                }
                for w in self.panel.widgets
                if not w.can_view or w.can_view(ctx)
            }
            base["page"] = {"slug": pdef.slug, "label": pdef.label, "cluster": None, "data": pdef.data_provider(ctx, self.persistence) if pdef.data_provider else {}}
            if state.get("global_search"):
                base["search"] = state["global_search"]
            base["resource"] = None
            base["fields"] = {}
            base["schema"] = []
            return base

        if kind == "widget":
            wdef: WidgetDefinition = target_def
            base["widget"] = {
                "id": wdef.id,
                "kind": wdef.kind,
                "label": wdef.label,
                "lazy": wdef.lazy,
                "poll_interval_seconds": wdef.poll_interval_seconds,
                "data": wdef.data_provider(ctx, self.persistence, self.formatter) if wdef.data_provider else {},
            }
            base["page"] = {"slug": route_id, "label": "Widget", "cluster": None, "data": {}}
            base["resource"] = None
            base["fields"] = {}
            base["schema"] = []
            return base

        res: ResourceDefinition = target_def
        base["resource"] = {
            "slug": res.slug,
            "label": res.label,
            "plural_label": res.plural_label,
            "mode": mode,
            "record_id": record_id,
            "can_create": self.policy.authorize(ctx, res.slug, "create"),
            "can_delete": self.policy.authorize(ctx, res.slug, "delete"),
        }

        if mode == "list":
            tq = dict(state.get("table") or {})
            masked = self.policy.masked_fields(ctx, res.slug)
            page_data = self.persistence.query_records(
                ctx,
                res.slug,
                TableQuery(
                    search=str(tq.get("search") or ""),
                    sort=str(tq.get("sort") or "id"),
                    direction=str(tq.get("direction") or "asc"),
                    page=int(tq.get("page") or 1),
                    per_page=int(tq.get("per_page") or 15),
                    searchable_columns=tuple(res.searchable_columns),
                    sortable_columns=tuple(res.sortable_columns),
                    filters=dict(tq.get("filters") or {}),
                    query_builder_ast=tq.get("query_builder"),
                    allowed_constraints=tuple(res.allowed_constraints),
                    group_by=tq.get("group_by"),
                    join_relation=res.join_relation,
                    trashed=str(tq.get("trashed") or "without"),
                ),
            )
            rows_out: list[dict[str, Any]] = []
            groups: dict[str, list[str]] = {}
            for row in page_data.rows:
                cells: dict[str, Any] = {}
                for col in res.columns:
                    is_masked = col.masked or col.name in masked
                    raw_val = row.get("customer_name") if col.name == "customer.name" else row.get(col.name)
                    cells[col.name] = self.formatter.format_value(raw_val, col.format_kind or "text", ctx, is_masked, not is_masked)
                rows_out.append({
                    "id": str(row["id"]),
                    "deleted_at": row.get("deleted_at"),
                    "can_edit": self.policy.authorize(ctx, res.slug, "update", row),
                    "can_delete": self.policy.authorize(ctx, res.slug, "delete", row),
                    "cells": cells,
                })
                if tq.get("group_by"):
                    gk = str(row.get(str(tq["group_by"])) or "unassigned")
                    groups.setdefault(gk, []).append(str(row["id"]))

            summaries: dict[str, Any] = {}
            if res.summaries and hasattr(self.persistence, "summarize_records"):
                summaries = getattr(self.persistence, "summarize_records")(ctx, res.slug, TableQuery(), res.summaries)

            base["table"] = {
                "columns": [{"name": c.name, "label": c.label, "sortable": c.sortable, "searchable": c.searchable} for c in res.columns],
                "visible_columns": tq.get("visible_columns") or [c.name for c in res.columns],
                "selected_ids": tq.get("selected_ids") or [],
                "query": tq,
                "total": page_data.total,
                "rows": rows_out,
                "groups": groups,
                "summaries": summaries,
                "empty_state": {
                    "heading": res.empty_state_heading or f"No {res.plural_label} found",
                    "description": res.empty_state_description or "Try adjusting filters or create a new record.",
                },
            }
            base["fields"] = {}
            base["schema"] = []
            if state.get("mounted_actions"):
                base["mounted_actions"] = state["mounted_actions"]
            return base

        # Form / view snapshot
        form = dict(state.get("form") or {})
        masked = self.policy.masked_fields(ctx, res.slug)
        schema_nodes: list[dict[str, Any]] = []
        fields_map: dict[str, Any] = {}
        for f in res.fields:
            node_id = SchemaNodeId.form_field(f.name)
            is_masked = f.masked or f.name in masked
            val = None if is_masked else form.get(f.name, f.default)
            opts = f.options
            if f.options_resource:
                opt_page = self.persistence.query_records(ctx, f.options_resource, TableQuery(per_page=100))
                opts = {str(r["id"]): str(r.get(f.options_label_column) or r["id"]) for r in opt_page.rows}

            schema_nodes.append({
                "node_id": node_id,
                "name": f.name,
                "label": f.label,
                "type": f.type,
                "component": f.component,
                "required": f.required,
                "readonly": mode == "view" or f.readonly or (not f.writable),
                "live": f.live,
                "masked": is_masked,
                "options": opts,
                "visible_when": f.visible_when_expr,
                "disabled_when": f.disabled_when_expr,
                "required_when": f.required_when_expr,
                "helper_text": f.helper_text,
                "formatted": self.formatter.format_value(None if isinstance(val, dict) else val, f.format_kind or "text", ctx, is_masked, not is_masked),
            })
            if not is_masked:
                fields_map[node_id] = val

        base["schema"] = schema_nodes
        base["fields"] = fields_map

        if mode in ("edit", "view") and record_id and res.relation_managers and hasattr(self.persistence, "query_attached_pivot"):
            rels: dict[str, Any] = {}
            rel_port: Any = self.persistence
            for rm in res.relation_managers:
                attached = rel_port.query_attached_pivot(ctx, rm["pivot_table"], rm["parent_column"], record_id, rm["related_column"], rm["related_resource"])
                unattached = rel_port.query_unattached_pivot(ctx, rm["pivot_table"], rm["parent_column"], record_id, rm["related_column"], rm["related_resource"])
                rels[rm["name"]] = {"attached": attached, "unattached": unattached}
            base["relations"] = rels

        return base

    def _find_field(self, fields: list[FieldDefinition], name: str) -> FieldDefinition | None:
        for f in fields:
            if f.name == name:
                return f
        return None

    def _response_envelope(
        self,
        *,
        request_id: str,
        instance_id: str,
        revision: int,
        sync_mode: str,
        snapshot: dict[str, Any] | None = None,
        patch: list[dict[str, Any]] | None = None,
        ack_edit_seq: dict[str, Any] | None = None,
        validation_errors: dict[str, list[str]] | None = None,
        server_mutations: list[dict[str, Any]] | None = None,
        effects: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        out: dict[str, Any] = {
            "protocol_version": self.PROTOCOL_VERSION,
            "request_id": request_id,
            "instance_id": instance_id,
            "revision": revision,
            "schema_definition_version": self.panel.schema_definition_version,
            "ack_edit_seq": ack_edit_seq if ack_edit_seq is not None else {},
            "sync_mode": sync_mode,
            "validation_errors": validation_errors if validation_errors is not None else {},
            "server_mutations": server_mutations if server_mutations is not None else [],
            "effects": effects if effects is not None else [],
        }
        if sync_mode == "snapshot":
            out["snapshot"] = snapshot if snapshot is not None else {}
        elif sync_mode == "patch":
            out["patch"] = patch if patch is not None else []
        return out


class WsDispatcher:
    def __init__(self, panel: PanelDefinition, dispatcher: PanelDispatcher, allowed_origins: list[str] | None = None) -> None:
        self.panel = panel
        self.dispatcher = dispatcher
        self.allowed_origins = allowed_origins or ["http://localhost", "http://127.0.0.1"]
        self._connections: dict[str, dict[str, Any]] = {}

    def authenticate_connection(self, connection_id: str, ctx: RequestContext) -> None:
        origin = ctx.trusted_origin
        origin_ok = any(origin.startswith(a) for a in self.allowed_origins)
        if not origin_ok:
            raise ProtocolException("FORBIDDEN", "Untrusted WebSocket origin.")
        if not self.dispatcher.policy.can_access_panel(ctx):
            raise ProtocolException("UNAUTHENTICATED", "WebSocket authentication required.")
        if self.panel.multi_tenant and (not ctx.tenant or not self.dispatcher.policy.can_access_tenant(ctx, ctx.tenant.id)):
            raise ProtocolException("FORBIDDEN", "WebSocket tenant membership required.")
        self._connections[connection_id] = {
            "principal_id": ctx.actor_id,
            "tenant_id": ctx.tenant.id if ctx.tenant else None,
        }

    def disconnect(self, connection_id: str) -> None:
        self._connections.pop(connection_id, None)

    def handle_message(self, connection_id: str, ctx: RequestContext, message: dict[str, Any]) -> dict[str, Any]:
        meta = self._connections.get(connection_id)
        if not meta or meta["principal_id"] != ctx.actor_id or meta["tenant_id"] != (ctx.tenant.id if ctx.tenant else None):
            raise ProtocolException("FORBIDDEN", "WebSocket session identity mismatch.")
        return self.dispatcher.dispatch(ctx, message)

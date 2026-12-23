import type { FieldControlProps, FormContainerProps, PanelShellProps, TableViewProps, UiComponentPack } from '@ftpsofts/panel-suite-ui-react';

function PanelShell({ snapshot, toasts, errorBanner, busy, onNavigate, onSwitchTenant, children }: PanelShellProps) {
  return (
    <div className="ps-shell" data-testid="panel-shell">
      <aside className="ps-sidebar" aria-label="Primary navigation">
        <div className="ps-brand" data-testid="panel-brand">{snapshot.panel.brand_name}</div>
        <div className="ps-tenant-switcher">
          <label htmlFor="ps-tenant-select">Tenant</label>
          <select
            id="ps-tenant-select"
            data-testid="tenant-switcher"
            value={snapshot.panel.tenant?.slug ?? ''}
            onChange={(e) => onSwitchTenant(e.target.value)}
          >
            <option value="acme-north">Acme North</option>
            <option value="beta-south">Beta South</option>
          </select>
        </div>
        <nav className="ps-nav">
          {snapshot.navigation.map((item) => (
            <button
              key={item.slug}
              type="button"
              data-testid={`nav-${item.slug}`}
              className={item.active ? 'ps-nav-item ps-nav-active' : 'ps-nav-item'}
              aria-current={item.active ? 'page' : undefined}
              onClick={() => onNavigate(item.route_id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="ps-main">
        {busy && (
          <div className="ps-busy" role="status" aria-live="polite" data-testid="busy-indicator">
            Syncing...
          </div>
        )}
        {errorBanner && (
          <div className="ps-alert ps-alert-error" role="alert" data-testid="error-banner">
            <strong>{errorBanner.code}:</strong> {errorBanner.message}
          </div>
        )}
        {toasts.length > 0 && (
          <div className="ps-toasts" aria-live="polite" data-testid="toast-list">
            {toasts.slice(-3).map((t) => (
              <div key={t.effect_id} className="ps-toast">
                {String(t.payload.title ?? 'Done')}
              </div>
            ))}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

function TableView({
  columns,
  rows,
  total,
  search,
  sort,
  direction,
  canCreate,
  onSearchChange,
  onSortChange,
  onCreateClick,
  onEditRow,
  onDeleteRow,
}: TableViewProps) {
  return (
    <section className="ps-card" data-testid="table-view">
      <div className="ps-toolbar">
        <input
          type="search"
          aria-label="Search records"
          data-testid="table-search"
          placeholder="Search..."
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
        />
        {canCreate && (
          <button type="button" className="ps-btn-primary" data-testid="btn-create" onClick={onCreateClick}>
            New Record
          </button>
        )}
      </div>
      <table className="ps-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.name}>
                {col.sortable ? (
                  <button type="button" className="ps-sort-btn" onClick={() => onSortChange(col.name)}>
                    {col.label} {sort === col.name ? (direction === 'asc' ? '↑' : '↓') : ''}
                  </button>
                ) : (
                  col.label
                )}
              </th>
            ))}
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + 1} data-testid="empty-state">
                No records found.
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id} data-testid={`row-${row.id}`}>
                {columns.map((col) => (
                  // Render server-formatted display string verbatim without browser Intl reformatting
                  <td key={col.name} data-testid={`cell-${row.id}-${col.name}`}>
                    {row.cells[col.name]?.display ?? ''}
                  </td>
                ))}
                <td className="ps-row-actions">
                  {row.can_edit && (
                    <button type="button" data-testid={`edit-${row.id}`} onClick={() => onEditRow(row.id)}>
                      Edit
                    </button>
                  )}
                  {row.can_delete && (
                    <button type="button" data-testid={`delete-${row.id}`} onClick={() => onDeleteRow(row.id)}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="ps-table-footer" data-testid="table-total">
        Total: {total}
      </div>
    </section>
  );
}

function FormContainer({ title, mode, onSubmit, onCancel, onDelete, canDelete, children }: FormContainerProps) {
  return (
    <form
      className="ps-card ps-form"
      data-testid="resource-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <h2>{title}</h2>
      <div className="ps-form-fields">{children}</div>
      <div className="ps-form-actions">
        {mode !== 'view' && (
          <button type="submit" className="ps-btn-primary" data-testid="btn-save">
            {mode === 'create' ? 'Create' : 'Save Changes'}
          </button>
        )}
        <button type="button" className="ps-btn-secondary" data-testid="btn-cancel" onClick={onCancel}>
          Back
        </button>
        {mode === 'edit' && canDelete && onDelete && (
          <button type="button" className="ps-btn-danger" data-testid="btn-delete" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
    </form>
  );
}

function FieldControl({
  field,
  value,
  errors,
  conflict,
  onChange,
  onFocus,
  onBlur,
  onCompositionStart,
  onCompositionEnd,
  onAcceptServerConflict,
  onReapplyDraftConflict,
}: FieldControlProps) {
  const inputId = `field-${field.name}`;
  const strVal = value === null || value === undefined ? '' : String(value);

  return (
    <div className="ps-field" data-testid={`field-wrap-${field.name}`}>
      <label htmlFor={inputId}>
        {field.label} {field.required ? <span aria-hidden="true">*</span> : null}
      </label>

      {field.masked ? (
        <div id={inputId} className="ps-masked-val" data-testid={`masked-${field.name}`}>
          {field.formatted.display}
        </div>
      ) : field.type === 'select' ? (
        <select
          id={inputId}
          data-testid={`input-${field.name}`}
          disabled={field.readonly}
          value={strVal}
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Select...</option>
          {Object.entries(field.options ?? {}).map(([optVal, optLabel]) => (
            <option key={optVal} value={optVal}>
              {optLabel}
            </option>
          ))}
        </select>
      ) : field.type === 'checkbox' ? (
        <input
          id={inputId}
          type="checkbox"
          data-testid={`input-${field.name}`}
          disabled={field.readonly}
          checked={Boolean(value)}
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => onChange(e.target.checked)}
        />
      ) : field.type === 'textarea' ? (
        <textarea
          id={inputId}
          data-testid={`input-${field.name}`}
          readOnly={field.readonly}
          value={strVal}
          onFocus={onFocus}
          onBlur={onBlur}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          id={inputId}
          type={field.type === 'email' ? 'email' : field.type === 'date' ? 'date' : 'text'}
          data-testid={`input-${field.name}`}
          readOnly={field.readonly}
          value={strVal}
          onFocus={onFocus}
          onBlur={onBlur}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {field.type === 'decimal' && field.formatted?.display && (
        <div className="ps-helper" data-testid={`display-hint-${field.name}`}>
          Formatted: {field.formatted.display}
        </div>
      )}
      {field.helper_text && <div className="ps-helper">{field.helper_text}</div>}

      {conflict && (
        <div className="ps-conflict" role="alert" data-testid={`conflict-${field.name}`}>
          <span>Server updated value to "{String(conflict.serverValue ?? '')}". </span>
          <button type="button" onClick={onAcceptServerConflict}>Accept Server</button>
          <button type="button" onClick={onReapplyDraftConflict}>Keep Draft</button>
        </div>
      )}

      {errors.length > 0 && (
        <div className="ps-field-errors" role="alert" data-testid={`error-${field.name}`}>
          {errors.map((err, i) => (
            <div key={i}>{err}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export const shadcnPack: UiComponentPack = {
  id: '@ftpsofts/panel-suite-components-react-shadcn',
  PanelShell,
  TableView,
  FormContainer,
  FieldControl,
};

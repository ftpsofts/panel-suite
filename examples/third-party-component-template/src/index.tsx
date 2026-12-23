import type { FieldControlProps } from '@ftpsofts/panel-suite-ui-react';

/**
 * Third-party custom component adapter template proving extensibility without modifying core (M2 DX gate).
 */
export function AcmePriorityNotesAdapter({
  field,
  value,
  errors,
  onChange,
  onFocus,
  onBlur,
}: FieldControlProps) {
  const strVal = value === null || value === undefined ? '' : String(value);

  return (
    <div
      className="ps-field ps-custom-acme"
      data-testid={`field-wrap-${field.name}`}
      data-ps-adapter="acme-third-party"
    >
      <label htmlFor={`field-${field.name}`}>
        {field.label} <span className="ps-acme-badge">Custom 3P Adapter</span>
      </label>
      <textarea
        id={`field-${field.name}`}
        data-testid={`input-${field.name}`}
        readOnly={field.readonly}
        value={strVal}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
      />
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

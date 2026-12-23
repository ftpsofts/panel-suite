import { useMemo, type ReactNode } from 'react';
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import FormControl from '@mui/material/FormControl';
import FormHelperText from '@mui/material/FormHelperText';
import InputLabel from '@mui/material/InputLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import TextField from '@mui/material/TextField';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import type { FieldControlProps } from '@ftpsofts/panel-suite-ui-react';

const muiTheme = createTheme({
  cssVariables: false,
  zIndex: {
    modal: 1300,
    snackbar: 1400,
    tooltip: 1500,
  },
});

export function MuiCspWrapper({ nonce, children }: { nonce?: string; children: ReactNode }) {
  const cache = useMemo(
    () =>
      createCache({
        key: 'ps-mui',
        nonce: nonce || undefined,
      }),
    [nonce],
  );

  return (
    <CacheProvider value={cache}>
      <ThemeProvider theme={muiTheme}>{children}</ThemeProvider>
    </CacheProvider>
  );
}

export function MuiSelectField({
  field,
  value,
  errors,
  onChange,
  onFocus,
  onBlur,
}: FieldControlProps) {
  const inputId = `field-${field.name}`;
  const labelId = `label-${field.name}`;
  const strVal = value === null || value === undefined ? '' : String(value);
  const hasError = errors.length > 0;

  return (
    <div className="ps-field ps-mui-scope" data-testid={`field-wrap-${field.name}`} data-ps-adapter="mui-select">
      <FormControl fullWidth size="small" error={hasError} disabled={field.readonly}>
        <InputLabel id={labelId}>{field.label}</InputLabel>
        <Select
          labelId={labelId}
          id={inputId}
          label={field.label}
          value={strVal}
          inputProps={{ 'data-testid': `input-${field.name}` }}
          MenuProps={{ style: { zIndex: 1350 } }}
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => onChange(e.target.value)}
        >
          <MenuItem value="">Select...</MenuItem>
          {Object.entries(field.options ?? {}).map(([optVal, optLabel]) => (
            <MenuItem key={optVal} value={optVal}>
              {optLabel}
            </MenuItem>
          ))}
        </Select>
        {hasError && <FormHelperText data-testid={`error-${field.name}`}>{errors[0]}</FormHelperText>}
      </FormControl>
    </div>
  );
}

export function MuiDecimalField({
  field,
  value,
  errors,
  onChange,
  onFocus,
  onBlur,
  onCompositionStart,
  onCompositionEnd,
}: FieldControlProps) {
  const strVal = value === null || value === undefined ? '' : String(value);
  const hasError = errors.length > 0;
  const helper = hasError
    ? errors[0]
    : field.formatted?.display
      ? `Formatted: ${field.formatted.display}`
      : field.helperTextFix ?? field.helper_text ?? undefined;

  return (
    <div className="ps-field ps-mui-scope" data-testid={`field-wrap-${field.name}`} data-ps-adapter="mui-decimal">
      <TextField
        id={`field-${field.name}`}
        label={field.label}
        size="small"
        fullWidth
        required={field.required}
        disabled={field.readonly}
        error={hasError}
        value={strVal}
        helperText={helper}
        slotProps={{
          htmlInput: {
            'data-testid': `input-${field.name}`,
          },
          formHelperText: {
            'data-testid': hasError ? `error-${field.name}` : `display-hint-${field.name}`,
          } as Record<string, unknown>,
        }}
        onFocus={onFocus}
        onBlur={onBlur}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

declare module '@ftpsofts/panel-suite-ui-core' {
  interface SchemaFieldNode {
    helperTextFix?: string | null;
  }
}

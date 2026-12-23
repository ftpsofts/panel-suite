export const angularPanelBuildConfig = {
  panelId: 'admin',
  host: 'angular',
  schemaDefinitionVersion: '1.0.0',
  requiredNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea'],
  providedNodeTypes: ['text', 'email', 'select', 'decimal', 'date', 'textarea', 'checkbox'],
  staticAdapters: [
    {
      id: 'mat:select',
      importPath: '@ftpsofts/panel-suite-components-angular-material/controls',
      exportName: 'MatSelectFieldComponent',
    },
    {
      id: 'mat:decimal',
      importPath: '@ftpsofts/panel-suite-components-angular-material/controls',
      exportName: 'MatDecimalFieldComponent',
    },
  ],
  allowedDynamicAdapters: [
    {
      id: 'custom:notes',
      importPath: '@ftpsofts/panel-suite-components-angular-custom',
      exportName: 'CustomNotesFieldComponent',
      lazy: true,
    },
  ],
  requiredComponentAdapters: ['mat:select', 'mat:decimal', 'custom:notes'],
  forbiddenUnusedSymbols: ['__PS_UNUSED_NG_MAT_SENTINEL__'],
  cssLayers: ['ps-base', 'ps-ng-native', 'ps-ng-material', 'ps-custom'],
  maxJsGzipBytes: 250 * 1024,
};

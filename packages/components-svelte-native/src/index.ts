import { definePanelUI } from '@ftpsofts/panel-suite-ui-svelte';
import NativeShell from './NativeShell.svelte';
import NativeTable from './NativeTable.svelte';
import NativeForm from './NativeForm.svelte';
import NativeField from './NativeField.svelte';

export const svelteNativePack = definePanelUI({
  id: '@ftpsofts/panel-suite-components-svelte-native',
  PanelShell: NativeShell,
  TableView: NativeTable,
  FormContainer: NativeForm,
  FieldControl: NativeField,
});

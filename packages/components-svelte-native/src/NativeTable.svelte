<script lang="ts">
  import type { TableColumnMeta, TableRowModel } from '@ftpsofts/panel-suite-ui-core';

  let {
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
  }: {
    columns: TableColumnMeta[];
    rows: TableRowModel[];
    total: number;
    search: string;
    sort: string;
    direction: 'asc' | 'desc';
    canCreate: boolean;
    onSearchChange: (q: string) => void;
    onSortChange: (col: string) => void;
    onCreateClick: () => void;
    onEditRow: (id: string) => void;
    onDeleteRow: (id: string) => void;
  } = $props();
</script>

<section class="ps-card" data-testid="table-view">
  <div class="ps-toolbar">
    <input
      type="search"
      aria-label="Search records"
      data-testid="table-search"
      placeholder="Search..."
      value={search}
      oninput={(e) => onSearchChange((e.currentTarget as HTMLInputElement).value)}
    />
    {#if canCreate}
      <button type="button" class="ps-btn-primary" data-testid="btn-create" onclick={onCreateClick}>
        New Record
      </button>
    {/if}
  </div>
  <table class="ps-table">
    <thead>
      <tr>
        {#each columns as col (col.name)}
          <th>
            {#if col.sortable}
              <button type="button" class="ps-sort-btn" onclick={() => onSortChange(col.name)}>
                {col.label} {sort === col.name ? (direction === 'asc' ? '↑' : '↓') : ''}
              </button>
            {:else}
              {col.label}
            {/if}
          </th>
        {/each}
        <th>Actions</th>
      </tr>
    </thead>
    <tbody>
      {#each rows as row (row.id)}
        <tr data-testid={`row-${row.id}`}>
          {#each columns as col (col.name)}
            <td data-testid={`cell-${row.id}-${col.name}`}>{row.cells[col.name]?.display ?? ''}</td>
          {/each}
          <td class="ps-row-actions">
            {#if row.can_edit}
              <button type="button" class="ps-btn-secondary" data-testid={`edit-${row.id}`} onclick={() => onEditRow(row.id)}>Edit</button>
            {/if}
            {#if row.can_delete}
              <button type="button" class="ps-btn-danger" data-testid={`delete-${row.id}`} onclick={() => onDeleteRow(row.id)}>Delete</button>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  <div class="ps-table-footer" data-testid="table-total">Total: {total}</div>
</section>

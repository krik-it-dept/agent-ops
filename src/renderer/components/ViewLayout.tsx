import { useState, type ReactElement, type ReactNode } from 'react';
import type { CardView, ViewLayout, ViewLayouts } from '../../shared/contracts';
import { loadPreference, savePreference } from '../preferences';
import { useLedger } from '../store';

export function useViewLayout(view: CardView, initial: ViewLayout = 'cards') {
  const { settings, client, setSettings, report } = useLedger();
  const [saving, setSaving] = useState(false);
  const [local, setLocal] = useState(() =>
    loadPreference<ViewLayouts>('wb-read-only-layouts', {}),
  );
  const fallback = settings?.readOnly ? local[view] : undefined;
  const layout = fallback ?? settings?.viewLayouts?.[view] ?? initial;
  async function change(next: ViewLayout) {
    if (saving || next === layout) return;
    if (settings?.readOnly) {
      const updated = { ...local, [view]: next };
      savePreference('wb-read-only-layouts', updated);
      setLocal(updated);
      return;
    }
    setSaving(true);
    try {
      setSettings(
        await client.settings.set({ viewLayout: { view, layout: next } }),
      );
    } catch (error) {
      report(error);
    } finally {
      setSaving(false);
    }
  }
  const switcher = (
    <div className="view-layout-switch" role="group" aria-label="View layout">
      {(['cards', 'table'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={layout === value}
          disabled={!settings || saving}
          onClick={() => void change(value)}
        >
          {value === 'cards' ? 'Cards' : 'Table'}
        </button>
      ))}
    </div>
  );
  return { layout, switcher };
}

type SortValue = string | number;
export interface TableColumn<T> {
  label: string;
  sort?: (item: T) => SortValue;
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function ordered<T>(
  items: readonly T[],
  value: ((item: T) => SortValue) | undefined,
  direction: number,
) {
  if (!value) return items;
  return [...items].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    return (
      direction *
      (typeof a === 'number' && typeof b === 'number'
        ? a - b
        : collator.compare(String(a), String(b)))
    );
  });
}

export function DataTable<T>({
  label,
  items,
  columns,
  row,
  className = '',
  limit,
}: {
  label: string;
  items: readonly T[];
  columns: readonly TableColumn<T>[];
  row: (item: T) => ReactElement;
  limit?: number | undefined;
  className?: string;
}) {
  const [sort, setSort] = useState<{ index: number; direction: 1 | -1 }>();
  const rows = ordered(
    items,
    sort && columns[sort.index]?.sort,
    sort?.direction ?? 1,
  ).slice(0, limit);
  return (
    <div
      className="view-table-wrap"
      tabIndex={0}
      role="region"
      aria-label={`${label} table scroll area`}
    >
      <table className={`view-table ${className}`} aria-label={label}>
        <thead>
          <tr>
            {columns.map(({ label: title, sort: value }, index) => {
              const direction =
                sort?.index === index ? sort.direction : undefined;
              return (
                <th
                  key={title}
                  scope="col"
                  aria-sort={
                    direction === 1
                      ? 'ascending'
                      : direction === -1
                        ? 'descending'
                        : undefined
                  }
                >
                  {value ? (
                    <button
                      type="button"
                      onClick={() =>
                        setSort({ index, direction: direction === 1 ? -1 : 1 })
                      }
                    >
                      {title}
                      <span aria-hidden="true">
                        {direction === 1 ? ' ↑' : direction === -1 ? ' ↓' : ''}
                      </span>
                    </button>
                  ) : (
                    title
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  );
}

export function RecordFields({
  layout,
  labels,
  fields,
  className = '',
  rowData,
}: {
  layout: ViewLayout;
  labels: readonly string[];
  fields: readonly ReactNode[];
  className?: string;
  rowData?: Record<`data-${string}`, string>;
}) {
  if (layout === 'table')
    return (
      <tr className={className} {...rowData}>
        <th scope="row">{fields[0]}</th>
        {fields.slice(1).map((cell, index) => (
          <td key={labels[index + 1]}>{cell}</td>
        ))}
      </tr>
    );
  return (
    <article className={`work-card record-card ${className}`} {...rowData}>
      <h3>{fields[0]}</h3>
      <dl>
        {fields.slice(1).map((cell, index) => (
          <div key={labels[index + 1]}>
            <dt>{labels[index + 1]}</dt>
            <dd>{cell}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

export function RecordList<T>({
  layout,
  label,
  items,
  columns,
  fields,
  itemKey,
  tableClass,
  rowData,
  rowClass,
}: {
  layout: ViewLayout;
  label: string;
  items: readonly T[];
  columns: readonly TableColumn<T>[];
  fields: (item: T) => readonly ReactNode[];
  itemKey: (item: T) => string;
  tableClass?: string;
  rowData?: (item: T) => Record<`data-${string}`, string>;
  rowClass?: (item: T) => string;
}) {
  const labels = columns.map((column) => column.label);
  const row = (item: T) => (
    <RecordFields
      key={itemKey(item)}
      layout={layout}
      labels={labels}
      fields={fields(item)}
      className={rowClass?.(item) ?? ''}
      rowData={rowData?.(item) ?? {}}
    />
  );
  return layout === 'table' ? (
    <DataTable
      label={label}
      items={items}
      columns={columns}
      row={row}
      className={tableClass ?? ''}
    />
  ) : (
    <div className="plan-card-grid">{items.map(row)}</div>
  );
}

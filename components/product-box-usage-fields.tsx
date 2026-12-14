'use client';

import { Minus, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';

export type ProductBoxInventoryOption = {
  id: string;
  label: string;
};

export type ProductBoxRequiredLine = {
  id: string;
  label: string;
};

type ProductBoxUsageRow = {
  id: string;
  inventoryItemId?: string;
  quantity?: number;
};

function makeRowId(index: number) {
  return `box-row-${index}`;
}

function BoxQuantity({ value, index, disabled }: { value?: number; index: number; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="sb-box-quantity">
    <button type="button" disabled={disabled} aria-label={`Decrease box quantity, row ${index + 1}`} onClick={() => input.current?.stepDown()}><Minus /></button>
    <input ref={input} aria-label={`Total quantity, row ${index + 1}`} disabled={disabled} type="number"
      min="0" step="1" name="box_quantity" defaultValue={value ?? ''} placeholder="0" />
    <button type="button" disabled={disabled} aria-label={`Increase box quantity, row ${index + 1}`} onClick={() => input.current?.stepUp()}><Plus /></button>
  </div>;
}

export function ProductBoxUsageFields({
  boxItems,
  initialUsages = [],
  recipeBoxCoveredLabels = [],
  requiredLines,
}: {
  boxItems: ProductBoxInventoryOption[];
  initialUsages?: Array<{ inventoryItemId: string; quantity: number }>;
  recipeBoxCoveredLabels?: string[];
  requiredLines: ProductBoxRequiredLine[];
}) {
  const [rows, setRows] = useState<ProductBoxUsageRow[]>(() => initialUsages.length
    ? initialUsages.map((usage, index) => ({ id: makeRowId(index), ...usage }))
    : [{ id: makeRowId(0) }]);
  const nextRowIndex = useRef(Math.max(1, initialUsages.length));

  function addRow() {
    const rowIndex = nextRowIndex.current;
    nextRowIndex.current += 1;
    setRows((currentRows) => [...currentRows, { id: makeRowId(rowIndex) }]);
  }

  function removeRow(rowId: string) {
    setRows((currentRows) => {
      if (currentRows.length <= 1) return currentRows;
      return currentRows.filter((candidate) => candidate.id !== rowId);
    });
  }

  if (!requiredLines.length) return null;

  return (
    <div className="product-box-usage space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Product boxes</h3>
        <button className="workspace-text-link" disabled={!boxItems.length} onClick={addRow} type="button">
          <Plus />Add box size
        </button>
      </header>
      <details className="text-sm">
        <summary>Applies to {requiredLines.length} bag {requiredLines.length === 1 ? 'item' : 'items'}</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">{requiredLines.map(line => <li key={line.id}>{line.label}</li>)}</ul>
      </details>
      {recipeBoxCoveredLabels.length ? (
        <p className="workspace-notice">Enter only the boxes used for the bag items above. These items already include boxes in their recipes: {recipeBoxCoveredLabels.join(', ')}.</p>
      ) : null}
      {!boxItems.length ? (
        <p className="workspace-notice is-error">No active box materials are available. Carrier shipments require box materials. Local deliveries can use 0 boxes after confirmation.</p>
      ) : null}
      {rows.map((row, index) => (
        <div key={row.id} className="product-box-usage-row">
          <select className="input min-w-0" aria-label={`Box size, row ${index + 1}`} disabled={!boxItems.length} name="box_inventory_item_id" defaultValue={row.inventoryItemId ?? ''}>
            <option value="">Select box</option>
            {boxItems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <BoxQuantity value={row.quantity} index={index} disabled={!boxItems.length} />
          {rows.length > 1 ? <button className="icon-button" aria-label={`Remove box, row ${index + 1}`} onClick={() => removeRow(row.id)} type="button"><X /></button> : null}
        </div>
      ))}
    </div>
  );
}

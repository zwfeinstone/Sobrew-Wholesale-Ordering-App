'use client';

import { useRef, useReducer, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import ShipOrderSubmitButton from '@/components/ship-order-submit-button';

export default function OrderFulfillmentForm({ action, orderId, hasRequiredBoxLines, prepaidShopify = false, children }: {
  action: (data: FormData) => Promise<void>; orderId: string;
  hasRequiredBoxLines: boolean; prepaidShopify?: boolean; children: ReactNode;
}) {
  const [method, setMethod] = useState('carrier');
  const carrier = method === 'carrier';
  const nextId = useRef(0);
  const [fields, changeField] = useReducer((ids: number[], id: number) =>
    ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id], [0]);
  return <form action={action} className="fulfillment-form space-y-4">
    <input name="id" type="hidden" value={orderId} />
    <input name="zero_boxes_confirmed" type="hidden" value="" />
    <fieldset className="fulfillment-segmented"><legend>Shipping method</legend>
      <label><input name="fulfillment_method" type="radio" value="carrier" checked={carrier} onChange={() => setMethod('carrier')} /> Carrier shipping</label>
      <label><input name="fulfillment_method" type="radio" value="local_delivery" checked={!carrier} onChange={() => setMethod('local_delivery')} /> Local delivery / pickup</label>
    </fieldset>
    <label className="block text-sm font-medium">Shipping cost ($)<input className="input mt-2" name="shipping_cost" type="number" min={carrier ? '0.01' : '0'} step="0.01" required /></label>
    {prepaidShopify ? <p className="text-sm text-slate-500">Already paid through Shopify. Shipping cost is an internal expense. Marking shipped updates Shopify fulfillment{carrier ? ' and tracking' : ''}. No invoice is created.</p> : null}
    {carrier ? <fieldset className="sb-tracking">
      <legend>Tracking numbers</legend>
      {fields.map((id, index) => <div key={id}>
        <textarea aria-label={`Tracking number ${index + 1}`} className="input" name="tracking_numbers" required={index === 0} rows={1} />
        {index > 0 ? <button type="button" className="icon-button" aria-label={`Remove tracking number ${index + 1}`} onClick={() => changeField(id)}><X /></button> : null}
      </div>)}
      <button type="button" className="workspace-text-link" onClick={() => changeField(++nextId.current)}><Plus />Add tracking number</button>
    </fieldset> : <label className="flex gap-2 text-sm"><input name="local_delivery_zero_confirm" type="checkbox" /> Confirm $0 shipping for local delivery or pickup</label>}
    {children}
    <div className="fulfillment-submit"><ShipOrderSubmitButton className="btn-primary w-full" hasRequiredBoxLines={hasRequiredBoxLines} label="Mark shipped" /></div>
  </form>;
}

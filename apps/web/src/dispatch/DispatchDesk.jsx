import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api.mjs';

const quantityFields = [
  ['orderedQty', 'Ordered'], ['toProduce', 'To produce'], ['readyToLoad', 'Ready to load'],
  ['loaded', 'On truck'], ['dispatched', 'Dispatched'],
];
const statusLabel = { open: 'Open', sealed: 'Sealed', dispatched: 'Dispatched', cancelled: 'Cancelled' };
const number = new Intl.NumberFormat('en');
const emptyReply = { error: '', success: '' };
const deliveryFields = [['deliveredQty', 'Delivered'], ['damagedQty', 'Damaged'], ['missingQty', 'Missing']];
const attachments = [
  { kind: 'photo', label: 'Delivery photo', formats: 'JPEG or PNG', accept: 'image/jpeg,image/png' },
  { kind: 'signed-slip', label: 'Signed delivery slip', formats: 'PDF, JPEG or PNG', accept: 'application/pdf,image/jpeg,image/png' },
];
const maxAttachmentBytes = 3 * 1024 * 1024;

async function readBoard(orderId, signal) {
  const [order, loads] = await Promise.all([api.order(orderId, signal), api.loads(orderId, signal)]);
  return { order, loads: loads.items };
}

export function DispatchDesk() {
  const [orders, setOrders] = useState(null);
  const [orderId, setOrderId] = useState('');
  const [board, setBoard] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(emptyReply);
  const [orderError, setOrderError] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const pending = useRef(false);
  const retry = useRef(null);

  useEffect(() => {
    const abort = new AbortController();
    api.orders(abort.signal).then(({ items }) => {
      if (abort.signal.aborted) return;
      setOrders(items);
      const requested = new URLSearchParams(location.search).get('order');
      setOrderId(items.find((item) => item.id === requested)?.id ?? items[0]?.id ?? '');
    }).catch((error) => {
      if (!abort.signal.aborted) setOrderError(error.message);
    });
    return () => abort.abort();
  }, []);

  useEffect(() => {
    if (!orderId) return undefined;
    const abort = new AbortController();
    readBoard(orderId, abort.signal).then((next) => {
      if (!abort.signal.aborted) setBoard(next);
    }).catch((error) => {
      if (!abort.signal.aborted) setOrderError(error.message);
    });
    return () => abort.abort();
  }, [orderId, refreshCount]);

  function chooseOrder(id) {
    setOrderId(id);
    setBoard(null);
    setSelectedId('');
    setForm(false);
    setOrderError('');
    setMessage(emptyReply);
  }

  function refresh() {
    setOrderError('');
    setRefreshCount((count) => count + 1);
  }

  async function mutate(route, data, success, files = {}) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage(emptyReply);
    const signature = JSON.stringify([route, data]);
    const sameFiles = attachments.every(({ kind }) => files[kind] === retry.current?.files[kind]);
    const key = retry.current?.signature === signature && sameFiles ? retry.current.key : crypto.randomUUID();
    retry.current = { signature, key, files };
    try {
      const saved = await api.write(route, data, key, files);
      retry.current = null;
      setSelectedId(saved.id);
      setForm(false);
      setMessage({ error: '', success });
      setBoard((current) => ({ ...current, loads: [saved, ...current.loads.filter((load) => load.id !== saved.id)] }));
      try {
        setBoard(await readBoard(orderId));
      } catch {
        setMessage({ error: 'The change was saved. Refresh to update the order quantities.', success: '' });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) retry.current = null;
      setMessage({ error: error.message, success: '' });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const selected = board?.loads.find((load) => load.id === selectedId) ?? board?.loads[0];

  return <>
    <header className="topbar"><div className="topbar-inner"><a className="brand" href="/">OrderTrail</a><span className="topbar-divider" /><span>Loading &amp; dispatch</span></div></header>
    <main className="desk">
      <div className="page-heading"><div><h1>Dispatch desk</h1><p>Assign ready stock, seal manifests, and record truck departures.</p></div>
        {orderId && <button className="button secondary" onClick={refresh} disabled={busy}>Refresh order</button>}
      </div>
      {orderError && <p role="alert" className="notice error">{orderError}</p>}
      {!orders && !orderError && <p role="status">Loading confirmed orders…</p>}
      {orders?.length === 0 && <div className="panel blank"><h2>No confirmed orders</h2><p>Orders appear here after sales confirms them.</p></div>}
      {!!orders?.length && <div className="workspace">
        <aside className="panel order-panel" aria-labelledby="order-heading">
          <h2 id="order-heading">Order progress</h2>
          <label htmlFor="order">Confirmed order</label>
          <select id="order" value={orderId} onChange={(event) => chooseOrder(event.target.value)} disabled={busy}>
            {orders.map((order) => <option key={order.id} value={order.id}>{order.reference}</option>)}
          </select>
          {board ? <OrderProgress order={board.order} /> : !orderError && <p role="status">Loading order…</p>}
        </aside>
        {board && <section className="panel trucks" aria-labelledby="trucks-heading">
          <div className="section-heading"><div><h2 id="trucks-heading">Truck loads</h2><p>{board.order.customerName && `${board.order.customerName} · `}{board.order.reference}</p></div>
            <button className="button primary" onClick={() => setForm(!form)} disabled={busy}>{form ? 'Close form' : 'Open a load'}</button>
          </div>
          {message.error && <p role="alert" className="notice error">{message.error}</p>}
          {message.success && <p role="status" className="notice success">{message.success}</p>}
          {form && <OpenLoad busy={busy} onSubmit={(fields) => mutate(api.create(), { orderId, ...fields }, 'Load opened. Add items to its manifest.')} />}
          {board.loads.length > 0 ? <>
            <ul className="load-list" aria-label="Truck loads">{board.loads.map((load) => <li key={load.id}>
              <button aria-pressed={load.id === selected?.id} onClick={() => setSelectedId(load.id)} disabled={busy}>
                <strong>{load.truckCode}</strong><span>{load.destination}</span><span className={`status ${load.status}`}>{statusLabel[load.status]}</span>
              </button>
            </li>)}</ul>
            {selected && <Manifest key={selected.id} load={selected} order={board.order} busy={busy}
              onSave={(items) => mutate(api.manifest(selected.id), { items }, 'Manifest saved.')}
              onTransition={(action) => mutate(api.transition(selected.id), { action }, action === 'dispatch' ? 'Truck dispatched.' : action === 'seal' ? 'Manifest sealed.' : 'Load cancelled. Reserved units are available again.')}
              onDelivery={(receipt, files) => mutate(api.delivery(selected.id), receipt,
                receipt.items.some((item) => item.damagedQty || item.missingQty) ? 'Delivery recorded with an exception.' : 'Delivery recorded.', files)}/>}
          </> : !form && <div className="blank"><h3>No loads yet</h3><p>Open a load to assign available units to a truck.</p></div>}
        </section>}
      </div>}
    </main>
  </>;
}

function OrderProgress({ order }) {
  return <div className="order-detail">
    {order.customerName && <p className="customer">{order.customerName}</p>}
    <dl className="quantities">{quantityFields.map(([field, label]) => <div key={field} data-field={field}>
      <dt>{label}</dt><dd>{number.format(order.items.reduce((sum, item) => sum + item[field], 0))}</dd>
    </div>)}</dl>
  </div>;
}

function OpenLoad({ onSubmit, busy }) {
  return <form className="open-form" onSubmit={(event) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSubmit({ truckCode: fields.get('truckCode'), destination: fields.get('destination') });
  }}><label>Truck code<input required name="truckCode" maxLength={35} placeholder="Truck identifier" /></label>
    <label>Destination<input required name="destination" maxLength={150} placeholder="Delivery location" /></label>
    <button className="button primary" disabled={busy}>Create load</button>
  </form>;
}

function Manifest({ load, order, busy, onSave, onTransition, onDelivery }) {
  const committed = new Map(load.items.map((item) => [item.orderItemId, item.quantity]));
  const [draft, setDraft] = useState(() => Object.fromEntries(committed));
  const open = load.status === 'open';
  const dirty = open && order.items.some((item) => Number(draft[item.id] ?? 0) !== (committed.get(item.id) ?? 0));
  const total = load.items.reduce((sum, item) => sum + item.quantity, 0);
  const rows = open ? order.items : order.items.filter((item) => committed.has(item.id));

  const manifest = <form className="manifest" aria-label="Truck manifest" onSubmit={(event) => {
    event.preventDefault();
    if (!dirty || busy) return;
    const items = order.items.map((item) => ({ orderItemId: item.id, quantity: Number(draft[item.id] ?? 0) })).filter((item) => item.quantity > 0);
    onSave(items);
  }}>
    <div className="manifest-title"><div><h3>Manifest</h3><p>{load.truckCode} · {load.destination}</p></div><strong>{number.format(total)} saved units</strong></div>
    {rows.length > 0 && <table><thead><tr><th scope="col">Product</th>{open && <th scope="col">Available for this truck</th>}<th scope="col">Units on manifest</th></tr></thead>
      <tbody>{rows.map((item) => <tr key={item.id}>
        <th scope="row">{item.productName}<small>{item.sku}</small></th>
        {open && <td>{number.format(item.readyToLoad + (committed.get(item.id) ?? 0))}</td>}
        <td>{open ? <input type="number" min="0" step="1" max="2147483647" aria-label={`Quantity for ${item.productName}`}
          value={draft[item.id] ?? 0} onChange={(event) => setDraft({ ...draft, [item.id]: event.target.value })} disabled={busy} /> : number.format(committed.get(item.id))}</td>
      </tr>)}</tbody>
    </table>}
    <div className="manifest-actions">
      {open && <><button className="button primary" disabled={busy || !dirty}>Save manifest</button>
        <button className="button secondary" type="button" onClick={() => onTransition('seal')} disabled={busy || dirty || total === 0}>Seal load</button></>}
      {load.status === 'sealed' && <button className="button primary" type="button" onClick={() => onTransition('dispatch')} disabled={busy}>Dispatch truck</button>}
      {(open || load.status === 'sealed') && <button className="button text" type="button" onClick={() => onTransition('cancel')} disabled={busy}>Cancel load</button>}
      {load.status === 'dispatched' && <p>Departure recorded.</p>}
    </div>
  </form>;

  return <>
    {manifest}
    {load.status === 'dispatched' && (load.deliveryReceipt
      ? <DeliverySummary shipmentId={load.id} receipt={load.deliveryReceipt} order={order} />
      : <DeliveryForm load={load} order={order} busy={busy} onSubmit={onDelivery} />)}
  </>;
}

function DeliveryForm({ load, order, busy, onSubmit }) {
  const [receiverName, setReceiverName] = useState('');
  const [notes, setNotes] = useState('');
  const [files, setFiles] = useState({});
  const [counts, setCounts] = useState(() => Object.fromEntries(load.items.map((item) => [item.orderItemId, {
    deliveredQty: item.quantity, damagedQty: 0, missingQty: 0,
  }])));
  const products = new Map(order.items.map((item) => [item.id, item]));
  const items = load.items.map(({ orderItemId }) => ({
    orderItemId,
    ...Object.fromEntries(deliveryFields.map(([field]) => {
      const count = counts[orderItemId][field];
      return [field, count === '' ? NaN : Number(count)];
    })),
  }));
  const balanced = items.every(({ deliveredQty, damagedQty, missingQty }, index) => {
    const values = [deliveredQty, damagedQty, missingQty];
    return values.every((count) => Number.isInteger(count) && count >= 0)
      && deliveredQty + damagedQty + missingQty === load.items[index].quantity;
  });
  const invalidFile = attachments.find(({ kind }) => files[kind] &&
    (files[kind].size === 0 || files[kind].size > maxAttachmentBytes));

  return <form className="delivery" aria-labelledby="delivery-heading" onSubmit={(event) => {
    event.preventDefault();
    if (busy || !receiverName.trim() || !balanced || invalidFile) return;
    onSubmit({ receiverName, notes, items }, files);
  }}>
    <h3 id="delivery-heading">Record proof of delivery</h3>
    <p className="delivery-help">Record the units received for each product. The counts must match the truck manifest.</p>
    <label>Received by<input required maxLength="100" value={receiverName} onChange={(event) => setReceiverName(event.target.value)} disabled={busy} /></label>
    <table><thead><tr><th scope="col">Product</th><th scope="col">Delivered</th><th scope="col">Damaged</th><th scope="col">Missing</th></tr></thead>
      <tbody>{load.items.map((line) => <tr key={line.orderItemId}>
        <th scope="row">{products.get(line.orderItemId)?.productName ?? 'Order item'}<small>{line.quantity} shipped</small></th>
        {deliveryFields.map(([field, label]) => <td key={field}><input required type="number" min="0" max={line.quantity} step="1"
          aria-label={`${label} quantity for ${products.get(line.orderItemId)?.productName ?? 'order item'}`}
          value={counts[line.orderItemId][field]} onChange={(event) => setCounts({ ...counts,
            [line.orderItemId]: { ...counts[line.orderItemId], [field]: event.target.value } })} disabled={busy} /></td>)}
      </tr>)}</tbody>
    </table>
    <label>Delivery note<textarea maxLength="2000" value={notes} onChange={(event) => setNotes(event.target.value)} disabled={busy} /></label>
    <fieldset className="delivery-evidence" aria-describedby="delivery-evidence-help" disabled={busy}>
      <legend>Delivery attachments <small>Optional</small></legend>
      <p id="delivery-evidence-help" className="delivery-help">Dispatch staff only. Up to 3 MB per file.</p>
      {attachments.map(({ kind, label, formats, accept }) => <div className="delivery-evidence-field" key={kind}>
        <label>{label} <small>({formats})</small>
          <input type="file" name={kind} accept={accept} aria-invalid={invalidFile?.kind === kind}
            onChange={(event) => setFiles({ ...files, [kind]: event.target.files[0] })} />
        </label>
        {files[kind] && <button className="button text" type="button" aria-label={`Remove ${label.toLowerCase()}`}
          onClick={(event) => {
            event.currentTarget.form.elements.namedItem(kind).value = '';
            setFiles({ ...files, [kind]: undefined });
          }}>Remove</button>}
      </div>)}
      {invalidFile && <p role="alert" className="notice error">{invalidFile.label} must contain data and be 3 MB or smaller.</p>}
    </fieldset>
    {!balanced && <p role="status" className="delivery-help">Use whole numbers that add up to the shipped quantity for each product.</p>}
    <button className="button primary" type="submit" disabled={busy || !receiverName.trim() || !balanced || !!invalidFile}>Save delivery receipt</button>
  </form>;
}

function DeliverySummary({ shipmentId, receipt, order }) {
  const products = new Map(order.items.map((item) => [item.id, item]));
  const totals = receipt.items.reduce((sum, item) => ({ delivered: sum.delivered + item.deliveredQty,
    damaged: sum.damaged + item.damagedQty, missing: sum.missing + item.missingQty }), { delivered: 0, damaged: 0, missing: 0 });
  const files = attachments.filter(({ kind }) => receipt.attachments?.includes(kind));
  return <section className="delivery receipt" aria-labelledby="receipt-heading">
    <h3 id="receipt-heading">Delivery receipt</h3>
    <p><strong>{receipt.outcome === 'delivered' ? 'Delivered in full' : 'Delivery exception recorded'}</strong>
      {' · '}Received by {receipt.receiverName}{' · '}{new Date(receipt.recordedAt).toLocaleString()}</p>
    <table><thead><tr><th scope="col">Product</th><th scope="col">Delivered</th><th scope="col">Damaged</th><th scope="col">Missing</th></tr></thead>
      <tbody>{receipt.items.map((item) => <tr key={item.orderItemId}>
        <th scope="row">{products.get(item.orderItemId)?.productName ?? 'Order item'}</th>
        <td>{number.format(item.deliveredQty)}</td><td>{number.format(item.damagedQty)}</td><td>{number.format(item.missingQty)}</td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row">Total units</th><td>{number.format(totals.delivered)}</td><td>{number.format(totals.damaged)}</td><td>{number.format(totals.missing)}</td></tr></tfoot>
    </table>
    {receipt.notes && <p className="receipt-notes">{receipt.notes}</p>}
    {files.length > 0 && <ul className="receipt-evidence" aria-label="Delivery attachments">
      {files.map(({ kind, label }) => <li key={kind}>
        <a href={api.evidenceUrl(shipmentId, kind)} download>Download {label.toLowerCase()}</a>
      </li>)}
    </ul>}
  </section>;
}

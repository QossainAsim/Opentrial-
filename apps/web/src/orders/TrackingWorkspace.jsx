import React, { useEffect, useState } from 'react';
import { loadTracking } from './tracking-api.mjs';
import { CustomerOrderHistory } from './CustomerOrderHistory.jsx';
import './tracking.css';

const stages = [
  ['toProduce', 'To produce'],
  ['readyToLoad', 'Ready to load'],
  ['loaded', 'Loaded'],
  ['dispatched', 'Dispatched'],
];
const number = new Intl.NumberFormat('en-GB');
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const day = value => Number.isNaN(Date.parse(value)) ? 'Not scheduled' : date.format(new Date(value));
const value = count => Number.isFinite(count) ? number.format(count) : '—';
const notice = {
  loading: ['Loading your order', 'Getting the latest product progress and activity.'],
  missing: ['Order not found', 'Check the order link or return to your orders.'],
  error: ['Could not load order tracking', 'Try again to get the latest order information.'],
  'signed-out': ['Sign in to view this order', 'Your session has ended. Sign in and reopen the order.'],
};

export function TrackingWorkspace({ orderId, fetcher, onBack, onSignIn }) {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState({ root: orderId, orderId, history: false });
  const selection = view.root === orderId ? view : { root: orderId, orderId, history: false };
  const selectedOrder = selection.orderId;
  const [state, setState] = useState({ kind: 'loading' });
  // Bind the state to the current order so an old customer record never flashes during navigation.
  const current = state.orderId === selectedOrder ? state : { kind: 'loading' };
  useEffect(() => {
    if (selection.history) return;
    const controller = new AbortController();
    const settle = next => {
      if (!controller.signal.aborted) setState({ ...next, orderId: selectedOrder, updatedAt: next.kind === 'ready' ? new Date() : null });
    };
    settle({ kind: 'loading' });
    loadTracking(selectedOrder, { signal: controller.signal, fetcher })
      .then(settle).catch(() => settle({ kind: 'error' }));
    return () => controller.abort();
  }, [selectedOrder, selection.history, fetcher, attempt]);

  const openHistory = () => setView({ ...selection, history: true });
  const openTracking = id => {
    setState({ kind: 'loading' });
    setView({ root: orderId, orderId: id, history: false });
  };

  const selectFromHistory = id => {
    // The shared application serves canonical tracking URLs. A fresh navigation
    // gives the selected order its own reloadable link.
    if (typeof window !== 'undefined' && /^\/track\/[^/]+\/?$/.test(window.location.pathname) && id !== orderId) {
      window.location.assign('/track/' + id);
      return;
    }
    openTracking(id);
  };

  return <main className="ot-tracking">
    <header className="ot-mast"><span className="ot-mark" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 17h6l9-9m-5 0h5v5M4 12h4m-3-4h4"/></svg></span>
      <div><strong>OrderTrail</strong><small>Customer workspace</small></div>
    </header>
    {selection.history ? <CustomerOrderHistory fetcher={fetcher} onSelect={selectFromHistory} onBack={() => openTracking(selectedOrder)} /> : <>
      <div className="ot-tracking-toolbar"><button type="button" onClick={onBack ?? openHistory}>← All orders</button>
        <div><button type="button" disabled={current.kind === 'loading'} onClick={() => setAttempt(n => n + 1)}>Refresh tracking</button>
          {current.kind === 'ready' && <small role="status">Updated {current.updatedAt?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>}</div>
      </div>
    {current.kind !== 'ready' ? <section className="ot-panel ot-notice"
      role={current.kind === 'error' ? 'alert' : 'status'}>
      <h1>{notice[current.kind][0]}</h1><p>{notice[current.kind][1]}</p>
      {current.kind === 'error' && <button type="button" onClick={() => setAttempt(old => old + 1)}>Try again</button>}
      {current.kind === 'signed-out' && onSignIn && <button type="button" onClick={onSignIn}>Sign in</button>}
    </section> : <TrackingDetail detail={current.detail} events={current.events} />}
    </>}
  </main>;
}

function TrackingDetail({ detail, events }) {
  const ordered = detail.items.reduce((sum, item) => sum + (item.orderedQty ?? 0), 0);
  const dispatched = detail.items.reduce((sum, item) => sum + (item.dispatched ?? 0), 0);
  const percent = ordered > 0 ? Math.floor(Math.max(0, Math.min(1, dispatched / ordered)) * 100) : 0;
  return <>
    <section className="ot-hero" aria-labelledby="ot-reference">
      <div><p className="ot-kicker">Order tracking</p><h1 id="ot-reference">{detail.reference}</h1>
        <p className="ot-due">Promised date: <strong>{day(detail.promisedDate)}</strong></p></div>
      <div className="ot-hero-progress"><span className="ot-status">{detail.status === 'confirmed' ? 'Confirmed' : 'Awaiting confirmation'}</span>
        <strong className="ot-percent">{percent}%</strong><span>{value(dispatched)} of {value(ordered)} units dispatched</span>
        <progress max={100} value={percent} aria-label="Units dispatched" /></div>
    </section>
    <div className="ot-grid">
      <section className="ot-panel" aria-labelledby="ot-products"><h2 id="ot-products">Product progress</h2>
        {detail.items.length === 0 ? <p>No products are available for this order.</p> :
          <ul className="ot-products">{detail.items.map(item => <li key={item.id}>
            <div className="ot-product-heading"><div><h3>{item.productName}</h3><small>{item.sku}</small></div>
              <span>{value(item.orderedQty)} ordered</span></div>
            <dl className="ot-stages">{stages.map(([key, label]) =>
              <div key={key} data-stage={key}><dt>{label}</dt><dd>{value(item[key])}</dd></div>)}</dl>
          </li>)}</ul>}
      </section>
      <section className="ot-panel" aria-labelledby="ot-activity"><h2 id="ot-activity">Order activity</h2>
        {events.length === 0 ? <p>No activity has been posted yet.</p> :
          <ol className="ot-timeline">{events.map(event => <li key={event.id}>
            <time dateTime={event.occurredAt}>{day(event.occurredAt)}</time><p>{event.message}</p>
          </li>)}</ol>}
      </section>
    </div>
  </>;
}

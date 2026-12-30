import React, { useEffect, useState } from 'react';
import { filterOrders, loadOrderHistory, orderProgress } from './order-history-api.mjs';
import './tracking.css';

const labels = { all: 'All orders', awaiting: 'Awaiting confirmation', confirmed: 'In progress', dispatched: 'Fully dispatched' };
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const day = value => value && !Number.isNaN(Date.parse(value)) ? date.format(new Date(value)) : 'Not scheduled';
const number = new Intl.NumberFormat('en-GB');

export function CustomerOrderHistory({ fetcher, onSelect, onBack }) {
  const [state, setState] = useState({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    loadOrderHistory({ signal: controller.signal, fetcher }).then(result => {
      if (!controller.signal.aborted) setState(result);
    }).catch(() => {
      if (!controller.signal.aborted) setState({ kind: 'error' });
    });
    return () => controller.abort();
  }, [attempt, fetcher]);
  const orders = state.kind === 'ready' ? state.orders : [];
  const visible = filterOrders(orders, { search, status });
  return <>
    <section className="ot-hero ot-history-hero" aria-labelledby="ot-history-title">
      <div><p className="ot-kicker">Customer workspace</p><h1 id="ot-history-title">Order history</h1>
        <p className="ot-due">Find an order, check its progress and open its activity.</p></div>
      <div className="ot-history-actions">
        <button type="button" onClick={onBack}>← Back to tracking</button>
        <button type="button" disabled={state.kind === 'loading'} onClick={() => setAttempt(n => n + 1)}>Refresh orders</button>
      </div>
    </section>
    <section className="ot-panel ot-history-panel" aria-labelledby="ot-history-results">
      <h2 id="ot-history-results">Orders</h2>
      {state.kind === 'loading' ? <p role="status">Loading your orders…</p> :
        state.kind === 'signed-out' ? <p role="alert">Your session has ended. Sign in again to view your orders.</p> :
        state.kind === 'forbidden' ? <p role="alert">You do not have access to this order list.</p> :
        state.kind === 'error' ? <div role="alert"><p>Could not load your orders.</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div> : <>
          <div className="ot-history-filters"><label>Search by reference<input type="search" value={search} placeholder="e.g. Chairs" onChange={e => setSearch(e.target.value)} /></label>
            <label>Order status<select value={status} onChange={e => setStatus(e.target.value)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <button type="button" onClick={() => { setSearch(''); setStatus('all'); }}>Clear filters</button></div>
          <p className="ot-result-count" role="status">{visible.length} of {orders.length} orders</p>
          {visible.length === 0 ? <p>{orders.length ? 'No orders match these filters.' : 'No orders are available yet.'}</p> :
            <ul className="ot-order-list">{visible.map(order => {
              const progress = orderProgress(order);
              const percent = order.orderedQty > 0 ? Math.floor(order.dispatched / order.orderedQty * 100) : 0;
              return <li key={order.id}>
                <div className="ot-order-top"><h3>{order.reference}</h3><span className="ot-order-badge" data-status={progress}>{labels[progress]}</span></div>
                <small>Promised date: {day(order.promisedDate)}</small>
                <div className="ot-order-metrics"><span>{number.format(order.dispatched)} / {number.format(order.orderedQty)} dispatched</span><strong>{percent}%</strong></div>
                <progress max={100} value={percent} aria-label={`${order.reference}: units dispatched`} />
                <button type="button" onClick={() => onSelect(order.id)} aria-label={`Track ${order.reference}`}>View tracking →</button>
              </li>;
            })}</ul>}
        </>}
    </section>
  </>;
}

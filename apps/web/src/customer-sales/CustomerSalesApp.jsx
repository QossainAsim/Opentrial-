import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TrackingWorkspace } from '../orders/TrackingWorkspace.jsx';
import { readSession, signIn, signOut, loadProducts, loadCustomers, loadOrders,
  validateDraft, prepareOrderAttempt, sendCustomerOrder, prepareConfirmation, sendConfirmation } from './api.mjs';
import './customer-sales.css';

const home = user => user.role === 'sales' ? '/sales' : user.role === 'customer' ? '/customer' : user.role === 'dispatch' ? '/dispatch' : '/signin';
const qty = new Intl.NumberFormat('en-GB');
const calendar = new Intl.DateTimeFormat('en-GB', { day:'numeric', month:'short', year:'numeric', timeZone:'UTC' });
const dateLabel = date => date && Number.isFinite(Date.parse(date)) ? calendar.format(new Date(date)) : 'Not scheduled';

export function CustomerSalesApp({ fetcher = globalThis.fetch }) {
  const [path, setPath] = useState(() => window.location.pathname);
  const [session, setSession] = useState({ kind:'loading' });
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const sessionEpoch = useRef(0);
  const navigate = useCallback((next, replace = false) => {
    if (window.location.pathname !== next) window.history[replace ? 'replaceState' : 'pushState']({}, '', next);
    setPath(next);
  }, []);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const epoch = ++sessionEpoch.current;
    setSession({ kind:'loading' });
    readSession({ fetcher, signal:controller.signal }).then(result => {
      if (!controller.signal.aborted && sessionEpoch.current === epoch) setSession(result);
    }).catch(() => { if (!controller.signal.aborted && sessionEpoch.current === epoch) setSession({kind:'error'}); });
    return () => controller.abort();
  }, [fetcher, attempt]);

  const loseSession = useCallback(status => {
    ++sessionEpoch.current;
    setNotice(status === 403 ? 'Access is no longer available. Sign in with an authorised account.' : 'Your session has ended. Please sign in again.');
    setSession({ kind:status === 403 ? 'forbidden' : 'signed-out' });
    // Keep the requested tracking URL so the user can return to it after login.
    if (!window.location.pathname.startsWith('/track/')) navigate('/signin', true);
  }, [navigate]);

  const sessionFetch = useCallback(async (url, options) => {
    const epoch = sessionEpoch.current;
    const response = await fetcher(url, options);
    if (epoch === sessionEpoch.current && (response.status === 401 || response.status === 403)) loseSession(response.status);
    return response;
  }, [fetcher, loseSession]);

  const user = session.kind === 'ready' ? session.user : null;
  useEffect(() => {
    if (!user) return;
    if (!['customer','sales'].includes(user.role)) return;
    if (path === '/' || path === '/signin' || (path === '/customer' && user.role !== 'customer') ||
        (path === '/sales' && user.role !== 'sales') || (!['/customer','/sales'].includes(path) && !path.startsWith('/track/'))) {
      navigate(home(user), true);
    }
  }, [user, path, navigate]);

  const loginComplete = verified => {
    ++sessionEpoch.current;
    setNotice('');
    setSession({kind:'ready',user:verified});
    if (!path.startsWith('/track/') || !['customer','sales'].includes(verified.role)) {
      if (verified.role === 'dispatch') window.location.assign('/dispatch');
      else navigate(home(verified), true);
    }
  };
  const logoutBusy = useRef(false);
  const logout = async () => {
    if (logoutBusy.current) return;
    logoutBusy.current = true;
    const epoch = ++sessionEpoch.current;
    setSession({ kind:'signing-out' });
    const result = await signOut({ fetcher });
    logoutBusy.current = false;
    if (epoch !== sessionEpoch.current) return;
    setNotice('');
    if (result.kind === 'done') { setSession({kind:'signed-out'}); navigate('/signin', true); }
    else setSession({kind:'logout-error'});
  };

  if (session.kind === 'loading' || session.kind === 'signing-out') return <Simple title={session.kind === 'loading' ? 'Checking your session' : 'Signing out'} message="Please wait." />;
  if (session.kind === 'error') return <Simple title="Session unavailable" message="Could not reach the sign-in service." action="Try again" onAction={() => setAttempt(n=>n+1)} />;
  if (session.kind === 'logout-error') return <Simple title="Sign-out not confirmed" message="Your workspace is hidden, but the server didn't confirm sign-out. Retry before leaving a shared device." action="Retry sign out" onAction={logout} />;
  if (!user) return <SignIn fetcher={fetcher} notice={notice} onSuccess={loginComplete} />;
  if (!['customer','sales'].includes(user.role)) return <Simple title="Customer and sales workspace" message="This account has a different role. Use your team's workspace." action={user.role === 'dispatch' ? 'Open dispatch workspace' : undefined} onAction={() => window.location.assign('/dispatch')} secondary={logout} />;
  const tracking = /^\/track\/([^/]+)\/?$/.exec(path);
  return <div className="cs-app">
    <header className="cs-header">
      <Brand />
      <nav aria-label="Workspace navigation"><button className="cs-nav-current" type="button" onClick={() => navigate(home(user))}>{user.role === 'sales' ? 'Sales desk' : 'My orders'}</button></nav>
      <div className="cs-account"><span><b>{user.displayName}</b><small>{user.role}</small></span><button className="cs-button cs-outline" type="button" onClick={logout}>Sign out</button></div>
    </header>
    {tracking ? <TrackingWorkspace key={tracking[1]} orderId={tracking[1]} fetcher={sessionFetch} onBack={() => navigate(home(user))} /> :
      <Workspace key={user.id} user={user} fetcher={sessionFetch} navigate={navigate} />}
  </div>;
}

function Brand() {
  return <div className="cs-brand"><span aria-hidden="true" className="cs-logo">↗</span><span><b>OrderTrail</b><small>Order management</small></span></div>;
}
function Simple({ title, message, action, onAction, secondary }) {
  return <div className="cs-app cs-simple"><Brand /><section className="cs-card"><h1>{title}</h1><p role="status">{message}</p>
    {action && <button className="cs-button" onClick={onAction}>{action}</button>}
    {secondary && <button className="cs-button cs-outline" onClick={secondary}>Sign out</button>}</section></div>;
}

function SignIn({ fetcher, notice, onSuccess }) {
  const [email,setEmail] = useState('');
  const [password,setPassword] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const active = useRef(false);
  const submit = async event => {
    event.preventDefault();
    if (active.current) return;
    setError('');
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    active.current = true; setBusy(true);
    const result = await signIn(email,password,{fetcher});
    active.current = false; setBusy(false);
    if (result.kind === 'ready') { setPassword(''); onSuccess(result.user); }
    else setError(result.kind === 'invalid' ? 'Email or password is incorrect.' :
      result.kind === 'limited' ? 'Too many attempts. Wait a few minutes and try again.' : 'Sign-in could not be completed. Please retry.');
  };
  return <main className="cs-app cs-signin">
    <section className="cs-signin-brand"><Brand /><div><p className="cs-overline">Order management</p><h1>From order to delivery.<br/>One clear journey.</h1><p>Submit, confirm, and track orders in a workspace built for your role.</p></div><span>ORDER → PRODUCTION → DISPATCH</span></section>
    <section className="cs-signin-form"><form className="cs-card" onSubmit={submit}>
      <p className="cs-overline">Secure access</p><h2>Welcome back</h2><p>Sign in using the account assigned to you.</p>
      {notice && <p className="cs-message" role="status">{notice}</p>}
      <label>Email address<input type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required disabled={busy} /></label>
      <label>Password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required disabled={busy} /></label>
      {error && <p className="cs-message cs-error" role="alert">{error}</p>}
      <button className="cs-button" type="submit" disabled={busy}>{busy?'Signing in…':'Sign in'}</button>
    </form></section>
  </main>;
}

function useLoad(loader, fetcher, refresh = 0) {
  const [state,setState] = useState({kind:'loading'});
  useEffect(() => {
    const controller = new AbortController();
    setState({kind:'loading'});
    loader({fetcher,signal:controller.signal}).then(result => {
      if (!controller.signal.aborted) setState(result);
    }).catch(() => { if (!controller.signal.aborted) setState({kind:'error'}); });
    return () => controller.abort();
  },[loader,fetcher,refresh]);
  return state;
}
const loadCustomerOrders = options => loadOrders(false, options);
const loadSalesOrders = options => loadOrders(true, options);
const noCustomers = async () => ({kind:'ready',items:[]});

function Workspace({user,fetcher,navigate}) {
  const sales = user.role === 'sales';
  const [refresh,setRefresh] = useState(0);
  const [lookupRefresh,setLookupRefresh] = useState(0);
  const products = useLoad(loadProducts,fetcher,lookupRefresh);
  const customers = useLoad(sales ? loadCustomers : noCustomers,fetcher,lookupRefresh);
  const orders = useLoad(sales ? loadSalesOrders : loadCustomerOrders,fetcher,refresh);
  const reload = () => setRefresh(n=>n+1);
  const onTrack = id => navigate('/track/'+id);
  return <main className="cs-workspace">
    <section className="cs-hero"><div><p className="cs-overline">{sales?'Sales workspace':'Customer workspace'}</p><h1>{sales?'Manage incoming orders.':'Place and track orders.'}</h1><p>{sales?'Create orders for customers and confirm submissions before production begins.':'Submit your request and follow progress from confirmation to dispatch.'}</p></div>
      <div className="cs-hero-count"><small>{sales?'Awaiting confirmation':'Total orders'}</small><b>{orders.kind==='ready'?qty.format(orders.items.length):'—'}</b><span>Live order data</span></div></section>
    <div className="cs-layout">
      <OrderForm sales={sales} products={products} customers={customers} fetcher={fetcher}
        onRetryLookup={()=>setLookupRefresh(n=>n+1)} onCreated={reload} onTrack={onTrack}/>
      <OrderList sales={sales} state={orders} fetcher={fetcher} onRefresh={reload} onTrack={onTrack}/>
    </div>
  </main>;
}

const newItem = () => ({productId:'',orderedQty:'1'});
const newDraft = () => ({reference:'',promisedDate:'',customerId:'',items:[newItem()]});
function FieldError({errors,name}) {
  return errors[name] ? <small className="cs-field-error" id={'err-'+name}>{String(errors[name])}</small> : null;
}
function OrderForm({sales,products,customers,fetcher,onRetryLookup,onCreated,onTrack}) {
  const [draft,setDraft] = useState(newDraft);
  const [errors,setErrors] = useState({});
  const [state,setState] = useState({kind:'idle'});
  const retained = useRef(null);
  const running = useRef(false);
  const locked = state.kind === 'sending' || state.kind === 'retry';
  const ready = products.kind === 'ready' && customers.kind === 'ready';
  const lookupError = !ready && products.kind !== 'loading' && customers.kind !== 'loading';
  const update = (key,value) => { setDraft(old=>({...old,[key]:value})); setErrors(old=>({...old,[key]:undefined})); if(state.kind==='created'||state.kind==='rejected') setState({kind:'idle'}); };
  const updateItem = (i,key,value) => setDraft(old=>({...old,items:old.items.map((row,index)=>index===i?{...row,[key]:value}:row)}));
  const submit = async event => {
    event.preventDefault();
    if (running.current) return;
    if (!retained.current) {
      if (!ready) return;
      const invalid = validateDraft(draft,{sales,products:products.items,customers:customers.items});
      setErrors(invalid);
      if (Object.keys(invalid).length) return;
      retained.current = prepareOrderAttempt(draft,{sales});
    }
    running.current=true; setState({kind:'sending'});
    let result;
    try { result=await sendCustomerOrder(retained.current,{fetcher}); }
    catch { result={kind:'retry'}; }
    running.current=false;
    if (result.kind==='retry') { setState({kind:'retry'}); return; }
    retained.current=null;
    if(result.kind==='created') {
      setState({kind:'created',order:result.order}); setDraft(newDraft()); setErrors({}); onCreated();
    } else if (result.kind==='invalid') {
      setErrors(result.fields || {}); setState({kind:'rejected',message:'Check the fields and resubmit.'});
    } else {
      setState({kind:'rejected',message:result.kind==='conflict'?'This request conflicts with an existing submission. Refresh orders before trying again.':'The order could not be submitted.'});
    }
  };
  return <section className="cs-card" aria-labelledby="cs-new-order"><div className="cs-card-heading"><span className="cs-index">01</span><div><p className="cs-overline">Order intake</p><h2 id="cs-new-order">New order</h2></div></div>
    {lookupError && <div role="alert" className="cs-message cs-error">Could not load the order options. <button type="button" className="cs-button cs-outline" onClick={onRetryLookup}>Retry</button></div>}
    <form onSubmit={submit} noValidate>
      <fieldset disabled={locked || !ready}><legend className="cs-sr-only">Order details</legend>
        {sales && <label>Customer<select value={draft.customerId} onChange={e=>update('customerId',e.target.value)} aria-invalid={!!errors.customerId} aria-describedby={errors.customerId?'err-customerId':undefined}>
          <option value="">Select customer</option>{customers.items?.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select><FieldError errors={errors} name="customerId"/></label>}
        <label>Order reference<input value={draft.reference} onChange={e=>update('reference',e.target.value)} placeholder="e.g. ORD-1042" aria-invalid={!!errors.reference} aria-describedby={errors.reference?'err-reference':undefined}/><FieldError errors={errors} name="reference"/></label>
        <label>Promised date<input type="date" value={draft.promisedDate} onChange={e=>update('promisedDate',e.target.value)} aria-invalid={!!errors.promisedDate} aria-describedby={errors.promisedDate?'err-promisedDate':undefined}/><FieldError errors={errors} name="promisedDate"/></label>
        <div className="cs-products-title"><strong>Products</strong><span>{draft.items.length} line{draft.items.length===1?'':'s'}</span></div>
        {draft.items.map((row,i)=><div key={i} className="cs-product-row">
          <label>Product {i+1}<select value={row.productId} onChange={e=>updateItem(i,'productId',e.target.value)} aria-invalid={!!errors['items.'+i+'.productId']} aria-describedby={errors['items.'+i+'.productId']?'err-items.'+i+'.productId':undefined}>
            <option value="">Select product</option>{products.items?.map(product=><option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select><FieldError errors={errors} name={'items.'+i+'.productId'}/></label>
          <label>Quantity<input type="number" min="1" step="1" max="2147483647" inputMode="numeric" value={row.orderedQty} onChange={e=>updateItem(i,'orderedQty',e.target.value)} aria-invalid={!!errors['items.'+i+'.orderedQty']} aria-describedby={errors['items.'+i+'.orderedQty']?'err-items.'+i+'.orderedQty':undefined}/><FieldError errors={errors} name={'items.'+i+'.orderedQty'}/></label>
          <button className="cs-icon-button" type="button" disabled={draft.items.length===1} aria-label={'Remove product '+(i+1)} onClick={()=>{setDraft(old=>({...old,items:old.items.filter((_,j)=>j!==i)}));setErrors({});}}>×</button></div>)}
        <FieldError errors={errors} name="items"/>
        <button type="button" className="cs-add" onClick={()=>setDraft(old=>({...old,items:[...old.items,newItem()]}))}>+ Add another product</button>
      </fieldset>
      {state.kind==='retry' && <p className="cs-message" role="alert">The result is uncertain. Retry this exact submission before making another order. The request key and order details are unchanged.</p>}
      {state.kind==='created' && <div className="cs-message cs-success" role="status">Order submitted successfully. <button type="button" className="cs-button cs-outline" onClick={()=>onTrack(state.order.id)}>Track order</button></div>}
      {state.kind==='rejected' && <p className="cs-message cs-error" role="alert">{state.message}</p>}
      {!ready&&!lookupError && <p role="status">Loading order options…</p>}
      <button type="submit" className="cs-button cs-submit" disabled={state.kind==='sending'||(!ready&&!retained.current)}>{state.kind==='sending'?'Submitting…':state.kind==='retry'?'Retry same submission':'Submit order'}</button>
      <small className="cs-muted">Orders remain submitted until sales confirms them.</small>
    </form>
  </section>;
}

function OrderList({sales,state,fetcher,onRefresh,onTrack}) {
  const [search,setSearch] = useState('');
  const [confirmation,setConfirmation] = useState({kind:'idle'});
  const retained = useRef(null);
  const running = useRef(false);
  const confirm = async order => {
    if(running.current || (retained.current && retained.current.orderId!==order.id)) return;
    retained.current ??= prepareConfirmation(order.id);
    running.current=true; setConfirmation({kind:'sending',orderId:order.id});
    let result;
    try { result=await sendConfirmation(retained.current,{fetcher}); } catch { result={kind:'retry'}; }
    running.current=false;
    if(result.kind==='retry') { setConfirmation({kind:'retry',orderId:order.id}); return; }
    retained.current=null;
    if(result.kind==='confirmed') { setConfirmation({kind:'done',message:'Order confirmed. It is ready for production.'}); onRefresh(); }
    else { setConfirmation({kind:'rejected',message:'Confirmation was not accepted. Refresh the queue to check the latest status.'}); onRefresh(); }
  };
  const rows=state.kind==='ready'?state.items.filter(row=>row.reference.toLowerCase().includes(search.trim().toLowerCase()) ||
    (sales&&String(row.customerName??'').toLowerCase().includes(search.trim().toLowerCase()))):[];
  const blocked = confirmation.kind === 'sending' || confirmation.kind === 'retry';
  return <section className="cs-card" aria-labelledby="cs-orders">
    <div className="cs-card-heading"><span className="cs-index">02</span><div><p className="cs-overline">{sales?'Sales queue':'Order history'}</p><h2 id="cs-orders">{sales?'Awaiting confirmation':'Your orders'}</h2></div><button type="button" className="cs-button cs-outline cs-refresh" disabled={state.kind==='loading'||blocked} onClick={onRefresh}>Refresh</button></div>
    {confirmation.kind==='done' && <p className="cs-message cs-success" role="status">{confirmation.message}</p>}
    {confirmation.kind==='retry' && <div className="cs-message" role="alert">Confirmation result is uncertain. Retry the same request before confirming another order. <button type="button" className="cs-button cs-outline" onClick={()=>confirm({id:confirmation.orderId})}>Retry pending confirmation</button></div>}
    {confirmation.kind==='rejected' && <p className="cs-message cs-error" role="alert">{confirmation.message}</p>}
    {state.kind==='loading'?<p role="status">Loading orders…</p>:state.kind!=='ready'?<p className="cs-message cs-error" role="alert">Orders could not be loaded. Use Refresh to try again.</p>:<>
      <label className="cs-search">Find an order<input type="search" placeholder={sales?'Search reference or customer':'Search order reference'} value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <p className="cs-muted" role="status">{rows.length} of {state.items.length} orders</p>
      {rows.length===0?<div className="cs-empty">{state.items.length?'No matching orders.':sales?'No orders awaiting confirmation.':'No orders yet. Submit your first order to get started.'}</div>:
        <ul className="cs-orders">{rows.map(order=>{
          const percent = order.orderedQty ? Math.min(100, Math.floor(order.dispatched/order.orderedQty*100)) : 0;
          const current = confirmation.orderId===order.id;
          return <li key={order.id}>
            <div className="cs-order-head"><div><strong>{order.reference}</strong><small>{sales&&order.customerName?order.customerName+' · ':''}Due {dateLabel(order.promisedDate)}</small></div><span className={'cs-badge '+(order.status==='confirmed'?'cs-confirmed':'')}>{order.status==='confirmed'?'Confirmed':'Submitted'}</span></div>
            <div className="cs-order-progress"><span>{qty.format(order.dispatched)} / {qty.format(order.orderedQty)} dispatched</span><b>{percent}%</b></div>
            <progress aria-label={order.reference+' dispatch progress'} max="100" value={percent}/>
            <div className="cs-order-actions"><button type="button" className="cs-button cs-outline" onClick={()=>onTrack(order.id)} disabled={blocked}>View tracking</button>
              {sales && <button type="button" className="cs-button" disabled={confirmation.kind==='sending'||(blocked&&!current)} onClick={()=>confirm(order)}>
                {current&&confirmation.kind==='sending'?'Confirming…':current&&confirmation.kind==='retry'?'Retry confirmation':'Confirm order'}</button>}</div>
          </li>;})}</ul>}
    </>}
  </section>;
}

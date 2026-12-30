import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedUser, readSession, signIn, signOut, loadProducts, loadCustomers, loadOrders,
  validateDraft, prepareOrderAttempt, sendCustomerOrder, prepareConfirmation, sendConfirmation } from './api.mjs';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const customer = { id:id(1), role:'customer', displayName:'Buyer', customerId:id(2) };
const seller = { id:id(3), role:'sales', displayName:'Seller', customerId:null };
const product = { id:id(4), sku:'CHR-1', name:'Chair' };
const draft = { reference:'100 chairs', promisedDate:'2027-01-03', customerId:id(2),
  items:[{productId:product.id,orderedQty:'100'}] };
const ready = data => Response.json(data);

test('session has a verified user shape and must not trust a role string or missing customer', async () => {
  assert.deepEqual(verifiedUser({user:customer}),customer);
  assert.deepEqual(verifiedUser({user:seller}),seller);
  assert.equal(verifiedUser({user:{...customer,customerId:null}}),null);
  assert.equal(verifiedUser({user:{...seller,role:'admin'}}),null);
  assert.deepEqual(await readSession({fetcher:async (path,options)=>{
    assert.equal(path,'/api/auth/me');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.cache,'no-store');
    return ready({user:customer});
  }}),{kind:'ready',user:customer});
  assert.deepEqual(await readSession({fetcher:async()=>new Response(null,{status:401})}),{kind:'signed-out'});
});
test('login sends email/password to auth route and logout waits for 204',async()=>{
  const signInResult = await signIn(' buyer@example.test ','private-example',{fetcher:async(path,options)=>{
    assert.equal(path,'/api/auth/login');assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(options.body),{email:'buyer@example.test',password:'private-example'});
    return ready({user:customer});
  }});
  assert.equal(signInResult.kind,'ready');
  assert.equal((await signIn('a@b.test','x',{fetcher:async()=>new Response(null,{status:401})})).kind,'invalid');
  assert.equal((await signOut({fetcher:async(path,options)=>{assert.equal(path,'/api/auth/logout');assert.equal(options.method,'POST');return new Response(null,{status:204});}})).kind,'done');
  assert.equal((await signOut({fetcher:async()=>new Response(null,{status:500})})).kind,'error');
});
test('catalog, customer lookup, submitted sales queue and customer history use authenticated paths', async()=>{
  assert.equal((await loadProducts({fetcher:async(path)=>{assert.equal(path,'/api/products');return ready({items:[product]});}})).kind,'ready');
  assert.equal((await loadCustomers({fetcher:async(path)=>{assert.equal(path,'/api/customers');return ready({items:[{id:id(2),name:'Buyer'}]});}})).kind,'ready');
  for (const sales of [false,true]) assert.equal((await loadOrders(sales,{fetcher:async(path)=>{
    assert.equal(path,sales?'/api/orders?status=submitted':'/api/orders');
    return ready({items:[{id:id(8),reference:'100 chairs',status:'submitted',orderedQty:100,toProduce:100,readyToLoad:0,loaded:0,dispatched:0}]});
  }})).kind,'ready');
  assert.deepEqual(await loadOrders(true,{fetcher:async()=>new Response(null,{status:403})}),{kind:'forbidden'});
});
test('form validates date, whole number range, duplicate products, and sales customer',()=>{
  const options={sales:true,products:[product],customers:[{id:id(2),name:'Buyer'}]};
  assert.deepEqual(validateDraft(draft,options),{});
  const bad=validateDraft({...draft,promisedDate:'2027-02-30',customerId:'',items:[{...draft.items[0],orderedQty:'1.5'},draft.items[0]]},options);
  assert.ok(bad.promisedDate);assert.ok(bad.customerId);assert.ok(bad['items.0.orderedQty']);assert.ok(bad['items.1.productId']);
});
test('customer uses inferred identity, sales includes customerId, uncertain retries preserve key and body',async()=>{
  const base=prepareOrderAttempt(draft,{createKey:()=>id(10)});
  assert.equal('customerId' in JSON.parse(base.body),false);
  const sales=prepareOrderAttempt(draft,{sales:true,createKey:()=>id(11)});
  assert.equal(JSON.parse(sales.body).customerId,id(2));
  assert.equal(JSON.parse(sales.body).items[0].orderedQty,100);
  const sent=[];
  const fetcher=async (path,options)=>{assert.equal(path,'/api/orders');sent.push(options);if(sent.length===1)throw Error('lost response'); return Response.json({id:id(8),status:'submitted'},{status:201});};
  assert.deepEqual(await sendCustomerOrder(sales,{fetcher}),{kind:'retry'});
  assert.equal((await sendCustomerOrder(sales,{fetcher})).kind,'created');
  assert.deepEqual(sent[0],sent[1]);
});
test('sales confirmation retries original key and empty JSON; new conflicting actions rejected',async()=>{
  const attempt=prepareConfirmation(id(8),{createKey:()=>id(12)});
  const requests=[];
  const fetcher = async(path,options)=>{
    assert.equal(path,'/api/orders/'+id(8)+'/confirm');
    requests.push(options);assert.equal(options.body,'{}');assert.equal(options.headers['Idempotency-Key'],id(12));
    return requests.length===1?new Response(null,{status:503}):ready({id:id(8),status:'confirmed'});
  };
  assert.deepEqual(await sendConfirmation(attempt,{fetcher}),{kind:'retry'});
  assert.equal((await sendConfirmation(attempt,{fetcher})).kind,'confirmed');
  assert.deepEqual(requests[0],requests[1]);
  assert.equal((await sendConfirmation(attempt,{fetcher:async()=>Response.json({error:{code:'ORDER_NOT_SUBMITTED'}},{status:409})})).kind,'rejected');
});

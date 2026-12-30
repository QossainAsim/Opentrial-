import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import pg from 'pg';
import {migrate} from './migrate.mjs';
import {createRuntime} from './runtime.mjs';
import {createCustomerSalesApp} from './app.mjs';
import {listenCustomerSales} from './listener.mjs';
import {hashPassword} from '../auth/index.mjs';

const dbUrl=process.env.ORDERTRAIL_TEST_DATABASE_URL;
const origin='http://127.0.0.1:3000';

test('database-backed sign-in, customer submission, sales confirmation and private tracking', {skip:!dbUrl}, async()=>{
  const schema='customer_sales_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:dbUrl});
  const pool=new pg.Pool({connectionString:dbUrl,options:`-c search_path=${schema}`});
  let listener;
  try{
    await admin.query(`CREATE SCHEMA ${schema}`);
    await migrate(pool); await migrate(pool); // safe repeat
    const a=randomUUID(),b=randomUUID(),product=randomUUID(),salesId=randomUUID(),aId=randomUUID(),bId=randomUUID();
    await pool.query('INSERT INTO customers(id,name) VALUES($1,$2),($3,$4)',[a,'Buyer A',b,'Buyer B']);
    await pool.query('INSERT INTO products(id,sku,name) VALUES($1,$2,$3)',[product,'CHR-01','Oak Chair']);
    const secret=randomBytes(18).toString('hex'), hash=await hashPassword(secret);
    await pool.query('INSERT INTO users(id,email,display_name,role,customer_id,password_hash) VALUES($1,$2,$3,$4,$5,$6),($7,$8,$9,$10,$11,$6),($12,$13,$14,$15,NULL,$6)',[aId,'a@example.test','Customer A','customer',a,hash,bId,'b@example.test','Customer B','customer',b,salesId,'sales@example.test','Sales','sales']);
    let handle=createCustomerSalesApp(await createRuntime({pool,appOrigin:origin,allowLocalHttp:true}));
    listener=await listenCustomerSales({handle:request=>handle(request),appOrigin:origin,port:0});
    const base=`http://127.0.0.1:${listener.port}`;
    const request=(path,{method='GET',cookie,body,key,from=origin}={})=>fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(method!=='GET'?{Origin:from}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body!==undefined?JSON.stringify(body):undefined});
    assert.equal((await request('/api/healthz')).status,200);
    assert.equal((await request('/api/orders')).status,401);
    assert.equal((await request('/api/auth/login',{method:'POST',body:{email:'a@example.test',password:'incorrect-password'}})).status,401);
    assert.equal((await request('/api/auth/login',{method:'POST',from:'https://other.example',body:{email:'a@example.test',password:secret}})).status,403);
    const login=async(email,role)=>{const response=await request('/api/auth/login',{method:'POST',body:{email,password:secret}});assert.equal(response.status,200);assert.equal((await response.json()).user.role,role);const cookie=response.headers.get('set-cookie');assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Strict/i);return cookie.split(';')[0];};
    const ca=await login('a@example.test','customer'),cb=await login('b@example.test','customer'),cs=await login('sales@example.test','sales');
    assert.equal((await (await request('/api/auth/me',{cookie:ca})).json()).user.customerId,a);
    assert.equal((await request('/api/customers',{cookie:ca})).status,403);
    assert.equal((await (await request('/api/customers',{cookie:cs})).json()).items.length,2);
    assert.equal((await (await request('/api/products',{cookie:ca})).json()).items[0].id,product);
    const draft={reference:'100 chairs',promisedDate:'2027-01-20',items:[{productId:product,orderedQty:100}]};
    const submit=await request('/api/orders',{method:'POST',cookie:ca,key:'submit-1',body:draft});assert.equal(submit.status,201);const order=await submit.json();assert.equal(order.status,'submitted');assert.equal(order.items[0].toProduce,100);
    const replay=await request('/api/orders',{method:'POST',cookie:ca,key:'submit-1',body:draft});assert.deepEqual(await replay.json(),order);
    assert.equal((await request('/api/orders',{method:'POST',cookie:ca,key:'submit-1',body:{...draft,reference:'different'}})).status,409);
    assert.equal((await request('/api/orders',{method:'POST',cookie:ca,key:'spoof',body:{...draft,customerId:b}})).status,403);
    const path='/api/orders/'+order.id;
    assert.equal((await request(path,{cookie:cb})).status,404);assert.equal((await request(path+'/timeline',{cookie:cb})).status,404);
    assert.equal((await (await request('/api/orders',{cookie:cb})).json()).items.length,0);
    assert.equal((await (await request('/api/orders?status=submitted',{cookie:cs})).json()).items[0].id,order.id);
    assert.equal((await request(path+'/confirm',{method:'POST',cookie:ca,key:'not-allowed',body:{}})).status,403);
    const confirm=await request(path+'/confirm',{method:'POST',cookie:cs,key:'confirm-1',body:{}});assert.equal(confirm.status,200);assert.equal((await confirm.json()).status,'confirmed');
    const confirmReplay=await request(path+'/confirm',{method:'POST',cookie:cs,key:'confirm-1',body:{}});assert.equal(confirmReplay.status,200);
    assert.equal((await request(path+'/confirm',{method:'POST',cookie:cs,key:'confirm-2',body:{}})).status,409);
    // A fresh runtime instance reads the session and order from PostgreSQL, not memory.
    handle=createCustomerSalesApp(await createRuntime({pool,appOrigin:origin,allowLocalHttp:true}));
    const tracked=await (await request(path,{cookie:ca})).json();assert.equal(tracked.status,'confirmed');assert.equal(tracked.items[0].orderedQty,100);
    const timeline=await (await request(path+'/timeline',{cookie:ca})).json();assert.deepEqual(timeline.items.map(e=>e.type),['ORDER_CONFIRMED','ORDER_SUBMITTED']);assert.ok(timeline.items.every(e=>!('actorId' in e)));
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM orders')).rows[0].count,1);
    assert.equal((await request('/api/auth/logout',{method:'POST',cookie:ca})).status,204);assert.equal((await request(path,{cookie:ca})).status,401);
    await pool.query('UPDATE users SET active=false WHERE id=$1',[bId]);assert.equal((await request('/api/auth/me',{cookie:cb})).status,401);
  }finally{await listener?.close();await pool.end();await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();}
});

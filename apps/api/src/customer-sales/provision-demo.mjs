import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {hashPassword} from '../auth/index.mjs';

// Intentional, operator-run seed for a new disposable database. No default passwords.
// Never run this against an existing production or shared fixture database.
if(process.env.ORDERTRAIL_PROVISION_DISPOSABLE!=='yes'||!process.env.DATABASE_URL)throw new Error('Set DATABASE_URL for a disposable DB and ORDERTRAIL_PROVISION_DISPOSABLE=yes.');
const definitions=[['buyer-a@example.test','Customer A','customer','DEMO_CUSTOMER_A_PASSWORD'],['buyer-b@example.test','Customer B','customer','DEMO_CUSTOMER_B_PASSWORD'],['sales@example.test','Sales desk','sales','DEMO_SALES_PASSWORD'],['dispatch@example.test','Dispatch desk','dispatch','DEMO_DISPATCH_PASSWORD']];
const raw=definitions.map(([, , ,env])=>process.env[env]);
if(raw.some(value=>typeof value!=='string'||value.length<12)||new Set(raw).size!==raw.length)throw new Error('Provide four different demo passwords, each at least 12 characters.');
const passwords=await Promise.all(raw.map(hashPassword));
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});const client=await pool.connect();
try{
  await client.query('BEGIN');
  const {rows:[check]}=await client.query('SELECT (SELECT count(*) FROM customers)+(SELECT count(*) FROM products)+(SELECT count(*) FROM users)+(SELECT count(*) FROM orders) AS existing');
  if(Number(check.existing)!==0)throw new Error('Disposable database must be empty of customers, products, users and orders.');
  for(let i=0;i<definitions.length;i++){
    const [email,name,role]=definitions[i];let customerId=null;
    if(role==='customer'){customerId=randomUUID();await client.query('INSERT INTO customers(id,name) VALUES($1,$2)',[customerId,name]);}
    await client.query('INSERT INTO users(id,email,display_name,role,customer_id,password_hash) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),email,name,role,customerId,passwords[i]]);
  }
  await client.query('INSERT INTO products(id,sku,name) VALUES($1,$2,$3),($4,$5,$6)',[randomUUID(),'CHR-01','Oak Chair',randomUUID(),'TBL-01','Dining Table']);
  await client.query('COMMIT');console.log('Four demo accounts and two catalogue products provisioned. Use the environment-supplied passwords.');
}catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();await pool.end();}

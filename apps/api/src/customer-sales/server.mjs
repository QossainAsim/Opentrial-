import {access} from 'node:fs/promises';
import {createRuntime} from './runtime.mjs';
import {createCustomerSalesApp} from './app.mjs';
import {listenCustomerSales} from './listener.mjs';

const port=Number(process.env.PORT??3000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT must be 1 to 65535.');
await access(new URL('../../../web/dist/index.html',import.meta.url));
const runtime=await createRuntime();
let listener;
try{listener=await listenCustomerSales({handle:createCustomerSalesApp(runtime),appOrigin:runtime.appOrigin,port,host:process.env.HOST??'127.0.0.1'});}
catch(error){await runtime.close();throw error;}
console.log(`Customer and sales app listening on port ${listener.port}`);
async function shutdown(){try{await listener.close();}finally{await runtime.close();}}
process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);

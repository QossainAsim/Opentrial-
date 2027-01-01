import { readFile } from 'node:fs/promises';
import { createCustomerSalesRoutes } from './routes.mjs';
import { createOrderHandler } from '../orders/http.mjs';
import { createDispatchApi } from '../dispatch/gateway.mjs';

const tables = ['customers','products','users','auth_sessions','orders','order_items','order_events','production_batches','production_output','shipments','shipment_items','idempotency_requests','shipment_delivery_receipts','shipment_delivery_items','shipment_delivery_evidence'];
const defaultWebRoot = new URL('../../../web/dist/', import.meta.url);
const json = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const unavailable = () => json({error:{code:'NOT_FOUND',message:'This route is unavailable.'}},404);
const templateRoutes = /^(?:\/(?:signin|customer|sales|dispatch)\/?|\/track\/[^/]+\/?)$/;

// Local run entry point for the customer+sales integration. The release pipeline
// can reuse runtime.mjs and routes.mjs in the team's shared server independently.
export function createCustomerSalesApp(runtime, { webRoot=defaultWebRoot, releaseCommit=process.env.RELEASE_COMMIT ?? 'development' } = {}) {
  const extra = createCustomerSalesRoutes(runtime);
  const orders = createOrderHandler(runtime.orderRepository,{appOrigin:runtime.appOrigin});
  const dispatch = createDispatchApi(runtime);
  return async request => {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/healthz') {
      if (request.method !== 'GET') return json({error:{code:'METHOD_NOT_ALLOWED',message:'Use GET.'}},405);
      let ready = false;
      try { const {rows} = await runtime.pool.query({text:'SELECT bool_and(to_regclass(name) IS NOT NULL) AS ready FROM unnest($1::text[]) AS names(name)',values:[tables],query_timeout:2000}); ready=rows[0]?.ready===true; } catch { /* fail closed */ }
      return json({status:ready?'ok':'unavailable',commit:releaseCommit},ready?200:503);
    }
    const custom = await extra(request); if (custom) return custom;
    if (pathname === '/api/orders' || pathname.startsWith('/api/orders/')) {
      const response = await orders(request,await runtime.readSession(request)); if(response)return response;
    }
    const shipment = await dispatch(request); if (shipment) return shipment;
    if (!['GET','HEAD'].includes(request.method)) return unavailable();
    if (pathname === '/') return new Response(null,{status:302,headers:{Location:'/signin','Cache-Control':'no-store'}});
    if (templateRoutes.test(pathname)) return serve('index.html','text/html','no-cache',request.method,webRoot);
    const asset = /^\/assets\/([\w-]+\.(css|js))$/.exec(pathname);
    if (asset) return serve(`assets/${asset[1]}`,asset[2]==='css'?'text/css':'text/javascript','public,max-age=31536000,immutable',request.method,webRoot);
    return unavailable();
  };
}
async function serve(path, type, cache, method, webRoot) {
  try { const content = await readFile(new URL(path,webRoot));
    return new Response(method==='HEAD'?null:content,{headers:{'Content-Type':`${type}; charset=utf-8`,'Content-Length':String(content.length),'Cache-Control':cache,'X-Content-Type-Options':'nosniff'}});
  } catch (error) { if(error.code==='ENOENT')return unavailable(); throw error; }
}

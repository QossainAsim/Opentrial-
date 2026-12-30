const headers = { 'Cache-Control': 'private, no-store' };
const failure = (status, code, message, extra = {}) => Response.json({error:{code,message}}, {status, headers:{...headers,...extra}});

// Mount before the shared API's fallback. No browser-supplied customer ID determines access.
export function createCustomerSalesRoutes(runtime) {
  return async request => {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/auth/')) return runtime.handleAuth(request);
    if (!['/api/products', '/api/customers'].includes(path)) return null;
    if (request.method !== 'GET') return failure(405, 'METHOD_NOT_ALLOWED', 'Use GET for this resource.', {Allow:'GET'});
    const user = await runtime.readSession(request);
    if (!user) return failure(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
    if (path === '/api/customers' && user.role !== 'sales') return failure(403, 'FORBIDDEN', 'Only sales may view customers.');
    const items = path === '/api/products' ? await runtime.orderRepository.listProducts() : await runtime.orderRepository.listCustomers();
    return Response.json({ items }, { headers });
  };
}

import { listenOrderTrail } from '../http-server.mjs';

export function listenCustomerSales({ port = 3000, ...options }) {
  return listenOrderTrail({ ...options, port });
}

const readinessTimeoutMs = 2000;
const tables = [
  'orders', 'order_items', 'order_events', 'production_batches', 'production_output', 'shipments',
  'shipment_items', 'idempotency_requests', 'shipment_delivery_receipts', 'shipment_delivery_items', 'shipment_delivery_evidence',
];

export function createHealthHandler(pool, commit, additionalTables = []) {
  let currentProbe;

  async function checkDatabase() {
    let timer;
    try {
      // Share one query across probes. A waiting pool connection can otherwise queue
      // another query each time the monitor checks an unavailable database.
      currentProbe ??= Promise.resolve().then(() => pool.query({
        text: 'SELECT bool_and(to_regclass(table_name) IS NOT NULL) AS ready FROM unnest($1::text[]) AS names(table_name)',
        values: [[...tables, ...additionalTables]],
        query_timeout: readinessTimeoutMs,
      })).then(({ rows }) => rows[0]?.ready === true, () => false)
        .finally(() => { currentProbe = undefined; });

      return await Promise.race([
        currentProbe,
        new Promise((resolve) => { timer = setTimeout(resolve, readinessTimeoutMs, false); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return async (request) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (request.method !== 'GET') {
      return Response.json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET for the health check.' } }, {
        status: 405, headers: { ...headers, Allow: 'GET' },
      });
    }
    const ready = await checkDatabase();
    return Response.json({ status: ready ? 'ok' : 'unavailable', commit }, { status: ready ? 200 : 503, headers });
  };
}

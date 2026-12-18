# Customer order tracking

`TrackingWorkspace.jsx` is a self-contained React screen. Mount it from the
customer order-detail route when the shared web shell is ready:

```jsx
<TrackingWorkspace orderId={orderId} onBack={openCustomerOrders} />
```

The component requests order detail and timeline through the same-origin API.
It uses the existing server session and does not accept a customer ID or role
from the browser. The server remains responsible for object access and public
event filtering. On 403/404 no order details render. Use a stable `fetcher`
only for test fixtures; production uses native fetch. The component does not
change the dispatch entry point or add a separate web application.

From the repo root:

```sh
node --test apps/api/src/orders/*.test.mjs apps/web/src/orders/*.test.mjs
```

The fixture for review is 100 chairs: 40 to produce, 10 ready to load, zero
loaded and 50 dispatched. Before treating the screen as a live demo, wire it into
the shared customer route and verify the same order and public timeline using
a real session and PostgreSQL, including another customer opening the link.

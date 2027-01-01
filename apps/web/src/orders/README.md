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

### Customer intake handoff

Prepare an attempt with `prepareCustomerOrder(draft)` once per explicit
submission, then call `sendCustomerOrder(attempt)`. While the outcome is
uncertain, retry the same attempt and do not submit an edited draft as a new
order. Canceling the browser request only stops waiting; the server might
already have saved it. After a definite validation rejection, prepare a fresh
attempt for the corrected draft. Map `invalid.fields` to the form.

When the helper returns `created`, use the returned order ID to open tracking.
A replay returns the original creation response; fetch tracking for the current
status rather than showing the creation response as live data. The fixture
drops the response for 100 chairs, confirms the order as sales before retry,
then checks that retry returns the same ID without changing the confirmed order
or duplicating events. A second customer still receives 404. The React form,
live login, catalogue and PostgreSQL wiring are not covered by this fixture.

### Order history and tracking refresh

When the shared application mounts `TrackingWorkspace` without an `onBack`
callback, **All orders** opens a list from `GET /api/orders`. The client uses the
existing verified session and never sends a customer identifier. Search matches
order references, and the status filter distinguishes orders awaiting sales
confirmation, orders in progress, and fully dispatched orders. Dispatch progress
is not delivery completion. Selecting an order on the shared `/track/:id` route
opens its canonical tracking URL. Shells that supply `onBack` keep their own
navigation behavior. Refresh tracking reloads the detail and public timeline and
shows the latest successful refresh time; denied responses clear the detail.

Verified with fixture responses: 38 order and tracking tests, the web build with
the shared tracking entry point, and mounted React interactions in a DOM test.
The live shared route still depends on the team merge, authenticated session and
PostgreSQL repository. Real-device visual checking remains pending.

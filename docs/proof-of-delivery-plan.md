# Proof of delivery and discrepancy reporting

## Goal

Record what each dispatched truck actually handed over. A departure alone does
not confirm delivery, identify the receiver, or show whether units were damaged
or missing. This feature closes that gap without changing order, production, or
manifest ownership.

## User flow

1. A dispatch user opens a shipment already marked `dispatched`.
2. They record the receiving person's name, optional note, and a breakdown for
   every manifest line: delivered, damaged, and missing whole units.
   They can attach one delivery photo (JPEG or PNG) and one already signed delivery slip
   (PDF, JPEG or PNG). Each file can be up to 3 MB.
3. For each line, the three quantities must add up to the quantity that left on
   that truck. A receipt is saved once; an idempotent retry returns the saved
   receipt.
4. The shipment keeps its `dispatched` lifecycle status. The receipt outcome is
   `delivered` when every line arrived intact, or `delivery_exception` if any
   units were damaged or missing. It cannot be edited after it is recorded.
5. The public order timeline gets a privacy-safe delivery event with the
   shipment reference, timestamp, and aggregate delivery outcome. Receiver
   identity and operational notes stay staff-only.

## Data and API design

- Add `db/migrations/050_delivery_receipts.sql`, with one receipt per shipment
  and one quantity row per shipment item. Use foreign keys, positive/nonnegative
  integer checks, uniqueness and timestamps. Apply `060_delivery_evidence.sql`
  to store the optional files with the receipt in PostgreSQL.
- Extend `POST /api/shipments/{shipmentId}/delivery` for dispatch users. Request:

  ```json
  {
    "receiverName": "Receiving Desk",
    "notes": "Two cartons were wet",
    "items": [
      { "orderItemId": "<uuid>", "deliveredQty": 48, "damagedQty": 2, "missingQty": 0 }
    ]
  }
  ```

- Require `Idempotency-Key`, a shipment in `dispatched` state, a nonempty
  receiver name, exactly one input row for each manifest item, and an exact
  quantity balance per item. Return `409` for a shipment not dispatched or
  already receipted; return `422` for invalid or unbalanced quantities.
- For attachments, send `multipart/form-data` with the existing JSON in the
  `receipt` field and files under `photo` and `signed-slip`. JSON-only receipt
  requests still work. The retry compares the receipt data and file bytes.
- The receipt lists attachment types for dispatch staff. They can download
  a file at `GET /api/shipments/{shipmentId}/delivery/evidence/{kind}`.
  Customer views and timeline events omit attachment information. Attachments
  follow the saved receipt's immutability rule.
- Save receipt, public/staff timeline events, and idempotency
  response in one PostgreSQL transaction. The transition endpoint and shipment
  projection must return the new statuses and receipt summary.
- Extend the dispatch screen with a delivery form on departed loads and a
  read-only receipt summary afterwards. No customer session or order-summary
  schema is required for the dispatch slice; the shared timeline reader can
  render the public event when the app is wired end to end.

## Delivery stages

1. **Contract and schema:** confirm names, constraints, statuses, and event
   privacy; add migration and service validation.
2. **Transactional API:** implement receipt and replay handling, error mapping,
   role and origin checks, and API tests.
3. **Dispatch screen:** collect receiver and line counts, show saved outcome,
   prevent edits after save, and handle retry/validation errors.
4. **Integration:** apply migrations after shared order tables, seed a delivered
   order, verify the public timeline event and staff-only detail, then run the
   100-chair end-to-end case.

## Acceptance checks

- A 50-unit shipment can record 48 delivered, 2 damaged and 0 missing; the
  receipt becomes `delivery_exception` while shipment status remains
  `dispatched`, and the timeline reports the exception.
- A 50-unit shipment cannot accept a line total of 49 or 51, duplicated line
  IDs, foreign-order IDs, negative counts, or malformed input.
- A fully intact receipt becomes `delivered`.
- A non-dispatch role, unshipped load, duplicate receipt with another key, and
  cross-origin write are rejected.
- Replaying an identical request key returns the same receipt and creates no
  second receipt or timeline event. Reusing it with changed data returns 409.
- If the event write fails, neither the receipt nor shipment status is saved.
- Existing order availability and dispatch status are unchanged after receipt;
  delivery is a post-departure record, not a second stock movement.
- The dispatch web build and PostgreSQL integration suite pass.

## Dependencies and boundaries

This feature builds on the existing shipment, order-item, event writer and
idempotency contracts. It does not wait for production planning changes. Final
end-to-end verification still depends on shared sessions, order persistence,
production output, and the combined application being mounted on `integration`.
The test workflow uses synthetic attachment files and disposable order data.

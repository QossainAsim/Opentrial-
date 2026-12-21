-- Apply after 030_dispatch.sql and the shared orders/order_items schema.
CREATE TABLE shipment_delivery_receipts (
    shipment_id uuid PRIMARY KEY REFERENCES shipments(id),
    actor_id uuid NOT NULL,
    receiver_name text NOT NULL CHECK (length(btrim(receiver_name)) BETWEEN 1 AND 100),
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
    outcome text NOT NULL CHECK (outcome IN ('delivered', 'delivery_exception')),
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shipment_delivery_items (
    shipment_id uuid NOT NULL REFERENCES shipment_delivery_receipts(shipment_id) ON DELETE CASCADE,
    order_item_id uuid NOT NULL,
    delivered_qty integer NOT NULL CHECK (delivered_qty >= 0),
    damaged_qty integer NOT NULL CHECK (damaged_qty >= 0),
    missing_qty integer NOT NULL CHECK (missing_qty >= 0),
    PRIMARY KEY (shipment_id, order_item_id),
    FOREIGN KEY (shipment_id, order_item_id)
      REFERENCES shipment_items(shipment_id, order_item_id),
    CHECK (delivered_qty::bigint + damaged_qty::bigint + missing_qty::bigint > 0)
);

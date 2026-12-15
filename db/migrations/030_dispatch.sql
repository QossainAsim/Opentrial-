-- Apply after the shared orders and order_items tables exist.
CREATE TABLE shipments (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    reference text NOT NULL UNIQUE,
    truck_code text NOT NULL CHECK (length(btrim(truck_code)) BETWEEN 1 AND 35),
    destination text NOT NULL CHECK (length(btrim(destination)) BETWEEN 1 AND 150),
    status text NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'sealed', 'dispatched', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    CHECK ((status = 'dispatched') = (dispatched_at IS NOT NULL))
);

CREATE INDEX shipments_order_created_idx ON shipments (order_id, created_at DESC, id);

CREATE TABLE shipment_items (
    shipment_id uuid NOT NULL REFERENCES shipments(id),
    order_item_id uuid NOT NULL REFERENCES order_items(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (shipment_id, order_item_id)
);

CREATE INDEX shipment_items_order_item_idx ON shipment_items (order_item_id);

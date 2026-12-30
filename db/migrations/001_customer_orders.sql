-- Shared customer, catalogue and order foundation. Apply before 030_dispatch.sql.
CREATE TABLE customers (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(btrim(name)) > 0)
);

CREATE TABLE products (
    id uuid PRIMARY KEY,
    sku text NOT NULL UNIQUE CHECK (length(btrim(sku)) > 0),
    name text NOT NULL CHECK (length(btrim(name)) > 0)
);

CREATE TABLE orders (
    id uuid PRIMARY KEY,
    customer_id uuid NOT NULL REFERENCES customers(id),
    customer_name text NOT NULL,
    reference text NOT NULL CHECK (length(btrim(reference)) > 0),
    status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'confirmed')),
    promised_date date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    confirmed_at timestamptz,
    CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL))
);
CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC, id);
CREATE INDEX orders_status_created_idx ON orders (status, created_at DESC, id);

-- Copy names and SKUs at submission; later catalogue changes must not rewrite history.
CREATE TABLE order_items (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    product_id uuid NOT NULL REFERENCES products(id),
    sku text NOT NULL,
    product_name text NOT NULL,
    ordered_qty integer NOT NULL CHECK (ordered_qty > 0),
    UNIQUE (order_id, product_id)
);
CREATE INDEX order_items_order_idx ON order_items (order_id, id);

CREATE TABLE order_events (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    actor_id uuid NOT NULL,
    type text NOT NULL,
    visibility text NOT NULL CHECK (visibility IN ('public', 'staff')),
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_timeline_idx ON order_events (order_id, occurred_at DESC, id DESC);

-- Shared production dependency only: production owns the workflow and validates
-- accepted output against ordered quantities under order-item locks. These
-- base columns establish the interface used by dispatch and order tracking.
CREATE TABLE production_batches (
    id uuid PRIMARY KEY,
    order_item_id uuid NOT NULL REFERENCES order_items(id)
);
CREATE INDEX production_batches_item_idx ON production_batches (order_item_id);

CREATE TABLE production_output (
    batch_id uuid NOT NULL REFERENCES production_batches(id),
    accepted_qty integer NOT NULL CHECK (accepted_qty >= 0)
);
CREATE INDEX production_output_batch_idx ON production_output (batch_id);

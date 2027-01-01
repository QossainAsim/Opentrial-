CREATE TABLE shipment_delivery_evidence (
    shipment_id uuid NOT NULL REFERENCES shipment_delivery_receipts(shipment_id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('photo', 'signed-slip')),
    media_type text NOT NULL CHECK (
        media_type IN ('image/jpeg', 'image/png')
        OR (kind = 'signed-slip' AND media_type = 'application/pdf')
    ),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 3145728),
    PRIMARY KEY (shipment_id, kind)
);

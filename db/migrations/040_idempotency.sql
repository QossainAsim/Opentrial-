-- Shared request records. Each writer must lock its actor/action/key before reading.
CREATE TABLE idempotency_requests (
    actor_id uuid NOT NULL,
    action text NOT NULL,
    request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
    fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
    response jsonb NOT NULL,
    PRIMARY KEY (actor_id, action, request_key)
);

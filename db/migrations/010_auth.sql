-- Credentials are provisioned by the operator; never embed demo passwords.
CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
    display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 150),
    role text NOT NULL CHECK (role IN ('customer', 'sales', 'production', 'dispatch')),
    customer_id uuid REFERENCES customers(id),
    password_hash text NOT NULL CHECK (length(password_hash) BETWEEN 40 AND 200),
    active boolean NOT NULL DEFAULT true,
    CHECK ((role = 'customer') = (customer_id IS NOT NULL))
);

-- The browser receives a high-entropy opaque token. Only its SHA-256 digest
-- is persisted: a session table leak does not directly disclose valid cookies.
CREATE TABLE auth_sessions (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions(expires_at);

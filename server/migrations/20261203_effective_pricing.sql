BEGIN;

-- Internal tariffs take part in billing and are never listed on the public site.
ALTER TABLE pricing ADD COLUMN is_public boolean NOT NULL DEFAULT true;

CREATE TABLE pricing_rates (
    pricing_id integer NOT NULL REFERENCES pricing(id) ON DELETE RESTRICT,
    effective_from date NOT NULL,
    price numeric(10, 2) NOT NULL CHECK (price >= 0),
    duration integer NOT NULL CHECK (duration > 0),
    is_active boolean NOT NULL,
    PRIMARY KEY (pricing_id, effective_from)
);

-- Preserve the published baseline. Only the ordinary individual price has
-- an independently supplied historical effective date and amount.
INSERT INTO pricing_rates (pricing_id, effective_from, price, duration, is_active)
SELECT p.id, DATE '0001-01-01',
       CASE WHEN st.name = 'individual' AND p.duration = 60 AND p.is_active THEN 55 ELSE p.price END,
       p.duration, COALESCE(p.is_active, false)
FROM pricing p
JOIN session_types st ON p.session_type_id = st.id;

INSERT INTO pricing_rates (pricing_id, effective_from, price, duration, is_active)
SELECT p.id, DATE '2026-12-01', 60, p.duration, true
FROM pricing p
JOIN session_types st ON p.session_type_id = st.id
WHERE st.name = 'individual' AND p.duration = 60 AND p.is_active;

-- Assignment of Calendar events that do not name a service, by event duration.
-- A NULL tariff leaves the session pending of review from that date.
CREATE TABLE pricing_assignment_rules (
    duration integer NOT NULL CHECK (duration > 0),
    effective_from date NOT NULL,
    pricing_id integer REFERENCES pricing(id) ON DELETE RESTRICT,
    PRIMARY KEY (duration, effective_from)
);

CREATE TABLE tariff_change_log (
    id serial PRIMARY KEY,
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by integer REFERENCES users(id) ON DELETE SET NULL,
    changed_by_name varchar(255),
    kind varchar(20) NOT NULL CHECK (kind IN ('rate', 'rule', 'visibility')),
    pricing_id integer REFERENCES pricing(id) ON DELETE RESTRICT,
    rule_duration integer,
    effective_from date,
    previous_value jsonb,
    new_value jsonb NOT NULL
);

-- Initial editable data. Every later change is made from the administration panel.
INSERT INTO session_types (name, display_name)
VALUES ('unlabelled', 'Sin servicio identificado')
ON CONFLICT (name) DO NOTHING;

-- The legacy pricing.is_active column stays false so that a previous application
-- version never publishes the internal tariff.
WITH internal AS (
    INSERT INTO pricing (session_type_id, name, price, duration, description, is_active, is_public)
    SELECT id, 'Respaldo 90 min sin servicio identificado', 80, 90, '', false, false
    FROM session_types WHERE name = 'unlabelled'
    RETURNING id, price, duration
), rate AS (
    INSERT INTO pricing_rates (pricing_id, effective_from, price, duration, is_active)
    SELECT id, DATE '0001-01-01', price, duration, true FROM internal
)
INSERT INTO pricing_assignment_rules (duration, effective_from, pricing_id)
SELECT duration, DATE '0001-01-01', id FROM internal;

INSERT INTO pricing_assignment_rules (duration, effective_from, pricing_id)
SELECT 60, DATE '0001-01-01', p.id
FROM pricing p
JOIN session_types st ON p.session_type_id = st.id
WHERE st.name = 'individual' AND p.duration = 60 AND p.is_active
ORDER BY p.id
LIMIT 1;

ALTER TABLE sessions
    ALTER COLUMN price DROP DEFAULT,
    ALTER COLUMN session_type DROP DEFAULT,
    DROP CONSTRAINT IF EXISTS sessions_session_type_check,
    ADD COLUMN tariff_pricing_id integer REFERENCES pricing(id) ON DELETE RESTRICT,
    ADD COLUMN tariff_price numeric(10, 2),
    ADD COLUMN uses_tariff boolean NOT NULL DEFAULT false;

COMMIT;

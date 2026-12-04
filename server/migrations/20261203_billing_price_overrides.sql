BEGIN;

ALTER TABLE session_payments
    ALTER COLUMN original_price DROP DEFAULT,
    ADD COLUMN billing_price_override numeric(10,2) CHECK (billing_price_override >= 0),
    ADD COLUMN billing_use_tariff boolean NOT NULL DEFAULT false,
    -- Tariff in force when a payment was registered; later tariff changes do not move it.
    ADD COLUMN billing_frozen_price numeric(10,2) CHECK (billing_frozen_price >= 0);

ALTER TABLE payment_audit_log
    ADD COLUMN old_price numeric(10,2),
    ADD COLUMN new_price numeric(10,2);

CREATE INDEX invoice_submissions_session_membership
    ON invoice_submissions USING gin ((invoice_snapshot -> 'sessions'));

COMMIT;

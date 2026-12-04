BEGIN;

-- Trace of invoices submitted with a percentage different from the usual one or
-- from the one the pre-invoice starts with. Warnings never block a submission and
-- no issued invoice is touched: there is no backfill.
-- invoice_id has no foreign key so the trace survives a returned invoice.
CREATE TABLE IF NOT EXISTS invoice_percentage_notices (
    id serial PRIMARY KEY,
    invoice_id integer NOT NULL UNIQUE,
    therapist_id integer NOT NULL,
    month integer NOT NULL,
    year integer NOT NULL,
    submitted_by integer,
    initial_therapist_percentage numeric(5,2) NOT NULL,
    usual_therapist_percentage numeric(5,2) NOT NULL,
    usual_source varchar(20) NOT NULL CHECK (usual_source IN ('validated_invoice', 'initial')),
    reference_invoice_id integer,
    new_therapist_percentage numeric(5,2) NOT NULL CHECK (new_therapist_percentage BETWEEN 0 AND 100),
    differs_from_usual boolean NOT NULL,
    subtotal numeric(10,2) NOT NULL,
    usual_center_amount numeric(10,2) NOT NULL,
    new_center_amount numeric(10,2) NOT NULL,
    center_difference numeric(10,2) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoked_by integer
);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS invoice_id integer;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_user_invoice_unique
    ON notifications (user_id, invoice_id) WHERE invoice_id IS NOT NULL;

COMMIT;

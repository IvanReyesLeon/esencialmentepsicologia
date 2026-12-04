-- Reporte agregado de solo lectura para el rol esencialmente_agent_readonly.
-- Por cada sesión usa su fecha civil ya almacenada como DATE.
BEGIN TRANSACTION READ ONLY;

WITH december AS (
    SELECT
        t.slug AS collaborator,
        COALESCE(sp.modified_price, sp.original_price) AS amount_for_billing,
        sp.original_price,
        sp.modified_price,
        sp.amount,
        sp.payment_type,
        sp.payment_date IS NOT NULL AS has_payment_date,
        sp.reviewed_at IS NOT NULL AS reviewed,
        EXISTS (
            SELECT 1
            FROM sessions s
            WHERE s.id = sp.session_id OR s.google_event_id = sp.event_id
        ) AS linked_service,
        EXISTS (
            SELECT 1
            FROM payment_audit_log a
            WHERE a.event_id = sp.event_id AND a.action = 'marked_paid'
        ) AS marked_paid,
        EXISTS (
            SELECT 1
            FROM invoice_submissions i
            WHERE (i.therapist_id = sp.therapist_id AND i.month = 11 AND i.year = 2026)
               OR (i.invoice_snapshot -> 'sessions') @> jsonb_build_array(jsonb_build_object('id', sp.event_id))
        ) AS submitted_period
    FROM session_payments sp
    LEFT JOIN therapists t ON t.id = sp.therapist_id
    WHERE sp.session_date >= DATE '2026-12-01'
      AND sp.session_date < DATE '2027-01-01'
)
SELECT
    collaborator,
    COUNT(*) AS records,
    COUNT(*) FILTER (WHERE amount_for_billing = 55.00) AS at_55,
    COUNT(*) FILTER (WHERE amount_for_billing = 60.00) AS at_60,
    COUNT(*) FILTER (WHERE amount_for_billing = 90.00) AS at_90,
    COUNT(*) FILTER (WHERE linked_service) AS linked_service,
    COUNT(*) FILTER (WHERE amount_for_billing = 55.00 AND modified_price IS NOT NULL)
        AS explicit_override_at_55,
    COUNT(*) FILTER (WHERE amount_for_billing = 55.00 AND marked_paid)
        AS marked_paid_at_55,
    COUNT(*) FILTER (WHERE amount IS NOT NULL OR has_payment_date) AS with_payment_evidence,
    COUNT(*) FILTER (WHERE reviewed) AS reviewed,
    COUNT(*) FILTER (WHERE submitted_period) AS submitted_period,
    SUM(amount_for_billing) AS recorded_gross,
    5.00 * COUNT(*) FILTER (WHERE amount_for_billing = 55.00) AS hypothetical_delta
FROM december
GROUP BY collaborator
ORDER BY collaborator NULLS LAST;

ROLLBACK;

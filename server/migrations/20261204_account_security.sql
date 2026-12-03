-- Account security: revocable sessions, email codes, trusted devices, audit and access
-- records. Additive only: the previous application version keeps working after it runs.
BEGIN;

ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN password_changed_at timestamptz;
-- The security address is independent of the sign-in identifier and of the billing address.
-- Codes go only to an address whose ownership an administrator has confirmed.
ALTER TABLE users ADD COLUMN security_email text;
ALTER TABLE users ADD COLUMN security_email_confirmed_at timestamptz;
ALTER TABLE users ADD COLUMN security_email_confirmed_by integer;
ALTER TABLE users ADD COLUMN security_email_verified_at timestamptz;
-- Empty while an invited account has not been activated by its owner.
ALTER TABLE users ADD COLUMN activated_at timestamptz;
UPDATE users SET activated_at = COALESCE(created_at, now());
-- Candidates only: unconfirmed, so nothing is ever sent to them until a person approves.
UPDATE users u SET security_email = lower(btrim(b.email))
FROM therapist_billing_data b
WHERE b.therapist_id = u.therapist_id AND btrim(COALESCE(b.email, '')) LIKE '%_@_%.__%';

-- Changing the address voids its verification, also when changed straight in the database.
CREATE FUNCTION void_security_email_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.security_email IS DISTINCT FROM OLD.security_email THEN
        NEW.security_email_verified_at := NULL;
        IF NEW.security_email_confirmed_at IS NOT DISTINCT FROM OLD.security_email_confirmed_at THEN
            NEW.security_email_confirmed_at := NULL;
            NEW.security_email_confirmed_by := NULL;
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER users_security_email BEFORE UPDATE OF security_email ON users
    FOR EACH ROW EXECUTE FUNCTION void_security_email_verification();
ALTER TABLE users ADD COLUMN last_login_at timestamptz;
ALTER TABLE users ADD COLUMN session_version integer NOT NULL DEFAULT 0;

CREATE TABLE security_settings (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    -- Email codes and forced password change. Off until mail delivery is proven.
    enforcement boolean NOT NULL DEFAULT false,
    enforcement_changed_at timestamptz,
    sessions_not_before timestamptz NOT NULL DEFAULT 'epoch',
    invitation_hours integer NOT NULL DEFAULT 24 CHECK (invitation_hours BETWEEN 1 AND 168)
);
INSERT INTO security_settings DEFAULT VALUES;

CREATE TABLE auth_sessions (
    id text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    elevated_until timestamptz,
    revoked_at timestamptz,
    revoked_reason text,
    client text
);
CREATE INDEX auth_sessions_user ON auth_sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE auth_challenges (
    id bigserial PRIMARY KEY,
    token_hash text NOT NULL UNIQUE,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('login', 'mailbox', 'step_up', 'new_password', 'recovery', 'confirm_link', 'invitation')),
    session_version integer NOT NULL,
    email text NOT NULL,
    session_id text,
    code_hash text,
    attempts integer NOT NULL DEFAULT 0,
    sends integer NOT NULL DEFAULT 1,
    last_sent_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX auth_challenges_user ON auth_challenges (user_id, created_at);

CREATE TABLE trusted_devices (
    id bigserial PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    client text,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Fixed at creation. It is never extended without a new email code.
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz,
    revoked_at timestamptz
);
CREATE INDEX trusted_devices_user ON trusted_devices (user_id) WHERE revoked_at IS NULL;

CREATE TABLE security_audit (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    event text NOT NULL,
    actor_user_id integer,
    target_user_id integer,
    account_key text,
    ip text,
    detail jsonb
);
CREATE INDEX security_audit_event ON security_audit (event, at);
CREATE INDEX security_audit_account ON security_audit (account_key, at);

-- Requests to the API that carry or require a session. Purged after the retention period.
CREATE TABLE access_log (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    method text NOT NULL,
    path text NOT NULL,
    status integer NOT NULL,
    user_id integer,
    ip text,
    client text
);
CREATE INDEX access_log_at ON access_log (at);

COMMIT;

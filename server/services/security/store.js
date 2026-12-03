'use strict';
// Sessions, audit trail and small helpers shared by the account security code.

const { createHash, createHmac, randomBytes } = require('node:crypto');
const jwt = require('jsonwebtoken');
const db = require('../../config/db');

const SESSION_HOURS = 24;

const randomToken = () => randomBytes(32).toString('base64url');
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
// Keyed with a server secret so a copy of the database does not allow guessing codes or addresses.
const keyed = (label, value) => createHmac('sha256', process.env.JWT_SECRET)
    .update(`${label}:${value}`).digest('hex');
const accountKey = email => keyed('account', String(email || '').trim().toLowerCase());

const clientLabel = req => String(req.get?.('user-agent') || '').slice(0, 200);
const clientIp = req => String(req.ip || '').slice(0, 64);

class SecurityError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

async function audit(event, { req, actor, target, key, detail, queryable = db } = {}) {
    await queryable.query(
        `INSERT INTO security_audit (event, actor_user_id, target_user_id, account_key, ip, detail)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [event, actor ?? null, target ?? null, key ?? null, req ? clientIp(req) : null,
            detail ? JSON.stringify(detail) : null]
    );
}

async function transaction(work) {
    const client = await db.getClient();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function settings(queryable = db) {
    const { rows } = await queryable.query('SELECT * FROM security_settings WHERE id');
    if (!rows[0]) throw new Error('security_settings is not initialised');
    return rows[0];
}

const publicUser = user => ({
    id: user.id, username: user.username, email: user.email, role: user.role,
    therapist_id: user.therapist_id
});

async function createSession(user, req, queryable = db) {
    const id = randomToken();
    await queryable.query(
        `INSERT INTO auth_sessions (id, user_id, session_version, expires_at, client)
         VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)`,
        [id, user.id, user.session_version, SESSION_HOURS, clientLabel(req)]
    );
    await queryable.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    const token = jwt.sign({ userId: user.id, sid: id }, process.env.JWT_SECRET,
        { algorithm: 'HS256', expiresIn: `${SESSION_HOURS}h` });
    return { token, user: publicUser(user), sessionId: id };
}

/** The user behind a token, only while the account and that very session are still valid. */
async function findSessionUser(userId, sessionId) {
    const { rows } = await db.query(
        `SELECT u.*, s.id AS auth_session_id, s.elevated_until, g.enforcement
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN security_settings g ON g.id
         WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
           AND s.session_version = u.session_version AND s.created_at >= g.sessions_not_before
           AND u.is_active AND u.activated_at IS NOT NULL AND NOT (g.enforcement AND u.must_change_password)`,
        [sessionId, userId]
    );
    return rows[0];
}

async function revokeSession(sessionId, reason, queryable = db) {
    await queryable.query(
        'UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL',
        [sessionId, reason]
    );
}

/** The address codes may be sent to: only one whose ownership has been confirmed. */
const securityAddress = user => (user?.security_email && user.security_email_confirmed_at ? user.security_email : null);

/** Ends every session, pending code and (unless told otherwise) trusted device of an account. */
async function revokeAccount(userId, reason, queryable, { devices = true } = {}) {
    await queryable.query('UPDATE users SET session_version = session_version + 1 WHERE id = $1', [userId]);
    await queryable.query(
        'UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL',
        [userId, reason]
    );
    await queryable.query(
        'UPDATE auth_challenges SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL', [userId]);
    if (devices) {
        await queryable.query(
            'UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    }
}

module.exports = {
    SESSION_HOURS, SecurityError, accountKey, audit, clientIp, clientLabel, createSession,
    findSessionUser, keyed, publicUser, randomToken, revokeAccount, revokeSession, securityAddress,
    settings, sha256, transaction
};

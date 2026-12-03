'use strict';
// Account security operations of the administration panel. Every change needs a recently
// verified session (password plus email code) and is written to the audit trail.

const db = require('../../config/db');
const mailer = require('./mailer');
const store = require('./store');
const accounts = require('./accounts');
const { normalizeEmail } = require('./invitations');
const { SecurityError, audit, randomToken, revokeAccount, sha256, transaction } = store;

const QUIET_EVENTS = ['login', 'logout', 'code_sent', 'code_verified'];

function invitationState(user) {
    if (user.activated_at) return 'activated';
    if (user.invitation_expires_at) return 'pending';
    return user.is_active ? 'expired' : 'cancelled';
}

async function overview(req) {
    const settings = await store.settings();
    const users = (await db.query(
        `SELECT u.id, u.username, u.email, u.role, u.is_active, u.therapist_id, u.activated_at,
                u.security_email, u.security_email_confirmed_at, u.security_email_verified_at,
                u.must_change_password, u.password_changed_at, u.last_login_at,
                (SELECT max(c.expires_at) FROM auth_challenges c WHERE c.user_id = u.id AND c.purpose = 'invitation'
                    AND c.consumed_at IS NULL AND c.expires_at > now()) AS invitation_expires_at,
                (SELECT count(*)::int FROM auth_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL
                    AND s.expires_at > now() AND s.session_version = u.session_version
                    AND s.created_at >= $1) AS open_sessions
         FROM users u ORDER BY u.is_active DESC, u.role, u.email`,
        [settings.sessions_not_before]
    )).rows;
    const devices = (await db.query(
        `SELECT id, user_id, client, created_at, expires_at, last_used_at FROM trusted_devices
         WHERE revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`
    )).rows;
    const events = (await db.query(
        `SELECT id, at, event, actor_user_id, target_user_id FROM security_audit
         WHERE NOT (event = ANY($1)) ORDER BY id DESC LIMIT 50`, [QUIET_EVENTS]
    )).rows;
    const active = users.filter(user => user.is_active);
    const done = active.filter(user => user.activated_at && !user.must_change_password);
    return {
        enforcement: settings.enforcement,
        invitationHours: settings.invitation_hours,
        me: req.user.id,
        elevatedUntil: req.user.elevated_until,
        summary: {
            active: active.length,
            updated: done.length,
            pending: active.length - done.length,
            withSecurityEmail: active.filter(user => user.security_email_confirmed_at).length,
            verified: active.filter(user => user.security_email_verified_at).length
        },
        users: users.map(user => ({
            ...user,
            invitation: invitationState(user),
            devices: devices.filter(device => device.user_id === user.id)
        })),
        events
    };
}

async function target(id) {
    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [Number(id) || 0]);
    if (!rows[0]) throw new SecurityError(404, 'Usuario no encontrado.');
    return rows[0];
}

const record = (req, event, userId, queryable) =>
    audit(event, { req, actor: req.user.id, target: userId, queryable });

/** Sets a new security address, confirmed by the administrator who checked the identity. */
async function setSecurityEmail(req, id, email) {
    const user = await target(id);
    const address = normalizeEmail(email, 'El correo de seguridad');
    if (address === String(user.email).toLowerCase()) {
        throw new SecurityError(400, 'Usa un buzón personal distinto del identificador de acceso.');
    }
    const previous = user.security_email_confirmed_at ? user.security_email : null;
    await transaction(async client => {
        await client.query(
            `UPDATE users SET security_email = $2, security_email_confirmed_at = clock_timestamp(),
                    security_email_confirmed_by = $3, updated_at = now() WHERE id = $1`,
            [user.id, address, req.user.id]);
        // Nothing obtained with the earlier address survives, the invitation included.
        await revokeAccount(user.id, 'security_email_changed', client);
        await record(req, 'security_email_changed', user.id, client);
    });
    if (previous && previous !== address) {
        mailer.sendAddressRemoved(previous, user.email)
            .catch(error => console.error('Address change notice could not be sent:', error.message));
    }
}

/** Approves the stored candidate after confirming by a reliable channel whose mailbox it is. */
async function confirmSecurityEmail(req, id) {
    const user = await target(id);
    if (!user.security_email) throw new SecurityError(409, 'No hay ningún correo candidato.');
    await transaction(async client => {
        await client.query(
            `UPDATE users SET security_email_confirmed_at = now(), security_email_confirmed_by = $2
             WHERE id = $1 AND security_email = $3`, [user.id, req.user.id, user.security_email]);
        await record(req, 'security_email_confirmed', user.id, client);
    });
}

/** Sends a link that proves the owner of the account receives mail at its security address. */
async function sendAddressCheck(req, id) {
    const user = await target(id);
    const address = store.securityAddress(user);
    if (!address || !user.is_active || !user.activated_at) {
        throw new SecurityError(409, 'La cuenta necesita estar activa y tener un correo de seguridad confirmado.');
    }
    const token = randomToken();
    const hours = accounts.LIMITS.confirmLinkHours;
    const challengeId = await transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(617341, $1::integer)', [user.id]);
        const recent = await client.query(
            `SELECT 1 FROM auth_challenges WHERE user_id = $1 AND purpose = 'confirm_link'
             AND last_sent_at > now() - interval '1 minute'`, [user.id]);
        if (recent.rowCount) throw new SecurityError(429, 'Acabamos de enviar el enlace. Espera un minuto.');
        await client.query(
            `UPDATE auth_challenges SET consumed_at = now()
             WHERE user_id = $1 AND purpose = 'confirm_link' AND consumed_at IS NULL`, [user.id]);
        const { rows } = await client.query(
            `INSERT INTO auth_challenges (token_hash, user_id, purpose, session_version, email, expires_at)
             VALUES ($1, $2, 'confirm_link', $3, $4, now() + make_interval(hours => $5)) RETURNING id`,
            [sha256(token), user.id, user.session_version, address, hours]);
        await record(req, 'security_email_check_sent', user.id, client);
        return rows[0].id;
    });
    try {
        await mailer.sendAddressCheck(address, user.email, token, hours);
    } catch (error) {
        console.error('Address check could not be sent:', error.message);
        await db.query('DELETE FROM auth_challenges WHERE id = $1', [challengeId]);
        throw new SecurityError(503, 'No se ha podido enviar el correo.');
    }
}

async function closeSessions(req, id) {
    const user = await target(id);
    await transaction(async client => {
        await revokeAccount(user.id, 'closed_by_admin', client, { devices: false });
        await record(req, 'sessions_closed', user.id, client);
    });
}

async function revokeDevice(req, id) {
    const { rows } = await db.query(
        'UPDATE trusted_devices SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING user_id',
        [Number(id) || 0]
    );
    if (!rows[0]) throw new SecurityError(404, 'Dispositivo no encontrado.');
    await record(req, 'device_revoked', rows[0].user_id);
}

async function revokeUserDevices(req, id) {
    const user = await target(id);
    await db.query('UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
    await record(req, 'devices_revoked', user.id);
}

async function requirePasswordChange(req, id) {
    const user = await target(id);
    await transaction(async client => {
        await client.query('UPDATE users SET must_change_password = true WHERE id = $1', [user.id]);
        await revokeAccount(user.id, 'password_change_required', client);
        await record(req, 'password_change_required', user.id, client);
    });
}

/** Collaborator accounts only: administration accounts are never disabled from the panel. */
async function setActive(req, id, active) {
    if (typeof active !== 'boolean') throw new SecurityError(400, 'Indica si se activa o se desactiva.');
    const user = await target(id);
    if (user.role === 'admin') {
        throw new SecurityError(409, 'Las cuentas de administración no se desactivan desde el panel.');
    }
    await transaction(async client => {
        await client.query('UPDATE users SET is_active = $2, updated_at = now() WHERE id = $1', [user.id, active]);
        if (!active) await revokeAccount(user.id, 'deactivated', client);
        await record(req, active ? 'account_reactivated' : 'account_deactivated', user.id, client);
    });
}

/** Sessions, pending codes and trusted devices. Invitations and address checks remain valid. */
async function closeEverySession(client) {
    await client.query('UPDATE security_settings SET sessions_not_before = clock_timestamp() WHERE id');
    await client.query('UPDATE auth_sessions SET revoked_at = now(), revoked_reason = \'global\' WHERE revoked_at IS NULL');
    await client.query(
        `UPDATE auth_challenges SET consumed_at = now()
         WHERE consumed_at IS NULL AND purpose NOT IN ('invitation', 'confirm_link')`);
    await client.query('UPDATE trusted_devices SET revoked_at = now() WHERE revoked_at IS NULL');
}

async function logoutEveryone(req) {
    await transaction(async client => {
        await closeEverySession(client);
        await audit('global_logout', { req, actor: req.user.id, queryable: client });
    });
}

async function revokeEveryDevice(req) {
    await db.query('UPDATE trusted_devices SET revoked_at = now() WHERE revoked_at IS NULL');
    await record(req, 'global_devices_revoked', null);
}

async function requireEveryPasswordChange(req) {
    await transaction(async client => {
        await client.query('UPDATE users SET must_change_password = true WHERE is_active AND activated_at IS NOT NULL');
        await closeEverySession(client);
        await audit('global_password_change_required', { req, actor: req.user.id, queryable: client });
    });
}

/** Turns email codes and the forced password change on or off for everybody. */
async function setEnforcement(req, enabled) {
    if (typeof enabled !== 'boolean') throw new SecurityError(400, 'Indica si se activa o se desactiva.');
    await transaction(async client => {
        if (enabled) {
            const { rows } = await client.query(
                `SELECT count(*)::int AS pending FROM users
                 WHERE is_active AND role = 'admin' AND activated_at IS NOT NULL
                   AND (security_email_confirmed_at IS NULL OR security_email_verified_at IS NULL)`
            );
            if (rows[0].pending) {
                throw new SecurityError(409,
                    'Antes de activar, todas las cuentas de administración deben verificar su correo de seguridad.');
            }
        }
        await client.query(
            'UPDATE security_settings SET enforcement = $1, enforcement_changed_at = now() WHERE id', [enabled]);
        if (enabled) await closeEverySession(client);
        await audit(enabled ? 'enforcement_on' : 'enforcement_off', { req, actor: req.user.id, queryable: client });
    });
}

async function setInvitationHours(req, hours) {
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
        throw new SecurityError(400, 'La caducidad de las invitaciones va de 1 a 168 horas.');
    }
    await db.query('UPDATE security_settings SET invitation_hours = $1 WHERE id', [hours]);
    await audit('invitation_hours_changed', { req, actor: req.user.id, detail: { hours } });
}

module.exports = {
    closeSessions, confirmSecurityEmail, logoutEveryone, overview, requireEveryPasswordChange,
    requirePasswordChange, revokeDevice, revokeEveryDevice, revokeUserDevices, sendAddressCheck, setActive,
    setEnforcement, setInvitationHours, setSecurityEmail
};

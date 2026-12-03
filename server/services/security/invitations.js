'use strict';
// New accounts are invited, never given a password. The account stays unusable until its
// owner opens a single-use link sent to the security address and chooses a password.

const bcrypt = require('bcryptjs');
const db = require('../../config/db');
const mailer = require('./mailer');
const store = require('./store');
const therapists = require('../../models/therapistQueries');
const { SecurityError, audit, randomToken, sha256, transaction } = store;

const LIMITS = Object.freeze({ resendSeconds: 60, sendsPerDay: 5 });
const EMAIL = /^[^\s@<>"']{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/;
const ROLES = ['admin', 'therapist'];

function normalizeEmail(value, label) {
    const email = String(value || '').trim().toLowerCase();
    if (email.length > 254 || !EMAIL.test(email)) throw new SecurityError(400, `${label} no es válido.`);
    return email;
}

async function assertLoginFree(login) {
    const taken = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [login]);
    if (taken.rowCount) throw new SecurityError(409, 'Ese identificador de acceso ya existe.');
}

/** Sends a fresh invitation; any earlier one stops working. */
async function send(req, userId, { calendarTag } = {}) {
    const token = randomToken();
    const invitation = await transaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock(617341, $1::integer)', [userId]);
        const { rows } = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
        const user = rows[0];
        if (!user) throw new SecurityError(404, 'Usuario no encontrado.');
        if (user.activated_at) throw new SecurityError(409, 'Esta cuenta ya está activada.');
        const address = store.securityAddress(user);
        if (!address) throw new SecurityError(409, 'Configura primero el correo de seguridad.');
        const recent = (await client.query(
            `SELECT count(*)::int AS day, max(last_sent_at) > now() - make_interval(secs => $2) AS too_soon
             FROM auth_challenges
             WHERE user_id = $1 AND purpose = 'invitation' AND email = $3 AND created_at > now() - interval '1 day'`,
            [userId, LIMITS.resendSeconds, address]
        )).rows[0];
        if (recent.too_soon) throw new SecurityError(429, 'Acabamos de enviar la invitación. Espera un minuto.');
        if (recent.day >= LIMITS.sendsPerDay) throw new SecurityError(429, 'Demasiadas invitaciones hoy para esta cuenta.');
        await client.query(
            `UPDATE auth_challenges SET consumed_at = now()
             WHERE user_id = $1 AND purpose = 'invitation' AND consumed_at IS NULL`, [userId]);
        await client.query('UPDATE users SET is_active = true WHERE id = $1', [userId]);
        const { invitation_hours: hours } = await store.settings(client);
        const inserted = await client.query(
            `INSERT INTO auth_challenges (token_hash, user_id, purpose, session_version, email, expires_at)
             VALUES ($1, $2, 'invitation', $3, $4, now() + make_interval(hours => $5)) RETURNING id`,
            [sha256(token), userId, user.session_version, address, hours]);
        await audit('invitation_sent', { req, actor: req.user.id, target: userId, queryable: client });
        return { id: inserted.rows[0].id, user, address, hours };
    });
    try {
        await mailer.sendInvitation(invitation.address, {
            name: invitation.user.username, account: invitation.user.email, token, hours: invitation.hours, calendarTag
        });
        return { sent: true };
    } catch (error) {
        console.error('Invitation could not be sent:', error.message);
        await db.query('DELETE FROM auth_challenges WHERE id = $1', [invitation.id]);
        return { sent: false };
    }
}

async function assertProfileWithoutAccount(therapistId) {
    const { rows } = await db.query(
        `SELECT EXISTS (SELECT 1 FROM users u WHERE u.therapist_id = t.id) AS taken
         FROM therapists t WHERE t.id = $1`, [therapistId]);
    if (!rows[0]) throw new SecurityError(404, 'Perfil de terapeuta no encontrado.');
    if (rows[0].taken) throw new SecurityError(409, 'Ese perfil ya tiene una cuenta.');
}

async function createAdministrator(name, login, password) {
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await db.query(
        `INSERT INTO users (username, email, password, role, is_active, role_id)
         VALUES ($1, $2, $3, 'admin', true, (SELECT id FROM roles WHERE name = 'admin')) RETURNING id`,
        [name, login, hash]);
    return rows[0].id;
}

async function availableUsername(name) {
    const base = name.slice(0, 90);
    const { rows } = await db.query('SELECT 1 FROM users WHERE username = $1', [base]);
    return rows.length ? `${base} ${randomToken().slice(0, 5)}` : base;
}

/**
 * Creates a pending account. The role is always explicit. A collaborator account belongs
 * to an existing profile without account, or to a new profile that stays hidden.
 */
async function invite(req, input = {}) {
    const name = String(input.name || '').trim();
    if (name.length < 2 || name.length > 90) throw new SecurityError(400, 'Indica el nombre.');
    if (!ROLES.includes(input.role)) throw new SecurityError(400, 'Elige el rol.');
    const login = normalizeEmail(input.loginEmail, 'El identificador de acceso');
    const address = normalizeEmail(input.securityEmail, 'El correo de seguridad');
    if (login === address) {
        throw new SecurityError(400, 'El correo de seguridad debe ser un buzón personal distinto del identificador de acceso.');
    }
    await assertLoginFree(login);

    // Nobody ever learns this password; it is replaced at activation.
    const placeholder = randomToken();
    const username = await availableUsername(name);
    let userId;
    let calendarTag;
    if (input.role === 'admin') {
        if (input.therapistId || input.therapist) {
            throw new SecurityError(400, 'Una cuenta de administración no se asocia a un terapeuta.');
        }
        userId = await createAdministrator(username, login, placeholder);
    } else {
        const account = { username, email: login, password: placeholder };
        let profile;
        if (input.therapistId) {
            const therapistId = Number(input.therapistId) || 0;
            await assertProfileWithoutAccount(therapistId);
            profile = await therapists.createAccountForExistingTherapist(therapistId, account);
        } else {
            const colour = Number.parseInt(input.therapist?.calendarColorId, 10);
            profile = await therapists.createTherapistWithAccount({
                full_name: name,
                calendar_color_id: Number.isInteger(colour) ? colour : null,
                calendar_alias: String(input.therapist?.calendarAlias || '').trim() || null
            }, account).catch(error => {
                if (error.code !== '23505') throw error;
                throw new SecurityError(409, 'Ya existe un perfil con ese nombre. Elígelo en la lista de perfiles.');
            });
        }
        calendarTag = profile?.calendar_alias || String(profile?.full_name || name).split(' ')[0].toLowerCase();
        userId = (await db.query('SELECT id FROM users WHERE email = $1', [login])).rows[0].id;
    }
    // Both columns change together, so the address counts as confirmed by this administrator.
    await db.query(
        `UPDATE users SET security_email = $2, security_email_confirmed_at = now(), security_email_confirmed_by = $3
         WHERE id = $1`, [userId, address, req.user.id]);
    await audit('account_invited', { req, actor: req.user.id, target: userId, detail: { role: input.role } });
    return { userId, ...await send(req, userId, { calendarTag }) };
}

async function cancel(req, userId) {
    await transaction(async client => {
        const { rows } = await client.query('SELECT activated_at FROM users WHERE id = $1 FOR UPDATE', [userId]);
        if (!rows[0]) throw new SecurityError(404, 'Usuario no encontrado.');
        if (rows[0].activated_at) throw new SecurityError(409, 'Esta cuenta ya está activada.');
        await client.query('UPDATE users SET is_active = false WHERE id = $1', [userId]);
        await store.revokeAccount(userId, 'invitation_cancelled', client);
        await audit('invitation_cancelled', { req, actor: req.user.id, target: userId, queryable: client });
    });
}

module.exports = { LIMITS, cancel, invite, normalizeEmail, send };

'use strict';
// Sign-in, email codes, trusted devices and password changes.
//
// Invariant: while enforcement is on, no session exists for an account that still has to
// change its password. Challenges are not sessions and open no protected route.

const { randomInt, timingSafeEqual } = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../../config/db');
const mailer = require('./mailer');
const store = require('./store');
const { SecurityError, accountKey, audit, keyed, randomToken, securityAddress, sha256, transaction } = store;

const LIMITS = Object.freeze({
    codeMinutes: 10,
    attemptsPerCode: 5,
    resendSeconds: 60,
    sendsPerChallenge: 3,
    codesPerHour: 6,
    codesPerDay: 15,
    codeFailuresPerHour: 10,
    loginWindowMinutes: 15,
    failuresPerAccountAndIp: 5,
    failuresPerAccount: 20,
    failuresPerIp: 50,
    suspiciousFailures: 5,
    deviceDays: 30,
    newPasswordMinutes: 15,
    codesPerAddressHour: 30,
    linkFailuresPerIp: 20,
    confirmLinkHours: 48,
    elevationMinutes: 10,
    minPassword: 14,
    maxPasswordBytes: 72
});

const INVALID_LOGIN = 'Correo o contraseña incorrectos.';
const INVALID_CHALLENGE = 'La verificación ha caducado. Vuelve a iniciar sesión.';
// Compared when the account does not exist, so both answers take the same time.
const DUMMY_HASH = bcrypt.hashSync(randomToken(), 10);

const findByEmail = async email => (await db.query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
const findById = async (id, queryable = db) =>
    (await queryable.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];

const emailHint = email => String(email).replace(/^(.)[^@]*/, '$1***');

/* ---------- Brute force ---------- */

async function failures(key, ip) {
    const { rows } = await db.query(
        `SELECT count(*) FILTER (WHERE account_key = $1 AND ip = $2)::int AS pair,
                count(*) FILTER (WHERE account_key = $1)::int AS account,
                count(*) FILTER (WHERE ip = $2)::int AS address
         FROM security_audit
         WHERE event = 'login_failed' AND at > now() - make_interval(mins => $3)
           AND (account_key = $1 OR ip = $2)`,
        [key, ip, LIMITS.loginWindowMinutes]
    );
    return rows[0] || { pair: 0, account: 0, address: 0 };
}

async function assertNotThrottled(key, req) {
    const count = await failures(key, store.clientIp(req));
    if (count.pair >= LIMITS.failuresPerAccountAndIp || count.account >= LIMITS.failuresPerAccount ||
        count.address >= LIMITS.failuresPerIp) {
        throw new SecurityError(429, 'Demasiados intentos. Espera 15 minutos antes de volver a probar.');
    }
}

async function checkPassword(user, password, key, req) {
    await assertNotThrottled(key, req);
    const matches = await bcrypt.compare(String(password || ''), user?.password || DUMMY_HASH);
    if (!user || !user.is_active || !user.activated_at || !matches) {
        await audit('login_failed', { req, key, target: user?.id });
        throw new SecurityError(400, INVALID_LOGIN);
    }
}

/* ---------- Trusted devices ---------- */

const deviceCookie = userId => `ep_td_${userId}`;
// Versions change with every browser update; the family and system do not.
const family = client => String(client || '').replace(/[\d._]+/g, '');

function readCookie(req, name) {
    const pair = String(req.headers?.cookie || '').split(';')
        .map(item => item.trim()).find(item => item.startsWith(`${name}=`));
    return pair?.slice(name.length + 1);
}

const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/auth' };

async function isTrustedDevice(req, user) {
    const token = readCookie(req, deviceCookie(user.id));
    if (!token) return false;
    const { rows } = await db.query(
        `SELECT id, client FROM trusted_devices
         WHERE user_id = $1 AND token_hash = $2 AND revoked_at IS NULL AND expires_at > now()`,
        [user.id, sha256(token)]
    );
    if (!rows[0] || family(rows[0].client) !== family(store.clientLabel(req))) return false;
    // Repeated wrong passwords on the account: ask for a code again.
    const recent = await failures(accountKey(user.email), store.clientIp(req));
    if (recent.account >= LIMITS.suspiciousFailures) return false;
    await db.query('UPDATE trusted_devices SET last_used_at = now() WHERE id = $1', [rows[0].id]);
    return true;
}

async function trustDevice(req, res, user) {
    const token = randomToken();
    await db.query(
        `INSERT INTO trusted_devices (user_id, token_hash, client, expires_at)
         VALUES ($1, $2, $3, now() + make_interval(days => $4))`,
        [user.id, sha256(token), store.clientLabel(req), LIMITS.deviceDays]
    );
    res.cookie(deviceCookie(user.id), token, { ...cookieOptions, maxAge: LIMITS.deviceDays * 86400000 });
    await audit('device_trusted', { req, actor: user.id, target: user.id });
}

/* ---------- Email codes ---------- */

const newCode = () => String(randomInt(0, 1000000)).padStart(6, '0');
const codeHash = (tokenHash, code) => keyed('code', `${tokenHash}:${code}`);

const REASONS = {
    login: 'Usa este código para terminar de iniciar sesión.',
    mailbox: 'Usa este código para confirmar que recibes tu correo de seguridad.',
    step_up: 'Usa este código para confirmar una operación de seguridad en administración.',
    recovery: 'Usa este código para recuperar el acceso a tu cuenta.'
};
const NOT_CONFIGURED = 'Tu cuenta aún no tiene un correo de seguridad confirmado. Pide a administración que lo configure.';

async function assertSendAllowed(client, userId) {
    const { rows } = await client.query(
        `SELECT COALESCE(sum(sends) FILTER (WHERE created_at > now() - interval '1 hour'), 0)::int AS hour,
                COALESCE(sum(sends), 0)::int AS day,
                max(last_sent_at) > now() - make_interval(secs => $2) AS too_soon
         FROM auth_challenges
         WHERE user_id = $1 AND code_hash IS NOT NULL AND created_at > now() - interval '1 day'`,
        [userId, LIMITS.resendSeconds]
    );
    if (rows[0].too_soon) throw new SecurityError(429, 'Acabamos de enviar un código. Espera un minuto.');
    if (rows[0].hour >= LIMITS.codesPerHour || rows[0].day >= LIMITS.codesPerDay) {
        throw new SecurityError(429, 'Se han enviado demasiados códigos. Inténtalo más tarde.');
    }
}

const lockAccount = (client, userId) => client.query('SELECT pg_advisory_xact_lock(617341, $1::integer)', [userId]);

async function assertOriginAllowed(req) {
    const { rows } = await db.query(
        `SELECT count(*)::int AS n FROM security_audit
         WHERE event = 'code_sent' AND ip = $1 AND at > now() - interval '1 hour'`,
        [store.clientIp(req)]
    );
    if ((rows[0]?.n ?? 0) >= LIMITS.codesPerAddressHour) {
        throw new SecurityError(429, 'Se han pedido demasiados códigos desde esta conexión. Inténtalo más tarde.');
    }
}

async function deliverCode(address, account, purpose, code, challengeId) {
    try {
        await mailer.sendCode(address, code, REASONS[purpose], account);
    } catch (error) {
        console.error('Verification code could not be sent:', error.message);
        await db.query('UPDATE auth_challenges SET consumed_at = now() WHERE id = $1', [challengeId]);
        throw new SecurityError(503, 'No se ha podido enviar el código por correo. Inténtalo de nuevo en unos minutos.');
    }
}

async function startCodeChallenge(req, user, purpose, sessionId = null) {
    const address = securityAddress(user);
    if (!address) throw new SecurityError(409, NOT_CONFIGURED, 'SECURITY_EMAIL_MISSING');
    await assertOriginAllowed(req);
    const token = randomToken();
    const code = newCode();
    const id = await transaction(async client => {
        await lockAccount(client, user.id);
        await assertSendAllowed(client, user.id);
        // Only the newest code of a kind works.
        await client.query(
            'UPDATE auth_challenges SET consumed_at = now() WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL',
            [user.id, purpose]
        );
        const { rows } = await client.query(
            `INSERT INTO auth_challenges (token_hash, user_id, purpose, session_version, email, session_id, code_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8)) RETURNING id`,
            [sha256(token), user.id, purpose, user.session_version, address, sessionId,
                codeHash(sha256(token), code), LIMITS.codeMinutes]
        );
        return rows[0].id;
    });
    await audit('code_sent', { req, target: user.id, detail: { purpose } });
    const delivery = deliverCode(address, user.email, purpose, code, id);
    // Recovery must not take longer for accounts that exist, so it does not wait for the provider.
    if (purpose === 'recovery') delivery.catch(() => {});
    else await delivery;
    return { step: 'code', challenge: token, emailHint: emailHint(address) };
}

// A challenge dies if the account, its security address or its session generation changes.
const OPEN_CHALLENGE = `SELECT c.*, u.email AS account FROM auth_challenges c JOIN users u ON u.id = c.user_id
    WHERE c.token_hash = $1 AND c.consumed_at IS NULL AND c.expires_at > now()
      AND u.is_active AND u.security_email = c.email AND u.security_email_confirmed_at IS NOT NULL
      AND u.session_version = c.session_version`;

async function resendCode(req, token) {
    const tokenHash = sha256(token || '');
    const code = newCode();
    const found = (await db.query(OPEN_CHALLENGE, [tokenHash])).rows[0];
    // Recovery answers the same for accounts that do not exist, so it is restarted instead.
    if (!found?.code_hash || found.purpose === 'recovery') throw new SecurityError(400, INVALID_CHALLENGE);
    await assertOriginAllowed(req);
    await transaction(async client => {
        await lockAccount(client, found.user_id);
        await assertSendAllowed(client, found.user_id);
        const { rowCount } = await client.query(
            `UPDATE auth_challenges SET code_hash = $2, sends = sends + 1, last_sent_at = now(),
                    expires_at = now() + make_interval(mins => $3)
             WHERE id = $1 AND consumed_at IS NULL AND sends < $4`,
            [found.id, codeHash(tokenHash, code), LIMITS.codeMinutes, LIMITS.sendsPerChallenge]
        );
        if (!rowCount) throw new SecurityError(429, 'No se puede reenviar más. Vuelve a iniciar sesión.');
    });
    await audit('code_sent', { req, target: found.user_id, detail: { purpose: found.purpose, resent: true } });
    await deliverCode(found.email, found.account, found.purpose, code, found.id);
}

const markVerified = (userId, address, queryable = db) => queryable.query(
    'UPDATE users SET security_email_verified_at = now() WHERE id = $1 AND security_email = $2', [userId, address]);

/** Spends a code. Each attempt is counted before comparing, and a code works exactly once. */
async function consumeCode(req, token, code, purpose, sessionId = null) {
    const tokenHash = sha256(token || '');
    const found = (await db.query(OPEN_CHALLENGE, [tokenHash])).rows[0];
    if (!found || found.purpose !== purpose || (found.session_id ?? null) !== sessionId) {
        throw new SecurityError(400, INVALID_CHALLENGE);
    }
    const { rows: recent } = await db.query(
        `SELECT count(*)::int AS n FROM security_audit
         WHERE event = 'code_failed' AND target_user_id = $1 AND at > now() - interval '1 hour'`,
        [found.user_id]
    );
    if (recent[0].n >= LIMITS.codeFailuresPerHour) {
        throw new SecurityError(429, 'Demasiados códigos erróneos. Espera una hora.');
    }
    const counted = await db.query(
        `UPDATE auth_challenges SET attempts = attempts + 1
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2
         RETURNING code_hash, attempts`,
        [found.id, LIMITS.attemptsPerCode]
    );
    const current = counted.rows[0];
    if (!current) throw new SecurityError(400, INVALID_CHALLENGE);
    const given = Buffer.from(codeHash(tokenHash, String(code || '').trim()));
    if (!timingSafeEqual(given, Buffer.from(current.code_hash))) {
        await audit('code_failed', { req, target: found.user_id, detail: { purpose } });
        if (current.attempts >= LIMITS.attemptsPerCode) {
            await db.query('UPDATE auth_challenges SET consumed_at = now() WHERE id = $1', [found.id]);
        }
        throw new SecurityError(400, 'Código incorrecto.');
    }
    const spent = await db.query(
        'UPDATE auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL AND code_hash = $2',
        [found.id, current.code_hash]
    );
    if (!spent.rowCount) throw new SecurityError(400, INVALID_CHALLENGE);
    await markVerified(found.user_id, found.email);
    await audit('code_verified', { req, actor: found.user_id, target: found.user_id, detail: { purpose } });
    return findById(found.user_id);
}

/* ---------- Sign in ---------- */

async function signedIn(req, user) {
    const session = await store.createSession(user, req);
    await audit('login', { req, actor: user.id, target: user.id });
    return { token: session.token, user: session.user };
}

async function login(req, email, password) {
    const user = await findByEmail(String(email || '').trim());
    const key = accountKey(email);
    await checkPassword(user, password, key, req);
    const { enforcement } = await store.settings();
    if (!enforcement) return signedIn(req, user);
    if (!securityAddress(user)) {
        await audit('login_restricted', { req, key, target: user.id });
        return { step: 'unconfigured', message: NOT_CONFIGURED };
    }
    if (!user.must_change_password && await isTrustedDevice(req, user)) return signedIn(req, user);
    return startCodeChallenge(req, user, 'login');
}

async function newPasswordStep(user) {
    const next = randomToken();
    await db.query(
        `INSERT INTO auth_challenges (token_hash, user_id, purpose, session_version, email, expires_at)
         VALUES ($1, $2, 'new_password', $3, $4, now() + make_interval(mins => $5))`,
        [sha256(next), user.id, user.session_version, user.security_email, LIMITS.newPasswordMinutes]
    );
    return { step: 'new_password', challenge: next };
}

/* ---------- Recovery of a forgotten password ---------- */

/** Always answers the same, whether or not the account exists or can receive the code. */
async function startRecovery(req, loginEmail) {
    await assertOriginAllowed(req);
    const user = await findByEmail(String(loginEmail || '').trim());
    const answer = { step: 'recovery_code' };
    if (!user?.is_active || !user.activated_at || !securityAddress(user)) {
        await audit('recovery_ignored', { req, key: accountKey(loginEmail) });
        return { ...answer, challenge: randomToken() };
    }
    try {
        const challenge = (await startCodeChallenge(req, user, 'recovery')).challenge;
        return { ...answer, challenge };
    } catch (error) {
        if (!(error instanceof SecurityError)) throw error;
        return { ...answer, challenge: randomToken() };
    }
}

async function verifyRecoveryCode(req, token, code) {
    try {
        return await newPasswordStep(await consumeCode(req, token, code, 'recovery'));
    } catch (error) {
        if (error instanceof SecurityError && error.status === 400) {
            throw new SecurityError(400, 'Código incorrecto o caducado.');
        }
        throw error;
    }
}

async function verifyLoginCode(req, res, token, code, remember) {
    const user = await consumeCode(req, token, code, 'login');
    if (user.must_change_password) return newPasswordStep(user);
    if (remember === true) await trustDevice(req, res, user);
    return signedIn(req, user);
}

/* ---------- Passwords ---------- */

async function assertAcceptablePassword(password, currentHash) {
    if (typeof password !== 'string' || [...password].length < LIMITS.minPassword) {
        throw new SecurityError(400, `La contraseña nueva necesita ${LIMITS.minPassword} caracteres como mínimo.`);
    }
    if (Buffer.byteLength(password) > LIMITS.maxPasswordBytes) {
        throw new SecurityError(400, 'La contraseña nueva es demasiado larga (72 bytes como máximo).');
    }
    if (await bcrypt.compare(password, currentHash)) {
        throw new SecurityError(400, 'La contraseña nueva no puede ser igual a la anterior.');
    }
}

/** Stores the new password and ends every earlier session, code and trusted device. */
async function replacePassword(client, userId, hash) {
    await client.query(
        `UPDATE users SET password = $2, must_change_password = false, password_changed_at = now(), updated_at = now()
         WHERE id = $1`,
        [userId, hash]
    );
    await store.revokeAccount(userId, 'password_changed', client);
}

async function afterPasswordChange(req, res, userId) {
    const user = await findById(userId);
    await audit('password_changed', { req, actor: userId, target: userId });
    res.clearCookie(deviceCookie(userId), cookieOptions);
    try {
        if (securityAddress(user)) await mailer.sendPasswordChanged(user.security_email, user.email);
    } catch (error) {
        console.error('Password change notice could not be sent:', error.message);
    }
    return user;
}

async function setRequiredPassword(req, res, token, password, remember) {
    const found = (await db.query(OPEN_CHALLENGE, [sha256(token || '')])).rows[0];
    if (!found || found.purpose !== 'new_password') throw new SecurityError(400, INVALID_CHALLENGE);
    const current = await findById(found.user_id);
    await assertAcceptablePassword(password, current.password);
    const hash = await bcrypt.hash(password, 12);
    await transaction(async client => {
        const { rowCount } = await client.query(
            'UPDATE auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL', [found.id]);
        if (!rowCount) throw new SecurityError(400, INVALID_CHALLENGE);
        await replacePassword(client, found.user_id, hash);
    });
    const user = await afterPasswordChange(req, res, found.user_id);
    if (remember === true) await trustDevice(req, res, user);
    return signedIn(req, user);
}

async function changeOwnPassword(req, res, currentPassword, newPassword) {
    const user = await findById(req.user.id);
    const key = accountKey(user.email);
    await assertNotThrottled(key, req);
    if (!await bcrypt.compare(String(currentPassword || ''), user.password)) {
        await audit('login_failed', { req, key, target: user.id });
        throw new SecurityError(400, 'Contraseña actual incorrecta');
    }
    await assertAcceptablePassword(newPassword, user.password);
    const hash = await bcrypt.hash(newPassword, 12);
    await transaction(client => replacePassword(client, user.id, hash));
    return signedIn(req, await afterPasswordChange(req, res, user.id));
}

/* ---------- Checks for a signed in user ---------- */

/* ---------- Links sent to a security address ---------- */

async function assertLinkAllowed(req) {
    const { rows } = await db.query(
        `SELECT count(*)::int AS n FROM security_audit
         WHERE event = 'link_failed' AND ip = $1 AND at > now() - interval '15 minutes'`,
        [store.clientIp(req)]
    );
    if ((rows[0]?.n ?? 0) >= LIMITS.linkFailuresPerIp) {
        throw new SecurityError(429, 'Demasiados intentos. Espera 15 minutos.');
    }
}

/** The open, unexpired challenge behind a link of one purpose. */
async function openLink(req, token, purpose) {
    await assertLinkAllowed(req);
    const found = (await db.query(OPEN_CHALLENGE, [sha256(token || '')])).rows[0];
    if (!found || found.purpose !== purpose) {
        await audit('link_failed', { req, detail: { purpose } });
        throw new SecurityError(400, 'El enlace no es válido, ya se ha usado o ha caducado. Pide uno nuevo a administración.');
    }
    return found;
}

/** Spends a challenge exactly once. */
async function spend(client, id) {
    const { rowCount } = await client.query(
        'UPDATE auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL AND expires_at > now()', [id]);
    if (!rowCount) throw new SecurityError(400, 'El enlace ya se ha usado o ha caducado.');
}

async function confirmAddressByLink(req, token) {
    const found = await openLink(req, token, 'confirm_link');
    await transaction(async client => {
        await spend(client, found.id);
        await markVerified(found.user_id, found.email, client);
        await audit('security_email_verified', { req, target: found.user_id, queryable: client });
    });
}

async function describeInvitation(req, token) {
    const found = await openLink(req, token, 'invitation');
    return { account: found.account };
}

/** First access of an invited account: proves the mailbox and lets its owner choose the password. */
async function activate(req, res, token, password, remember) {
    const found = await openLink(req, token, 'invitation');
    const current = await findById(found.user_id);
    if (current.activated_at) throw new SecurityError(409, 'Esta cuenta ya está activada.');
    await assertAcceptablePassword(password, current.password);
    const hash = await bcrypt.hash(password, 12);
    await transaction(async client => {
        await spend(client, found.id);
        await replacePassword(client, found.user_id, hash);
        await client.query('UPDATE users SET activated_at = now() WHERE id = $1', [found.user_id]);
        await markVerified(found.user_id, found.email, client);
        await audit('account_activated', { req, actor: found.user_id, target: found.user_id, queryable: client });
    });
    const user = await findById(found.user_id);
    if (remember === true) await trustDevice(req, res, user);
    return signedIn(req, user);
}

const startMailboxCheck = req => startCodeChallenge(req, req.user, 'mailbox', req.user.auth_session_id);

async function verifyMailbox(req, token, code) {
    await consumeCode(req, token, code, 'mailbox', req.user.auth_session_id);
}

async function startStepUp(req, password) {
    await checkPassword(req.user, password, accountKey(req.user.email), req);
    return startCodeChallenge(req, req.user, 'step_up', req.user.auth_session_id);
}

async function verifyStepUp(req, token, code) {
    await consumeCode(req, token, code, 'step_up', req.user.auth_session_id);
    const { rows } = await db.query(
        `UPDATE auth_sessions SET elevated_until = now() + make_interval(mins => $2)
         WHERE id = $1 RETURNING elevated_until`,
        [req.user.auth_session_id, LIMITS.elevationMinutes]
    );
    return rows[0].elevated_until;
}

module.exports = {
    LIMITS, activate, assertAcceptablePassword, changeOwnPassword, confirmAddressByLink, cookieOptions,
    describeInvitation, deviceCookie, findById, login, resendCode, setRequiredPassword, startMailboxCheck,
    startRecovery, startStepUp, verifyLoginCode, verifyMailbox, verifyRecoveryCode, verifyStepUp
};

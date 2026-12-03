'use strict';
// Sign-in, codes, trusted devices and revocation against a real database. Run with
// npm run test:accounts. Mail is captured in memory; nothing leaves the machine.

const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');

if (!/@127\.0\.0\.1:55439\/accounts_test$/.test(process.env.DATABASE || '')) {
    throw new Error('Run through npm run test:accounts');
}

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const db = require('./config/db');
const mailer = require('./services/security/mailer');

const OLD = 'old-shared-password';
const NEW = 'a-completely-new-passphrase';
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0';
const WWW = 'https://www.esencialmentepsicologia.com';
const ADMIN = 'admin@esencialmentepsicologia.com';
const OWNER = 'owner@esencialmentepsicologia.com';
const THERAPIST = 'collaborator@esencialmentepsicologia.com';
const ANNA = 'anna@esencialmentepsicologia.com';
// Security mailboxes are personal and independent of the sign-in identifier. Anna's two
// accounts share one.
const INBOX = {
    [ADMIN]: 'anna.personal@example.test',
    [OWNER]: 'owner.personal@example.test',
    [THERAPIST]: 'collab.personal@example.test',
    [ANNA]: 'anna.personal@example.test'
};

const outbox = [];
let failMail = false;
mailer.useTransport(async message => {
    if (failMail) throw new Error('provider down');
    outbox.push(message);
});

let server;
let base;

async function call(method, path, { body, bearer, cookie, agent = BROWSER, ip = '203.0.113.5', origin = WWW } = {}) {
    const response = await fetch(base + path, {
        method,
        headers: {
            'Content-Type': 'application/json', 'User-Agent': agent, 'X-Forwarded-For': ip,
            ...(origin ? { Origin: origin } : {}),
            ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
            ...(cookie ? { Cookie: cookie } : {})
        },
        body: body && JSON.stringify(body)
    });
    const text = await response.text();
    return {
        status: response.status, data: text ? JSON.parse(text) : null,
        cookies: response.headers.getSetCookie()
    };
}

const lastCode = email => {
    const message = outbox.filter(item => item.to === INBOX[email] && /código/.test(item.subject) &&
        item.html.includes(`<strong>${email}</strong>`)).at(-1);
    return message.html.match(/>(\d{6})</)[1];
};
const wrong = code => String((Number(code) + 1) % 1000000).padStart(6, '0');
const login = (email, password, extra = {}) => call('POST', '/api/auth/login', { ...extra, body: { email, password } });
const verify = (challenge, code, remember = false, extra = {}) =>
    call('POST', '/api/auth/verify-code', { ...extra, body: { challenge, code, remember } });
const setPassword = (challenge, newPassword, remember = false) =>
    call('POST', '/api/auth/set-password', { body: { challenge, newPassword, remember } });
const me = (bearer, extra = {}) => call('GET', '/api/auth/me', { ...extra, bearer });
const account = async email => (await db.pool.query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
const sql = (text, params) => db.pool.query(text, params);
// Lets the next code be sent without waiting out the cooldown.
const age = () => sql("UPDATE auth_challenges SET last_sent_at = last_sent_at - interval '2 minutes'");
const linkToken = (to, subject) =>
    outbox.filter(item => item.to === to && subject.test(item.subject)).at(-1).html.match(/#token=([\w-]+)/)[1];
const deviceCookie = result => result.cookies.find(item => /^ep_td_\d+=[^;]/.test(item));
const pair = cookie => cookie.split(';')[0];

async function reset({ enforcement = true, mustChange = false, verified = false } = {}) {
    await sql('TRUNCATE auth_sessions, auth_challenges, trusted_devices, security_audit, access_log, users RESTART IDENTITY');
    await sql('DELETE FROM therapist_billing_data WHERE therapist_id <> 5');
    await sql('DELETE FROM therapists WHERE id <> 5');
    await sql("UPDATE security_settings SET enforcement = $1, sessions_not_before = 'epoch', invitation_hours = 24",
        [enforcement]);
    const hash = await bcrypt.hash(OLD, 4);
    for (const [email, role, therapist] of [
        [ADMIN, 'admin', null], [OWNER, 'admin', null], [THERAPIST, 'therapist', 5], [ANNA, 'therapist', null]]) {
        await sql(
            `INSERT INTO users (username, email, password, role, therapist_id, must_change_password, activated_at,
                                security_email, security_email_confirmed_at, security_email_verified_at)
             VALUES ($1, $1, $2, $3, $4, $5, now(), $6, now(), CASE WHEN $7 THEN now() END)`,
            [email, hash, role, therapist, mustChange, INBOX[email], verified]);
    }
    outbox.length = 0;
    failMail = false;
}

/** Signs in with password and code, optionally trusting the device. */
async function signIn(email, password = OLD, remember = false) {
    await age();
    const first = await login(email, password);
    if (first.data.token) return { token: first.data.token };
    const second = await verify(first.data.challenge, lastCode(email), remember);
    assert.equal(second.status, 200);
    return { token: second.data.token, cookie: remember ? pair(deviceCookie(second)) : undefined };
}

async function elevate(token, email, password = OLD) {
    await age();
    const start = await call('POST', '/api/admin/security/step-up', { bearer: token, body: { password } });
    assert.equal(start.status, 200);
    const done = await call('POST', '/api/admin/security/step-up/confirm',
        { bearer: token, body: { challenge: start.data.challenge, code: lastCode(email) } });
    assert.equal(done.status, 200);
}

let migrated;

before(async () => {
    // What the migration did to the account that already existed, before any test rewrites it.
    migrated = (await db.pool.query('SELECT * FROM users')).rows[0];
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use(require('./middleware/accessLog').accessLog);
    app.use('/api/auth', require('./routes/auth'));
    app.use('/api/admin/security', require('./routes/security'));
    app.use('/api/admin', require('./routes/admin'));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await db.pool.end();
});

beforeEach(() => reset());

test('the migration only proposes billing addresses and nothing is sent to them', async () => {
    assert.equal(migrated.security_email, 'facturas.colab@example.test');
    assert.equal(migrated.security_email_confirmed_at, null);
    assert.equal(migrated.security_email_verified_at, null);
    assert.ok(migrated.activated_at);
    assert.equal(migrated.must_change_password, true);
    await sql('UPDATE users SET security_email_confirmed_at = NULL WHERE email = $1', [THERAPIST]);
    const result = await login(THERAPIST, OLD);
    assert.equal(result.data.step, 'unconfigured');
    assert.equal(result.data.token, undefined);
    assert.equal(outbox.length, 0, 'an unconfirmed candidate never receives a code');
});

test('codes go only to the confirmed security address, never to the login or billing address', async () => {
    await login(THERAPIST, OLD);
    assert.deepEqual(outbox.map(item => item.to), [INBOX[THERAPIST]]);
    await sql("UPDATE therapist_billing_data SET email = 'someone@else.test' WHERE therapist_id = 5");
    assert.equal((await account(THERAPIST)).security_email, INBOX[THERAPIST]);
    // Changing the address straight in the database voids both confirmation and verification.
    await sql("UPDATE users SET security_email_verified_at = now() WHERE email = $1", [THERAPIST]);
    await sql("UPDATE users SET security_email = 'other@example.test' WHERE email = $1", [THERAPIST]);
    const user = await account(THERAPIST);
    assert.equal(user.security_email_confirmed_at, null);
    assert.equal(user.security_email_verified_at, null);
});

test('two accounts sharing a mailbox never share a code', async () => {
    const first = await login(ADMIN, OLD);
    const second = await login(ANNA, OLD);
    const adminCode = lastCode(ADMIN);
    const annaCode = lastCode(ANNA);
    if (adminCode !== annaCode) assert.equal((await verify(second.data.challenge, adminCode)).status, 400);
    assert.equal((await verify(second.data.challenge, annaCode)).data.user.email, ANNA);
    assert.equal((await verify(first.data.challenge, adminCode)).data.user.email, ADMIN);
});

test('before activation people sign in as today, and tokens without a session are dead', async () => {
    await reset({ enforcement: false, mustChange: true });
    const result = await login(THERAPIST, OLD);
    assert.ok(result.data.token);
    assert.equal(outbox.length, 0);
    assert.equal((await me(result.data.token)).status, 200);
    const user = await account(THERAPIST);
    assert.equal((await me(jwt.sign({ userId: user.id }, process.env.JWT_SECRET))).status, 401);
});

test('activation needs a recent verification and every administrator mailbox proven', async () => {
    await reset({ enforcement: false, mustChange: true });
    const { token } = await signIn(ADMIN);
    const enable = () => call('PUT', '/api/admin/security/enforcement', { bearer: token, body: { enabled: true } });
    assert.equal((await enable()).data.code, 'STEP_UP_REQUIRED');
    await elevate(token, ADMIN);
    assert.equal((await enable()).status, 409);

    const other = (await signIn(OWNER)).token;
    const check = await call('POST', '/api/auth/verify-mailbox', { bearer: other });
    // A mailbox code belongs to the session that asked for it.
    assert.equal((await call('POST', '/api/auth/verify-mailbox/confirm',
        { bearer: token, body: { challenge: check.data.challenge, code: lastCode(OWNER) } })).status, 400);
    assert.equal((await call('POST', '/api/auth/verify-mailbox/confirm',
        { bearer: other, body: { challenge: check.data.challenge, code: lastCode(OWNER) } })).status, 200);

    assert.equal((await enable()).status, 200);
    // Switching on closes every session, including the one that did it.
    assert.equal((await me(token)).status, 401);
    assert.equal((await me(other)).status, 401);
});

test('an old password alone cannot take over an account or skip the forced change', async () => {
    await reset({ mustChange: true });
    const first = await login(THERAPIST, OLD);
    assert.equal(first.data.step, 'code');
    assert.equal(first.data.token, undefined);
    assert.equal(first.cookies.length, 0);
    assert.equal((await me(first.data.challenge)).status, 401);
    // The password step cannot be reached with the sign-in challenge.
    assert.equal((await setPassword(first.data.challenge, NEW)).status, 400);
    const code = lastCode(THERAPIST);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        assert.equal((await verify(first.data.challenge, wrong(code))).status, 400);
    }
    assert.equal((await verify(first.data.challenge, code)).status, 400, 'the code died after five attempts');
    assert.equal((await account(THERAPIST)).must_change_password, true);
    const stored = (await sql('SELECT code_hash FROM auth_challenges')).rows[0].code_hash;
    assert.equal(stored.includes(code), false);
});

test('the forced change runs once, demands a new long password and ends earlier sessions', async () => {
    await reset({ mustChange: true });
    const first = await login(THERAPIST, OLD);
    const second = await verify(first.data.challenge, lastCode(THERAPIST), true);
    assert.equal(second.data.step, 'new_password');
    assert.equal(second.data.token, undefined);
    assert.equal(deviceCookie(second), undefined);
    assert.equal((await setPassword(second.data.challenge, 'short-pass')).status, 400);
    assert.equal((await setPassword(second.data.challenge, OLD)).status, 400);
    const done = await setPassword(second.data.challenge, NEW, true);
    assert.equal(done.status, 200);
    assert.equal((await me(done.data.token)).status, 200);
    assert.equal((await setPassword(second.data.challenge, `${NEW}-2`)).status, 400);
    const user = await account(THERAPIST);
    assert.equal(user.must_change_password, false);
    assert.ok(user.password_changed_at && user.security_email_verified_at);
    assert.ok(outbox.some(item => /contraseña se ha cambiado/.test(item.subject)));
    assert.equal((await login(THERAPIST, OLD)).status, 400);
    // The trusted device from the change does not ask again, neither for a code nor a password change.
    const again = await login(THERAPIST, NEW, { cookie: pair(deviceCookie(done)) });
    assert.ok(again.data.token);
});

test('a trusted device is only skipped for the right person, browser and thirty days', async () => {
    const { cookie } = await signIn(THERAPIST, OLD, true);
    const raw = (await sql('SELECT token_hash, expires_at FROM trusted_devices')).rows[0];
    assert.equal(cookie.includes(raw.token_hash), false);
    outbox.length = 0;
    for (let visit = 0; visit < 3; visit += 1) {
        assert.ok((await login(THERAPIST, OLD, { cookie, agent: BROWSER.replace('140', '141') })).data.token);
    }
    assert.equal(outbox.length, 0, 'no codes on a trusted device');
    assert.deepEqual((await sql('SELECT expires_at FROM trusted_devices')).rows[0].expires_at, raw.expires_at,
        'trust is never extended by use');
    const lifetime = (raw.expires_at - Date.now()) / 86400000;
    assert.ok(lifetime > 29.9 && lifetime <= 30);

    const needsCode = async (email, extra) => {
        await age();
        await sql('DELETE FROM auth_challenges');
        const result = await login(email, OLD, extra);
        assert.equal(result.data.step, 'code');
        assert.equal(result.data.token, undefined);
    };
    const name = cookie.split('=')[0];
    await needsCode(THERAPIST, {});
    await needsCode(THERAPIST, { cookie: `${name}=forged-value` });
    await needsCode(THERAPIST, { cookie, agent: 'curl/8.4.0' });
    const owner = await account(OWNER);
    await needsCode(OWNER, { cookie: `ep_td_${owner.id}=${cookie.split('=')[1]}` });
    await sql("UPDATE trusted_devices SET expires_at = now() - interval '1 second'");
    await needsCode(THERAPIST, { cookie });
});

test('the cookie cannot be read by scripts or sent across sites, and foreign sites are refused', async () => {
    const first = await login(THERAPIST, OLD);
    const done = await verify(first.data.challenge, lastCode(THERAPIST), true);
    const attributes = deviceCookie(done);
    for (const expected of [/HttpOnly/i, /Secure/i, /SameSite=Strict/i, /Path=\/api\/auth/i, /Max-Age=2592000/i]) {
        assert.match(attributes, expected);
    }
    assert.equal((await login(THERAPIST, OLD, { origin: 'https://evil.example' })).status, 403);
});

test('codes expire, work once, are replaced by newer ones and bind to the address', async () => {
    const first = await login(THERAPIST, OLD);
    const code = lastCode(THERAPIST);
    const both = await Promise.all([verify(first.data.challenge, code), verify(first.data.challenge, code)]);
    assert.deepEqual(both.map(result => result.status).sort(), [200, 400]);
    assert.equal((await verify(first.data.challenge, code)).status, 400);

    await age();
    const expired = await login(THERAPIST, OLD);
    await sql("UPDATE auth_challenges SET expires_at = now() - interval '1 second'");
    assert.equal((await verify(expired.data.challenge, lastCode(THERAPIST))).status, 400);

    await age();
    const older = await login(THERAPIST, OLD);
    const olderCode = lastCode(THERAPIST);
    assert.equal((await login(THERAPIST, OLD)).status, 429, 'resend cooldown');
    await age();
    await login(THERAPIST, OLD);
    assert.equal((await verify(older.data.challenge, olderCode)).status, 400);

    await age();
    await sql('DELETE FROM auth_challenges');
    const moved = await login(THERAPIST, OLD);
    const movedCode = lastCode(THERAPIST);
    await sql('UPDATE users SET security_email = $1 WHERE email = $2', ['moved@example.test', THERAPIST]);
    assert.equal((await verify(moved.data.challenge, movedCode)).status, 400);
});

test('code sending is limited and a mail failure issues nothing', async () => {
    let result;
    for (let send = 0; send < 7; send += 1) {
        await age();
        result = await login(THERAPIST, OLD);
    }
    assert.equal(result.status, 429);
    await sql('DELETE FROM auth_challenges');
    failMail = true;
    const down = await login(THERAPIST, OLD);
    assert.equal(down.status, 503);
    assert.equal(down.data.challenge, undefined);
    assert.equal((await sql('SELECT count(*)::int AS n FROM auth_challenges WHERE consumed_at IS NULL')).rows[0].n, 0);
});

test('wrong passwords are throttled and make trusted devices ask again', async () => {
    const { cookie } = await signIn(THERAPIST, OLD, true);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        assert.equal((await login(THERAPIST, 'guess', { ip: '198.51.100.9' })).status, 400);
    }
    assert.equal((await login(THERAPIST, OLD, { ip: '198.51.100.9' })).status, 429);
    await age();
    const owner = await login(THERAPIST, OLD, { cookie });
    assert.equal(owner.data.step, 'code', 'suspicious activity needs a code even on a trusted device');
    for (let attempt = 0; attempt < 20; attempt += 1) {
        await login(THERAPIST, 'guess', { ip: `198.51.100.${20 + attempt}` });
    }
    assert.equal((await login(THERAPIST, OLD, { ip: '192.0.2.1' })).status, 429, 'rotating addresses does not help');
    assert.equal((await login('nobody@example.test', 'guess')).data.message, 'Correo o contraseña incorrectos.');
});

test('sessions and devices can be closed one by one, per person and for everybody', async () => {
    const admin = (await signIn(ADMIN)).token;
    await elevate(admin, ADMIN);
    const therapist = await account(THERAPIST);
    const post = (path, body) => call('POST', `/api/admin/security${path}`, { bearer: admin, body });

    const one = await signIn(THERAPIST, OLD, true);
    assert.equal((await call('POST', '/api/auth/logout', { bearer: one.token })).status, 200);
    assert.equal((await me(one.token)).status, 401);

    const two = await signIn(THERAPIST, OLD, true);
    const listed = await call('GET', '/api/admin/security', { bearer: admin });
    const devices = listed.data.users.find(user => user.id === therapist.id).devices;
    assert.equal(devices.length, 2);
    assert.equal(JSON.stringify(listed.data).includes('token_hash'), false);
    assert.equal(JSON.stringify(listed.data).includes(therapist.password), false);
    for (const device of devices) {
        assert.equal((await call('DELETE', `/api/admin/security/devices/${device.id}`, { bearer: admin })).status, 200);
    }
    await age();
    assert.equal((await login(THERAPIST, OLD, { cookie: two.cookie })).data.step, 'code');

    assert.equal((await post(`/users/${therapist.id}/close-sessions`)).status, 200);
    assert.equal((await me(two.token)).status, 401);

    await sql('DELETE FROM auth_challenges WHERE user_id = $1', [therapist.id]);
    const three = await signIn(THERAPIST, OLD, true);
    assert.equal((await post(`/users/${therapist.id}/require-password-change`)).status, 200);
    assert.equal((await me(three.token)).status, 401);
    await age();
    const forced = await login(THERAPIST, OLD, { cookie: three.cookie });
    assert.equal(forced.data.step, 'code');
    assert.equal((await verify(forced.data.challenge, lastCode(THERAPIST))).data.step, 'new_password');

    const put = (path, body) => call('PUT', `/api/admin/security${path}`, { bearer: admin, body });
    await sql('DELETE FROM auth_challenges WHERE user_id = $1', [therapist.id]);
    const four = await signIn(THERAPIST, OLD, true).catch(() => null);
    assert.equal(four, null, 'the forced change blocks a plain sign in');
    await sql('UPDATE users SET must_change_password = false WHERE id = $1', [therapist.id]);
    await sql('DELETE FROM auth_challenges WHERE user_id = $1', [therapist.id]);
    const live = await signIn(THERAPIST, OLD, true);

    // A new security address ends sessions and devices, and warns the earlier verified one.
    outbox.length = 0;
    assert.equal((await put(`/users/${therapist.id}/security-email`, { email: THERAPIST })).status, 400);
    assert.equal((await put(`/users/${therapist.id}/security-email`, { email: 'new.box@example.test' })).status, 200);
    assert.equal((await me(live.token)).status, 401);
    assert.equal((await sql('SELECT count(*)::int AS n FROM trusted_devices WHERE user_id = $1 AND revoked_at IS NULL',
        [therapist.id])).rows[0].n, 0);
    assert.deepEqual(outbox.map(item => item.to), [INBOX[THERAPIST]]);
    assert.equal((await account(THERAPIST)).security_email_verified_at, null);

    // The link proves receipt and works once.
    assert.equal((await post(`/users/${therapist.id}/security-email/check`)).status, 200);
    const link = linkToken('new.box@example.test', /Confirma/);
    const confirm = () => call('POST', '/api/auth/confirm-email', { body: { token: link } });
    assert.equal((await confirm()).status, 200);
    assert.equal((await confirm()).status, 400);
    assert.ok((await account(THERAPIST)).security_email_verified_at);

    assert.equal((await put(`/users/${therapist.id}/active`, { active: false })).status, 200);
    assert.equal((await login(THERAPIST, OLD)).status, 400);
    assert.equal((await put(`/users/${therapist.id}/active`, { active: true })).status, 200);
    const ownerId = (await account(OWNER)).id;
    assert.equal((await put(`/users/${ownerId}/active`, { active: false })).status, 409);
    assert.equal((await post('/logout-everyone')).status, 200);
    assert.equal((await me(admin)).status, 401);
    assert.equal((await sql('SELECT count(*)::int AS n FROM trusted_devices WHERE revoked_at IS NULL')).rows[0].n, 0);
});

test('a flag raised in the database or a deactivated account ends a live session at once', async () => {
    const { token } = await signIn(THERAPIST);
    await sql('UPDATE users SET must_change_password = true WHERE email = $1', [THERAPIST]);
    assert.equal((await me(token)).status, 401);
    await sql('UPDATE users SET must_change_password = false WHERE email = $1', [THERAPIST]);
    assert.equal((await me(token)).status, 200);
    await sql('UPDATE users SET is_active = false WHERE email = $1', [THERAPIST]);
    assert.equal((await me(token)).status, 401);
    assert.equal((await login(THERAPIST, OLD)).status, 400);
});

test('changing the own password replaces the session and forgets trusted devices', async () => {
    const session = await signIn(THERAPIST, OLD, true);
    const changed = await call('POST', '/api/auth/change-password',
        { bearer: session.token, body: { currentPassword: OLD, newPassword: NEW } });
    assert.equal(changed.status, 200);
    assert.equal((await me(session.token)).status, 401);
    assert.equal((await me(changed.data.token)).status, 200);
    await age();
    assert.equal((await login(THERAPIST, NEW, { cookie: session.cookie })).data.step, 'code');
});

test('a therapist cannot use any security administration operation', async () => {
    const { token } = await signIn(THERAPIST);
    const id = (await account(ADMIN)).id;
    for (const [method, path] of [
        ['GET', ''], ['POST', '/step-up'], ['POST', '/users'], ['PUT', `/users/${id}/security-email`],
        ['POST', `/users/${id}/close-sessions`], ['POST', '/logout-everyone'], ['PUT', '/enforcement']]) {
        assert.equal((await call(method, `/api/admin/security${path}`, { bearer: token, body: method === 'GET' ? undefined : {} })).status, 403);
    }
});

test('a forgotten password is recovered by email code without revealing which accounts exist', async () => {
    const { cookie, token } = await signIn(THERAPIST, OLD, true);
    outbox.length = 0;
    await age();
    const recover = email => call('POST', '/api/auth/recover', { body: { email } });
    const unknown = await recover('nobody@example.test');
    const known = await recover(THERAPIST);
    assert.deepEqual([unknown.status, Object.keys(unknown.data)], [known.status, Object.keys(known.data)]);
    assert.equal(outbox.length, 1);
    const check = (challenge, code) => call('POST', '/api/auth/recover/verify', { body: { challenge, code } });
    const code = lastCode(THERAPIST);
    assert.equal((await check(unknown.data.challenge, code)).data.message, 'Código incorrecto o caducado.');
    assert.equal((await check(known.data.challenge, wrong(code))).data.message, 'Código incorrecto o caducado.');
    // A recovery code cannot be used to sign in.
    assert.equal((await verify(known.data.challenge, code)).status, 400);
    const next = await check(known.data.challenge, code);
    assert.equal(next.data.step, 'new_password');
    const done = await setPassword(next.data.challenge, NEW);
    assert.equal(done.status, 200);
    assert.equal((await me(token)).status, 401);
    await age();
    assert.equal((await login(THERAPIST, NEW, { cookie })).data.step, 'code', 'recovery forgets trusted devices');
});

// Acceptance: a brand new collaborator without billing data, only through what the screens call.
test('a new therapist is invited, activates the account and trusts the device', async () => {
    await reset({ verified: true });
    const admin = (await signIn(ADMIN)).token;
    const body = {
        name: 'Persona Nueva', loginEmail: 'persona.nueva@esencialmentepsicologia.com',
        securityEmail: 'persona.nueva@example.test', role: 'therapist', therapist: { calendarAlias: 'nueva' }
    };
    const create = (extra = {}) => call('POST', '/api/admin/security/users', { bearer: admin, body: { ...body, ...extra } });
    assert.equal((await create()).data.code, 'STEP_UP_REQUIRED');
    await elevate(admin, ADMIN);
    assert.equal((await create({ role: undefined })).status, 400);
    assert.equal((await create({ securityEmail: body.loginEmail })).status, 400);
    assert.equal((await create({ loginEmail: THERAPIST })).status, 409);

    outbox.length = 0;
    const created = await create();
    assert.equal(created.status, 200);
    assert.equal(created.data.sent, true);
    const user = await account(body.loginEmail);
    assert.equal(user.activated_at, null);
    assert.equal(user.role, 'therapist');
    assert.ok(user.therapist_id);
    const mail = outbox.at(-1);
    assert.equal(mail.to, body.securityEmail);
    assert.ok(mail.html.includes(body.loginEmail));
    assert.ok(mail.html.includes('/nueva/'));
    const first = linkToken(body.securityEmail, /Activa/);
    const stored = (await sql("SELECT token_hash, expires_at FROM auth_challenges WHERE purpose = 'invitation'")).rows[0];
    assert.notEqual(stored.token_hash, first);
    const hours = (stored.expires_at - Date.now()) / 3600000;
    assert.ok(hours > 23.9 && hours <= 24);
    assert.equal((await login(body.loginEmail, OLD)).status, 400);

    const invitation = `/api/admin/security/users/${user.id}/invitation`;
    const resend = () => call('POST', invitation, { bearer: admin });
    assert.equal((await resend()).status, 429);
    await age();
    assert.equal((await resend()).status, 200);
    const second = linkToken(body.securityEmail, /Activa/);
    const activate = (token, password, remember = false) =>
        call('POST', '/api/auth/activate', { body: { token, password, remember } });
    assert.equal((await activate(first, NEW)).status, 400, 'a new invitation voids the earlier one');
    await sql("UPDATE auth_challenges SET expires_at = now() - interval '1 second' WHERE consumed_at IS NULL AND purpose = 'invitation'");
    assert.equal((await activate(second, NEW)).status, 400);

    // Correcting the address voids what was sent and sends nothing until asked.
    assert.equal((await call('PUT', `/api/admin/security/users/${user.id}/security-email`,
        { bearer: admin, body: { email: 'corregida@example.test' } })).status, 200);
    await age();
    assert.equal((await resend()).status, 200);
    const third = linkToken('corregida@example.test', /Activa/);

    // Cancelled invitations cannot be used; resending reopens the account.
    assert.equal((await call('DELETE', invitation, { bearer: admin })).status, 200);
    assert.equal((await activate(third, NEW)).status, 400);
    await age();
    assert.equal((await resend()).status, 200);
    const final = linkToken('corregida@example.test', /Activa/);

    // Global closure must not destroy a pending invitation.
    assert.equal((await call('POST', '/api/admin/security/logout-everyone', { bearer: admin })).status, 200);
    assert.equal((await call('POST', '/api/auth/invitation', { body: { token: final } })).data.account, body.loginEmail);
    assert.equal((await activate(final, 'short')).status, 400);
    const both = await Promise.all([activate(final, NEW, true), activate(final, NEW, true)]);
    assert.equal(both.filter(result => result.status === 200).length, 1, 'single use');
    const done = both.find(result => result.status === 200);
    const active = await account(body.loginEmail);
    assert.ok(active.activated_at && active.security_email_verified_at);
    assert.equal(active.must_change_password, false);
    assert.equal(active.role, 'therapist');
    assert.equal((await me(done.data.token)).status, 200);
    assert.equal((await call('GET', '/api/admin/security', { bearer: done.data.token })).status, 403);
    assert.equal((await activate(final, `${NEW}-again`)).status, 400);

    // Billing data is configured afterwards by its owner and never touches the security address.
    const billing = { full_name: 'Persona Nueva', nif: '00000000T', email: 'facturas.nueva@example.test' };
    const mine = '/api/admin/billing/my-data';
    assert.equal((await call('PUT', mine, { bearer: done.data.token, body: billing })).status, 200);
    assert.equal((await call('GET', mine, { bearer: done.data.token })).data.email, billing.email);
    assert.equal((await account(body.loginEmail)).security_email, 'corregida@example.test');

    outbox.length = 0;
    assert.ok((await login(body.loginEmail, NEW, { cookie: pair(deviceCookie(done)) })).data.token);
    assert.equal(outbox.length, 0, 'no code on the trusted device');
});

test('an administrator can be invited and accounts attach only to a free profile', async () => {
    await reset({ verified: true });
    const admin = (await signIn(ADMIN)).token;
    await elevate(admin, ADMIN);
    const create = body => call('POST', '/api/admin/security/users', { bearer: admin, body });
    const base = { name: 'Gestora Nueva', loginEmail: 'gestora@esencialmentepsicologia.com', securityEmail: 'gestora@example.test' };
    assert.equal((await create({ ...base, role: 'admin', therapistId: 5 })).status, 400);
    assert.equal((await create({ ...base, role: 'therapist', therapistId: 5 })).status, 409);
    assert.equal((await create({ ...base, role: 'therapist', therapistId: 999 })).status, 404);
    assert.equal((await create({ ...base, role: 'admin' })).status, 200);
    assert.equal((await account(base.loginEmail)).role, 'admin');
    const listed = await call('GET', '/api/admin/security', { bearer: admin });
    assert.equal(listed.data.users.find(item => item.email === base.loginEmail).invitation, 'pending');
    failMail = true;
    const down = await create({ ...base, role: 'admin', loginEmail: 'otra@esencialmentepsicologia.com' });
    assert.equal(down.data.sent, false);
    assert.equal((await account('otra@esencialmentepsicologia.com')).activated_at, null);
    // Pending invitations of administrators do not block switching enforcement on.
    failMail = false;
    assert.equal((await call('PUT', '/api/admin/security/enforcement', { bearer: admin, body: { enabled: true } })).status, 200);
});

test('audit and access records hold no passwords, codes or tokens', async () => {
    const first = await login(THERAPIST, OLD);
    const code = lastCode(THERAPIST);
    const done = await verify(first.data.challenge, code);
    await me(done.data.token);
    await new Promise(resolve => setTimeout(resolve, 100));
    const records = JSON.stringify([
        (await sql('SELECT * FROM security_audit')).rows, (await sql('SELECT * FROM access_log')).rows]);
    for (const secret of [OLD, done.data.token, first.data.challenge, THERAPIST, INBOX[THERAPIST]]) {
        assert.equal(records.includes(secret), false);
    }
    assert.equal(new RegExp(`"${code}"`).test(records), false);
    assert.ok((await sql('SELECT count(*)::int AS n FROM access_log')).rows[0].n >= 3);
    await require('./middleware/accessLog').purge();
});

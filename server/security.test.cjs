'use strict';
// Authentication and authorization gate. It loads the real routers over an in-memory
// user table: no .env, no database and no external service is contacted.

const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');

process.env.JWT_SECRET = 'security-test-secret';
delete process.env.DATABASE;
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_CREDENTIALS;
delete process.env.RESEND_API_KEY;

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PASSWORD = 'local-test-password';
const hash = bcrypt.hashSync(PASSWORD, 4);
const users = [
    { id: 1, username: 'qa_admin', email: 'admin@example.test', password: hash, role: 'admin', is_active: true },
    { id: 2, username: 'qa_therapist', email: 'therapist@example.test', password: hash, role: 'therapist', is_active: true, therapist_id: 5 },
    { id: 3, username: 'qa_norole', email: 'norole@example.test', password: hash, role: null, is_active: true },
    { id: 4, username: 'qa_inactive', email: 'inactive@example.test', password: hash, role: 'admin', is_active: false }
].map(user => ({ ...user, activated_at: new Date() }));
const statements = [];
// Open sessions: identifier -> user. One per fixture account, plus those created by signing in.
const sessions = new Map(users.map(user => [`s${user.id}`, user.id]));
const posts = [{ id: 1, slug: 'draft', published: false }, { id: 2, slug: 'live', published: true }];

const query = async (sql, params = []) => {
    statements.push(sql);
    let rows = [];
    if (/INSERT INTO auth_sessions/i.test(sql)) sessions.set(params[0], params[1]);
    else if (/FROM security_settings/i.test(sql)) rows = [{ enforcement: false }];
    else if (/FROM auth_sessions s/i.test(sql)) {
        const [sid, id] = params;
        if (sessions.get(sid) === id) rows = users.filter(user => user.id === id && user.is_active)
            .map(user => ({ ...user, auth_session_id: sid }));
    } else if (/FROM users WHERE email/i.test(sql)) rows = users.filter(user => user.email === params[0]);
    else if (/FROM users WHERE id/i.test(sql)) rows = users.filter(user => user.id === params[0]);
    else if (/FROM posts WHERE slug/i.test(sql)) rows = posts.filter(post => post.slug === params[0]);
    else if (/FROM posts/i.test(sql)) rows = posts.filter(post => !/published = true/.test(sql) || post.published);
    return { rows, rowCount: rows.length };
};
const pool = { query, on() {}, connect: async () => ({ query, release() {} }), end: async () => {} };
const dbPath = require.resolve('./config/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query, pool, getClient: pool.connect } };
// The reminder service builds an email client when it is loaded.
const resendPath = require.resolve('resend');
require.cache[resendPath] = { id: resendPath, filename: resendPath, loaded: true, exports: { Resend: class {} } };

const express = require('express');

const MOUNTS = {
    'auth.js': '/api/auth',
    'admin.js': '/api/admin',
    'reminders.js': '/api/admin/reminders',
    'therapists.js': '/api/therapists',
    'pricing.js': '/api/pricing',
    'contact.js': '/api/contact',
    'security.js': '/api/admin/security',
    'workshops.js': '/api/workshops',
    'contactMessages.js': '/api/admin/contact-messages',
    'posts.js': '/api/posts',
    'sync.js': '/api/admin/sync'
};

// The complete list of routes reachable without a session. Adding one is a decision.
const PUBLIC = new Set([
    'POST /api/auth/login', 'POST /api/auth/verify-code', 'POST /api/auth/resend-code', 'POST /api/auth/set-password',
    // Recovery and links sent to a security address: each needs a secret that only reaches that mailbox.
    'POST /api/auth/recover', 'POST /api/auth/recover/verify', 'POST /api/auth/confirm-email',
    'POST /api/auth/invitation', 'POST /api/auth/activate',
    'GET /api/therapists', 'GET /api/therapists/:id',
    'GET /api/pricing', 'GET /api/pricing/:id',
    'POST /api/contact',
    'GET /api/workshops', 'GET /api/workshops/:id', 'POST /api/workshops/:id/register',
    'GET /api/posts', 'GET /api/posts/:slug'
]);

// Routes a therapist may call; every other private route is for administrators.
const THERAPIST = new Set([
    'GET /api/auth/me', 'POST /api/auth/change-password', 'POST /api/auth/logout', 'POST /api/auth/logout-all',
    'POST /api/auth/verify-mailbox', 'POST /api/auth/verify-mailbox/confirm',
    'GET /api/admin/billing/months', 'GET /api/admin/billing/weeks', 'GET /api/admin/billing/global',
    'GET /api/admin/billing/my-sessions', 'GET /api/admin/billing/monthly-sessions',
    'POST /api/admin/billing/sessions/:eventId/payment', 'POST /api/admin/billing/sessions/:eventId/price',
    'POST /api/admin/billing/sessions/:eventId/revoke-price',
    'GET /api/admin/billing/my-data', 'PUT /api/admin/billing/my-data',
    'GET /api/admin/billing/center-data', 'PUT /api/admin/billing/center-data',
    'POST /api/admin/billing/submit-invoice', 'GET /api/admin/billing/invoice-status',
    'GET /api/admin/notifications', 'PUT /api/admin/notifications/:id/read', 'PUT /api/admin/notifications/read-all'
]);
// These two are shared routes whose controllers reject therapists themselves.
const ADMIN_IN_CONTROLLER = [
    'POST /api/admin/billing/sessions/:eventId/revoke-price', 'PUT /api/admin/billing/center-data'
];

const routes = [];
let server;
let base;

const token = (id, claims = {}, secret = process.env.JWT_SECRET) => jwt.sign({ userId: id, sid: `s${id}`, ...claims }, secret);

async function call(method, url, { bearer, body } = {}) {
    const response = await fetch(base + url.replace(/:[A-Za-z]+/g, '1'), {
        method,
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        body: body && JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, text };
}

before(async () => {
    const app = express();
    app.use(express.json());
    const files = readdirSync(path.join(__dirname, 'routes')).filter(file => file.endsWith('.js'));
    assert.deepEqual(files.sort(), Object.keys(MOUNTS).sort(), 'every router must be covered by this gate');
    const serverSource = readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    for (const [file, mount] of Object.entries(MOUNTS)) {
        assert.ok(serverSource.includes(`'${mount}'`), `${mount} is mounted in server.js`);
        const router = require(`./routes/${file}`);
        for (const layer of router.stack.filter(item => item.route)) {
            for (const method of Object.keys(layer.route.methods)) {
                routes.push([method.toUpperCase(), (mount + layer.route.path).replace(/\/$/, '')]);
            }
        }
    }
    // Same order as server.js.
    for (const file of ['auth.js', 'security.js', 'admin.js', 'reminders.js', 'therapists.js', 'pricing.js', 'contact.js',
        'workshops.js', 'contactMessages.js', 'posts.js', 'sync.js']) {
        app.use(MOUNTS[file], require(`./routes/${file}`));
    }
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

test('public registration does not exist for anyone and creates nothing', async () => {
    statements.length = 0;
    for (const bearer of [undefined, token(2), token(1)]) {
        const result = await call('POST', '/api/auth/register', {
            bearer, body: { username: 'x', email: 'x@example.test', password: PASSWORD, role: 'admin' }
        });
        assert.equal(result.status, 404);
    }
    assert.equal(statements.some(sql => /INSERT/i.test(sql)), false);
});

test('every private route rejects anonymous, forged and inactive sessions', async () => {
    const failures = [];
    for (const [method, url] of routes.filter(([method, url]) => !PUBLIC.has(`${method} ${url}`))) {
        for (const [who, bearer] of [['anonymous', undefined], ['forged', token(1, {}, 'another-secret')], ['inactive', token(4)]]) {
            statements.length = 0;
            const { status } = await call(method, url, { bearer });
            if (status !== 401) failures.push(`${who} ${method} ${url} -> ${status}`);
            if (statements.some(sql => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql))) failures.push(`${who} wrote via ${method} ${url}`);
        }
    }
    assert.deepEqual(failures, []);
});

test('therapists and role-less accounts cannot reach administration, whatever the token claims', async () => {
    const failures = [];
    const adminOnly = routes.map(([method, url]) => `${method} ${url}`)
        .filter(key => !PUBLIC.has(key) && !THERAPIST.has(key)).concat(ADMIN_IN_CONTROLLER);
    assert.ok(adminOnly.length > 40, 'the inventory found the administration routes');
    for (const key of adminOnly) {
        const [method, url] = key.split(' ');
        for (const bearer of [token(2, { role: 'admin' }), token(3, { role: 'admin' })]) {
            statements.length = 0;
            const { status } = await call(method, url, { bearer });
            if (status !== 403) failures.push(`${key} -> ${status}`);
            if (statements.some(sql => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql))) failures.push(`wrote via ${key}`);
        }
    }
    assert.deepEqual(failures, []);
});

test('a token without an open session is worthless, including every token issued before this release', async () => {
    const legacy = jwt.sign({ userId: 1, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '1d' });
    for (const bearer of [legacy, token(1, { sid: 'unknown' }), token(1, { sid: 's2' })]) {
        assert.equal((await call('GET', '/api/auth/me', { bearer })).status, 401);
        assert.equal((await call('GET', '/api/admin/expenses', { bearer })).status, 401);
    }
});

test('critical security operations need a recently verified session', async () => {
    const critical = routes.filter(([method, url]) => (url.startsWith('/api/admin/security/') && !url.includes('step-up')) ||
        (method === 'DELETE' && /^\/api\/therapists\/:id\/(account|complete)$/.test(url)));
    assert.equal(critical.length, 18);
    for (const [method, url] of critical) {
        statements.length = 0;
        const result = await call(method, url, { bearer: token(1), body: { enabled: true } });
        assert.equal(result.status, 403, `${method} ${url}`);
        assert.match(result.text, /STEP_UP_REQUIRED/);
        assert.equal(statements.some(sql => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)), false);
    }
});

test('unpublished content needs an administrator', async () => {
    for (const url of ['/api/posts?admin=true', '/api/posts?admin=1', '/api/workshops?all=true']) {
        assert.equal((await call('GET', url)).status, 401, url);
        assert.equal((await call('GET', url, { bearer: token(2) })).status, 403, url);
        assert.equal((await call('GET', url, { bearer: token(1) })).status, 200, url);
    }
    const publicList = await call('GET', '/api/posts');
    assert.deepEqual(JSON.parse(publicList.text).map(post => post.slug), ['live']);
    assert.equal((await call('GET', '/api/posts/draft')).status, 404);
    assert.equal((await call('GET', '/api/posts/live')).status, 200);
});

test('existing administrators and therapists keep signing in with their own role', async () => {
    for (const [email, role] of [['admin@example.test', 'admin'], ['therapist@example.test', 'therapist']]) {
        const result = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD } });
        assert.equal(result.status, 200, email);
        const data = JSON.parse(result.text);
        assert.equal(data.user.role, role);
        assert.equal((await call('GET', '/api/auth/me', { bearer: data.token })).status, 200);
    }
});

test('an account without a role is never promoted at sign in', async () => {
    const result = await call('POST', '/api/auth/login', { body: { email: 'norole@example.test', password: PASSWORD } });
    const data = JSON.parse(result.text);
    assert.equal(data.user.role, null);
    assert.equal(jwt.decode(data.token).role, undefined);
    assert.equal((await call('GET', '/api/admin/expenses', { bearer: data.token })).status, 403);
});

test('user accounts need an explicit role and the role cannot be updated', async () => {
    const { createUser, updateUser } = require('./models/userQueries');
    await assert.rejects(createUser('x', 'x@example.test', PASSWORD), /Rol/);
    await assert.rejects(createUser('x', 'x@example.test', PASSWORD, 'superuser'), /Rol/);
    await assert.rejects(updateUser(2, { role: 'admin' }), /no modificable/);
    statements.length = 0;
    await call('POST', '/api/auth/change-password', {
        bearer: token(2), body: { currentPassword: PASSWORD, newPassword: 'another-local-password', role: 'admin' }
    });
    assert.equal(statements.some(sql => /UPDATE users SET[^]*role/i.test(sql)), false);
});

test('no account is created with a password chosen or mailed by the application', () => {
    assert.equal(routes.some(([method, url]) => method === 'POST' && /\/account$/.test(url)), false);
    const controller = readFileSync(path.join(__dirname, 'controllers/therapistController.js'), 'utf8');
    assert.doesNotMatch(controller, /generatePassword|credentials/);
});

test('no privileged default or derivable password remains in the account code', () => {
    const read = file => readFileSync(path.join(__dirname, file), 'utf8');
    for (const file of ['controllers/authController.js', 'models/userQueries.js', '../client/src/pages/AdminDashboard.js']) {
        assert.doesNotMatch(read(file), /role\s*(\|\||\?\?|=)\s*'admin'(?!\s*\))|role\s*=\s*'admin'\)\s*=>/, file);
    }
    assert.doesNotMatch(read('controllers/therapistController.js'), /firstName\s*\+\s*'123'/);
    assert.doesNotMatch(read('seed-therapists-users.js'), /\}123`/);
    for (const file of ['create-admin.js', 'init-db.js']) {
        assert.doesNotMatch(read(file), /hash\(\s*['"]|password:\s*['"]/, file);
    }
});

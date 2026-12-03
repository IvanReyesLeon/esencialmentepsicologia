'use strict';
// Access record of private API requests and of every rejected one. No bodies, query
// strings, tokens or addresses of patients are stored. Purged after the retention period.

const db = require('../config/db');
const { clientIp, clientLabel } = require('../services/security/store');

const ACCESS_DAYS = 180;
const AUDIT_DAYS = 730;

function accessLog(req, res, next) {
    const path = req.originalUrl.split('?')[0].slice(0, 200);
    res.on('finish', () => {
        const relevant = /^\/api\/(auth|admin)\b/.test(path) || req.user || res.statusCode === 401 ||
            res.statusCode === 403 || res.statusCode === 429;
        if (!relevant || req.method === 'OPTIONS') return;
        db.pool.query(
            `INSERT INTO access_log (method, path, status, user_id, ip, client) VALUES ($1, $2, $3, $4, $5, $6)`,
            [req.method, path, res.statusCode, req.user?.id ?? null,
                String(req.get('x-forwarded-for') || clientIp(req)).slice(0, 200), clientLabel(req)]
        ).catch(error => console.error('Access record failed:', error.message));
    });
    next();
}

async function purge() {
    await db.pool.query('DELETE FROM access_log WHERE at < now() - make_interval(days => $1)', [ACCESS_DAYS]);
    await db.pool.query('DELETE FROM security_audit WHERE at < now() - make_interval(days => $1)', [AUDIT_DAYS]);
    await db.pool.query('DELETE FROM auth_challenges WHERE created_at < now() - interval \'7 days\'');
    await db.pool.query('DELETE FROM auth_sessions WHERE expires_at < now() - interval \'30 days\'');
}

function startPurgeJob() {
    const run = () => purge().catch(error => console.error('Security purge failed:', error.message));
    run();
    return setInterval(run, 24 * 3600 * 1000).unref();
}

module.exports = { ACCESS_DAYS, AUDIT_DAYS, accessLog, purge, startPurgeJob };

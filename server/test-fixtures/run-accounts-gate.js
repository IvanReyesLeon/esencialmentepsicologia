'use strict';
// Account security gate. Needs a disposable PostgreSQL listening on 127.0.0.1:55439 with a
// trusted superuser "billing_qa". Fails instead of skipping.

const { spawnSync } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');

const server = path.join(__dirname, '..');
const url = name => `postgres://billing_qa@127.0.0.1:55439/${name}`;

async function query(database, sql) {
    const client = new Client({ connectionString: url(database) });
    await client.connect();
    try {
        return await client.query(sql);
    } finally {
        await client.end();
    }
}

async function main() {
    await query('postgres', 'DROP DATABASE IF EXISTS accounts_test');
    await query('postgres', 'CREATE DATABASE accounts_test');
    for (const file of ['accounts-schema.sql', '../migrations/20261204_account_security.sql']) {
        await query('accounts_test', await readFile(path.join(__dirname, file), 'utf8'));
    }
    const run = spawnSync(process.execPath, ['--test', 'accountSecurity.integration.test.cjs'], {
        cwd: server,
        stdio: 'inherit',
        env: {
            ...process.env, NODE_ENV: 'production', RESEND_API_KEY: '',
            DATABASE: url('accounts_test'), DATABASE_URL: url('accounts_test'),
            JWT_SECRET: 'accounts-gate-secret'
        }
    });
    process.exit(run.status ?? 1);
}

main().catch(error => {
    console.error('Account security gate could not run:', error.message);
    process.exit(1);
});

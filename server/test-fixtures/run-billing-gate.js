'use strict';
// Billing and tariff production gate. Needs a disposable PostgreSQL listening on
// 127.0.0.1:55439 with a trusted superuser "billing_qa". Fails instead of skipping.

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

async function recreate(name) {
    await query('postgres', `DROP DATABASE IF EXISTS ${name}`);
    await query('postgres', `CREATE DATABASE ${name}`);
}

async function main() {
    for (const name of ['billing_test', 'billing_ui']) await recreate(name);
    for (const file of ['billing-schema.sql', '../migrations/20261203_effective_pricing.sql',
        '../migrations/20261203_billing_price_overrides.sql',
        '../migrations/20261203_invoice_percentage_notices.sql',
        '../migrations/20261204_account_security.sql']) {
        await query('billing_test', await readFile(path.join(__dirname, file), 'utf8'));
    }
    const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
        'test_effective_pricing.cjs', 'billingPrices.integration.test.cjs',
        'tariffAcceptance.integration.test.cjs', 'percentageNotices.integration.test.cjs',
        'revokeInvoiceSubmission.test.cjs', 'invoiceIntegrity.test.cjs'], {
        cwd: server,
        stdio: 'inherit',
        env: {
            ...process.env,
            RESEND_API_KEY: '',
            BILLING_TEST_DATABASE_URL: url('billing_test'),
            BILLING_TARIFF_TEST_DATABASE: url('billing_test'),
            BILLING_UI_DATABASE_URL: url('billing_ui')
        }
    });
    process.exit(run.status ?? 1);
}

main().catch(error => {
    console.error('Billing gate could not run:', error.message);
    process.exit(1);
});

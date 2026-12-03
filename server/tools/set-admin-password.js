'use strict';
// Prepares the SQL that sets an administrator's password directly in the database.
// The password is typed hidden on this machine: it is never shown, stored or sent.
//   node tools/set-admin-password.js <user id>

const readline = require('node:readline');
const { Writable } = require('node:stream');
const bcrypt = require('bcryptjs');

const userId = Number(process.argv[2]);

function reader() {
    if (!process.stdin.isTTY) {
        const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
        return { ask: async () => (await lines.next()).value || '', close() {} };
    }
    let muted = false;
    const output = new Writable({
        write(chunk, encoding, done) {
            if (!muted) process.stderr.write(chunk, encoding);
            done();
        }
    });
    const prompt = readline.createInterface({ input: process.stdin, output, terminal: true });
    return {
        ask: question => new Promise(resolve => {
            muted = false;
            prompt.question(question, answer => {
                process.stderr.write('\n');
                resolve(answer);
            });
            muted = true;
        }),
        close: () => prompt.close()
    };
}

async function main() {
    if (!Number.isInteger(userId) || userId < 1) throw new Error('Uso: node tools/set-admin-password.js <id de usuario>');
    const input = reader();
    const password = await input.ask('Contraseña nueva (no se mostrará): ');
    const repeated = await input.ask('Repítela: ');
    input.close();
    if (password !== repeated) throw new Error('Las contraseñas no coinciden.');
    if ([...password].length < 14) throw new Error('Necesita 14 caracteres como mínimo.');
    if (Buffer.byteLength(password) > 72) throw new Error('Demasiado larga (72 bytes como máximo).');
    const hash = await bcrypt.hash(password, 12);
    process.stdout.write(`BEGIN;
UPDATE users SET password = '${hash}', password_changed_at = now(), must_change_password = false,
       session_version = session_version + 1, updated_at = now()
 WHERE id = ${userId} AND role = 'admin';
UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'password_set_in_database'
 WHERE user_id = ${userId} AND revoked_at IS NULL;
UPDATE auth_challenges SET consumed_at = now() WHERE user_id = ${userId} AND consumed_at IS NULL;
UPDATE trusted_devices SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL;
COMMIT;
`);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

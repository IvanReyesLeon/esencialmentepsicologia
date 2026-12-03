// Creates an administrator from the command line. Nothing is stored in the repository.
//   ADMIN_EMAIL=... ADMIN_USERNAME=... ADMIN_PASSWORD=... node create-admin.js
require('dotenv').config();

async function main() {
  const { ADMIN_EMAIL, ADMIN_USERNAME, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_USERNAME || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 14) {
    throw new Error('Define ADMIN_EMAIL, ADMIN_USERNAME y ADMIN_PASSWORD (14 caracteres como mínimo).');
  }
  const { pool } = require('./config/db');
  const { createUser, findUserByEmail } = require('./models/userQueries');
  try {
    if (await findUserByEmail(ADMIN_EMAIL)) throw new Error('Ya existe una cuenta con ese email; no se modifica.');
    const user = await createUser(ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD, 'admin');
    await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'admin') WHERE id = $1", [user.id]);
    console.log('Administrador creado con id', user.id);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

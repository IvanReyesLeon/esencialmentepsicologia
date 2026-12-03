-- Defence in depth: a row inserted without a role is never an administrator.
ALTER TABLE users ALTER COLUMN role DROP DEFAULT;

-- The account table as it exists before the security migration. Synthetic data only.
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(100) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(20),
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    role_id INTEGER,
    therapist_id INTEGER
);

CREATE TABLE roles (id SERIAL PRIMARY KEY, name VARCHAR(50) UNIQUE NOT NULL);
INSERT INTO roles (name) VALUES ('admin'), ('therapist');

CREATE TABLE therapists (
    id SERIAL PRIMARY KEY, full_name VARCHAR(255) NOT NULL, bio TEXT, experience INTEGER, photo TEXT,
    slug VARCHAR(255) UNIQUE, meta_title TEXT, meta_description TEXT, methodology TEXT, license_number TEXT,
    label TEXT, calendar_color_id INTEGER, calendar_alias TEXT, is_active BOOLEAN DEFAULT true
);
CREATE TABLE therapist_billing_data (
    id SERIAL PRIMARY KEY, therapist_id INTEGER UNIQUE NOT NULL REFERENCES therapists(id),
    full_name TEXT, nif TEXT, address_line1 TEXT, address_line2 TEXT, city TEXT, postal_code TEXT, iban TEXT,
    phone TEXT, email TEXT, updated_at TIMESTAMP DEFAULT NOW()
);
-- Only what reading a single profile joins.
CREATE TABLE specializations (id SERIAL PRIMARY KEY, name TEXT);
CREATE TABLE therapist_specializations (therapist_id INTEGER, specialization_id INTEGER);
CREATE TABLE languages (id SERIAL PRIMARY KEY, name TEXT);
CREATE TABLE therapist_languages (therapist_id INTEGER, language_id INTEGER);
CREATE TABLE session_types (id SERIAL PRIMARY KEY, display_name TEXT);
CREATE TABLE therapist_session_types (therapist_id INTEGER, session_type_id INTEGER);
CREATE TABLE education (id SERIAL PRIMARY KEY, therapist_id INTEGER, degree TEXT, university TEXT, year TEXT);

-- An existing billing address, to prove it is only a candidate security address.
INSERT INTO therapists (id, full_name, slug) VALUES (5, 'Colaboradora Sintética', 'colaboradora-sintetica');
INSERT INTO therapist_billing_data (therapist_id, full_name, email) VALUES (5, 'Colaboradora Sintética', ' Facturas.Colab@Example.Test ');
INSERT INTO users (username, email, password, role, therapist_id)
    VALUES ('seed', 'seed@esencialmentepsicologia.com', 'x', 'therapist', 5);
SELECT setval('therapists_id_seq', 5);

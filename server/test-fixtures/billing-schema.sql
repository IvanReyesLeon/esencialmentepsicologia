-- Synthetic fixture for a fresh local database. No production rows.
BEGIN;

CREATE TABLE therapists (
  id serial PRIMARY KEY,
  full_name varchar(255) NOT NULL,
  bio text NOT NULL DEFAULT '',
  experience integer NOT NULL DEFAULT 0,
  is_active boolean DEFAULT true,
  slug varchar(255),
  calendar_color_id varchar(50),
  calendar_alias varchar(50)
);

CREATE TABLE roles (
  id serial PRIMARY KEY,
  name varchar(100) NOT NULL UNIQUE
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  username varchar(100) NOT NULL,
  email varchar(255) NOT NULL,
  password varchar(255) NOT NULL,
  role varchar(20) DEFAULT 'admin',
  role_id integer REFERENCES roles(id),
  therapist_id integer REFERENCES therapists(id),
  is_active boolean DEFAULT true,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);

CREATE TABLE notifications (
  id serial PRIMARY KEY,
  user_id integer NOT NULL,
  message text NOT NULL,
  type varchar(50) DEFAULT 'info',
  is_read boolean DEFAULT false,
  created_at timestamp DEFAULT now()
);

CREATE TABLE session_types (
  id serial PRIMARY KEY,
  name varchar(50) NOT NULL UNIQUE,
  display_name varchar(100) NOT NULL
);

CREATE TABLE pricing (
  id serial PRIMARY KEY,
  session_type_id integer REFERENCES session_types(id),
  price numeric(10,2) NOT NULL,
  duration integer NOT NULL,
  description text NOT NULL,
  is_active boolean DEFAULT true,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now(),
  name varchar(150)
);

CREATE TABLE sessions (
  id serial PRIMARY KEY,
  google_event_id varchar(255) NOT NULL UNIQUE,
  therapist_id integer REFERENCES therapists(id) ON DELETE SET NULL,
  patient_id integer,
  title varchar(500),
  session_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  duration_minutes integer,
  price numeric(10,2) DEFAULT 55.00,
  session_type varchar(50) DEFAULT 'individual',
  status varchar(50) DEFAULT 'scheduled',
  is_billable boolean DEFAULT true,
  notes text,
  synced_at timestamp DEFAULT now(),
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now(),
  cancellation_reason_id integer,
  cancellation_notes text,
  cancelled_at timestamp,
  CONSTRAINT sessions_session_type_check
    CHECK (session_type IN ('individual', 'couple', 'family', 'group', 'workshop')),
  CONSTRAINT sessions_status_check
    CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show'))
);

CREATE TABLE session_payments (
  id serial PRIMARY KEY,
  event_id varchar(255) NOT NULL UNIQUE,
  amount numeric(10,2),
  status varchar(50) DEFAULT 'unpaid',
  payment_date timestamp,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now(),
  therapist_id integer REFERENCES therapists(id),
  payment_type varchar(20) DEFAULT 'pending',
  marked_at timestamp,
  session_id integer REFERENCES sessions(id) ON DELETE CASCADE,
  session_date date,
  session_title varchar(255),
  original_price numeric(10,2) DEFAULT 55.00,
  modified_price numeric(10,2),
  reviewed_at timestamp,
  reviewed_by integer REFERENCES users(id)
);

CREATE TABLE payment_audit_log (
  id serial PRIMARY KEY,
  session_id integer REFERENCES sessions(id),
  event_id varchar(255),
  user_id integer REFERENCES users(id),
  action varchar(50),
  old_status varchar(50),
  new_status varchar(50),
  payment_date date,
  created_at timestamp DEFAULT now()
);

CREATE TABLE invoice_submissions (
  id serial PRIMARY KEY,
  therapist_id integer REFERENCES therapists(id) ON DELETE CASCADE,
  month integer NOT NULL,
  year integer NOT NULL,
  submitted_at timestamptz DEFAULT CURRENT_TIMESTAMP,
  subtotal numeric(10,2),
  center_percentage numeric(5,2),
  center_amount numeric(10,2),
  irpf_percentage numeric(5,2),
  irpf_amount numeric(10,2),
  total_amount numeric(10,2),
  validated boolean DEFAULT false,
  payment_date date,
  invoice_number varchar(50),
  excluded_session_ids jsonb DEFAULT '[]'::jsonb,
  iva_percentage integer DEFAULT 0,
  iva_amount numeric(10,2) DEFAULT 0,
  vat_treatment varchar(20),
  vat_exemption_reason text,
  invoice_snapshot jsonb,
  UNIQUE (therapist_id, month, year),
  CONSTRAINT check_vat_treatment CHECK (vat_treatment IN ('EXEMPT', 'STANDARD'))
);

CREATE TABLE therapist_billing_data (
  id serial PRIMARY KEY,
  therapist_id integer NOT NULL UNIQUE REFERENCES therapists(id) ON DELETE CASCADE,
  full_name varchar(255),
  nif varchar(20),
  address_line1 varchar(255),
  address_line2 varchar(255),
  city varchar(100),
  postal_code varchar(10),
  iban varchar(34),
  phone varchar(20),
  email varchar(255),
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);

CREATE TABLE center_billing_data (
  id serial PRIMARY KEY,
  name varchar(255) NOT NULL,
  legal_name varchar(255),
  nif varchar(20),
  address_line1 varchar(255),
  address_line2 varchar(255),
  city varchar(100),
  postal_code varchar(10),
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);

INSERT INTO session_types (name, display_name) VALUES
  ('individual', 'Individual'),
  ('couple', 'Pareja'),
  ('family', 'Familiar'),
  ('group', 'Grupal'),
  ('emdr', 'EMDR');

INSERT INTO roles (name) VALUES ('admin'), ('therapist');

INSERT INTO pricing (session_type_id, name, price, duration, description)
SELECT st.id, sample.name, sample.price, sample.duration, ''
FROM (VALUES
  ('individual', 'Individual', 60.00, 60),
  ('couple', 'Pareja (60 min)', 70.00, 60),
  ('family', 'Familiar', 90.00, 90),
  ('group', 'Grupal', 40.00, 90),
  ('couple', 'Pareja (90 min)', 90.00, 90),
  ('emdr', 'EMDR', 70.00, 75)
) AS sample(service, name, price, duration)
JOIN session_types st ON st.name = sample.service;

COMMIT;

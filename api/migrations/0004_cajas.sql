-- Plan Negocios: varias cajas (computadores) por cuenta, con un administrador.

-- Plan de la cuenta, según la última licencia YB1- verificada por el servidor.
ALTER TABLE users ADD COLUMN license_key TEXT;
ALTER TABLE users ADD COLUMN tier TEXT NOT NULL DEFAULT 'gratis';
ALTER TABLE users ADD COLUMN tier_expires INTEGER; -- ms; NULL = no vence

-- Cada computador de la cuenta es una caja. La primera es la administradora.
CREATE TABLE devices (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending', 'active', 'removed')),
  is_admin   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
-- Las cuentas que ya existen: su único computador pasa a ser la caja administradora.
-- users.device_id se deja igual para poder volver atrás.
INSERT INTO devices (user_id, id, name, status, is_admin, created_at, last_seen)
  SELECT id, device_id, 'Caja principal', 'active', 1, created_at, created_at FROM users;

-- Qué caja abrió cada sesión (NULL en sesiones creadas antes de esta versión).
ALTER TABLE sessions ADD COLUMN device_id TEXT;

-- Copia en la nube de las ventas y pedidos de las cajas (solo cuentas Negocios).
CREATE TABLE cloud_sales (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  device_id    TEXT NOT NULL,
  local_id     INTEGER NOT NULL,
  numero_orden INTEGER NOT NULL,
  fecha_hora   TEXT NOT NULL, -- UTC "YYYY-MM-DD HH:MM:SS", igual que en la app
  total        REAL NOT NULL,
  detalle      TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, local_id)
);
CREATE INDEX cloud_sales_time ON cloud_sales(user_id, fecha_hora);

CREATE TABLE cloud_orders (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  device_id    TEXT NOT NULL,
  local_id     INTEGER NOT NULL,
  numero_orden INTEGER,
  total        REAL,
  detalle      TEXT,
  nota         TEXT NOT NULL DEFAULT '',
  hecho        INTEGER NOT NULL DEFAULT 0,
  creado_en    TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, local_id)
);
CREATE INDEX cloud_orders_time ON cloud_orders(user_id, creado_en);

-- Catálogo único del negocio; solo la caja administradora lo cambia.
CREATE TABLE cloud_products (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  nombre     TEXT NOT NULL,
  precio     REAL NOT NULL CHECK (precio > 0),
  deleted    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX cloud_products_user ON cloud_products(user_id);

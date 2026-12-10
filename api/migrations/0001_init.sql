-- Cuentas de usuario. Cada cuenta queda amarrada a un solo computador (device_id).
CREATE TABLE users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  device_id      TEXT NOT NULL,
  failed_logins  INTEGER NOT NULL DEFAULT 0,
  locked_until   INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

-- Sesiones: se guarda solo el hash del token, nunca el token.
CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Telemetría anónima (solo si el usuario aceptó en la app).
CREATE TABLE events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id    TEXT NOT NULL,
  name         TEXT NOT NULL,
  params       TEXT NOT NULL,
  received_at  INTEGER NOT NULL
);
CREATE INDEX events_name_time ON events(name, received_at);

-- Versión normalizada del correo para impedir cuentas duplicadas con variantes
-- que llegan al mismo buzón (puntos en Gmail, alias con "+").
ALTER TABLE users ADD COLUMN email_key TEXT;
UPDATE users SET email_key = lower(email);
CREATE UNIQUE INDEX users_email_key ON users(email_key);

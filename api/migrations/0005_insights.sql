-- Costo, categoría e imagen de los productos (todos opcionales).
ALTER TABLE cloud_products ADD COLUMN costo REAL;
ALTER TABLE cloud_products ADD COLUMN categoria TEXT NOT NULL DEFAULT '';
ALTER TABLE cloud_products ADD COLUMN imagen TEXT; -- id en cloud_images

-- Aparte del catálogo, para que cada caja baje cada imagen una sola vez. id = sha256 del contenido.
CREATE TABLE cloud_images (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  id      TEXT NOT NULL,
  data    TEXT NOT NULL, -- data:image/...;base64
  PRIMARY KEY (user_id, id)
);

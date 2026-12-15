-- Anaís entra a las cuentas y cada registro guarda cuánto le debe cada
-- persona a quien pagó (columna `split`, JSON). SQLite no deja cambiar un
-- CHECK, así que se reconstruye la tabla conservando todos los datos.
CREATE TABLE records_new (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('expense', 'settlement')),
  description TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  paid_by TEXT NOT NULL CHECK (paid_by IN ('Angel', 'Nelson', 'Anais')),
  -- solo para registros antiguos (Angel/Nelson): positivo = Nelson le debe
  -- a Angel. En los nuevos manda `split`.
  contribution REAL NOT NULL,
  split_people INTEGER,
  split_paid_parts INTEGER,
  -- {"parts":{"Angel":1,...},"fixed":null,"shares":{"Nelson":10.5,...}}:
  -- shares = lo que cada persona le debe a paid_by por este registro
  split TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO records_new (id, type, description, amount, paid_by, contribution, split_people, split_paid_parts, created_at)
  SELECT id, type, description, amount, paid_by, contribution, split_people, split_paid_parts, created_at FROM records;

DROP TABLE records;
ALTER TABLE records_new RENAME TO records;
CREATE INDEX IF NOT EXISTS records_created_at ON records (created_at);

-- Written by @gonk/store 0.13.3 on @mirk/store 0.14.0 (SQLite format 2), then .dump.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE _mirk_tables (
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    table_name TEXT NOT NULL UNIQUE,
    PRIMARY KEY (kind, name)
  );
INSERT INTO _mirk_tables VALUES('collection','items','c_items_g82p3j');
CREATE TABLE _mirk_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
INSERT INTO _mirk_meta VALUES('schema_version','2');
CREATE TABLE _kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
INSERT INTO _kv VALUES('note','{"by":"0.13.3"}','2026-12-22 21:31:55','2026-12-22 21:31:55');
CREATE TABLE _mirk_atomic_versions (
        kind TEXT NOT NULL,
        collection TEXT NOT NULL,
        target_key TEXT NOT NULL,
        version TEXT NOT NULL,
        PRIMARY KEY (kind, collection, target_key)
      );
INSERT INTO _mirk_atomic_versions VALUES('key','','note','9310b4e9-5a34-451e-89a0-8317da95d481-v1');
INSERT INTO _mirk_atomic_versions VALUES('record','items','a','9310b4e9-5a34-451e-89a0-8317da95d481-v2');
CREATE TABLE _mirk_atomic_sequence (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value INTEGER NOT NULL
      );
INSERT INTO _mirk_atomic_sequence VALUES(1,2);
CREATE TABLE _mirk_atomic_receipts (
        idempotency_key TEXT PRIMARY KEY,
        request_digest TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER
      );
CREATE TABLE _mirk_atomic_identity (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value TEXT NOT NULL
      );
INSERT INTO _mirk_atomic_identity VALUES(1,'9310b4e9-5a34-451e-89a0-8317da95d481');
CREATE TABLE vectors (
         collection TEXT NOT NULL,
         id TEXT NOT NULL,
         vec BLOB NOT NULL,
         metadata TEXT,
         PRIMARY KEY (collection, id)
       );
CREATE TABLE _vec_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE _mirk_search_schema (
        collection TEXT PRIMARY KEY,
        fields_json TEXT NOT NULL
      );
CREATE TABLE _mirk_log (
         stream TEXT NOT NULL,
         sequence INTEGER NOT NULL CHECK (sequence >= 1),
         record TEXT NOT NULL,
         PRIMARY KEY (stream, sequence)
       ) WITHOUT ROWID;
CREATE TABLE c_items_g82p3j (
        id TEXT PRIMARY KEY,
        data JSON NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
INSERT INTO c_items_g82p3j VALUES('a','{"id":"a","n":1}','2026-12-22 21:31:55','2026-12-22 21:31:55');
CREATE INDEX _mirk_atomic_receipts_created_at ON _mirk_atomic_receipts (created_at);
CREATE INDEX vectors_collection ON vectors(collection);
COMMIT;

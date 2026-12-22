-- Cult Cleaner: лицензии, установки, релизы, новости.
-- Время хранится в секундах Unix (INTEGER), дни — строкой YYYY-MM-DD (UTC).

CREATE TABLE licenses (
  id            TEXT PRIMARY KEY,
  key           TEXT NOT NULL UNIQUE,
  plan          TEXT NOT NULL DEFAULT 'pro',
  duration_days INTEGER,                         -- NULL = бессрочно
  max_devices   INTEGER NOT NULL DEFAULT 1,
  note          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active',  -- active | revoked
  created_at    INTEGER NOT NULL,
  activated_at  INTEGER,                         -- момент первой активации
  expires_at    INTEGER                          -- NULL: не активирован или бессрочный
);
CREATE INDEX idx_licenses_created ON licenses(created_at DESC);

CREATE TABLE activations (
  id          TEXT PRIMARY KEY,
  license_id  TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  hwid_hash   TEXT NOT NULL,
  app_version TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  UNIQUE (license_id, hwid_hash)
);
CREATE INDEX idx_activations_hwid ON activations(hwid_hash);

-- Одна строка на установку (хэш аппаратного идентификатора, сам идентификатор не хранится).
CREATE TABLE installs (
  hwid_hash     TEXT PRIMARY KEY,
  first_seen    INTEGER NOT NULL,
  first_day     TEXT NOT NULL,
  last_seen     INTEGER NOT NULL,
  last_day      TEXT NOT NULL,
  app_version   TEXT NOT NULL DEFAULT '',
  os            TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT '',
  launches      INTEGER NOT NULL DEFAULT 1,
  optimizations INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_installs_first_day ON installs(first_day);
CREATE INDEX idx_installs_last_seen ON installs(last_seen);

-- Кто был активен в какой день (для DAU и графика).
CREATE TABLE activity (
  day       TEXT NOT NULL,
  hwid_hash TEXT NOT NULL,
  PRIMARY KEY (day, hwid_hash)
) WITHOUT ROWID;

CREATE TABLE releases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  version       TEXT NOT NULL UNIQUE,
  notes         TEXT NOT NULL DEFAULT '',
  url           TEXT NOT NULL,
  sha512        TEXT NOT NULL,                   -- base64, как в latest.yml
  size          INTEGER NOT NULL,
  mandatory     INTEGER NOT NULL DEFAULT 0,
  min_supported TEXT NOT NULL DEFAULT '',        -- версии ниже обязаны обновиться
  rollout       INTEGER NOT NULL DEFAULT 100,    -- процент пользователей, которым отдаём
  status        TEXT NOT NULL DEFAULT 'draft',   -- draft | published | withdrawn
  created_at    INTEGER NOT NULL,
  published_at  INTEGER
);

CREATE TABLE news (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  lines      TEXT NOT NULL DEFAULT '[]',         -- JSON-массив строк
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Счётчики, чтобы не считать COUNT(*) по большим таблицам на каждый запрос.
CREATE TABLE counters (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);
INSERT INTO counters (name, value) VALUES ('installs', 0), ('optimizations', 0);

-- Неудачные попытки входа и активации (защита от перебора).
CREATE TABLE attempts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  kind    TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  ts      INTEGER NOT NULL
);
CREATE INDEX idx_attempts ON attempts(kind, ip_hash, ts);

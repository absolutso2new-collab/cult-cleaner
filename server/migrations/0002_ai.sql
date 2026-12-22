-- Дневные счётчики запросов к ИИ: по устройству (d:), по IP (ip:) и общий запас ключа Groq по моделям (groq).
-- day: YYYY-MM-DD (UTC). Старые строки подчищаются сами.
CREATE TABLE ai_usage (
  day     TEXT NOT NULL,
  subject TEXT NOT NULL,
  tier    TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, subject, tier)
) WITHOUT ROWID;

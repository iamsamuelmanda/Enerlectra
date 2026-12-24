CREATE TABLE public_observations (
  idempotency_key TEXT PRIMARY KEY NOT NULL CHECK(length(idempotency_key) = 64),
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK(media_type = 'application/json'),
  content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
  text TEXT NOT NULL CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 16384)
) STRICT;

CREATE TABLE source_cursor (
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  check_started_at TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  idempotency_key TEXT NOT NULL REFERENCES public_observations(idempotency_key),
  PRIMARY KEY(source_id, url)
) STRICT;

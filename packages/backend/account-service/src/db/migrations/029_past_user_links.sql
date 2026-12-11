-- The paylinks offered to past zk.money users, one per old wallet address. A URL is a bearer
-- secret, so only its AES-256-GCM ciphertext is stored; `fragment_hash` (SHA-256 of the URL's
-- fragment, which holds the link) makes a re-import add nothing, whatever host or query the URL
-- has. `address` is the old wallet address a link went to, null while the link is free. The rows
-- are deleted when the offer ends.
CREATE TABLE IF NOT EXISTS past_user_links (
  id                BIGSERIAL PRIMARY KEY,
  fragment_hash     BYTEA NOT NULL UNIQUE,
  iv                BYTEA NOT NULL,
  ciphertext        BYTEA NOT NULL,
  auth_tag          BYTEA NOT NULL,
  address           BYTEA UNIQUE
);

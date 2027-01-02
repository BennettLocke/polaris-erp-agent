-- Private design archive (SQLite). Never run against the ERP database.
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS object_storage (
  sha256 TEXT PRIMARY KEY, object_key TEXT NOT NULL UNIQUE, url TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0), mime TEXT NOT NULL CHECK(mime='image/png'),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Only a decoded Studio PNG may create a grant. No implicit grants for old objects.
CREATE TABLE IF NOT EXISTS studio_verified_png (
  actor TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('design','proof3d')),
  proof_session TEXT NOT NULL,
  proof_request TEXT NOT NULL,
  object_key TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0),
  width INTEGER NOT NULL CHECK(width>0),
  height INTEGER NOT NULL CHECK(height>0),
  mode TEXT NOT NULL,
  prepared_id TEXT,
  PRIMARY KEY(actor,sha256,purpose,proof_session,proof_request)
);
CREATE TABLE IF NOT EXISTS design_order (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer TEXT NOT NULL,
  customer_id INTEGER CHECK(customer_id > 0),
  publish_group_id TEXT,
  owner TEXT NOT NULL,
  current_version TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','disabled')),
  FOREIGN KEY(id,current_version) REFERENCES design_version(order_id,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS design_latest ON design_order(updated_at DESC,id);
CREATE TABLE IF NOT EXISTS design_version (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES design_order(id),
  seq INTEGER NOT NULL CHECK(seq>0),
  internal_name TEXT NOT NULL,
  title TEXT NOT NULL,
  product_code TEXT NOT NULL,
  box_label TEXT NOT NULL,
  color_label TEXT NOT NULL,
  author TEXT NOT NULL,
  designer TEXT NOT NULL,
  published_at TEXT NOT NULL,
  restored_from TEXT,
  manifest TEXT NOT NULL,
  UNIQUE(order_id,seq), UNIQUE(order_id,id),
  FOREIGN KEY(order_id,restored_from) REFERENCES design_version(order_id,id)
);
CREATE TRIGGER IF NOT EXISTS design_immutable BEFORE UPDATE ON design_version
BEGIN SELECT RAISE(ABORT,'immutable design version'); END;
CREATE TRIGGER IF NOT EXISTS design_keep BEFORE DELETE ON design_version
BEGIN SELECT RAISE(ABORT,'immutable design version'); END;
CREATE TABLE IF NOT EXISTS studio_upload (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  expires INTEGER NOT NULL,
  spec TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_upload_expiry ON studio_upload(expires);
CREATE TABLE IF NOT EXISTS design_batch (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  request_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires INTEGER NOT NULL,
  receipt TEXT,
  UNIQUE(actor,request_id)
);
-- Public links pin issued_version. Publishing another draft never changes a link.
CREATE TABLE IF NOT EXISTS design_share (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES design_order(id),
  issued_version TEXT NOT NULL,
  token_digest BLOB NOT NULL UNIQUE CHECK(length(token_digest)=32),
  token_ciphertext BLOB,
  token_nonce BLOB,
  token_key_version TEXT,
  scope TEXT NOT NULL CHECK(scope IN ('link','recipient')),
  created_by TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  is_permanent INTEGER NOT NULL DEFAULT 0 CHECK(is_permanent IN (0,1)),
  revoked_at INTEGER, revoked_by TEXT,
  CHECK((revoked_at IS NULL)=(revoked_by IS NULL)),
  UNIQUE(created_by,request_id),
  FOREIGN KEY(order_id,issued_version) REFERENCES design_version(order_id,id)
);
CREATE INDEX IF NOT EXISTS design_share_active ON design_share(order_id,revoked_at,expires_at);
CREATE TABLE IF NOT EXISTS design_share_member (
  share_id TEXT NOT NULL REFERENCES design_share(id),
  position INTEGER NOT NULL,
  version_id TEXT NOT NULL REFERENCES design_version(id),
  PRIMARY KEY(share_id,position),
  UNIQUE(share_id,version_id)
);
CREATE TABLE IF NOT EXISTS design_share_grant (
  share_id TEXT NOT NULL REFERENCES design_share(id),
  principal_digest BLOB NOT NULL CHECK(length(principal_digest)=32),
  granted_by TEXT NOT NULL, granted_at INTEGER NOT NULL,
  revoked_by TEXT, revoked_at INTEGER,
  CHECK((revoked_at IS NULL)=(revoked_by IS NULL)),
  PRIMARY KEY(share_id,principal_digest)
);
CREATE TABLE IF NOT EXISTS design_share_event (
  id INTEGER PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES design_share(id),
  action TEXT NOT NULL CHECK(action IN ('create','resolve','deny','revoke','renew','grant','remove')),
  version_id TEXT REFERENCES design_version(id),
  actor_digest BLOB, occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS design_share_history ON design_share_event(share_id,occurred_at);
COMMIT;

CREATE TABLE IF NOT EXISTS design_share_confirmation (
  share_id TEXT PRIMARY KEY REFERENCES design_share(id),
  confirmed_at INTEGER NOT NULL,
  terms_version TEXT,
  terms_accepted INTEGER NOT NULL DEFAULT 0 CHECK(terms_accepted IN (0,1))
);

CREATE TABLE IF NOT EXISTS design_share_first_claim (
  share_id TEXT PRIMARY KEY REFERENCES design_share(id),
  openid_hmac BLOB NOT NULL CHECK(length(openid_hmac)=32),
  claimed_at INTEGER NOT NULL,
  auth_status TEXT NOT NULL DEFAULT 'claimed' CHECK(auth_status IN ('claimed','authorized')),
  authorized_at INTEGER,
  authorized_user_id INTEGER,
  authorized_party_id INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS design_share_audit (
  id INTEGER PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES design_share(id),
  action TEXT NOT NULL CHECK(action IN ('reveal','claim','authorize')),
  actor TEXT,
  detail TEXT,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS design_share_audit_history ON design_share_audit(share_id,occurred_at);

CREATE TABLE IF NOT EXISTS design_internal_approval (
  id TEXT PRIMARY KEY,
  actor_user_id INTEGER NOT NULL,
  actor_name TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  payload_digest TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS design_internal_approval_item (
  approval_id TEXT NOT NULL REFERENCES design_internal_approval(id),
  order_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  PRIMARY KEY (approval_id, order_id, version_id),
  FOREIGN KEY (order_id, version_id) REFERENCES design_version(order_id, id)
);
CREATE INDEX IF NOT EXISTS approval_by_version ON design_internal_approval_item(version_id);
CREATE INDEX IF NOT EXISTS share_by_version ON design_share(issued_version);
CREATE INDEX IF NOT EXISTS member_by_version ON design_share_member(version_id);

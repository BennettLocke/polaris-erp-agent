CREATE TABLE IF NOT EXISTS bag_import_batch (
    id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    owner_id BIGINT UNSIGNED NOT NULL,
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    defaults_json LONGTEXT NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    UNIQUE KEY bag_batch_request (owner_id, request_id),
    KEY bag_batch_owner (owner_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS bag_import_item (
    id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    batch_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    owner_id BIGINT UNSIGNED NOT NULL,
    item_index INT UNSIGNED NOT NULL,
    code VARCHAR(64) NOT NULL,
    reserved_code VARCHAR(64) NULL,
    status VARCHAR(24) NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    generated_revision INT UNSIGNED NULL,
    data_json LONGTEXT NOT NULL,
    error TEXT NULL,
    worker_token VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    lease_until DATETIME NULL,
    cleaned_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    UNIQUE KEY bag_item_reserved_code (reserved_code),
    KEY bag_item_batch (batch_id, item_index),
    KEY bag_item_queue (status, lease_until, created_at),
    KEY bag_item_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

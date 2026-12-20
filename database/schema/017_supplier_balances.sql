-- Apply after 016_supplier_accounts.sql. Monetary movements are append-only.
CREATE TABLE IF NOT EXISTS supplier_balance_entry (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  supplier_id BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(24) NOT NULL,
  business_date DATE NOT NULL,
  delta DECIMAL(20,2) NOT NULL,
  balance_before DECIMAL(20,2) NOT NULL,
  balance_after DECIMAL(20,2) NOT NULL,
  receipt_item_id BIGINT UNSIGNED NULL,
  reversed_entry_id BIGINT UNSIGNED NULL,
  request_key VARCHAR(64) NULL,
  request_hash CHAR(64) NULL,
  method VARCHAR(32) NOT NULL DEFAULT '',
  note VARCHAR(512) NOT NULL,
  actor_id BIGINT UNSIGNED NULL,
  actor_name VARCHAR(180) NOT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uk_balance_request (request_key),
  UNIQUE KEY uk_balance_reversed (reversed_entry_id),
  KEY idx_balance_supplier (supplier_id,id),
  KEY idx_balance_item (receipt_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

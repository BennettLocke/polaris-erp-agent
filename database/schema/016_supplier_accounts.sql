-- MySQL 5.7. Cutover and mutex for sidecar accounting only; never modify inventory.
CREATE TABLE IF NOT EXISTS supplier_account_state (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  historical_through BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS supplier_series (
  series_key VARCHAR(191) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  supplier_id BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME NOT NULL,
  KEY idx_series_party (supplier_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS supplier_price (
  spu_id BIGINT UNSIGNED NOT NULL,
  unit_id BIGINT UNSIGNED NOT NULL,
  sku_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = whole style',
  supplier_id BIGINT UNSIGNED NOT NULL,
  price DECIMAL(16,4) NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (spu_id,unit_id,sku_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS supplier_receipt (
  item_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  supplier_id BIGINT UNSIGNED NULL,
  unit_cost DECIMAL(16,4) NULL,
  amount DECIMAL(18,2) NULL,
  color VARCHAR(255) NOT NULL,
  case_pack DECIMAL(14,3) NULL,
  state VARCHAR(16) NOT NULL COMMENT 'pending, posted, excluded',
  historical TINYINT NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at DATETIME NOT NULL,
  KEY idx_receipt_party (supplier_id,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS supplier_account_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(24) NOT NULL,
  target VARCHAR(191) NOT NULL,
  before_data JSON NULL,
  after_data JSON NOT NULL,
  operator_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_supplier_history (entity,target(80),id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO supplier_account_state(id,historical_through)
SELECT 1,COALESCE(MAX(id),0) FROM stock_document_item;

CREATE TABLE IF NOT EXISTS design_checkout (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  request_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  payload_digest CHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL,
  sales_order_id BIGINT UNSIGNED UNIQUE,
  created_by_user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS design_order_claim (
  design_order_id CHAR(32) NOT NULL,
  design_version_id CHAR(32) NOT NULL,
  checkout_id BIGINT UNSIGNED NOT NULL,
  sales_order_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL,
  PRIMARY KEY (design_order_id, design_version_id),
  FOREIGN KEY (checkout_id) REFERENCES design_checkout(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_design_snapshot (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  checkout_id BIGINT UNSIGNED NOT NULL,
  sales_order_id BIGINT UNSIGNED NOT NULL,
  sales_order_item_id BIGINT UNSIGNED NOT NULL UNIQUE,
  workflow_order_id BIGINT UNSIGNED,
  bag_print_workorder_id BIGINT UNSIGNED,
  design_order_id CHAR(32) NOT NULL,
  design_version_id CHAR(32) NOT NULL,
  confirmation_source VARCHAR(20) NOT NULL,
  confirmation_ref_id VARCHAR(128) NOT NULL,
  artwork_urls_json JSON NOT NULL,
  bag_artwork_url TEXT,
  specs_json JSON NOT NULL,
  making_params_json JSON,
  created_by_user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (checkout_id) REFERENCES design_checkout(id),
  FOREIGN KEY (design_order_id, design_version_id)
    REFERENCES design_order_claim(design_order_id, design_version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

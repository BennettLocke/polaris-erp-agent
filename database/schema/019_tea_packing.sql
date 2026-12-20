-- MySQL 5.7+. Keep tea work separate from gift production, sales and stock.
CREATE TABLE IF NOT EXISTS tea_packing_order (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_no VARCHAR(32) NOT NULL,
  request_id VARCHAR(64) NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  status VARCHAR(16) NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  bag_source VARCHAR(12) NOT NULL,
  box_source VARCHAR(12) NOT NULL,
  search_text TEXT NOT NULL,
  details JSON NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  queued_at DATETIME NULL,
  completed_at DATETIME NULL,
  completed_by BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_tea_code (order_no),
  UNIQUE KEY uq_tea_request (created_by,request_id),
  KEY ix_tea_queue (status,queued_at,id),
  KEY ix_tea_customer (customer_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tea_packing_event (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  revision INT UNSIGNED NOT NULL,
  action VARCHAR(20) NOT NULL,
  operator_id BIGINT UNSIGNED NOT NULL,
  operator_name VARCHAR(128) NOT NULL,
  created_at DATETIME NOT NULL,
  reason VARCHAR(300) NOT NULL DEFAULT '',
  snapshot JSON NOT NULL,
  UNIQUE KEY uq_tea_event (order_id,revision),
  CONSTRAINT fk_tea_event FOREIGN KEY (order_id) REFERENCES tea_packing_order(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Compressed photos are private and versioned with the order, not public product media.
CREATE TABLE IF NOT EXISTS tea_packing_photo (
  photo_id CHAR(32) NOT NULL PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  image_data MEDIUMBLOB NOT NULL,
  KEY ix_tea_photo_order (order_id),
  CONSTRAINT fk_tea_photo FOREIGN KEY (order_id) REFERENCES tea_packing_order(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE product_spu
  ADD COLUMN length_mm DECIMAL(9,2) NULL,
  ADD COLUMN width_mm DECIMAL(9,2) NULL,
  ADD COLUMN height_mm DECIMAL(9,2) NULL;

CREATE TABLE IF NOT EXISTS gift_import_task (
 id CHAR(32) NOT NULL PRIMARY KEY,
 owner_id BIGINT NOT NULL,
 digest CHAR(64) NOT NULL,
 status VARCHAR(20) NOT NULL,
 revision INT NOT NULL DEFAULT 1,
 batch_order INT NOT NULL DEFAULT 0,
 data JSON NOT NULL,
 error VARCHAR(512) DEFAULT NULL,
 spu_id BIGINT DEFAULT NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 expires_at DATETIME NOT NULL,
 cleaned TINYINT NOT NULL DEFAULT 0,
 KEY queue_idx(status,created_at),
 KEY owner_idx(owner_id,expires_at),
 KEY source_idx(digest,spu_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

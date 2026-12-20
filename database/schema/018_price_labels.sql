-- Independent of the sales queue: legacy agents must never claim label jobs.
CREATE TABLE IF NOT EXISTS price_label_station (
 id INT PRIMARY KEY, templates_json TEXT NULL, revision INT NOT NULL DEFAULT 0,
 token_hash CHAR(64) NULL, device VARCHAR(180) NULL, heartbeat BIGINT NOT NULL DEFAULT 0,
 updated_by BIGINT NULL, updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO price_label_station(id) VALUES (1);

CREATE TABLE IF NOT EXISTS price_label_batch (
 id CHAR(36) PRIMARY KEY, operator_id BIGINT NOT NULL, operator_name VARCHAR(128) NOT NULL,
 created_at DATETIME NOT NULL, device VARCHAR(180) NOT NULL, template_json TEXT NOT NULL,
 purpose VARCHAR(16) NOT NULL, request_hash CHAR(64) NOT NULL, source_line BIGINT NULL,
 reason VARCHAR(120) NOT NULL DEFAULT '', cancelled_by BIGINT NULL, cancelled_at DATETIME NULL,
 KEY idx_label_time(created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS price_label_line (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, batch_id CHAR(36) NOT NULL, sku_id BIGINT NOT NULL,
 sku_json TEXT NOT NULL, copies INT NOT NULL, image MEDIUMBLOB NOT NULL,
 state VARCHAR(16) NOT NULL DEFAULT 'pending', claim_id CHAR(36) NULL,
 claimed_at BIGINT NULL, finished_at DATETIME NULL, message VARCHAR(250) NOT NULL DEFAULT '',
 UNIQUE KEY uq_label_line(batch_id,sku_id), KEY idx_label_claim(state,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

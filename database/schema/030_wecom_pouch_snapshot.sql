CREATE TABLE IF NOT EXISTS wecom_pouch_snapshot (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    spu_id BIGINT UNSIGNED NOT NULL,
    actor_id VARCHAR(160) NOT NULL,
    sku_states JSON NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    restored_at DATETIME NULL,
    restored_by VARCHAR(160) NULL,
    KEY idx_wecom_pouch_latest (spu_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

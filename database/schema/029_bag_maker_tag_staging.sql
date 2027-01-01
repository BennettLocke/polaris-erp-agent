CREATE TABLE IF NOT EXISTS bag_maker_tag_staging (
    spu_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    status VARCHAR(12) NOT NULL,
    supplier_id BIGINT UNSIGNED NULL,
    supplier_label VARCHAR(64) NOT NULL,
    base_supplier_id BIGINT UNSIGNED NULL,
    revision CHAR(32) NOT NULL,
    updated_by BIGINT UNSIGNED NOT NULL,
    updated_at DATETIME NOT NULL,
    applied_by BIGINT UNSIGNED NULL,
    applied_at DATETIME NULL,
    audit_snapshot JSON NOT NULL,
    CHECK ((status='pending' AND supplier_id IS NULL) OR
           (status IN ('tagged','applied') AND supplier_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

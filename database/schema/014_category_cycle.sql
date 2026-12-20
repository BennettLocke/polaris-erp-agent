CREATE TABLE IF NOT EXISTS mini_category_cycle_config (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    enabled TINYINT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB;
INSERT IGNORE INTO mini_category_cycle_config (id,enabled) VALUES (1,1);

CREATE TABLE IF NOT EXISTS mini_category_cycle (
    category_id BIGINT UNSIGNED NOT NULL,
    slot INT UNSIGNED NOT NULL,
    order_json JSON NOT NULL,
    first_spu BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (category_id,slot),
    KEY firsts (category_id,first_spu,slot)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS mini_category_view (
    category_id BIGINT UNSIGNED NOT NULL,
    slot INT UNSIGNED NOT NULL,
    spu_id BIGINT UNSIGNED NOT NULL,
    visitor BINARY(16) NOT NULL,
    seen TINYINT UNSIGNED NOT NULL DEFAULT 0,
    top_six TINYINT UNSIGNED NOT NULL DEFAULT 0,
    top_one TINYINT UNSIGNED NOT NULL DEFAULT 0,
    clicked TINYINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (category_id,slot,spu_id,visitor),
    KEY expiry (slot)
) ENGINE=InnoDB;

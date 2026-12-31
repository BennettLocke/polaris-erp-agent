CREATE TABLE IF NOT EXISTS foil_swatch (
    code VARCHAR(64) NOT NULL PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    base_hex CHAR(7) NOT NULL,
    metalness DOUBLE NOT NULL CHECK (metalness BETWEEN 0 AND 1),
    roughness DOUBLE NOT NULL CHECK (roughness BETWEEN 0 AND 1),
    clearcoat DOUBLE NOT NULL CHECK (clearcoat BETWEEN 0 AND 1),
    holo_intensity DOUBLE NOT NULL CHECK (holo_intensity BETWEEN 0 AND 1),
    enabled TINYINT NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    sort_order INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CHECK (code REGEXP '^[a-z][a-z0-9_]{0,63}$'),
    CHECK (base_hex REGEXP '^#[0-9A-Fa-f]{6}$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

INSERT INTO foil_swatch
    (code, name, base_hex, metalness, roughness, clearcoat, holo_intensity, enabled, sort_order)
VALUES
    ('matte_gold', '哑金', '#D4AF5A', 0.88, 0.34, 0.15, 0.00, 1, 10),
    ('gloss_gold', '亮金', '#E8C358', 0.96, 0.14, 0.45, 0.00, 1, 20),
    ('red_gold', '红金', '#C9473A', 0.92, 0.20, 0.35, 0.00, 1, 30),
    ('silver', '烫银', '#DCE2E8', 0.95, 0.18, 0.35, 0.00, 1, 40),
    ('holo_silver', '镭射银', '#E2E8F0', 0.96, 0.14, 0.50, 0.85, 1, 50),
    ('black_gold', '烫黑金', '#24272E', 0.90, 0.22, 0.40, 0.00, 1, 60)
ON DUPLICATE KEY UPDATE code=code;

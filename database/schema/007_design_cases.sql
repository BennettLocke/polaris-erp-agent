CREATE TABLE IF NOT EXISTS design_case_category (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL UNIQUE,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO design_case_category (name,sort_order)
SELECT seed.name, seed.priority FROM (
  SELECT '大红袍礼盒' AS name, 10 AS priority UNION ALL
  SELECT '水仙礼盒',20 UNION ALL SELECT '肉桂礼盒',30 UNION ALL SELECT '新年礼盒',40
) seed WHERE NOT EXISTS (SELECT 1 FROM design_case_category);

CREATE TABLE IF NOT EXISTS design_case_asset (
  id CHAR(32) CHARACTER SET ascii NOT NULL PRIMARY KEY,
  owner_id BIGINT UNSIGNED NOT NULL,
  state ENUM('uploading','draft','bound','garbage') NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_case_cleanup (state, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS design_case (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(120) NOT NULL,
  asset_id CHAR(32) CHARACTER SET ascii NOT NULL UNIQUE,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_case_category (category_id,id),
  FOREIGN KEY (category_id) REFERENCES design_case_category(id),
  FOREIGN KEY (asset_id) REFERENCES design_case_asset(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

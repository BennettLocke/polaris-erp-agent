-- Replayed by the schema deployer. Existing accounts remain unbound.
SET @sidebar_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
          AND table_name='auth_user' AND column_name='wecom_userid'),
  'DO 0',
  'ALTER TABLE auth_user ADD COLUMN wecom_userid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL'
);
PREPARE sidebar_stmt FROM @sidebar_ddl;
EXECUTE sidebar_stmt;
DEALLOCATE PREPARE sidebar_stmt;

SET @sidebar_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
          AND table_name='auth_user' AND index_name='uk_auth_wecom_userid'),
  'DO 0',
  'ALTER TABLE auth_user ADD UNIQUE KEY uk_auth_wecom_userid (wecom_userid)'
);
PREPARE sidebar_stmt FROM @sidebar_ddl;
EXECUTE sidebar_stmt;
DEALLOCATE PREPARE sidebar_stmt;

CREATE TABLE IF NOT EXISTS sales_order_share (
    public_no CHAR(16) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    sales_order_id BIGINT UNSIGNED NOT NULL,
    token_digest CHAR(64) NOT NULL UNIQUE,
    content_hash CHAR(64) NOT NULL,
    issued_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at DATETIME NULL,
    invalidated_at DATETIME NULL,
    KEY idx_sales_share_order (sales_order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

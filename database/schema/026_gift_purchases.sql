-- MySQL 5.7+. Add all document fields together. Existing documents keep NULLs.
SET @gift_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
          AND table_name='stock_document' AND column_name='gift_request_id'),
  'SELECT 1',
  'ALTER TABLE stock_document
     ADD COLUMN gift_request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
     ADD COLUMN gift_request_hash CHAR(64) NULL,
     ADD COLUMN total_amount DECIMAL(18,2) NULL,
     ADD COLUMN canceled_by_user_id BIGINT UNSIGNED NULL,
     ADD COLUMN cancel_reason VARCHAR(500) NULL,
     ADD UNIQUE KEY uk_gift_split (gift_request_id,related_party_id,warehouse_id)'
);
PREPARE gift_stmt FROM @gift_ddl;
EXECUTE gift_stmt;
DEALLOCATE PREPARE gift_stmt;

SET @gift_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
          AND table_name='stock_document_item' AND column_name='unit_cost'
          AND data_type='decimal' AND numeric_scale<4 AND numeric_precision-numeric_scale<=12),
  'ALTER TABLE stock_document_item MODIFY COLUMN unit_cost DECIMAL(16,4) NULL',
  'SELECT 1'
);
PREPARE gift_stmt FROM @gift_ddl;
EXECUTE gift_stmt;
DEALLOCATE PREPARE gift_stmt;

SET @gift_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
          AND table_name='product_sku' AND column_name='cost_price'
          AND data_type='decimal' AND numeric_scale<4 AND numeric_precision-numeric_scale<=12),
  'ALTER TABLE product_sku MODIFY COLUMN cost_price DECIMAL(16,4) NULL',
  'SELECT 1'
);
PREPARE gift_stmt FROM @gift_ddl;
EXECUTE gift_stmt;
DEALLOCATE PREPARE gift_stmt;

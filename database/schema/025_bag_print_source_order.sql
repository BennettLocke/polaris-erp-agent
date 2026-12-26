-- The schema deployer replays every file. Add the column and unique key atomically.
SET @bag_source_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
          AND table_name = 'bag_print_workorders' AND column_name = 'source_workflow_order_id'),
  'DO 0',
  'ALTER TABLE bag_print_workorders ADD COLUMN source_workflow_order_id BIGINT NULL UNIQUE'
);
PREPARE bag_source_stmt FROM @bag_source_ddl;
EXECUTE bag_source_stmt;
DEALLOCATE PREPARE bag_source_stmt;

ALTER TABLE design_case_category
  ADD COLUMN parent_id BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER name,
  DROP INDEX name,
  ADD UNIQUE KEY uq_case_parent_name (parent_id,name);

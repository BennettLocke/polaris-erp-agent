ALTER TABLE design_case
  ADD COLUMN weight SMALLINT UNSIGNED NOT NULL DEFAULT 10,
  ADD INDEX ix_case_weight (weight, id);

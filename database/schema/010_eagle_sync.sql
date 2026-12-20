ALTER TABLE design_case
  ADD COLUMN eagle_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN eagle_version INT UNSIGNED NOT NULL DEFAULT 0,
  ADD UNIQUE KEY uq_case_eagle (eagle_key);

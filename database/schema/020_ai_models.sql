-- Dedicated connections for the design assistant. Never store credentials in general settings.
CREATE TABLE IF NOT EXISTS ai_model_connection (
    provider VARCHAR(24) NOT NULL PRIMARY KEY,
    encrypted_key VARBINARY(2048) NULL,
    model_id VARCHAR(128) NOT NULL DEFAULT '',
    revision INT UNSIGNED NOT NULL DEFAULT 0,
    updated_at DATETIME NULL,
    updated_by BIGINT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO ai_model_connection (provider) VALUES ('ark'), ('mediakit');

CREATE TABLE IF NOT EXISTS ai_model_event (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    provider VARCHAR(24) NOT NULL,
    revision INT UNSIGNED NOT NULL,
    operation VARCHAR(24) NOT NULL,
    outcome VARCHAR(24) NOT NULL,
    actor_id BIGINT UNSIGNED NOT NULL,
    actor_name VARCHAR(160) NOT NULL,
    created_at DATETIME NOT NULL,
    KEY ix_ai_model_event (provider,revision,operation,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

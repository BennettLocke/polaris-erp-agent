-- User's last label destination is independent of the shared sales default.
CREATE TABLE IF NOT EXISTS price_label_preference (
 user_id BIGINT PRIMARY KEY, terminal_id BIGINT NOT NULL, updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 1 = existing sjAutoPrint. No change to any existing queue, token or template.
CREATE TABLE IF NOT EXISTS print_terminal (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(60) NOT NULL,
 machine VARCHAR(128) NOT NULL DEFAULT '', sales VARCHAR(180) NOT NULL DEFAULT '',
 label VARCHAR(180) NOT NULL DEFAULT '', heartbeat BIGINT NOT NULL DEFAULT 0,
 code_hash CHAR(64) UNIQUE, expires BIGINT NOT NULL DEFAULT 0, token_hash CHAR(64) UNIQUE,
 revoked TINYINT NOT NULL DEFAULT 0, updated_by BIGINT NOT NULL, updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO print_terminal(id,name,updated_by,updated_at)
 VALUES(1,'原打印中心',0,NOW());

CREATE TABLE IF NOT EXISTS print_preferences (
 id INT PRIMARY KEY, sales_id BIGINT NOT NULL DEFAULT 1, label_id BIGINT NOT NULL DEFAULT 1,
 revision INT NOT NULL DEFAULT 0, updated_by BIGINT NULL, updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO print_preferences(id) VALUES(1);

CREATE TABLE IF NOT EXISTS print_dispatch (
 id BIGINT PRIMARY KEY AUTO_INCREMENT, terminal_id BIGINT NOT NULL, terminal_name VARCHAR(60) NOT NULL,
 kind VARCHAR(8) NOT NULL, device VARCHAR(180) NOT NULL, operator_id BIGINT NOT NULL,
 sales_job BIGINT UNIQUE, label_line BIGINT UNIQUE, state VARCHAR(16) NOT NULL DEFAULT 'pending',
 claim_id CHAR(36) NULL, claimed_at BIGINT NULL, message VARCHAR(250) NOT NULL DEFAULT '',
 created_at DATETIME NOT NULL, finished_at DATETIME NULL,
 KEY idx_print_target(terminal_id,state,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

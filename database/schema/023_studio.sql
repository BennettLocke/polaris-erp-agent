CREATE TABLE IF NOT EXISTS studio_session (
    id CHAR(32) PRIMARY KEY,
    user_id BIGINT NOT NULL,
    device_id CHAR(32) NOT NULL,
    device_name VARCHAR(80) NOT NULL,
    access_digest CHAR(64) NOT NULL UNIQUE,
    refresh_digest CHAR(64) NOT NULL UNIQUE,
    credential_stamp CHAR(64) NOT NULL,
    last_seen BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    revoked BIGINT NULL,
    INDEX studio_session_by_user (user_id,device_id),
    INDEX studio_session_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS studio_activity (
    id CHAR(32) PRIMARY KEY,
    session_id CHAR(32) NOT NULL,
    user_id BIGINT NOT NULL,
    operator_name VARCHAR(128) NOT NULL,
    device_id CHAR(32) NOT NULL,
    action VARCHAR(24) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    version VARCHAR(32) NOT NULL,
    created_at BIGINT NOT NULL,
    INDEX studio_activity_by_user (user_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

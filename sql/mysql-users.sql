-- Run this in the MySQL schema referenced by MYSQL_URL.
-- Password hashes must be generated with Argon2id by the application/admin tooling.

CREATE TABLE users (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_name VARCHAR(100) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('user', 'admin', 'operator') NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    gender VARCHAR(50) NULL,
    position VARCHAR(150) NULL,
    dob DATE NULL,
    access_tabs TEXT NOT NULL,
    download_allowed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_users_user_name (user_name),
    KEY idx_users_login (user_name, role, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Example only. Generate password_hash with the Node.js argon2 package; do not store plain passwords.
-- INSERT INTO users (user_name, password_hash, role, access_tabs, download_allowed)
-- VALUES ('operator1', '$argon2id$...', 'operator', 'BF-1,BF-2', TRUE);

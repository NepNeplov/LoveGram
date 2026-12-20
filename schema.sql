-- LoveGram Database Schema
-- Run: psql -U postgres -f schema.sql
-- Or: CREATE DATABASE lovegram; then \i schema.sql

CREATE DATABASE lovegram;
\c lovegram;

-- ══════════════════════════════════════
--  USERS
-- ══════════════════════════════════════
CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    username      VARCHAR(50)  UNIQUE NOT NULL,
    email         VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(128) NOT NULL,
    salt          VARCHAR(64)  NOT NULL,
    display_name  VARCHAR(100),
    avatar_url    TEXT,
    bio           VARCHAR(255) DEFAULT '',
    profile_visibility VARCHAR(16) DEFAULT 'everyone',
    avatar_visibility  VARCHAR(16) DEFAULT 'everyone',
    stories_visibility VARCHAR(16) DEFAULT 'followers',
    online_visibility  VARCHAR(16) DEFAULT 'everyone',
    message_privacy    VARCHAR(16) DEFAULT 'everyone',
    comments_privacy   VARCHAR(16) DEFAULT 'everyone',
    allow_search       BOOLEAN DEFAULT TRUE,
    is_bot        BOOLEAN DEFAULT FALSE,
    status        VARCHAR(10)  DEFAULT 'offline',
    last_seen     BIGINT,
    email_verified BOOLEAN DEFAULT FALSE,
    verify_token   VARCHAR(64),
    reset_token    VARCHAR(64),
    reset_expires  BIGINT,
    created_at    BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    last_login    BIGINT
);

-- ══════════════════════════════════════
--  SESSIONS
-- ══════════════════════════════════════
CREATE TABLE IF NOT EXISTS sessions (
    token      VARCHAR(64) PRIMARY KEY,
    user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username   VARCHAR(50) NOT NULL,
    created_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    expires_at BIGINT NOT NULL
);

-- ══════════════════════════════════════
--  CONVERSATIONS  (direct 1:1 or group)
-- ══════════════════════════════════════
CREATE TABLE IF NOT EXISTS conversations (
    id              VARCHAR(32) PRIMARY KEY,
    type            VARCHAR(10) NOT NULL CHECK (type IN ('direct','group')),
    title           VARCHAR(255),
    avatar_url      TEXT,
    is_bot_chat     BOOLEAN DEFAULT FALSE,
    archived_at     BIGINT,
    pinned_message_id VARCHAR(32),
    pinned_at       BIGINT,
    created_by      INT REFERENCES users(id) ON DELETE SET NULL,
    created_at      BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    last_message_at BIGINT
);

-- ══════════════════════════════════════
--  CONVERSATION MEMBERS
-- ══════════════════════════════════════
CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id VARCHAR(32) NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id         INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role            VARCHAR(10) NOT NULL DEFAULT 'member', -- owner | admin | member
    joined_at       BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    last_read_at    BIGINT DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id)
);

-- ══════════════════════════════════════
--  MESSAGES
-- ══════════════════════════════════════
CREATE TABLE IF NOT EXISTS messages (
    id              VARCHAR(32) PRIMARY KEY,
    conversation_id VARCHAR(32) NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id       INT REFERENCES users(id) ON DELETE SET NULL,
    type            VARCHAR(10) NOT NULL DEFAULT 'text', -- text | image | file | system
    content         TEXT,
    file_url        TEXT,
    file_name       TEXT,
    file_size       INT,
    reply_to_id     VARCHAR(32),
    edited_at       BIGINT,
    deleted_at      BIGINT,
    created_at      BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000
);

CREATE TABLE IF NOT EXISTS message_reactions (
    message_id VARCHAR(32) NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reaction   VARCHAR(16) NOT NULL,
    created_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
    PRIMARY KEY (message_id, user_id, reaction)
);

-- ══════════════════════════════════════
--  INDEXES
-- ══════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_members_user     ON conversation_members(user_id);
CREATE INDEX IF NOT EXISTS idx_members_conv      ON conversation_members(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv     ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_msg_reactions_msg ON message_reactions(message_id);
CREATE INDEX IF NOT EXISTS idx_conversations_lm  ON conversations(last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_exp      ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_users_email       ON users(email);

-- ══════════════════════════════════════
--  CLEANUP FUNCTION (cron: daily)
-- ══════════════════════════════════════
CREATE OR REPLACE FUNCTION cleanup_expired()
RETURNS void AS $$
BEGIN
  DELETE FROM sessions WHERE expires_at < EXTRACT(EPOCH FROM NOW()) * 1000;
END;
$$ LANGUAGE plpgsql;

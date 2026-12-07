ALTER TABLE messages ADD COLUMN attachment_json TEXT;
ALTER TABLE group_messages ADD COLUMN attachment_json TEXT;

CREATE TABLE direct_message_files (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  file_name  TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  data       BLOB NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE group_message_files (
  message_id INTEGER PRIMARY KEY REFERENCES group_messages(id) ON DELETE CASCADE,
  file_name  TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  data       BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
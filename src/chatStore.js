const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const RETENTION_DAYS = 60;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const dir = process.env.DATA_DIR || path.join(__dirname, "..", "data");
fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(dir, "chat.db"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
  );
  CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages (channel_id, id);
  CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at);
`);

const selectRecent = db.prepare("SELECT role, content FROM messages WHERE channel_id = ? ORDER BY id DESC LIMIT ?");
const insert = db.prepare("INSERT INTO messages (channel_id, role, content) VALUES (?, ?, ?)");
const deleteOlderThan = db.prepare("DELETE FROM messages WHERE created_at < CAST(strftime('%s','now') AS INTEGER) - ?");

// 回傳 Gemini 格式的歷史（{ role, parts }），且第一則一定是 user
function load(channelId, limit = 20) {
  const rows = selectRecent.all(channelId, limit).reverse();
  while (rows.length > 0 && rows[0].role !== "user") rows.shift();
  return rows.map((row) => ({ role: row.role, parts: [{ text: row.content }] }));
}

// 寫入失敗只記錄，不影響機器人回覆
function append(channelId, entries) {
  try {
    db.transaction(() => {
      for (const entry of entries) insert.run(channelId, entry.role, entry.parts[0].text);
    })();
  } catch (error) {
    console.error("[chatStore] 寫入失敗:", error.message);
  }
}

function cleanup(retentionDays = RETENTION_DAYS) {
  try {
    const { changes } = deleteOlderThan.run(retentionDays * 24 * 60 * 60);
    if (changes > 0) console.log(`[chatStore] 已清除 ${changes} 則超過 ${retentionDays} 天的訊息`);
    return changes;
  } catch (error) {
    console.error("[chatStore] 清理失敗:", error.message);
    return 0;
  }
}

cleanup();
setInterval(cleanup, CLEANUP_INTERVAL_MS).unref();

module.exports = { load, append, cleanup };

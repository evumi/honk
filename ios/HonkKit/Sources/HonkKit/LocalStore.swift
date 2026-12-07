import Foundation
import SQLite3

/// A message as kept on the device.
public struct StoredMessage: Codable, Equatable, Sendable {
    public var id: Int64
    public var botID: String
    public var title: String
    public var body: String
    public var html: String
    public var data: String
    public var level: String
    public var group: String
    public var url: String
    public var copy: String
    public var icon: String
    public var open: String
    public var image: String
    public var parseMode: String
    public var silent: Bool
    public var collapseID: String
    /// The sender let the card's `request()` reach the bot.
    public var allowQueries: Bool = false
    public var date: Int64
    public var read: Bool
    public var starred: Bool = false
}

/// One row of the chat list: a bot with its latest message and unread count.
public struct ChatSummary: Codable, Equatable, Sendable {
    public var bot: Bot
    public var muted: Bool
    public var pinned: Bool
    public var last: StoredMessage?
    public var unread: Int
    /// Unix milliseconds until which the bot is snoozed; 0 when not snoozed.
    public var mutedUntil: Int64 = 0
}

/// Device-local quiet hours (night Do Not Disturb).
public struct QuietHours: Codable, Equatable, Sendable {
    public var enabled: Bool
    /// Start time as minutes since midnight in local time (0...1439).
    public var start: Int
    /// End time as minutes since midnight in local time (0...1439).
    public var end: Int
    /// Whether `timeSensitive` notifications still break through during quiet hours.
    public var allowTimeSensitive: Bool

    public init(enabled: Bool = false, start: Int = 23 * 60, end: Int = 8 * 60, allowTimeSensitive: Bool = true) {
        self.enabled = enabled
        self.start = ((start % 1440) + 1440) % 1440
        self.end = ((end % 1440) + 1440) % 1440
        self.allowTimeSensitive = allowTimeSensitive
    }

    public func isActive(minuteOfDay: Int) -> Bool {
        let s = ((start % 1440) + 1440) % 1440
        let e = ((end % 1440) + 1440) % 1440
        guard enabled, s != e else { return false }
        let m = ((minuteOfDay % 1440) + 1440) % 1440
        if s < e { return m >= s && m < e }
        return m >= s || m < e
    }

    public func isActive(at date: Date = Date(), calendar: Calendar = .autoupdatingCurrent) -> Bool {
        let comps = calendar.dateComponents([.hour, .minute], from: date)
        return isActive(minuteOfDay: (comps.hour ?? 0) * 60 + (comps.minute ?? 0))
    }
}

/// What applying a queued item changed.
public struct ApplyResult: Equatable, Sendable {
    /// The message the item created or changed, if it is still stored.
    public var message: StoredMessage?
    /// Delivered notifications that no longer have a message: remove them.
    public var staleNotificationIDs: [String] = []
}

public enum StoreError: Error {
    case sqlite(String)
}

/// The device's SQLite database. The app and the Notification Service
/// Extension open the same file in the App Group container; WAL mode and a
/// busy timeout let the two processes share it.
public final class LocalStore: @unchecked Sendable {
    private var db: OpaquePointer?
    private let lock = NSLock()
    private var ftsEnabled = false
    private var ftsUnavailable = false

    public init(path: String, enableFTS: Bool = true) throws {
        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        guard sqlite3_open_v2(path, &handle, flags, nil) == SQLITE_OK else {
            let msg = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "open failed"
            sqlite3_close(handle)
            throw StoreError.sqlite(msg)
        }
        db = handle
        sqlite3_busy_timeout(db, 5000)
        try exec("PRAGMA journal_mode = WAL")
        try exec("PRAGMA foreign_keys = ON")
        try migrate(enableFTS: enableFTS)
    }

    /// Opens the store in an App Group container.
    public convenience init(appGroup: String, enableFTS: Bool = true) throws {
        guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            throw StoreError.sqlite("no container for app group \(appGroup)")
        }
        try self.init(path: dir.appendingPathComponent("honk.sqlite").path, enableFTS: enableFTS)
    }

    deinit { sqlite3_close(db) }

    private func migrate(enableFTS: Bool) throws {
        try migrateV1()
        try migrateV2()
        try migrateSendOptions()
        try migrateWidgetQueries()
        try migratePlaceholder()
        try migrateEncrypted()
        try migrateIndexes()
        try migrateSnoozeAndStar()
        if enableFTS { ensureFTS() }
    }

    private func migrateV1() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 1 else { return }
        // The app and the extension may open a new file at the same moment:
        // read the version again under the write lock, so the second waits for
        // the first and then finds the tables already there.
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 1 else { return }
            try exec("""
            CREATE TABLE bots (
              id            INTEGER PRIMARY KEY,
              name          TEXT NOT NULL,
              avatar        TEXT NOT NULL DEFAULT '',
              default_level TEXT NOT NULL DEFAULT 'active',
              muted         INTEGER NOT NULL DEFAULT 0,
              pinned        INTEGER NOT NULL DEFAULT 0,
              created_at    INTEGER NOT NULL DEFAULT 0,
              updated_at    INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE messages (
              id          INTEGER PRIMARY KEY,         -- the gateway's message id
              bot_id      INTEGER NOT NULL,
              title       TEXT NOT NULL DEFAULT '',
              body        TEXT NOT NULL DEFAULT '',
              html        TEXT NOT NULL DEFAULT '',
              data        TEXT NOT NULL DEFAULT '',
              level       TEXT NOT NULL DEFAULT '',
              group_key   TEXT NOT NULL DEFAULT '',
              url         TEXT NOT NULL DEFAULT '',
              copy_text   TEXT NOT NULL DEFAULT '',
              icon        TEXT NOT NULL DEFAULT '',
              collapse_id TEXT NOT NULL DEFAULT '',
              date        INTEGER NOT NULL,
              read        INTEGER NOT NULL DEFAULT 0,
              notif_id    TEXT                         -- the delivered notification's request identifier
            );
            CREATE INDEX messages_bot ON messages(bot_id, id);
            CREATE INDEX messages_collapse ON messages(bot_id, collapse_id) WHERE collapse_id <> '';
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            PRAGMA user_version = 1;
            """)
        }
    }

    /// v2: bot ids are short strings. Rebuilds both tables with TEXT bot ids
    /// (an INTEGER column would turn "123" back into a number); the integer ids
    /// already stored become their decimal text until the gateway's list
    /// renames them (`renameBot`).
    private func migrateV2() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 2 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 2 else { return }
            try exec("""
            CREATE TABLE bots_v2 (
              id            TEXT PRIMARY KEY,
              name          TEXT NOT NULL,
              avatar        TEXT NOT NULL DEFAULT '',
              default_level TEXT NOT NULL DEFAULT 'active',
              muted         INTEGER NOT NULL DEFAULT 0,
              pinned        INTEGER NOT NULL DEFAULT 0,
              created_at    INTEGER NOT NULL DEFAULT 0,
              updated_at    INTEGER NOT NULL DEFAULT 0
            );
            INSERT INTO bots_v2 SELECT CAST(id AS TEXT), name, avatar, default_level, muted, pinned, created_at, updated_at FROM bots;
            DROP TABLE bots;
            ALTER TABLE bots_v2 RENAME TO bots;
            CREATE TABLE messages_v2 (
              id          INTEGER PRIMARY KEY,         -- the gateway's message id
              bot_id      TEXT NOT NULL,
              title       TEXT NOT NULL DEFAULT '',
              body        TEXT NOT NULL DEFAULT '',
              html        TEXT NOT NULL DEFAULT '',
              data        TEXT NOT NULL DEFAULT '',
              level       TEXT NOT NULL DEFAULT '',
              group_key   TEXT NOT NULL DEFAULT '',
              url         TEXT NOT NULL DEFAULT '',
              copy_text   TEXT NOT NULL DEFAULT '',
              icon        TEXT NOT NULL DEFAULT '',
              collapse_id TEXT NOT NULL DEFAULT '',
              date        INTEGER NOT NULL,
              read        INTEGER NOT NULL DEFAULT 0,
              notif_id    TEXT
            );
            INSERT INTO messages_v2 SELECT id, CAST(bot_id AS TEXT), title, body, html, data, level, group_key, url,
              copy_text, icon, collapse_id, date, read, notif_id FROM messages;
            DROP TABLE messages;
            ALTER TABLE messages_v2 RENAME TO messages;
            CREATE INDEX messages_bot ON messages(bot_id, id);
            CREATE INDEX messages_collapse ON messages(bot_id, collapse_id) WHERE collapse_id <> '';
            PRAGMA user_version = 2;
            """)
        }
    }

    /// v3: the sendMessage options open, image, parse_mode and silent (the
    /// gateway's migrateSendOptions has the same columns).
    private func migrateSendOptions() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 3 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 3 else { return }
            try exec("""
            ALTER TABLE messages ADD COLUMN open_mode TEXT NOT NULL DEFAULT '';
            ALTER TABLE messages ADD COLUMN image TEXT NOT NULL DEFAULT '';
            ALTER TABLE messages ADD COLUMN parse_mode TEXT NOT NULL DEFAULT '';
            ALTER TABLE messages ADD COLUMN silent INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version = 3;
            """)
        }
    }

    /// v4: whether a message's card may query its bot (`allow_queries`).
    private func migrateWidgetQueries() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 4 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 4 else { return }
            try exec("""
            ALTER TABLE messages ADD COLUMN allow_queries INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version = 4;
            """)
        }
    }

    /// v5: whether a message is the stand-in for one that could not be decrypted, so real content can replace it.
    private func migratePlaceholder() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 5 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 5 else { return }
            try exec("""
            ALTER TABLE messages ADD COLUMN placeholder INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version = 5;
            """)
        }
    }

    /// v6: whether the gateway lists a bot as end-to-end encrypted (the app shows "waiting for the key" when the
    /// flag is on and this device has no key yet).
    private func migrateEncrypted() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 6 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 6 else { return }
            try exec("""
            ALTER TABLE bots ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
            PRAGMA user_version = 6;
            """)
        }
    }

    /// v7: partial index for unread counts / markRead, and date index for retention pruning.
    private func migrateIndexes() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 7 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 7 else { return }
            try exec("""
            CREATE INDEX IF NOT EXISTS messages_unread ON messages(bot_id) WHERE read = 0;
            CREATE INDEX IF NOT EXISTS messages_date ON messages(date);
            PRAGMA user_version = 7;
            """)
        }
    }

    /// v8: temporary bot snooze (`bots.muted_until`) and starred messages (`messages.starred`).
    private func migrateSnoozeAndStar() throws {
        guard try scalar("PRAGMA user_version") ?? 0 < 8 else { return }
        try transaction {
            guard try scalar("PRAGMA user_version") ?? 0 < 8 else { return }
            let botColumns = Set(try query("PRAGMA table_info(bots)") { $0.text(1) ?? "" })
            if !botColumns.contains("muted_until") {
                try exec("ALTER TABLE bots ADD COLUMN muted_until INTEGER NOT NULL DEFAULT 0;")
            }
            let msgColumns = Set(try query("PRAGMA table_info(messages)") { $0.text(1) ?? "" })
            if !msgColumns.contains("starred") {
                try exec("ALTER TABLE messages ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;")
            }
            try exec("""
            CREATE INDEX IF NOT EXISTS messages_starred ON messages(id) WHERE starred = 1;
            PRAGMA user_version = 8;
            """)
        }
    }

    /// Sets up external-content FTS5 trigram search when this SQLite build supports it;
    /// builds without FTS5/trigram fall back cleanly to LIKE.
    private func ensureFTS() {
        do {
            if try scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'") != nil {
                _ = try query("SELECT rowid FROM messages_fts LIMIT 0") { $0.int(0) }
                ftsEnabled = true
                return
            }
            try transaction {
                if try scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'") == nil {
                    try exec("""
                    CREATE VIRTUAL TABLE messages_fts USING fts5(
                      title, body, content='messages', content_rowid='id', tokenize='trigram'
                    );
                    CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
                      INSERT INTO messages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
                    END;
                    CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
                      INSERT INTO messages_fts(messages_fts, rowid, title, body) VALUES('delete', old.id, old.title, old.body);
                    END;
                    CREATE TRIGGER messages_fts_au AFTER UPDATE OF title, body ON messages BEGIN
                      INSERT INTO messages_fts(messages_fts, rowid, title, body) VALUES('delete', old.id, old.title, old.body);
                      INSERT INTO messages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
                    END;
                    INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
                    """)
                }
            }
            ftsEnabled = true
        } catch {
            ftsEnabled = false
            // Only mark FTS permanently unavailable when the SQLite build lacks FTS5/trigram;
            // transient lock contention (SQLITE_BUSY) can retry lazily on the next search().
            let code = sqlite3_errcode(db)
            if code != SQLITE_BUSY && code != SQLITE_LOCKED {
                ftsUnavailable = true
            }
        }
    }

    // MARK: applying queued items

    /// Applies an item from the gateway. Safe to call twice with the same item
    /// (the extension and a later sync may both see it).
    @discardableResult
    public func apply(_ m: QueuedMessage, notificationID: String? = nil) throws -> ApplyResult {
        try locked {
            try transaction {
                switch m.kind {
                case .message: return try insert(m, notificationID: notificationID)
                case .edit: return try edit(m)
                case .delete: return try remove(m)
                }
            }
        }
    }

    private func insert(_ m: QueuedMessage, notificationID: String?) throws -> ApplyResult {
        var result = ApplyResult()
        var wasStarred = false
        if !m.collapseID.isEmpty {
            // A newer message with the same id replaces older ones while preserving any star.
            let older = try query("SELECT id, notif_id, starred FROM messages WHERE bot_id = ? AND collapse_id = ? AND id <> ?",
                                  [m.botID, m.collapseID, m.id]) { ($0.int(0), $0.text(1), $0.int(2) != 0) }
            for (id, notif, st) in older {
                if st { wasStarred = true }
                if let notif, notif != notificationID { result.staleNotificationIDs.append(notif) }
                try run("DELETE FROM messages WHERE id = ?", [id])
            }
        }
        try run("""
            INSERT INTO messages (id, bot_id, title, body, html, data, level, group_key, url, copy_text, icon, open_mode, image, parse_mode, silent, collapse_id, allow_queries, date, notif_id, placeholder, starred)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              title = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.title ELSE messages.title END,
              body = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.body ELSE messages.body END,
              html = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.html ELSE messages.html END,
              copy_text = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.copy_text ELSE messages.copy_text END,
              url = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.url ELSE messages.url END,
              icon = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.icon ELSE messages.icon END,
              open_mode = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.open_mode ELSE messages.open_mode END,
              image = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.image ELSE messages.image END,
              parse_mode = CASE WHEN messages.placeholder = 1 AND excluded.placeholder = 0 THEN excluded.parse_mode ELSE messages.parse_mode END,
              data = CASE WHEN messages.placeholder = 0 AND excluded.placeholder = 1 THEN messages.data ELSE excluded.data END,
              allow_queries = CASE WHEN messages.placeholder = 0 AND excluded.placeholder = 1 THEN messages.allow_queries ELSE excluded.allow_queries END,
              placeholder = CASE WHEN messages.placeholder = 1 THEN excluded.placeholder ELSE 0 END,
              notif_id = COALESCE(messages.notif_id, excluded.notif_id),
              starred = MAX(messages.starred, excluded.starred)
            """, [m.id, m.botID, m.title, m.body, m.html, m.data, m.level, m.group, m.url, m.copy, m.icon, m.open, m.image, m.parseMode,
                  m.silent ? 1 : 0, m.collapseID, m.allowQueries, m.date, notificationID, m.placeholder ? 1 : 0, (m.starred || wasStarred) ? 1 : 0])
        result.message = try messageUnlocked(id: m.id)
        return result
    }

    /// The stored message an edit or delete points at: by id, else the latest with the collapse id.
    private func target(_ m: QueuedMessage) throws -> Int64? {
        if m.targetID > 0, try scalar("SELECT id FROM messages WHERE id = ? AND bot_id = ?", [m.targetID, m.botID]) != nil {
            return m.targetID
        }
        if !m.collapseID.isEmpty {
            return try scalar("SELECT id FROM messages WHERE bot_id = ? AND collapse_id = ? ORDER BY id DESC LIMIT 1",
                              [m.botID, m.collapseID])
        }
        return nil
    }

    private func edit(_ m: QueuedMessage) throws -> ApplyResult {
        guard let id = try target(m) else { return ApplyResult() }
        try run("UPDATE messages SET data = ? WHERE id = ?", [m.data, id])
        return ApplyResult(message: try messageUnlocked(id: id))
    }

    private func remove(_ m: QueuedMessage) throws -> ApplyResult {
        guard let id = try target(m) else { return ApplyResult() }
        let notif = try query("SELECT notif_id FROM messages WHERE id = ?", [id]) { $0.text(0) }.first ?? nil
        try run("DELETE FROM messages WHERE id = ?", [id])
        return ApplyResult(message: nil, staleNotificationIDs: notif.map { [$0] } ?? [])
    }

    // MARK: bots

    /// Replaces the stored bots with the gateway's list, keeping local flags and
    /// dropping messages of bots that are gone.
    ///
    /// `keeping` names stored bots to leave alone although the list lacks them:
    /// legacy-id bots whose rename failed for now (see `LegacyBotIDs`).
    public func replaceBots(_ bots: [Bot], keeping: Set<String> = []) throws {
        try locked {
            try transaction {
                for b in bots { try upsert(b) }
                let ids: [Any?] = bots.map(\.id) + keeping.sorted()
                let marks = Array(repeating: "?", count: ids.count).joined(separator: ",")
                let keep = ids.isEmpty ? "" : " WHERE id NOT IN (\(marks))"
                let keepMsg = ids.isEmpty ? "" : " WHERE bot_id NOT IN (\(marks))"
                try run("DELETE FROM messages" + keepMsg, ids)
                try run("DELETE FROM bots" + keep, ids)
            }
        }
    }

    /// Moves a bot's local data (flags, messages) from `old` to `new`: the
    /// gateway gave a bot known by a legacy integer id its short id. When `new`
    /// is already stored (a refresh listed it while `old` was pending), the two
    /// merge: messages move over and muted / pinned carry over. Delivered
    /// notifications keep their ids (still in `notif_id`), so they can be
    /// removed as before. Records old → new for `currentBotID`. Returns whether
    /// it renamed.
    @discardableResult
    public func renameBot(from old: String, to new: String) throws -> Bool {
        try locked {
            try transaction {
                guard old != new, try scalar("SELECT COUNT(*) FROM bots WHERE id = ?", [old]) == 1 else { return false }
                if try scalar("SELECT COUNT(*) FROM bots WHERE id = ?", [new]) == 1 {
                    try run("""
                        UPDATE bots SET muted_until = CASE WHEN MAX(muted, (SELECT muted FROM bots WHERE id = ?)) = 1 THEN 0
                                                           ELSE MAX(muted_until, (SELECT muted_until FROM bots WHERE id = ?)) END,
                                        muted = MAX(muted, (SELECT muted FROM bots WHERE id = ?)),
                                        pinned = MAX(pinned, (SELECT pinned FROM bots WHERE id = ?)) WHERE id = ?
                        """, [old, old, old, old, new])
                    try run("DELETE FROM bots WHERE id = ?", [old])
                } else {
                    try run("UPDATE bots SET id = ? WHERE id = ?", [new, old])
                }
                try run("UPDATE messages SET bot_id = ? WHERE bot_id = ?", [new, old])
                try run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        ["renamed-bot:" + old, new])
                return true
            }
        }
    }

    /// The id a bot has now: `id`, or the short id a legacy id was renamed to
    /// (a notification or shortcut from before the rename names the old one).
    public func currentBotID(_ id: String) -> String {
        guard BotID.isLegacy(id) else { return id }
        let renamed = try? locked {
            try query("SELECT value FROM meta WHERE key = ?", ["renamed-bot:" + id]) { $0.text(0) }.first ?? nil
        }
        return renamed.flatMap { $0 } ?? id
    }

    /// The stored bots, oldest first.
    public func bots() throws -> [Bot] {
        try locked { try query("SELECT \(Self.botCols) FROM bots ORDER BY created_at, id", [], Self.readBot) }
    }

    private static let botCols = "id, name, avatar, default_level, created_at, updated_at, encrypted"

    /// Reads `botCols` from a row; `encryptedColumn` is where `encrypted` is when the query has other columns before it.
    private static func readBot(_ r: Row) -> Bot { readBot(r, encryptedColumn: 6) }

    private static func readBot(_ r: Row, encryptedColumn: Int32) -> Bot {
        var b = Bot(id: r.text(0) ?? "", name: r.text(1) ?? "", avatar: r.text(2) ?? "", defaultLevel: r.text(3) ?? "active",
                    createdAt: r.int(4), updatedAt: r.int(5))
        b.encrypted = r.int(encryptedColumn) != 0
        return b
    }

    /// Records whether the gateway lists the bot as encrypted (after this device turned it on or off).
    public func setEncrypted(botID: String, _ encrypted: Bool) throws {
        try locked { try run("UPDATE bots SET encrypted = ? WHERE id = ?", [encrypted, botID]) }
    }

    /// The ids of the stored bots.
    public func botIDs() throws -> [String] {
        try locked { try query("SELECT id FROM bots") { $0.text(0) ?? "" } }
    }

    public func saveBot(_ b: Bot) throws {
        try locked { try upsert(b) }
    }

    private func upsert(_ b: Bot) throws {
        try run("""
            INSERT INTO bots (id, name, avatar, default_level, created_at, updated_at, encrypted) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar,
              default_level = excluded.default_level, updated_at = excluded.updated_at, encrypted = excluded.encrypted
            """, [b.id, b.name, b.avatar, b.defaultLevel, b.createdAt, b.updatedAt, b.encrypted])
    }

    public func bot(id: String) throws -> Bot? {
        try locked {
            try query("SELECT \(Self.botCols) FROM bots WHERE id = ?", [id], Self.readBot).first
        }
    }

    public func deleteBot(id: String) throws {
        try locked {
            try transaction {
                try run("DELETE FROM messages WHERE bot_id = ?", [id])
                try run("DELETE FROM bots WHERE id = ?", [id])
            }
        }
    }

    public func setMuted(botID: String, _ muted: Bool, until: Int64 = 0) throws {
        try locked {
            if until > 0 {
                try run("UPDATE bots SET muted = 0, muted_until = ? WHERE id = ?", [until, botID])
            } else {
                try run("UPDATE bots SET muted = ?, muted_until = 0 WHERE id = ?", [muted, botID])
            }
        }
    }

    public func setPinned(botID: String, _ pinned: Bool) throws {
        try locked { try run("UPDATE bots SET pinned = ? WHERE id = ?", [pinned, botID]) }
    }

    public func isMuted(botID: String, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> Bool {
        try locked {
            try scalar("SELECT CASE WHEN muted = 1 OR muted_until > ? THEN 1 ELSE 0 END FROM bots WHERE id = ?", [now, botID]) == 1
        }
    }

    /// Device-local night Do Not Disturb settings (kept across `reset()`).
    public var quietHours: QuietHours {
        let raw = (try? locked { try query("SELECT value FROM meta WHERE key = 'dnd'") { $0.text(0) }.first ?? nil }).flatMap { $0 }
        guard let raw else { return QuietHours() }
        let parts = raw.split(separator: ",").compactMap { Int($0) }
        guard parts.count == 4 else { return QuietHours() }
        return QuietHours(enabled: parts[0] != 0, start: parts[1], end: parts[2], allowTimeSensitive: parts[3] != 0)
    }

    public func setQuietHours(_ q: QuietHours) throws {
        let norm = QuietHours(enabled: q.enabled, start: q.start, end: q.end, allowTimeSensitive: q.allowTimeSensitive)
        let encoded = "\(norm.enabled ? 1 : 0),\(norm.start),\(norm.end),\(norm.allowTimeSensitive ? 1 : 0)"
        try locked {
            try run("INSERT INTO meta (key, value) VALUES ('dnd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [encoded])
        }
    }

    /// Whether a notification for `botID` at `level` should be delivered silently right now
    /// (bot permanently muted, temporarily snoozed, or within active quiet hours).
    public func shouldSilence(botID: String, level: String = "", now: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
                              calendar: Calendar = .autoupdatingCurrent) throws -> Bool {
        if try isMuted(botID: botID, now: now) { return true }
        let dnd = quietHours
        let at = Date(timeIntervalSince1970: Double(now) / 1000.0)
        if dnd.isActive(at: at, calendar: calendar) {
            if dnd.allowTimeSensitive && level == "timeSensitive" { return false }
            return true
        }
        return false
    }

    // MARK: reading

    private static let messageCols = "id, bot_id, title, body, html, data, level, group_key, url, copy_text, icon, open_mode, image, parse_mode, silent, collapse_id, allow_queries, date, read, starred"
    private static let joinedMessageCols = "lm.id, lm.bot_id, lm.title, lm.body, lm.html, lm.data, lm.level, lm.group_key, lm.url, lm.copy_text, lm.icon, lm.open_mode, lm.image, lm.parse_mode, lm.silent, lm.collapse_id, lm.allow_queries, lm.date, lm.read, lm.starred"
    private static let ftsMessageCols = "m.id, m.bot_id, m.title, m.body, m.html, m.data, m.level, m.group_key, m.url, m.copy_text, m.icon, m.open_mode, m.image, m.parse_mode, m.silent, m.collapse_id, m.allow_queries, m.date, m.read, m.starred"

    private static func readMessage(_ r: Row) -> StoredMessage { readMessage(r, offset: 0) }

    private static func readMessage(_ r: Row, offset o: Int32) -> StoredMessage {
        StoredMessage(id: r.int(o + 0), botID: r.text(o + 1) ?? "", title: r.text(o + 2) ?? "", body: r.text(o + 3) ?? "", html: r.text(o + 4) ?? "",
                      data: r.text(o + 5) ?? "", level: r.text(o + 6) ?? "", group: r.text(o + 7) ?? "", url: r.text(o + 8) ?? "",
                      copy: r.text(o + 9) ?? "", icon: r.text(o + 10) ?? "", open: r.text(o + 11) ?? "", image: r.text(o + 12) ?? "", parseMode: r.text(o + 13) ?? "",
                      silent: r.int(o + 14) != 0, collapseID: r.text(o + 15) ?? "", allowQueries: r.int(o + 16) != 0,
                      date: r.int(o + 17), read: r.int(o + 18) != 0, starred: r.int(o + 19) != 0)
    }

    public func setStarred(messageID: Int64, _ starred: Bool) throws {
        try locked { try run("UPDATE messages SET starred = ? WHERE id = ?", [starred, messageID]) }
    }

    /// Starred messages (all bots when `botID` is nil), newest first.
    public func starredMessages(botID: String? = nil, before: Int64? = nil, limit: Int = 50) throws -> [StoredMessage] {
        let bound = before ?? Int64.max
        return try locked {
            if let botID {
                return try query("SELECT \(Self.messageCols) FROM messages WHERE starred = 1 AND bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
                                 [botID, bound, limit], Self.readMessage)
            }
            return try query("SELECT \(Self.messageCols) FROM messages WHERE starred = 1 AND id < ? ORDER BY id DESC LIMIT ?",
                             [bound, limit], Self.readMessage)
        }
    }

    public func message(id: Int64) throws -> StoredMessage? {
        try locked { try messageUnlocked(id: id) }
    }

    private func messageUnlocked(id: Int64) throws -> StoredMessage? {
        try query("SELECT \(Self.messageCols) FROM messages WHERE id = ?", [id], Self.readMessage).first
    }

    /// A bot's messages, newest first, older than `before` when given.
    public func messages(botID: String, before: Int64? = nil, limit: Int = 50) throws -> [StoredMessage] {
        try locked {
            try query("SELECT \(Self.messageCols) FROM messages WHERE bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
                      [botID, before ?? Int64.max, limit], Self.readMessage)
        }
    }

    /// A window of a bot's messages around `around`, newest first: the message,
    /// up to `limit / 2` newer ones and the rest older. When the bot has no such
    /// message it is the newest `limit`, as `messages(botID:)`.
    public func messages(botID: String, around: Int64, limit: Int = 50) throws -> [StoredMessage] {
        try locked {
            guard try scalar("SELECT id FROM messages WHERE id = ? AND bot_id = ?", [around, botID]) != nil else {
                return try query("SELECT \(Self.messageCols) FROM messages WHERE bot_id = ? ORDER BY id DESC LIMIT ?",
                                 [botID, limit], Self.readMessage)
            }
            let newer = try query("SELECT \(Self.messageCols) FROM messages WHERE bot_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                                  [botID, around, limit / 2], Self.readMessage)
            let older = try query("SELECT \(Self.messageCols) FROM messages WHERE bot_id = ? AND id <= ? ORDER BY id DESC LIMIT ?",
                                  [botID, around, limit - newer.count], Self.readMessage)
            return newer.reversed() + older
        }
    }

    /// `%`, `_` and the escape character matched literally in a LIKE pattern (used with `ESCAPE '\'`).
    static func likePattern(_ q: String) -> String {
        var out = "%"
        for ch in q {
            if ch == "\\" || ch == "%" || ch == "_" { out.append("\\") }
            out.append(ch)
        }
        return out + "%"
    }

    /// Quotes a literal substring for FTS5 MATCH (trigram indexes substrings of 3+ Unicode scalars).
    static func ftsPhrase(_ q: String) -> String {
        "\"" + q.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    /// Messages of every bot whose title or body contains `query` (case-insensitive for ASCII), newest first,
    /// older than `before` when given: one page of `limit`. An empty query matches nothing.
    public func search(_ query: String, before: Int64? = nil, limit: Int = 50) throws -> [StoredMessage] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return [] }
        let bound = before ?? Int64.max
        return try locked {
            if !ftsEnabled && !ftsUnavailable { ensureFTS() }
            if ftsEnabled && q.unicodeScalars.count >= 3 && !q.unicodeScalars.contains("\0") {
                return try self.query("""
                    SELECT \(Self.ftsMessageCols) FROM messages_fts
                    JOIN messages m ON m.id = messages_fts.rowid
                    WHERE messages_fts MATCH ? AND m.id < ?
                    ORDER BY m.id DESC LIMIT ?
                    """, [Self.ftsPhrase(q), bound, limit], Self.readMessage)
            }
            let pattern = Self.likePattern(q)
            return try self.query("""
                SELECT \(Self.messageCols) FROM messages
                WHERE id < ? AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') ORDER BY id DESC LIMIT ?
                """, [bound, pattern, pattern, limit], Self.readMessage)
        }
    }

    // MARK: retention

    /// How long messages are kept, in days; 0 keeps them forever (the default).
    public var retentionDays: Int {
        (try? locked { try query("SELECT value FROM meta WHERE key = 'retention'") { $0.text(0) }.first ?? nil })
            .flatMap { $0 }.flatMap { Int($0) }.map { max(0, $0) } ?? 0
    }

    public func setRetentionDays(_ days: Int) throws {
        try locked {
            try run("INSERT INTO meta (key, value) VALUES ('retention', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    [String(max(0, days))])
        }
    }

    /// Deletes the messages older than the retention period (a day is 24 hours); returns their notification ids.
    /// Does nothing when messages are kept forever.
    @discardableResult
    public func pruneExpired(now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> [String] {
        let days = retentionDays
        guard days > 0 else { return [] }
        let cutoff = now - Int64(days) * 86_400_000
        return try locked {
            try transaction {
                let ids = try query("SELECT notif_id FROM messages WHERE date < ? AND starred = 0 AND notif_id IS NOT NULL", [cutoff]) {
                    $0.text(0)
                }.compactMap { $0 }
                try run("DELETE FROM messages WHERE date < ? AND starred = 0", [cutoff])
                return ids
            }
        }
    }

    // MARK: export and import

    /// A bot's messages (every bot's when nil), oldest first, for `MessageArchive`.
    public func exportMessages(botID: String? = nil) throws -> [StoredMessage] {
        try locked {
            if let botID {
                return try query("SELECT \(Self.messageCols) FROM messages WHERE bot_id = ? ORDER BY id", [botID], Self.readMessage)
            }
            return try query("SELECT \(Self.messageCols) FROM messages ORDER BY id", [], Self.readMessage)
        }
    }

    /// What `importMessages` did with the items it was given.
    public struct ImportSummary: Equatable, Sendable {
        public var imported = 0
        /// Already stored (the same message id), or replaced by a newer message with its collapse id.
        public var existing = 0
        /// Of a bot this device does not have: bots belong to the gateway's account, so they are not created here.
        public var unknownBot = 0
    }

    /// Adds archived messages the way `apply` does, so importing the same file twice changes nothing. Only
    /// `message` items of bots stored here are imported; they arrive read and without a notification.
    public func importMessages(_ items: [QueuedMessage]) throws -> ImportSummary {
        try locked {
            try transaction {
                var summary = ImportSummary()
                for raw in items where raw.kind == .message {
                    let m = ContentLimits.sanitize(raw)
                    guard try scalar("SELECT COUNT(*) FROM bots WHERE id = ?", [m.botID]) == 1 else {
                        summary.unknownBot += 1
                        continue
                    }
                    let stored = try scalar("SELECT id FROM messages WHERE id = ? AND placeholder = 0", [m.id]) != nil
                    // A stored stand-in for an undecryptable message is repaired by the archived content.
                    let repair = try !m.placeholder && scalar("SELECT id FROM messages WHERE id = ? AND placeholder = 1", [m.id]) != nil
                    var newer: Int64?
                    if !m.collapseID.isEmpty {
                        newer = try scalar("SELECT id FROM messages WHERE bot_id = ? AND collapse_id = ? AND id > ? LIMIT 1",
                                           [m.botID, m.collapseID, m.id])
                    }
                    if stored || newer != nil {
                        summary.existing += 1
                        continue
                    }
                    _ = try insert(m, notificationID: nil)
                    if !repair { try run("UPDATE messages SET read = 1 WHERE id = ?", [m.id]) }
                    summary.imported += 1
                }
                return summary
            }
        }
    }

    /// The chat list: pinned first, then by latest message.
    public func chats() throws -> [ChatSummary] {
        try locked {
            let out = try query("""
                SELECT b.id, b.name, b.avatar, b.default_level, b.created_at, b.updated_at, b.encrypted,
                       b.muted, b.muted_until, b.pinned, b.unread,
                       \(Self.joinedMessageCols)
                FROM (
                  SELECT id, name, avatar, default_level, created_at, updated_at, encrypted, muted, muted_until, pinned,
                         (SELECT COUNT(*) FROM messages m WHERE m.bot_id = bots.id AND m.read = 0) AS unread,
                         (SELECT MAX(m.id) FROM messages m WHERE m.bot_id = bots.id) AS last_id
                  FROM bots
                ) b
                LEFT JOIN messages lm ON lm.id = b.last_id
                """) { r in
                ChatSummary(
                    bot: Self.readBot(r),
                    muted: r.int(7) != 0,
                    pinned: r.int(9) != 0,
                    last: r.isNull(11) ? nil : Self.readMessage(r, offset: 11),
                    unread: Int(r.int(10)),
                    mutedUntil: r.int(8)
                )
            }
            return out.sorted {
                if $0.pinned != $1.pinned { return $0.pinned }
                return ($0.last?.date ?? $0.bot.createdAt) > ($1.last?.date ?? $1.bot.createdAt)
            }
        }
    }

    public func unreadTotal(now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> Int {
        try locked {
            Int(try scalar("SELECT COUNT(*) FROM messages m JOIN bots b ON b.id = m.bot_id WHERE m.read = 0 AND b.muted = 0 AND b.muted_until <= ?", [now]) ?? 0)
        }
    }

    /// How many of a bot's messages are unread.
    public func unreadCount(botID: String) throws -> Int {
        try locked { Int(try scalar("SELECT COUNT(*) FROM messages WHERE bot_id = ? AND read = 0", [botID]) ?? 0) }
    }

    /// Marks a bot's messages read and returns their notification ids, to clear them.
    @discardableResult
    public func markRead(botID: String) throws -> [String] {
        try locked {
            try transaction {
                let ids = try query("SELECT notif_id FROM messages WHERE bot_id = ? AND read = 0 AND notif_id IS NOT NULL",
                                    [botID]) { $0.text(0) }.compactMap { $0 }
                try run("UPDATE messages SET read = 1 WHERE bot_id = ? AND read = 0", [botID])
                return ids
            }
        }
    }

    /// Deletes one message on this device only; returns its notification id.
    @discardableResult
    public func deleteMessage(id: Int64) throws -> String? {
        try locked {
            let notif = try query("SELECT notif_id FROM messages WHERE id = ?", [id]) { $0.text(0) }.first ?? nil
            try run("DELETE FROM messages WHERE id = ?", [id])
            return notif
        }
    }

    /// Deletes a bot's messages on this device; returns their notification ids.
    @discardableResult
    public func clearMessages(botID: String) throws -> [String] {
        try locked {
            try transaction {
                let ids = try query("SELECT notif_id FROM messages WHERE bot_id = ? AND notif_id IS NOT NULL", [botID]) {
                    $0.text(0)
                }.compactMap { $0 }
                try run("DELETE FROM messages WHERE bot_id = ?", [botID])
                return ids
            }
        }
    }

    /// Forgets every bot, message and the sync cursor: the device moved to
    /// another gateway. Returns the notification ids to remove.
    @discardableResult
    public func reset() throws -> [String] {
        try locked {
            try transaction {
                let ids = try query("SELECT notif_id FROM messages WHERE notif_id IS NOT NULL") { $0.text(0) }.compactMap { $0 }
                // The retention and quiet-hours choices are about this phone, not the gateway: they stay.
                try exec("DELETE FROM messages; DELETE FROM bots; DELETE FROM meta WHERE key NOT IN ('retention', 'dnd');")
                return ids
            }
        }
    }

    // MARK: meta

    public var syncCursor: Int64 {
        get { (try? locked { try query("SELECT value FROM meta WHERE key = 'cursor'") { $0.text(0) }.first ?? nil })
            .flatMap { $0 }.flatMap { Int64($0) } ?? 0 }
    }

    public func setSyncCursor(_ c: Int64) throws {
        try locked {
            try run("INSERT INTO meta (key, value) VALUES ('cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    [String(c)])
        }
    }

    /// Whether `name` may run now: true at most once per `interval` milliseconds, and the time is recorded when it
    /// is. Kept in `meta`, so the app and the extension share the budget (the extension uses it to retry the
    /// key refresh no more than every few minutes).
    public func claimSlot(_ name: String, interval: Int64, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> Bool {
        try locked {
            try transaction {
                let key = "slot:" + name
                let last = try query("SELECT value FROM meta WHERE key = ?", [key]) { $0.text(0) }.first.flatMap { $0 }.flatMap { Int64($0) }
                if let last, now >= last, now - last < interval { return false }
                try run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        [key, String(now)])
                return true
            }
        }
    }

    // MARK: SQLite plumbing

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    private func error() -> StoreError { .sqlite(String(cString: sqlite3_errmsg(db))) }

    private func exec(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw error() }
    }

    private var inTransaction = false

    private func transaction<T>(_ body: () throws -> T) throws -> T {
        if inTransaction { return try body() }
        try exec("BEGIN IMMEDIATE")
        inTransaction = true
        defer { inTransaction = false }
        do {
            let v = try body()
            try exec("COMMIT")
            return v
        } catch {
            try? exec("ROLLBACK")
            throw error
        }
    }

    struct Row {
        let stmt: OpaquePointer
        func int(_ i: Int32) -> Int64 { sqlite3_column_int64(stmt, i) }
        func isNull(_ i: Int32) -> Bool { sqlite3_column_type(stmt, i) == SQLITE_NULL }
        func text(_ i: Int32) -> String? {
            guard let c = sqlite3_column_text(stmt, i) else { return nil }
            return String(cString: c)
        }
    }

    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private func prepare(_ sql: String, _ args: [Any?]) throws -> OpaquePointer {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { throw error() }
        for (i, a) in args.enumerated() {
            let idx = Int32(i + 1)
            switch a {
            case nil: sqlite3_bind_null(stmt, idx)
            case let v as Int64: sqlite3_bind_int64(stmt, idx, v)
            case let v as Int: sqlite3_bind_int64(stmt, idx, Int64(v))
            case let v as Bool: sqlite3_bind_int64(stmt, idx, v ? 1 : 0)
            case let v as String: sqlite3_bind_text(stmt, idx, v, -1, Self.transient)
            default:
                sqlite3_finalize(stmt)
                throw StoreError.sqlite("unsupported argument \(String(describing: a))")
            }
        }
        return stmt
    }

    private func run(_ sql: String, _ args: [Any?] = []) throws {
        let stmt = try prepare(sql, args)
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_step(stmt) == SQLITE_DONE else { throw error() }
    }

    private func query<T>(_ sql: String, _ args: [Any?] = [], _ map: (Row) throws -> T) throws -> [T] {
        let stmt = try prepare(sql, args)
        defer { sqlite3_finalize(stmt) }
        var out: [T] = []
        while true {
            let rc = sqlite3_step(stmt)
            if rc == SQLITE_DONE { break }
            guard rc == SQLITE_ROW else { throw error() }
            out.append(try map(Row(stmt: stmt)))
        }
        return out
    }

    private func scalar(_ sql: String, _ args: [Any?] = []) throws -> Int64? {
        try query(sql, args) { $0.isNull(0) ? nil : $0.int(0) }.first ?? nil
    }
}

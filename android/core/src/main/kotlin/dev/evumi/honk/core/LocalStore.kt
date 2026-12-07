package dev.evumi.honk.core

import java.util.TimeZone

/**
 * The device's SQLite database: bots with their local flags (muted, pinned),
 * messages, and the sync cursor.
 *
 * The tables and the semantics of [apply] match ios/HonkKit's LocalStore.swift:
 * a message with a collapse id replaces older ones of the same bot; an edit or
 * delete finds its message by `target_id`, else the newest with the collapse
 * id; applying the same item twice is safe (the FCM service and a later sync
 * both see it). Every method is synchronized: the FCM service and the UI share
 * one instance in the app's process.
 */
class LocalStore(private val sql: Sql) {
    private val lock = Any()
    private var inTransaction = false
    private var ftsEnabled = false

    init {
        migrate()
    }

    private fun migrate() {
        if ((scalar("PRAGMA user_version") ?: 0) < 1) {
            transaction {
                SCHEMA_V1.forEach { sql.exec(it) }
                sql.exec("PRAGMA user_version = 1")
            }
        }
        if ((scalar("PRAGMA user_version") ?: 0) < 2) {
            transaction {
                MIGRATE_V2.forEach { sql.exec(it) }
                sql.exec("PRAGMA user_version = 2")
            }
        }
        if ((scalar("PRAGMA user_version") ?: 0) < 3) {
            transaction {
                MIGRATE_SEND_OPTIONS.forEach { sql.exec(it) }
                sql.exec("PRAGMA user_version = 3")
            }
        }
        // v4: whether a message's card may query its bot (`allow_queries`).
        if ((scalar("PRAGMA user_version") ?: 0) < 4) {
            transaction {
                sql.exec("ALTER TABLE messages ADD COLUMN allow_queries INTEGER NOT NULL DEFAULT 0")
                sql.exec("PRAGMA user_version = 4")
            }
        }
        // v5: whether a message is the stand-in for one that could not be decrypted, so real content can replace it.
        if ((scalar("PRAGMA user_version") ?: 0) < 5) {
            transaction {
                sql.exec("ALTER TABLE messages ADD COLUMN placeholder INTEGER NOT NULL DEFAULT 0")
                sql.exec("PRAGMA user_version = 5")
            }
        }
        // v6: whether the gateway lists a bot as end-to-end encrypted.
        if ((scalar("PRAGMA user_version") ?: 0) < 6) {
            transaction {
                sql.exec("ALTER TABLE bots ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0")
                sql.exec("PRAGMA user_version = 6")
            }
        }
        // v7: partial index for unread counts / markRead, and date index for retention pruning.
        if ((scalar("PRAGMA user_version") ?: 0) < 7) {
            transaction {
                sql.exec("CREATE INDEX IF NOT EXISTS messages_unread ON messages(bot_id) WHERE read = 0")
                sql.exec("CREATE INDEX IF NOT EXISTS messages_date ON messages(date)")
                sql.exec("PRAGMA user_version = 7")
            }
        }
        // v8: temporary bot snooze (`bots.muted_until`) and starred messages (`messages.starred`).
        if ((scalar("PRAGMA user_version") ?: 0) < 8) {
            transaction {
                val botCols = sql.query("PRAGMA table_info(bots)") { it.text(1).orEmpty() }.toSet()
                if ("muted_until" !in botCols) {
                    sql.exec("ALTER TABLE bots ADD COLUMN muted_until INTEGER NOT NULL DEFAULT 0")
                }
                val msgCols = sql.query("PRAGMA table_info(messages)") { it.text(1).orEmpty() }.toSet()
                if ("starred" !in msgCols) {
                    sql.exec("ALTER TABLE messages ADD COLUMN starred INTEGER NOT NULL DEFAULT 0")
                }
                sql.exec("CREATE INDEX IF NOT EXISTS messages_starred ON messages(id) WHERE starred = 1")
                sql.exec("PRAGMA user_version = 8")
            }
        }
        ensureFTS()
    }

    /**
     * Sets up external-content FTS5 trigram search when this SQLite build supports it;
     * older Android SQLite builds without FTS5/trigram fall back cleanly to LIKE.
     */
    private fun ensureFTS() {
        ftsEnabled = try {
            if (scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'") != null) {
                sql.query("SELECT rowid FROM messages_fts LIMIT 0") { it.long(0) }
                true
            } else {
                transaction {
                    if (scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'") == null) {
                        FTS_SETUP.forEach { sql.exec(it) }
                    }
                }
                true
            }
        } catch (_: Throwable) {
            false
        }
    }

    // applying queued items

    /** Applies an item from the gateway. Safe to call twice with the same item. */
    fun apply(m: QueuedMessage, notificationId: String? = null): ApplyResult = locked {
        transaction {
            when (m.kind) {
                QueuedMessage.Kind.MESSAGE -> insert(m, notificationId)
                QueuedMessage.Kind.EDIT -> edit(m)
                QueuedMessage.Kind.DELETE -> remove(m)
            }
        }
    }

    private fun insert(m: QueuedMessage, notificationId: String?): ApplyResult {
        val stale = mutableListOf<String>()
        var wasStarred = false
        if (m.collapseId.isNotEmpty()) {
            // A newer message with the same id replaces older ones while preserving any star.
            val older = sql.query(
                "SELECT id, notif_id, starred FROM messages WHERE bot_id = ? AND collapse_id = ? AND id <> ?",
                listOf(m.botId, m.collapseId, m.id),
            ) { Triple(it.long(0), it.text(1), it.long(2) != 0L) }
            for ((id, notif, st) in older) {
                if (st) wasStarred = true
                if (notif != null && notif != notificationId) stale += notif
                sql.run("DELETE FROM messages WHERE id = ?", listOf(id))
            }
        }
        sql.run(
            """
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
            """.trimIndent(),
            listOf(
                m.id, m.botId, m.title, m.body, m.html, m.data, m.level, m.group, m.url, m.copy, m.icon,
                m.open, m.image, m.parseMode, m.silent, m.collapseId, m.allowQueries, m.date, notificationId, m.placeholder,
                m.starred || wasStarred,
            ),
        )
        return ApplyResult(message = messageUnlocked(m.id), staleNotificationIds = stale)
    }

    /** The stored message an edit or delete points at: by id, else the latest with the collapse id. */
    private fun target(m: QueuedMessage): Long? {
        if (m.targetId > 0 && scalar("SELECT id FROM messages WHERE id = ? AND bot_id = ?", listOf(m.targetId, m.botId)) != null) {
            return m.targetId
        }
        if (m.collapseId.isNotEmpty()) {
            return scalar(
                "SELECT id FROM messages WHERE bot_id = ? AND collapse_id = ? ORDER BY id DESC LIMIT 1",
                listOf(m.botId, m.collapseId),
            )
        }
        return null
    }

    private fun edit(m: QueuedMessage): ApplyResult {
        val id = target(m) ?: return ApplyResult()
        sql.run("UPDATE messages SET data = ? WHERE id = ?", listOf(m.data, id))
        return ApplyResult(message = messageUnlocked(id))
    }

    private fun remove(m: QueuedMessage): ApplyResult {
        val id = target(m) ?: return ApplyResult()
        val notif = sql.query("SELECT notif_id FROM messages WHERE id = ?", listOf(id)) { it.text(0) }.firstOrNull()
        sql.run("DELETE FROM messages WHERE id = ?", listOf(id))
        return ApplyResult(message = null, staleNotificationIds = listOfNotNull(notif))
    }

    // bots

    /**
     * Replaces the stored bots with the gateway's list, keeping local flags and dropping messages of bots that are gone.
     * [keeping] names stored bots to leave alone although the list lacks them: legacy-id bots whose rename failed for
     * now (see [LegacyBotIds]).
     */
    fun replaceBots(bots: List<Bot>, keeping: Set<String> = emptySet()) = locked {
        transaction {
            bots.forEach(::upsert)
            val ids = bots.map { it.id } + keeping.sorted()
            val marks = ids.joinToString(",") { "?" }
            val keep = if (ids.isEmpty()) "" else " WHERE id NOT IN ($marks)"
            val keepMsg = if (ids.isEmpty()) "" else " WHERE bot_id NOT IN ($marks)"
            sql.run("DELETE FROM messages$keepMsg", ids)
            sql.run("DELETE FROM bots$keep", ids)
        }
    }

    /**
     * Moves a bot's local data (flags, messages) from [old] to [new]: the
     * gateway gave a bot known by a legacy integer id its short id. When [new]
     * is already stored (a refresh listed it while [old] was pending), the two
     * merge: messages move over and muted / pinned carry over. Delivered
     * notifications keep their tags (still in `notif_id`), so they can be
     * removed as before. Records old → new for [currentBotId]. Returns whether
     * it renamed. Same as LocalStore.swift.
     */
    fun renameBot(old: String, new: String): Boolean = locked {
        transaction {
            if (old == new || scalar("SELECT COUNT(*) FROM bots WHERE id = ?", listOf(old)) != 1L) return@transaction false
            if (scalar("SELECT COUNT(*) FROM bots WHERE id = ?", listOf(new)) == 1L) {
                sql.run(
                    """
                    UPDATE bots SET muted_until = CASE WHEN MAX(muted, (SELECT muted FROM bots WHERE id = ?)) = 1 THEN 0
                                                       ELSE MAX(muted_until, (SELECT muted_until FROM bots WHERE id = ?)) END,
                                    muted = MAX(muted, (SELECT muted FROM bots WHERE id = ?)),
                                    pinned = MAX(pinned, (SELECT pinned FROM bots WHERE id = ?)) WHERE id = ?
                    """.trimIndent(),
                    listOf(old, old, old, old, new),
                )
                sql.run("DELETE FROM bots WHERE id = ?", listOf(old))
            } else {
                sql.run("UPDATE bots SET id = ? WHERE id = ?", listOf(new, old))
            }
            sql.run("UPDATE messages SET bot_id = ? WHERE bot_id = ?", listOf(new, old))
            sql.run(
                "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                listOf("renamed-bot:$old", new),
            )
            true
        }
    }

    /** The id a bot has now: [id], or the short id a legacy id was renamed to (an old notification or shortcut names it). */
    fun currentBotId(id: String): String {
        if (!BotIds.isLegacy(id)) return id
        return locked {
            sql.query("SELECT value FROM meta WHERE key = ?", listOf("renamed-bot:$id")) { it.text(0) }.firstOrNull()
        } ?: id
    }

    /** The stored bots, oldest first. */
    fun bots(): List<Bot> = locked {
        sql.query("SELECT $BOT_COLS FROM bots ORDER BY created_at, id", emptyList(), ::readBot)
    }

    /** The ids of the stored bots. */
    fun botIds(): List<String> = locked { sql.query("SELECT id FROM bots") { it.text(0).orEmpty() } }

    fun saveBot(b: Bot) = locked { upsert(b) }

    /** Records whether the gateway lists the bot as encrypted (after this device turned it on or off). */
    fun setEncrypted(botId: String, encrypted: Boolean) = locked {
        sql.run("UPDATE bots SET encrypted = ? WHERE id = ?", listOf(encrypted, botId))
    }

    private fun upsert(b: Bot) {
        sql.run(
            """
            INSERT INTO bots (id, name, avatar, default_level, created_at, updated_at, encrypted) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar,
              default_level = excluded.default_level, updated_at = excluded.updated_at, encrypted = excluded.encrypted
            """.trimIndent(),
            listOf(b.id, b.name, b.avatar, b.defaultLevel, b.createdAt, b.updatedAt, b.encrypted),
        )
    }

    fun bot(id: String): Bot? = locked {
        sql.query("SELECT $BOT_COLS FROM bots WHERE id = ?", listOf(id), ::readBot).firstOrNull()
    }

    fun deleteBot(id: String) = locked {
        transaction {
            sql.run("DELETE FROM messages WHERE bot_id = ?", listOf(id))
            sql.run("DELETE FROM bots WHERE id = ?", listOf(id))
        }
    }

    fun setMuted(botId: String, muted: Boolean, until: Long = 0L) = locked {
        if (until > 0L) {
            sql.run("UPDATE bots SET muted = 0, muted_until = ? WHERE id = ?", listOf(until, botId))
        } else {
            sql.run("UPDATE bots SET muted = ?, muted_until = 0 WHERE id = ?", listOf(muted, botId))
        }
    }

    fun setPinned(botId: String, pinned: Boolean) = locked { sql.run("UPDATE bots SET pinned = ? WHERE id = ?", listOf(pinned, botId)) }

    fun isMuted(botId: String, now: Long = System.currentTimeMillis()): Boolean = locked {
        scalar("SELECT CASE WHEN muted = 1 OR muted_until > ? THEN 1 ELSE 0 END FROM bots WHERE id = ?", listOf(now, botId)) == 1L
    }

    /** Device-local night Do Not Disturb settings (kept across [reset]). */
    var quietHours: QuietHours
        get() = locked {
            val raw = sql.query("SELECT value FROM meta WHERE key = 'dnd'") { it.text(0) }.firstOrNull() ?: return@locked QuietHours()
            val parts = raw.split(",").mapNotNull { it.toIntOrNull() }
            if (parts.size != 4) return@locked QuietHours()
            QuietHours(parts[0] != 0, parts[1], parts[2], parts[3] != 0).normalized()
        }
        set(value) = locked {
            val n = value.normalized()
            val encoded = "${if (n.enabled) 1 else 0},${n.start},${n.end},${if (n.allowTimeSensitive) 1 else 0}"
            sql.run(
                "INSERT INTO meta (key, value) VALUES ('dnd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                listOf(encoded),
            )
        }

    /** Whether a notification for [botId] at [level] should be delivered silently right now. */
    fun shouldSilence(botId: String, level: String = "", now: Long = System.currentTimeMillis(), zone: TimeZone = TimeZone.getDefault()): Boolean {
        if (isMuted(botId, now)) return true
        val dnd = quietHours
        if (dnd.isActive(now, zone)) {
            if (dnd.allowTimeSensitive && level == "timeSensitive") return false
            return true
        }
        return false
    }

    fun setStarred(messageId: Long, starred: Boolean) = locked {
        sql.run("UPDATE messages SET starred = ? WHERE id = ?", listOf(starred, messageId))
    }

    /** Starred messages (every bot when [botId] is null), newest first. */
    fun starredMessages(botId: String? = null, before: Long? = null, limit: Int = 50): List<StoredMessage> = locked {
        val bound = before ?: Long.MAX_VALUE
        if (botId != null) {
            sql.query(
                "SELECT $MESSAGE_COLS FROM messages WHERE starred = 1 AND bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
                listOf(botId, bound, limit),
                ::readMessage,
            )
        } else {
            sql.query(
                "SELECT $MESSAGE_COLS FROM messages WHERE starred = 1 AND id < ? ORDER BY id DESC LIMIT ?",
                listOf(bound, limit),
                ::readMessage,
            )
        }
    }

    // reading

    fun message(id: Long): StoredMessage? = locked { messageUnlocked(id) }

    private fun messageUnlocked(id: Long): StoredMessage? =
        sql.query("SELECT $MESSAGE_COLS FROM messages WHERE id = ?", listOf(id), ::readMessage).firstOrNull()

    /** A bot's messages, newest first, older than [before] when given. */
    fun messages(botId: String, before: Long? = null, limit: Int = 50): List<StoredMessage> = locked {
        sql.query(
            "SELECT $MESSAGE_COLS FROM messages WHERE bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
            listOf(botId, before ?: Long.MAX_VALUE, limit),
            ::readMessage,
        )
    }

    /**
     * A window of a bot's messages around [around], newest first: the message, up to `limit / 2` newer ones and
     * the rest older. When the bot has no such message it is the newest [limit], as [messages].
     */
    fun messagesAround(botId: String, around: Long, limit: Int = 50): List<StoredMessage> = locked {
        if (scalar("SELECT id FROM messages WHERE id = ? AND bot_id = ?", listOf(around, botId)) == null) {
            return@locked sql.query(
                "SELECT $MESSAGE_COLS FROM messages WHERE bot_id = ? ORDER BY id DESC LIMIT ?", listOf(botId, limit), ::readMessage,
            )
        }
        val newer = sql.query(
            "SELECT $MESSAGE_COLS FROM messages WHERE bot_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
            listOf(botId, around, limit / 2), ::readMessage,
        )
        val older = sql.query(
            "SELECT $MESSAGE_COLS FROM messages WHERE bot_id = ? AND id <= ? ORDER BY id DESC LIMIT ?",
            listOf(botId, around, limit - newer.size), ::readMessage,
        )
        newer.reversed() + older
    }

    /**
     * Messages of every bot whose title or body contains [query] (case-insensitive for ASCII), newest first, older
     * than [before] when given: one page of [limit]. `%`, `_` and `\` match literally. An empty query matches nothing.
     */
    fun search(query: String, before: Long? = null, limit: Int = 50): List<StoredMessage> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        val bound = before ?: Long.MAX_VALUE
        return locked {
            if (ftsEnabled && q.codePointCount(0, q.length) >= 3 && !q.contains('\u0000')) {
                sql.query(
                    """
                    SELECT $FTS_MESSAGE_COLS FROM messages_fts
                    JOIN messages m ON m.id = messages_fts.rowid
                    WHERE messages_fts MATCH ? AND m.id < ?
                    ORDER BY m.id DESC LIMIT ?
                    """.trimIndent(),
                    listOf(ftsPhrase(q), bound, limit),
                    ::readMessage,
                )
            } else {
                val pattern = likePattern(q)
                sql.query(
                    """
                    SELECT $MESSAGE_COLS FROM messages
                    WHERE id < ? AND (title LIKE ? ESCAPE '\' OR body LIKE ? ESCAPE '\') ORDER BY id DESC LIMIT ?
                    """.trimIndent(),
                    listOf(bound, pattern, pattern, limit),
                    ::readMessage,
                )
            }
        }
    }

    // retention

    /** How long messages are kept, in days; 0 keeps them forever (the default). */
    var retentionDays: Int
        get() = locked {
            sql.query("SELECT value FROM meta WHERE key = 'retention'") { it.text(0) }.firstOrNull()?.toIntOrNull()?.coerceAtLeast(0) ?: 0
        }
        set(value) = locked {
            sql.run(
                "INSERT INTO meta (key, value) VALUES ('retention', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                listOf(value.coerceAtLeast(0).toString()),
            )
        }

    /**
     * Deletes the messages older than the retention period (a day is 24 hours); returns their notification ids.
     * Does nothing when messages are kept forever.
     */
    fun pruneExpired(now: Long = System.currentTimeMillis()): List<String> {
        val days = retentionDays
        if (days <= 0) return emptyList()
        val cutoff = now - days * 86_400_000L
        return locked {
            transaction {
                val ids = sql.query("SELECT notif_id FROM messages WHERE date < ? AND starred = 0 AND notif_id IS NOT NULL", listOf(cutoff)) {
                    it.text(0)
                }.filterNotNull()
                sql.run("DELETE FROM messages WHERE date < ? AND starred = 0", listOf(cutoff))
                ids
            }
        }
    }

    // export and import

    /** A bot's messages (every bot's when null), oldest first, for [MessageArchive]. */
    fun exportMessages(botId: String? = null): List<StoredMessage> = locked {
        if (botId != null) {
            sql.query("SELECT $MESSAGE_COLS FROM messages WHERE bot_id = ? ORDER BY id", listOf(botId), ::readMessage)
        } else {
            sql.query("SELECT $MESSAGE_COLS FROM messages ORDER BY id", emptyList(), ::readMessage)
        }
    }

    /** What [importMessages] did with the items it was given. */
    data class ImportSummary(
        val imported: Int = 0,
        /** Already stored (the same message id), or replaced by a newer message with its collapse id. */
        val existing: Int = 0,
        /** Of a bot this device does not have: bots belong to the gateway's account, so they are not created here. */
        val unknownBot: Int = 0,
    )

    /**
     * Adds archived messages the way [apply] does, so importing the same file twice changes nothing. Only `message`
     * items of bots stored here are imported; they arrive read and without a notification. Same as LocalStore.swift.
     */
    fun importMessages(items: List<QueuedMessage>): ImportSummary = locked {
        transaction {
            var imported = 0
            var existing = 0
            var unknownBot = 0
            for (raw in items) {
                if (raw.kind != QueuedMessage.Kind.MESSAGE) continue
                val m = ContentLimits.sanitize(raw)
                if (scalar("SELECT COUNT(*) FROM bots WHERE id = ?", listOf(m.botId)) != 1L) {
                    unknownBot++
                    continue
                }
                val stored = scalar("SELECT id FROM messages WHERE id = ? AND placeholder = 0", listOf(m.id)) != null
                // A stored stand-in for an undecryptable message is repaired by the archived content.
                val repair = !m.placeholder && scalar("SELECT id FROM messages WHERE id = ? AND placeholder = 1", listOf(m.id)) != null
                val newer = m.collapseId.isNotEmpty() &&
                    scalar("SELECT id FROM messages WHERE bot_id = ? AND collapse_id = ? AND id > ? LIMIT 1", listOf(m.botId, m.collapseId, m.id)) != null
                if (stored || newer) {
                    existing++
                    continue
                }
                insert(m, null)
                if (!repair) sql.run("UPDATE messages SET read = 1 WHERE id = ?", listOf(m.id))
                imported++
            }
            ImportSummary(imported, existing, unknownBot)
        }
    }

    /** The chat list: pinned first, then by latest message. */
    fun chats(): List<ChatSummary> = locked {
        sql.query(
            """
            SELECT b.id, b.name, b.avatar, b.default_level, b.created_at, b.updated_at, b.encrypted,
                   b.muted, b.muted_until, b.pinned, b.unread,
                   $JOINED_MESSAGE_COLS
            FROM (
              SELECT id, name, avatar, default_level, created_at, updated_at, encrypted, muted, muted_until, pinned,
                     (SELECT COUNT(*) FROM messages m WHERE m.bot_id = bots.id AND m.read = 0) AS unread,
                     (SELECT MAX(m.id) FROM messages m WHERE m.bot_id = bots.id) AS last_id
              FROM bots
            ) b
            LEFT JOIN messages lm ON lm.id = b.last_id
            """.trimIndent(),
        ) { r ->
            ChatSummary(
                bot = readBot(r),
                muted = r.long(7) != 0L,
                pinned = r.long(9) != 0L,
                last = if (r.isNull(11)) null else readMessage(r, offset = 11),
                unread = r.long(10).toInt(),
                mutedUntil = r.long(8),
            )
        }.sortedWith(
            compareByDescending<ChatSummary> { it.pinned }
                .thenByDescending { it.last?.date ?: it.bot.createdAt },
        )
    }

    /** Unread messages of bots that are not muted or snoozed: the badge. */
    fun unreadTotal(now: Long = System.currentTimeMillis()): Int = locked {
        (scalar("SELECT COUNT(*) FROM messages m JOIN bots b ON b.id = m.bot_id WHERE m.read = 0 AND b.muted = 0 AND b.muted_until <= ?", listOf(now)) ?: 0).toInt()
    }

    /** How many of a bot's messages are unread. */
    fun unreadCount(botId: String): Int = locked {
        (scalar("SELECT COUNT(*) FROM messages WHERE bot_id = ? AND read = 0", listOf(botId)) ?: 0).toInt()
    }

    /** Marks a bot's messages read and returns their notification ids, to clear them. */
    fun markRead(botId: String): List<String> = locked {
        transaction {
            val ids = sql.query(
                "SELECT notif_id FROM messages WHERE bot_id = ? AND read = 0 AND notif_id IS NOT NULL",
                listOf(botId),
            ) { it.text(0) }.filterNotNull()
            sql.run("UPDATE messages SET read = 1 WHERE bot_id = ? AND read = 0", listOf(botId))
            ids
        }
    }

    /** Deletes one message on this device only; returns its notification id. */
    fun deleteMessage(id: Long): String? = locked {
        transaction {
            val notif = sql.query("SELECT notif_id FROM messages WHERE id = ?", listOf(id)) { it.text(0) }.firstOrNull()
            sql.run("DELETE FROM messages WHERE id = ?", listOf(id))
            notif
        }
    }

    /** Deletes a bot's messages on this device; returns their notification ids. */
    fun clearMessages(botId: String): List<String> = locked {
        transaction {
            val ids = sql.query("SELECT notif_id FROM messages WHERE bot_id = ? AND notif_id IS NOT NULL", listOf(botId)) {
                it.text(0)
            }.filterNotNull()
            sql.run("DELETE FROM messages WHERE bot_id = ?", listOf(botId))
            ids
        }
    }

    /** Forgets every bot, message and the sync cursor: the device moved to another gateway. Returns the notification ids to remove. */
    fun reset(): List<String> = locked {
        transaction {
            val ids = sql.query("SELECT notif_id FROM messages WHERE notif_id IS NOT NULL") { it.text(0) }.filterNotNull()
            sql.exec("DELETE FROM messages")
            sql.exec("DELETE FROM bots")
            // The retention and quiet-hours choices are about this phone, not the gateway: they stay.
            sql.exec("DELETE FROM meta WHERE key NOT IN ('retention', 'dnd')")
            ids
        }
    }

    // meta

    var syncCursor: Long
        get() = locked {
            sql.query("SELECT value FROM meta WHERE key = 'cursor'") { it.text(0) }.firstOrNull()?.toLongOrNull() ?: 0
        }
        set(value) = locked {
            sql.run(
                "INSERT INTO meta (key, value) VALUES ('cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                listOf(value.toString()),
            )
        }

    /**
     * Whether [name] may run now: true at most once per [interval] milliseconds, and the time is recorded when it
     * is. Kept in `meta`, as LocalStore.swift does for the extension's key refresh.
     */
    fun claimSlot(name: String, interval: Long, now: Long = System.currentTimeMillis()): Boolean = locked {
        transaction {
            val key = "slot:$name"
            val last = sql.query("SELECT value FROM meta WHERE key = ?", listOf(key)) { it.text(0) }.firstOrNull()?.toLongOrNull()
            if (last != null && now >= last && now - last < interval) return@transaction false
            sql.run(
                "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                listOf(key, now.toString()),
            )
            true
        }
    }

    fun close() = locked { sql.close() }

    // plumbing

    private inline fun <T> locked(body: () -> T): T = synchronized(lock) { body() }

    private fun <T> transaction(body: () -> T): T {
        if (inTransaction) return body()
        return sql.transaction {
            inTransaction = true
            try {
                body()
            } finally {
                inTransaction = false
            }
        }
    }

    private fun scalar(q: String, args: List<Any?> = emptyList()): Long? =
        sql.query(q, args) { if (it.isNull(0)) null else it.long(0) }.firstOrNull()

    companion object {
        /** `%`, `_` and the escape character matched literally in a LIKE pattern (used with `ESCAPE '\'`). */
        internal fun likePattern(q: String): String = buildString {
            append('%')
            for (ch in q) {
                if (ch == '\\' || ch == '%' || ch == '_') append('\\')
                append(ch)
            }
            append('%')
        }

        /** Quotes a literal substring for FTS5 MATCH (trigram indexes substrings of 3+ Unicode code points). */
        internal fun ftsPhrase(q: String): String = "\"${q.replace("\"", "\"\"")}\""

        private const val BOT_COLS = "id, name, avatar, default_level, created_at, updated_at, encrypted"

        /** Reads [BOT_COLS] from a row; [encryptedColumn] is where `encrypted` is when other columns come before it. */
        private fun readBot(r: Sql.Row, encryptedColumn: Int = 6) =
            Bot(
                r.text(0).orEmpty(), r.text(1).orEmpty(), r.text(2).orEmpty(), r.text(3) ?: "active", r.long(4), r.long(5),
                encrypted = r.long(encryptedColumn) != 0L,
            )

        private const val MESSAGE_COLS =
            "id, bot_id, title, body, html, data, level, group_key, url, copy_text, icon, open_mode, image, parse_mode, silent, collapse_id, allow_queries, date, read, starred"
        private const val JOINED_MESSAGE_COLS =
            "lm.id, lm.bot_id, lm.title, lm.body, lm.html, lm.data, lm.level, lm.group_key, lm.url, lm.copy_text, lm.icon, lm.open_mode, lm.image, lm.parse_mode, lm.silent, lm.collapse_id, lm.allow_queries, lm.date, lm.read, lm.starred"
        private const val FTS_MESSAGE_COLS =
            "m.id, m.bot_id, m.title, m.body, m.html, m.data, m.level, m.group_key, m.url, m.copy_text, m.icon, m.open_mode, m.image, m.parse_mode, m.silent, m.collapse_id, m.allow_queries, m.date, m.read, m.starred"

        private fun readMessage(r: Sql.Row) = readMessage(r, 0)

        private fun readMessage(r: Sql.Row, offset: Int) = StoredMessage(
            id = r.long(offset + 0), botId = r.text(offset + 1).orEmpty(), title = r.text(offset + 2).orEmpty(), body = r.text(offset + 3).orEmpty(),
            html = r.text(offset + 4).orEmpty(), data = r.text(offset + 5).orEmpty(), level = r.text(offset + 6).orEmpty(),
            group = r.text(offset + 7).orEmpty(), url = r.text(offset + 8).orEmpty(), copy = r.text(offset + 9).orEmpty(),
            icon = r.text(offset + 10).orEmpty(), open = r.text(offset + 11).orEmpty(), image = r.text(offset + 12).orEmpty(),
            parseMode = r.text(offset + 13).orEmpty(), silent = r.long(offset + 14) != 0L, collapseId = r.text(offset + 15).orEmpty(),
            allowQueries = r.long(offset + 16) != 0L, date = r.long(offset + 17), read = r.long(offset + 18) != 0L,
            starred = r.long(offset + 19) != 0L,
        )

        private val FTS_SETUP = listOf(
            "CREATE VIRTUAL TABLE messages_fts USING fts5(title, body, content='messages', content_rowid='id', tokenize='trigram')",
            """
            CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
              INSERT INTO messages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
            END
            """.trimIndent(),
            """
            CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, title, body) VALUES('delete', old.id, old.title, old.body);
            END
            """.trimIndent(),
            """
            CREATE TRIGGER messages_fts_au AFTER UPDATE OF title, body ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, title, body) VALUES('delete', old.id, old.title, old.body);
              INSERT INTO messages_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
            END
            """.trimIndent(),
            "INSERT INTO messages_fts(messages_fts) VALUES('rebuild')",
        )

        /** Version 1, the same tables as ios/HonkKit/Sources/HonkKit/LocalStore.swift. One statement per entry. */
        val SCHEMA_V1 = listOf(
            """
            CREATE TABLE bots (
              id            INTEGER PRIMARY KEY,
              name          TEXT NOT NULL,
              avatar        TEXT NOT NULL DEFAULT '',
              default_level TEXT NOT NULL DEFAULT 'active',
              muted         INTEGER NOT NULL DEFAULT 0,
              pinned        INTEGER NOT NULL DEFAULT 0,
              created_at    INTEGER NOT NULL DEFAULT 0,
              updated_at    INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
            """
            CREATE TABLE messages (
              id          INTEGER PRIMARY KEY,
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
              notif_id    TEXT
            )
            """.trimIndent(),
            "CREATE INDEX messages_bot ON messages(bot_id, id)",
            "CREATE INDEX messages_collapse ON messages(bot_id, collapse_id) WHERE collapse_id <> ''",
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        )

        /**
         * Version 3: the sendMessage options open, image, parse_mode and silent
         * (the gateway's migrateSendOptions and LocalStore.swift have the same columns).
         */
        val MIGRATE_SEND_OPTIONS = listOf(
            "ALTER TABLE messages ADD COLUMN open_mode TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE messages ADD COLUMN image TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE messages ADD COLUMN parse_mode TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE messages ADD COLUMN silent INTEGER NOT NULL DEFAULT 0",
        )

        /**
         * Version 2: bot ids are short strings. Rebuilds both tables with TEXT
         * bot ids (an INTEGER column would turn "123" back into a number); the
         * integer ids already stored become their decimal text until the
         * gateway's list renames them ([renameBot]). Same as LocalStore.swift.
         */
        val MIGRATE_V2 = listOf(
            """
            CREATE TABLE bots_v2 (
              id            TEXT PRIMARY KEY,
              name          TEXT NOT NULL,
              avatar        TEXT NOT NULL DEFAULT '',
              default_level TEXT NOT NULL DEFAULT 'active',
              muted         INTEGER NOT NULL DEFAULT 0,
              pinned        INTEGER NOT NULL DEFAULT 0,
              created_at    INTEGER NOT NULL DEFAULT 0,
              updated_at    INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
            "INSERT INTO bots_v2 SELECT CAST(id AS TEXT), name, avatar, default_level, muted, pinned, created_at, updated_at FROM bots",
            "DROP TABLE bots",
            "ALTER TABLE bots_v2 RENAME TO bots",
            """
            CREATE TABLE messages_v2 (
              id          INTEGER PRIMARY KEY,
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
            )
            """.trimIndent(),
            """
            INSERT INTO messages_v2 SELECT id, CAST(bot_id AS TEXT), title, body, html, data, level, group_key, url,
              copy_text, icon, collapse_id, date, read, notif_id FROM messages
            """.trimIndent(),
            "DROP TABLE messages",
            "ALTER TABLE messages_v2 RENAME TO messages",
            "CREATE INDEX messages_bot ON messages(bot_id, id)",
            "CREATE INDEX messages_collapse ON messages(bot_id, collapse_id) WHERE collapse_id <> ''",
        )
    }
}

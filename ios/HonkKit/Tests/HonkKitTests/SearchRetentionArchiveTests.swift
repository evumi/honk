import Foundation
import Testing
@testable import HonkKit

// The same cases as android/core/src/test/kotlin/dev/evumi/honk/core/SearchRetentionArchiveTest.kt.

@Suite struct SearchTests {
    @Test func matchesTitleAndBodyNewestFirstInPages() throws {
        let store = try tempStore()
        try store.apply(QueuedMessage(id: 1, botID: "bot1", title: "Deploy ok", body: "x", date: 1))
        try store.apply(QueuedMessage(id: 2, botID: "bot2", title: "t", body: "the DEPLOY failed", date: 2))
        try store.apply(QueuedMessage(id: 3, botID: "bot1", title: "部署完成", body: "", date: 3))
        try store.apply(QueuedMessage(id: 4, botID: "bot1", title: "other", body: "none", date: 4))
        #expect(try store.search("deploy").map(\.id) == [2, 1], "ASCII case-insensitive, across bots")
        #expect(try store.search("部署").map(\.id) == [3])
        #expect(try store.search("deploy", limit: 1).map(\.id) == [2])
        #expect(try store.search("deploy", before: 2, limit: 1).map(\.id) == [1])
        #expect(try store.search("   ").isEmpty)
    }

    @Test func wildcardsAreLiteral() throws {
        let store = try tempStore()
        try store.apply(QueuedMessage(id: 1, botID: "bot1", title: "100% done", date: 1))
        try store.apply(QueuedMessage(id: 2, botID: "bot1", title: "a_b", date: 2))
        try store.apply(QueuedMessage(id: 3, botID: "bot1", title: "axb", date: 3))
        try store.apply(QueuedMessage(id: 4, botID: "bot1", title: #"back\slash"#, date: 4))
        #expect(try store.search("%").map(\.id) == [1])
        #expect(try store.search("_").map(\.id) == [2])
        #expect(try store.search("a_b").map(\.id) == [2])
        #expect(try store.search(#"\"#).map(\.id) == [4])
    }

    @Test func searchTracksUpdatesDeletesAndQuotes() throws {
        let store = try tempStore()
        try store.apply(QueuedMessage(id: 1, botID: "bot1", title: "部署完成", body: #"say "hello" now"#, date: 1))
        try store.apply(QueuedMessage(id: 2, botID: "bot1", title: "placeholder", body: "locked", date: 2, placeholder: true))
        #expect(try store.search("部署完").map(\.id) == [1])
        #expect(try store.search(#""hello""#).map(\.id) == [1])
        #expect(try store.search("placeholder").map(\.id) == [2])

        // Repairing a placeholder updates the search index and drops the old text.
        try store.apply(QueuedMessage(id: 2, botID: "bot1", title: "decrypted", body: "secret body", date: 2, placeholder: false))
        #expect(try store.search("placeholder").isEmpty)
        #expect(try store.search("decrypted").map(\.id) == [2])

        // Deleting a message removes it from the search index.
        try store.deleteMessage(id: 1)
        #expect(try store.search("部署完").isEmpty)

        // Resetting clears the search index and subsequent inserts remain searchable.
        try store.reset()
        #expect(try store.search("decrypted").isEmpty)
        try store.apply(QueuedMessage(id: 3, botID: "bot1", title: "fresh alert", body: "ok", date: 3))
        #expect(try store.search("fresh").map(\.id) == [3])
    }

    @Test func windowAroundAMessage() throws {
        let store = try tempStore()
        for i in 1...100 { try store.apply(QueuedMessage(id: Int64(i), botID: "bot1", body: "m\(i)", date: Int64(i))) }
        try store.apply(QueuedMessage(id: 500, botID: "bot2", body: "other bot", date: 500))
        let w = try store.messages(botID: "bot1", around: 50, limit: 10).map(\.id)
        #expect(w == [55, 54, 53, 52, 51, 50, 49, 48, 47, 46], "five newer, the message and the rest older")
        // Near the newest end the window fills up with older ones.
        #expect(try store.messages(botID: "bot1", around: 99, limit: 10).map(\.id) == [100, 99, 98, 97, 96, 95, 94, 93, 92, 91])
        // Not this bot's message: the newest.
        #expect(try store.messages(botID: "bot1", around: 500, limit: 3).map(\.id) == [100, 99, 98])
    }
}

@Suite struct RetentionTests {
    @Test func prunesOldMessagesAndReturnsTheirNotifications() throws {
        let store = try tempStore()
        let day: Int64 = 86_400_000
        let now: Int64 = 1_000 * day
        try store.apply(QueuedMessage(id: 1, botID: "bot1", body: "old", date: now - 40 * day), notificationID: "n1")
        try store.apply(QueuedMessage(id: 2, botID: "bot1", body: "recent", date: now - 10 * day), notificationID: "n2")
        try store.apply(QueuedMessage(id: 3, botID: "bot2", body: "older", date: now - 400 * day))

        #expect(try store.retentionDays == 0)
        #expect(try store.pruneExpired(now: now).isEmpty, "forever keeps everything")
        #expect(try store.exportMessages().count == 3)

        try store.setRetentionDays(30)
        #expect(try store.retentionDays == 30)
        #expect(try store.pruneExpired(now: now) == ["n1"])
        #expect(try store.exportMessages().map(\.id) == [2])

        try store.setRetentionDays(365)
        try store.apply(QueuedMessage(id: 4, botID: "bot1", body: "x", date: now - 366 * day))
        try store.pruneExpired(now: now)
        #expect(try store.exportMessages().map(\.id) == [2])
    }

    @Test func choiceSurvivesAGatewayReset() throws {
        let store = try tempStore()
        try store.setRetentionDays(90)
        try store.setSyncCursor(7)
        try store.reset()
        #expect(store.retentionDays == 90)
        #expect(store.syncCursor == 0)
    }
}

@Suite struct ArchiveTests {
    @Test func linesMatchTheAppAPIAndRoundTrip() throws {
        let store = try tempStore()
        try store.apply(QueuedMessage(id: 1, botID: "bot1", title: "部署", body: "完成 \"ok\"\n第二行", html: "<b>x</b>", data: #"{"a":1}"#,
                                      level: "active", group: "g", url: "https://x.test/a", copy: "c", icon: "bell", open: "url",
                                      image: "https://x.test/i.png", parseMode: "Markdown", silent: true, collapseID: "dep", date: 10))
        try store.apply(QueuedMessage(id: 2, botID: "bot2", body: "plain", date: 20))
        let data = try MessageArchive.encode(try store.exportMessages())
        let lines = String(decoding: data, as: UTF8.self).split(separator: "\n")
        #expect(lines.count == 2)
        #expect(lines[1] == #"{"body":"plain","bot_id":"bot2","date":20,"kind":"message","message_id":2}"#, "empty fields are left out")
        #expect(lines[0].contains(#""id":"dep""#), "the collapse id is `id`, as in the API")

        let back = MessageArchive.decode(data)
        #expect(back.invalid == 0)
        #expect(back.messages.count == 2)
        #expect(back.messages[0].collapseID == "dep" && back.messages[0].body == "完成 \"ok\"\n第二行")
        let m = back.messages[0]
        #expect(m.open == "url" && m.image == "https://x.test/i.png" && m.parseMode == "Markdown" && m.silent)
        #expect(back.messages[1].silent == false && back.messages[1].open == "")
        // Importing keeps them.
        let target = try tempStore()
        _ = try target.importMessages(back.messages)
        let kept = try #require(try target.message(id: 1))
        #expect(kept.open == "url" && kept.image == "https://x.test/i.png" && kept.parseMode == "Markdown" && kept.silent)
    }

    @Test func badLinesAreCounted() {
        let text = "\n{\"message_id\":1,\"bot_id\":\"b\",\"kind\":\"message\",\"date\":1}\r\nnot json\n{\"bot_id\":\"b\"}\n  \n"
        let d = MessageArchive.decode(Data(text.utf8))
        #expect(d.messages.map(\.id) == [1])
        #expect(d.invalid == 2)
    }

    @Test func importIsIdempotentAndSkipsUnknownBots() throws {
        let source = try tempStore()
        try source.apply(QueuedMessage(id: 1, botID: "bot1", body: "a", collapseID: "k", date: 1))
        try source.apply(QueuedMessage(id: 2, botID: "bot1", body: "b", date: 2))
        try source.apply(QueuedMessage(id: 3, botID: "bot2", body: "c", date: 3))
        try source.apply(QueuedMessage(id: 4, botID: "bot1", body: "newer k", collapseID: "k", date: 4))
        let archive = try MessageArchive.encode(try source.exportMessages(botID: "bot1"))
        #expect(try source.exportMessages(botID: "bot1").map(\.id) == [2, 4])

        let target = try tempStore()
        try target.deleteBot(id: "bot2")
        let items = MessageArchive.decode(archive).messages + [QueuedMessage(id: 9, botID: "gone", body: "z", date: 9)]
        let first = try target.importMessages(items)
        #expect(first == .init(imported: 2, existing: 0, unknownBot: 1))
        #expect(try target.exportMessages().map(\.id) == [2, 4])
        #expect(try target.unreadCount(botID: "bot1") == 0, "imported messages arrive read")

        let again = try target.importMessages(items)
        #expect(again == .init(imported: 0, existing: 2, unknownBot: 1))
        #expect(try target.exportMessages().map(\.id) == [2, 4])

        // An older message of a collapse id does not replace a newer stored one.
        let old = try target.importMessages([QueuedMessage(id: 1, botID: "bot1", body: "a", collapseID: "k", date: 1)])
        #expect(old.existing == 1)
        #expect(try target.exportMessages().map(\.id) == [2, 4])
    }

    @Test func fileNames() {
        let d = Date(timeIntervalSince1970: 1_767_312_000) // 2026-01-02 UTC
        #expect(MessageArchive.fileName(botName: nil, now: d).hasPrefix("honk-all-"))
        #expect(MessageArchive.fileName(botName: "My Bot/部署", now: d).hasPrefix("honk-My-Bot-部署-"))
        #expect(MessageArchive.fileName(botName: "///", now: d).hasPrefix("honk-bot-"))
    }

    @Test func snoozeQuietHoursAndStarred() throws {
        let s = try tempStore()
        try s.replaceBots([Bot(id: "b1", name: "Ops"), Bot(id: "b2", name: "CI")])
        let day: Int64 = 86_400_000
        let now: Int64 = 100 * day
        try s.apply(QueuedMessage(id: 1, botID: "b1", body: "old starred", date: now - 40 * day))
        try s.apply(QueuedMessage(id: 2, botID: "b1", body: "old plain", date: now - 40 * day))
        try s.apply(QueuedMessage(id: 3, botID: "b2", body: "fresh", date: now))

        // Snooze silences until expiry and drops unread badge count while active.
        try s.setMuted(botID: "b1", false, until: now + 3_600_000)
        #expect(try s.isMuted(botID: "b1", now: now) == true)
        #expect(try s.isMuted(botID: "b1", now: now + 3_600_000) == false)
        #expect(try s.unreadTotal(now: now) == 1)
        #expect(try s.unreadTotal(now: now + 3_600_000) == 3)
        #expect(try s.chats().first(where: { $0.bot.id == "b1" })?.mutedUntil == now + 3_600_000)

        // Overnight quiet hours (23:00 - 08:00) allow timeSensitive when configured.
        let dnd = QuietHours(enabled: true, start: 23 * 60, end: 8 * 60, allowTimeSensitive: true)
        try s.setQuietHours(dnd)
        #expect(s.quietHours == dnd)
        #expect(dnd.isActive(minuteOfDay: 23 * 60 + 30) == true)
        #expect(dnd.isActive(minuteOfDay: 2 * 60) == true)
        #expect(dnd.isActive(minuteOfDay: 8 * 60) == false)
        #expect(dnd.isActive(minuteOfDay: 14 * 60) == false)

        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0)!
        let midnightMS = Int64(utc.date(from: DateComponents(year: 2026, month: 6, day: 1, hour: 1, minute: 0))!.timeIntervalSince1970 * 1000)
        #expect(try s.shouldSilence(botID: "b2", level: "active", now: midnightMS, calendar: utc) == true)
        #expect(try s.shouldSilence(botID: "b2", level: "timeSensitive", now: midnightMS, calendar: utc) == false)

        // Starred messages survive retention pruning and appear in starredMessages().
        try s.setStarred(messageID: 1, true)
        try s.setRetentionDays(30)
        _ = try s.pruneExpired(now: now)
        #expect(try s.message(id: 1)?.starred == true)
        #expect(try s.message(id: 2) == nil)
        #expect(try s.starredMessages().map(\.id) == [1])
        #expect(try s.starredMessages(botID: "b2").isEmpty)

        // reset() keeps quietHours just like retention.
        _ = try s.reset()
        #expect(s.quietHours == dnd)
    }

    @Test func collapseArchiveAndRenamePreservation() throws {
        let s = try tempStore()
        try s.replaceBots([Bot(id: "b1", name: "Ops"), Bot(id: "b2", name: "CI")])
        let now: Int64 = 1_700_000_000_000

        // Starring a collapsed message survives subsequent collapse replacement.
        try s.apply(QueuedMessage(id: 1, botID: "b1", body: "v1", collapseID: "dep", date: now))
        try s.setStarred(messageID: 1, true)
        try s.apply(QueuedMessage(id: 2, botID: "b1", body: "v2", collapseID: "dep", date: now + 1_000))
        #expect(try s.message(id: 2)?.starred == true)

        // JSONL archive preserves starred status on export/import round-trip.
        let encoded = try MessageArchive.encode(try s.exportMessages(botID: "b1"))
        #expect(String(decoding: encoded, as: UTF8.self).contains("\"starred\":true"))
        let target = try tempStore()
        try target.replaceBots([Bot(id: "b1", name: "Ops")])
        let decoded = MessageArchive.decode(encoded)
        #expect(decoded.invalid == 0)
        _ = try target.importMessages(decoded.messages)
        #expect(try target.message(id: 2)?.starred == true)

        // renameBot keeps muted and muted_until mutually exclusive.
        try s.setMuted(botID: "b1", true, until: 0)
        try s.setMuted(botID: "b2", false, until: now + 3_600_000)
        try s.renameBot(from: "b1", to: "b2")
        let merged = try #require(try s.chats().first(where: { $0.bot.id == "b2" }))
        #expect(merged.muted == true)
        #expect(merged.mutedUntil == 0)

        // QuietHours normalizes out-of-range mutated start/end.
        var q = QuietHours(enabled: true, start: 0, end: 60)
        q.start = -60   // 23:00
        q.end = 1500    // 01:00
        #expect(q.isActive(minuteOfDay: 23 * 60 + 30) == true)
        #expect(q.isActive(minuteOfDay: 30) == true)
        #expect(q.isActive(minuteOfDay: 120) == false)
    }
}

import HonkKit
import UserNotifications

/// Runs for every message push (`mutable-content: 1`): fetches the full
/// message, stores it in the App Group, and turns the banner into a
/// communication notification with the bot's avatar. The banner text comes
/// from the fetched message and the local bot (`BannerText`): a push without
/// content (HONK_PUSH_CONTENT=none) has none of its own. Whatever fails, the
/// banner from the push itself, or "New notification", is still shown.
///
/// The system gives the extension about 30 seconds. The whole handling has its
/// own deadline (`budget`): at it the work is cancelled and the best content so
/// far is delivered. Each request has a short timeout, and the image and the
/// avatar download at the same time.
final class NotificationService: UNNotificationServiceExtension {
    /// The deadline for the whole handling, in seconds.
    private static let budget: TimeInterval = 20
    /// Short per-request timeouts so total network work stays below `budget`.
    private static let fetchTimeout: TimeInterval = 6
    private static let auxTimeout: TimeInterval = 4
    /// The key refresh runs at most this often (milliseconds), however many messages cannot be opened.
    private static let keyRefreshInterval: Int64 = 5 * 60 * 1000

    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var best: UNNotificationContent?
    private let lock = NSLock()

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        lock.lock()
        self.contentHandler = contentHandler
        self.best = request.content
        lock.unlock()

        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            deliver(request.content)
            return
        }
        guard let info = PushInfo(userInfo: content.userInfo), info.kind == .message else {
            deliver(content)
            return
        }
        let work = Task {
            await Self.process(request: request, content: content, info: info) { [weak self] snapshot in
                self?.updateBest(snapshot)
            }
        }
        // At the deadline: stop the work and deliver what there is.
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(Self.budget * 1_000_000_000))
            guard !Task.isCancelled else { return }
            work.cancel()
            self.deliverBest(fallback: request.content)
        }
        Task {
            let result = await work.value
            timer.cancel()
            self.deliver(result)
        }
    }

    override func serviceExtensionTimeWillExpire() {
        deliverBest(fallback: nil)
    }

    private func updateBest(_ content: UNNotificationContent) {
        let snapshot = (content.copy() as? UNNotificationContent) ?? content
        lock.lock()
        best = snapshot
        lock.unlock()
    }

    private func deliverBest(fallback: UNNotificationContent?) {
        lock.lock()
        let current = best ?? fallback
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        if let current { handler?(current) }
    }

    /// Calls the content handler once.
    private func deliver(_ content: UNNotificationContent) {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        handler?(content)
    }

    private static func pushLevel(of content: UNNotificationContent) -> String {
        if #available(iOS 15.0, *) {
            switch content.interruptionLevel {
            case .timeSensitive: return "timeSensitive"
            case .passive: return "passive"
            case .active: return "active"
            default: return ""
            }
        }
        return ""
    }

    private static func process(request: UNNotificationRequest, content: UNMutableNotificationContent,
                                info: PushInfo, publishBest: (UNNotificationContent) -> Void) async -> UNNotificationContent {
        let initialPushLevel = pushLevel(of: content)
        let config = HonkConfig.fromBundle()
        // NSE never searches: skip FTS5 setup/rebuild inside the 20s / 24 MB extension budget.
        guard let store = try? LocalStore(appGroup: config.appGroup, enableFTS: false) else { return content }
        let creds = CredentialStore(accessGroup: config.keychainGroup).load()

        // Apply initial mute/snooze/quiet-hours check BEFORE network calls so a timeout never rings aloud.
        let initialBot = (try? store.bot(id: info.botID)) ?? nil
        let initialLevel = !initialPushLevel.isEmpty ? initialPushLevel : (initialBot?.defaultLevel ?? "")
        if (try? store.shouldSilence(botID: info.botID, level: initialLevel)) == true,
           let quietFallback = content.mutableCopy() as? UNMutableNotificationContent {
            quietFallback.sound = nil
            if #available(iOS 15.0, *) { quietFallback.interruptionLevel = .passive }
            publishBest(quietFallback)
        }

        var message: StoredMessage?
        if let creds {
            let api = APIClient(baseURL: config.gatewayURL, secret: creds.secret, timeout: fetchTimeout)
            // The app may not have run since the gateway gave this bot a short
            // id: rename it first so its name, avatar and mute flag apply. It
            // asks only while legacy ids are stored.
            await LegacyBotIDs.renameBeforePush(store: store, tokens: BotTokenStore(accessGroup: config.keychainGroup),
                                                api: APIClient(baseURL: config.gatewayURL, secret: creds.secret, timeout: auxTimeout))
            // A sealed message is decrypted here (the key is in the shared keychain
            // group); one that cannot be opened is stored as a placeholder and
            // the banner says so.
            let keys = BotKeyStore(accessGroup: config.keychainGroup)
            let opener = MessageOpener(keys: keys)
            let item = try? await api.message(id: info.messageID)
            if let item, !opener.opens(item), (try? store.claimSlot("key-refresh", interval: keyRefreshInterval)) == true {
                let ring = KeyRing(keys: keys, group: GroupKeyStore(accessGroup: config.keychainGroup))
                let auxAPI = APIClient(baseURL: config.gatewayURL, secret: creds.secret, timeout: auxTimeout)
                if let bots = try? await auxAPI.listBots() { await ring.reconcile(bots: bots, createGroupKey: false) { _, _ in } }
            }
            if let item, let m = opener.open(item),
               let r = try? store.apply(m, notificationID: request.identifier) {
                message = r.message
                if !r.staleNotificationIDs.isEmpty {
                    UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: r.staleNotificationIDs)
                }
            }
        }

        let bot = (try? store.bot(id: info.botID)) ?? nil
        let level = [message?.level, initialPushLevel, bot?.defaultLevel].compactMap { $0 }.first { !$0.isEmpty } ?? ""
        let silenced = (try? store.shouldSilence(botID: info.botID, level: level)) == true
        if silenced {
            content.sound = nil
            if #available(iOS 15.0, *) { content.interruptionLevel = .passive }
        }
        content.badge = NSNumber(value: (try? store.unreadTotal()) ?? 0)
        // One thread per bot, and per message group when the message has one.
        let group = message?.group ?? NotificationThread.group(fromAPNsThread: content.threadIdentifier, botID: info.botID)
        content.threadIdentifier = NotificationThread.identifier(botID: info.botID, group: group)
        if let message {
            content.categoryIdentifier = NotificationPlan.categoryID(for: message)
        }
        ChangeSignal.post()
        publishBest(content)

        // The picture and the avatar (the message's own icon, else the bot's) download at the same time.
        let avatar = Avatar(message?.icon.isEmpty == false ? message!.icon : bot?.avatar ?? "")
        let imageURL = message?.image ?? ""
        async let imageFile: URL? = downloadImage(imageURL)
        async let imageData: Data? = avatarData(avatar, appGroup: config.appGroup)
        if let file = await imageFile, let attachment = try? UNNotificationAttachment(identifier: "image", url: file) {
            content.attachments = [attachment]
        }
        let png = CommunicationNotification.render(avatar, imageData: await imageData, level: level, silenced: silenced)
        let text = BannerText.choose(
            message: message, botName: bot?.name,
            pushTitle: content.title, pushSubtitle: content.subtitle, pushBody: content.body,
            fallback: NSLocalizedString("New notification", comment: "Banner when the message could not be fetched"))
        return CommunicationNotification.content(content, botID: info.botID, botName: text.botName,
                                                 title: text.title, body: text.body, avatarPNG: png)
    }

    private static func downloadImage(_ url: String) async -> URL? {
        guard !url.isEmpty else { return nil }
        return await NotificationImage().download(url, timeout: auxTimeout)
    }

    private static func avatarData(_ avatar: Avatar, appGroup: String) async -> Data? {
        switch avatar {
        case let .image(url): return await ImageCache(appGroup: appGroup).data(for: url, timeout: auxTimeout)
        case .local: return LocalAvatars(appGroup: appGroup).data(for: avatar.stringValue)
        case .preset, .bloub: return nil
        }
    }
}

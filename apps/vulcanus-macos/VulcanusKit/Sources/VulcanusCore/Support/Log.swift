import Foundation
import os

/// Diagnostics for developers; nothing here is shown to the person using the app.
public enum Log {
    static let logger = Logger(subsystem: "dev.vulcanus.macos", category: "core")

    public static func info(_ message: String) {
        logger.info("\(message, privacy: .public)")
    }

    public static func warning(_ message: String) {
        logger.warning("\(message, privacy: .public)")
    }

    public static func error(_ message: String) {
        logger.error("\(message, privacy: .public)")
    }
}

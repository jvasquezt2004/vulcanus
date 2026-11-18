import Foundation

/// An error whose message is meant for the person using the app, not a stack trace.
public struct VulcanusError: Error, LocalizedError, Sendable, Hashable, CustomStringConvertible {
    public var message: String

    public init(_ message: String) {
        self.message = message
    }

    public var errorDescription: String? { message }
    public var description: String { message }
}

extension Error {
    /// The text to show for any error: our own messages verbatim, others by description.
    public var userMessage: String {
        if let error = self as? VulcanusError { return error.message }
        if let error = self as? LocalizedError, let description = error.errorDescription { return description }
        return String(describing: self)
    }
}

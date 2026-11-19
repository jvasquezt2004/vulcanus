import Darwin
import Foundation
import Synchronization

/// A program to run: an explicit argv, environment and working folder. Nothing is inherited
/// implicitly, which is what lets the sandbox rebuild the environment from an allow-list.
public struct Command: Sendable, Hashable {
    public var executable: String
    public var arguments: [String]
    public var environment: [String: String]
    public var currentDirectory: String?

    public init(_ executable: String, _ arguments: [String] = [], environment: [String: String]? = nil, currentDirectory: String? = nil) {
        self.executable = executable
        self.arguments = arguments
        self.environment = environment ?? ProcessInfo.processInfo.environment
        self.currentDirectory = currentDirectory
    }

    @discardableResult
    public mutating func arg(_ values: String...) -> Command {
        arguments.append(contentsOf: values)
        return self
    }

    public func adding(_ values: [String]) -> Command {
        var copy = self
        copy.arguments.append(contentsOf: values)
        return copy
    }

    public func env(_ key: String, _ value: String) -> Command {
        var copy = self
        copy.environment[key] = value
        return copy
    }

    public func inDirectory(_ path: String?) -> Command {
        var copy = self
        copy.currentDirectory = path
        return copy
    }
}

/// How a standard stream of the child is connected.
public enum StandardStream: @unchecked Sendable {
    case null
    case pipe
    case inherit
    /// An already open file (for example an identity-checked archive given to `bsdtar` as stdin).
    case file(FileHandle)
}

/// A spawned process that leads its own process group, so stopping it also stops everything it
/// started (MCP servers, tool processes). The group is killed when the object is released.
public final class ChildProcess: Sendable {
    public let pid: pid_t
    /// Write end of the child's stdin, when piped.
    public let stdin: FileHandle?
    /// Read ends of the child's stdout and stderr, when piped.
    public let stdout: FileHandle?
    public let stderr: FileHandle?
    private let ownsGroup: Bool

    private struct State {
        var status: Int32?
        var waiters: [CheckedContinuation<Int32, Never>] = []
        var reaped = false
    }
    private let state = Locked(State())

    public init(
        _ command: Command, stdin stdinMode: StandardStream = .null, stdout stdoutMode: StandardStream = .pipe,
        stderr stderrMode: StandardStream = .pipe, ownProcessGroup: Bool = true
    ) throws {
        var actions = posix_spawn_file_actions_t(bitPattern: 0)
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        var attributes = posix_spawnattr_t(bitPattern: 0)
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }

        var parentEnds: [Int32?] = [nil, nil, nil]
        var childEnds: [Int32] = []
        defer { childEnds.forEach { close($0) } }
        func cleanupParentEnds() { parentEnds.compactMap { $0 }.forEach { close($0) } }

        for (fd, mode) in [(Int32(0), stdinMode), (1, stdoutMode), (2, stderrMode)] {
            switch mode {
            case .null:
                posix_spawn_file_actions_addopen(&actions, fd, "/dev/null", fd == 0 ? O_RDONLY : O_WRONLY, 0)
            case .inherit:
                posix_spawn_file_actions_addinherit_np(&actions, fd)
            case .file(let handle):
                posix_spawn_file_actions_adddup2(&actions, handle.fileDescriptor, fd)
            case .pipe:
                var ends: [Int32] = [0, 0]
                guard pipe(&ends) == 0 else {
                    cleanupParentEnds()
                    throw VulcanusError("Cannot create a pipe: \(String(cString: strerror(errno)))")
                }
                let (childEnd, parentEnd) = fd == 0 ? (ends[0], ends[1]) : (ends[1], ends[0])
                _ = fcntl(parentEnd, F_SETFD, FD_CLOEXEC)
                if fd == 0 { _ = fcntl(parentEnd, F_SETNOSIGPIPE, 1) }
                posix_spawn_file_actions_adddup2(&actions, childEnd, fd)
                childEnds.append(childEnd)
                parentEnds[Int(fd)] = parentEnd
            }
        }
        if let directory = command.currentDirectory {
            posix_spawn_file_actions_addchdir_np(&actions, directory)
        }

        // Own process group; only the three standard descriptors are inherited; default signals.
        // An interactive child (the headless sandbox CLI) stays in the terminal's foreground group.
        var flags = POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
        if ownProcessGroup { flags |= POSIX_SPAWN_SETPGROUP }
        posix_spawnattr_setflags(&attributes, Int16(flags))
        posix_spawnattr_setpgroup(&attributes, 0)
        var all = sigset_t()
        sigfillset(&all)
        posix_spawnattr_setsigdefault(&attributes, &all)
        var none = sigset_t()
        sigemptyset(&none)
        posix_spawnattr_setsigmask(&attributes, &none)

        let argv = ([command.executable] + command.arguments).map { strdup($0) } + [nil]
        let envp = command.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer {
            argv.forEach { free($0) }
            envp.forEach { free($0) }
        }
        var pid: pid_t = 0
        let result = posix_spawn(&pid, command.executable, &actions, &attributes, argv, envp)
        guard result == 0 else {
            cleanupParentEnds()
            let reason = String(cString: strerror(result))
            throw VulcanusError("Cannot start \(command.executable): \(reason)")
        }
        self.pid = pid
        ownsGroup = ownProcessGroup
        stdin = parentEnds[0].map { FileHandle(fileDescriptor: $0, closeOnDealloc: true) }
        stdout = parentEnds[1].map { FileHandle(fileDescriptor: $0, closeOnDealloc: true) }
        stderr = parentEnds[2].map { FileHandle(fileDescriptor: $0, closeOnDealloc: true) }

        let reaper = Thread { [state, pid] in
            var status: Int32 = 0
            while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
            let waiters = state.withLock { state in
                state.status = status
                state.reaped = true
                defer { state.waiters = [] }
                return state.waiters
            }
            waiters.forEach { $0.resume(returning: status) }
        }
        reaper.name = "vulcanus.reaper.\(pid)"
        reaper.start()
    }

    deinit {
        killGroup()
    }

    /// Sends SIGKILL to the whole group (no-op once the leader is reaped and nothing remains).
    public func killGroup() {
        if ownsGroup {
            Darwin.kill(-pid, SIGKILL)
        } else if !hasExited {
            Darwin.kill(pid, SIGKILL)
        }
    }

    /// Kills the group and waits for the leader to be reaped.
    public func cleanup() async {
        killGroup()
        _ = await waitStatus()
    }

    public var hasExited: Bool { state.withLock { $0.reaped } }

    /// The raw `waitpid` status, once the process has exited.
    public func waitStatus() async -> Int32 {
        await withCheckedContinuation { continuation in
            let status = state.withLock { state -> Int32? in
                if let status = state.status { return status }
                state.waiters.append(continuation)
                return nil
            }
            if let status { continuation.resume(returning: status) }
        }
    }

    /// The exit code, or `nil` when the process was ended by a signal.
    public func wait() async -> ExitStatus {
        ExitStatus(raw: await waitStatus())
    }
}

public struct ExitStatus: Sendable, Hashable, CustomStringConvertible {
    public var raw: Int32

    /// Exit code for a normal exit, `nil` when killed by a signal.
    public var code: Int32? { raw & 0x7f == 0 ? (raw >> 8) & 0xff : nil }
    public var signal: Int32? { raw & 0x7f == 0 ? nil : raw & 0x7f }
    public var success: Bool { code == 0 }

    public var description: String {
        if let code { return "exit status: \(code)" }
        return "signal: \(signal ?? 0)"
    }
}

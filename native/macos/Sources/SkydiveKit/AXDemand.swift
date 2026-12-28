import Foundation
import os

/// Keep a frame anchor even when there is no request for a table. An explicit
/// lookup must never drift to another frame while queued on the serial AX lane.
struct AXDemand {
    enum Reason: String, Sendable { case frame, inspect, event, coverage, explicit }
    let negotiated: Bool
    let drive: Bool

    var active: Bool { negotiated && drive }

    func allows(_ reason: Reason, background: Bool) -> Bool {
        !active || background || reason == .explicit
    }

    func accepts(_ current: AXObservationQueue.Request, requested: AXObservationQueue.Request?) -> Bool {
        !active || current.target.background || current == requested
    }
}

/// Process-local counters. No labels, text, identifiers, coordinates or frame data.
/// Count starts before the walk, including failures that never reach the socket.
final class AXActivity: @unchecked Sendable {
    struct Totals: Sendable {
        var requests: [AXDemand.Reason: Int] = [:]
        var starts: [AXDemand.Reason: Int] = [:]
        var coalesced = 0
        var discarded = 0
        var duplicates = 0
        var published = 0
        var elements = 0
        var wallMs = 0.0
        var privacyPasses = 0
        var localChecks = 0
        var localChanges = 0
    }

    private let lock = NSLock()
    private var totals = Totals()
    private static let log = Logger(subsystem: "com.heylinger.skydive", category: "AXActivity")

    var snapshot: Totals { lock.withLock { totals } }
    func record(_ change: (inout Totals) -> Void) { lock.withLock { change(&totals) } }

    func report() {
        let s = snapshot
        let starts = s.starts.values.reduce(0, +)
        let requests = s.requests.values.reduce(0, +)
        Self.log.info("AX requested=\(requests) started=\(starts) frame=\(s.starts[.frame, default: 0]) inspect=\(s.starts[.inspect, default: 0]) event=\(s.starts[.event, default: 0]) coverage=\(s.starts[.coverage, default: 0]) explicit=\(s.starts[.explicit, default: 0]) duplicate=\(s.duplicates) published=\(s.published) discarded=\(s.discarded) coalesced=\(s.coalesced) elements=\(s.elements) ms=\(s.wallMs) privacy=\(s.privacyPasses) local=\(s.localChecks) changed=\(s.localChanges)")
    }
}

/// Privacy coverage is independent of the actionable table and survives
/// action/plan eviction. Never hold the state lock across an AX round trip.
final class AXPrivacyCoverage: @unchecked Sendable {
    private let lock = NSLock()
    private var revision: UInt64 = 0
    private var current: (pid: pid_t, generation: UUID)?
    private var masks: [pid_t: [CGRect]] = [:]

    var rectangles: [CGRect] { lock.withLock { masks.values.flatMap { $0 } } }

    func invalidate(pid: pid_t? = nil, valueOnly: Bool = false) {
        lock.withLock {
            if let pid, let current, current.pid != pid { return }
            if valueOnly, let current, masks[current.pid]?.isEmpty == true { return }
            current = nil
            revision &+= 1
        }
    }

    func refresh(pid: pid_t, access: AXWindowAccess, discover: () -> [CGRect]?) -> UInt64? {
        let (token, known) = lock.withLock {
            if current?.pid == pid && current?.generation == access.generation { return (revision, true) }
            // A switch also retires the former PID's fence. While checking the
            // new window, an event for either PID must cancel this discovery.
            current = nil
            revision &+= 1
            return (revision, false)
        }
        if known { return token }
        guard let next = discover() else { return nil }
        return lock.withLock {
            guard token == revision else { return nil }
            masks[pid] = next
            current = (pid, access.generation)
            return revision
        }
    }

    func valid(_ token: UInt64, pid: pid_t, access: AXWindowAccess) -> Bool {
        lock.withLock { revision == token && current?.pid == pid && current?.generation == access.generation }
    }
}

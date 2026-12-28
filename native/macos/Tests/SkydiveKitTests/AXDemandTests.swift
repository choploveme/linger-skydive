import Foundation
import XCTest
@testable import SkydiveKit

final class AXDemandTests: XCTestCase {
    private let target = AXObservationQueue.Target(bundleID: "test.app", pid: 42, background: false)

    func testOnlyNegotiatedDriveCanSuppressAutomaticTables() {
        for negotiated in [true, false] {
            for drive in [true, false] {
                let policy = AXDemand(negotiated: negotiated, drive: drive)
                for reason: AXDemand.Reason in [.frame, .inspect, .event, .coverage] {
                    XCTAssertEqual(policy.allows(reason, background: false), !negotiated || !drive)
                    XCTAssertTrue(policy.allows(reason, background: true))
                }
                XCTAssertTrue(policy.allows(.explicit, background: false))
            }
        }
    }

    func testDelayedRequestCannotFollowANewFrameOrAnInvalidatedGeneration() throws {
        let policy = AXDemand(negotiated: true, drive: true)
        var queue = AXObservationQueue()
        let request = try XCTUnwrap(queue.enqueue(frameSeq: 5, captureMs: 10, target: target))
        XCTAssertTrue(policy.accepts(request, requested: request))
        let invalid = try XCTUnwrap(queue.invalidate(pid: 42))
        XCTAssertFalse(policy.accepts(invalid, requested: request))
        let next = try XCTUnwrap(queue.enqueue(frameSeq: 6, captureMs: 12, target: target))
        XCTAssertFalse(policy.accepts(next, requested: invalid))
        XCTAssertNil(queue.rescan(frameSeq: 5))
        XCTAssertEqual(queue.rescan(frameSeq: 6), next)
        queue.didAct(at: 13)
        XCTAssertNil(queue.rescan(frameSeq: 6))
    }

    func testPreviousPIDCannotHideInvalidationDuringWindowSwitch() throws {
        let state = AXPrivacyCoverage()
        let access = AXWindowAccess.unrestricted
        let previous = try XCTUnwrap(state.refresh(pid: 42, access: access) { [] })
        XCTAssertNil(state.refresh(pid: 99, access: access) {
            state.invalidate(pid: 99)
            return []
        })
        XCTAssertFalse(state.valid(previous, pid: 42, access: access))
    }

    func testIndependentPrivacyMaskSurvivesPartialOrRacingDiscovery() throws {
        let guardState = AXPrivacyCoverage()
        let old = AXWindowAccess.unrestricted
        let replacement = AXWindowAccess()
        let rect = CGRect(x: 3, y: 8, width: 150, height: 30)
        let t = try XCTUnwrap(guardState.refresh(pid: 42, access: old) { [rect] })
        XCTAssertTrue(guardState.valid(t, pid: 42, access: old))
        XCTAssertFalse(guardState.valid(t, pid: 42, access: replacement))
        XCTAssertEqual(guardState.refresh(pid: 42, access: old) { XCTFail("duplicate discovery"); return nil }, t)
        guardState.invalidate(pid: 42)
        XCTAssertFalse(guardState.valid(t, pid: 42, access: old))
        XCTAssertNil(guardState.refresh(pid: 42, access: replacement) { nil })
        XCTAssertEqual(guardState.rectangles, [rect])
        XCTAssertNil(guardState.refresh(pid: 42, access: replacement) {
            guardState.invalidate(pid: 42)
            return []
        })
        XCTAssertEqual(guardState.rectangles, [rect])
        XCTAssertNotNil(guardState.refresh(pid: 42, access: replacement) { [] })
        XCTAssertTrue(guardState.rectangles.isEmpty)
    }
}

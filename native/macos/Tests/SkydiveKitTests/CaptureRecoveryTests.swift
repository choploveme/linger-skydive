import CoreGraphics
import Foundation
import os
import ScreenCaptureKit
import Testing
@testable import SkydiveKit

struct CaptureRecoveryTests {
    private func fixture() -> (ScreenCaptureManager, DisplayFrameFence, SCStream) {
        let fence = DisplayFrameFence()
        let manager = ScreenCaptureManager(privacyPolicy: PrivacyPolicy(), frameFence: fence)
        // Identity only. Never attach outputs, start capture or enumerate a real display.
        let stream = SCStream(filter: SCContentFilter(), configuration: SCStreamConfiguration(), delegate: nil)
        manager.configureForPeekCoalescingTesting(activeDisplayID: 2, knownDisplayIDs: [1, 2],
                                                 isSwitching: false, frameGen: 7, stream: stream)
        return (manager, fence, stream)
    }

    @Test func retiredStreamCannotReportAStopAgainstItsReplacement() {
        let (manager, fence, _) = fixture()
        let old = SCStream(filter: SCContentFilter(), configuration: SCStreamConfiguration(), delegate: nil)
        let errors = OSAllocatedUnfairLock(initialState: [String]())
        manager.onError = { message in errors.withLock { $0.append(message) } }

        manager.stream(old, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                      code: SCStreamError.Code.userStopped.rawValue))
        #expect(errors.withLock { $0 }.isEmpty)
        #expect(fence.validate(commandFrameGen: 7))
        #expect(manager.isStreamActive)
    }

    @Test func userStopInvalidatesTheObservationAndCannotBeUndoneByAutomaticWake() {
        let (manager, fence, stream) = fixture()
        manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                         code: SCStreamError.Code.userStopped.rawValue))
        #expect(!manager.isStreamActive)
        #expect(!fence.validate(commandFrameGen: 7))
        #expect(!manager.wakeFromHibernate().woke)
        #expect(manager.beginWakeRefresh() == nil)
    }

    @Test func identicalFreshStillSatisfiesWakeEvenWhenIdlePixelsAreDeduplicated() {
        let diff = FrameChangeDetector(gridWidth: 4, gridHeight: 4)
        let pixels = Array(repeating: UInt8(80), count: 16)
        var frames = PostActionFrames()
        #expect(diff.evaluate(lumaGrid: pixels, now: 1).changed)
        #expect(frames.publish(at: 1_000, request: nil) == true)
        #expect(!diff.evaluate(lumaGrid: pixels, now: 120, allowKeepalive: false).changed)

        #expect(frames.request(after: 120_000) == true)
        let still = StillFrameRequest.postAction(afterMs: 120_000)
        #expect(frames.decision(at: 120_035, request: still) == .send)
        #expect(frames.publish(at: 120_035, request: still) == true)
        #expect(frames.hasStandardFrame(since: 120_000))
        #expect(frames.decision(at: 120_050, request: nil) == .changedOnly)
    }

    @Test func silentStreamGetsOneRecoveryOnItsOriginalDisplay() throws {
        let (manager, fence, _) = fixture()
        manager.setDisplayLock(locked: true, displayID: 2)
        let probe = try #require(manager.beginWakeRefresh())
        #expect(!fence.validate(commandFrameGen: 7))
        #expect(manager.requiresFreshFrame)
        #expect(manager.beginWakeRefresh() == nil)
        #expect(probe.displayID == 2)
        #expect(manager.claimWakeRestart(probe, permitted: true) != nil)
        #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
        #expect(manager.requiresFreshFrame)
        #expect(manager.currentLockedDisplayID == 2)
    }

    @Test func unlockDuringDisplayReconfigurationInvalidatesHostWithoutCompetingForTheStream() {
        for pending in [true, false] {
            let (manager, fence, _) = fixture()
            manager.configureForPeekCoalescingTesting(activeDisplayID: 2, knownDisplayIDs: [1, 2],
                                                      isSwitching: true, pendingSwitch: pending, frameGen: 7)
            let refreshes = OSAllocatedUnfairLock(initialState: 0)
            manager.onWakeRefresh = { _ in refreshes.withLock { $0 += 1 } }
            _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
            manager.checkCaptureAfterWake { true }
            _ = manager.applyPrivacyDecision(.allowed, bundleID: nil)
            manager.checkCaptureAfterWake { true }
            #expect(refreshes.withLock { $0 } == 1)
            #expect(!fence.validate(commandFrameGen: 7))
            #expect(manager.requiresFreshFrame)
            #expect(manager.currentPeekStateForTesting().pendingStreamSwitch == pending)
        }
    }

    @Test func aWakeDeadlineExpiresWhenOwnershipOrPermissionChanges() throws {
        for change in ["permission", "display", "lock", "pause", "power", "user", "stop"] {
            let (manager, fence, stream) = fixture()
            let probe = try #require(manager.beginWakeRefresh())
            switch change {
            case "display": _ = fence.bumpGeneration()
            case "lock": manager.setDisplayLock(locked: true, displayID: 1)
            case "pause": _ = manager.setComposerPause(.menu, active: true)
            case "power": _ = manager.wakeFromHibernate(startStream: false)
            case "user":
                manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                                 code: SCStreamError.Code.userStopped.rawValue))
            case "stop": manager.stop()
            default: break
            }
            #expect(manager.claimWakeRestart(probe, permitted: change != "permission") == nil, "\(change)")
            #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
        }
    }

    @Test func preWakeBufferAndInspectCannotSatisfyAStandardRefresh() {
        var frames = PostActionFrames()
        #expect(frames.requestAfterWake(at: 300) == true)
        #expect(frames.decision(at: 305, request: nil, hasCaptureTime: false) == .discard)
        #expect(frames.publish(at: 299, request: nil) == false)
        #expect(frames.publish(at: 310, request: .inspect(id: "detail")) == true)
        #expect(!frames.hasStandardFrame(since: 300))
        #expect(frames.awaitingWakeFrame)
        #expect(frames.publish(at: 350, request: nil) == true)
        #expect(frames.hasStandardFrame(since: 300))
        #expect(!frames.awaitingWakeFrame)
    }

    @Test func onlyTheFinalUnlockStartsARefreshAndRelockingCancelsIt() {
        let (manager, fence, _) = fixture()
        let privacy = OSAllocatedUnfairLock(initialState: VoicePrivacy())
        privacy.withLock {
            $0.enter(.locked)
            $0.enter(.inactive)
            $0.leave(.locked, at: 1_000)
        }
        let allowed: @Sendable () -> Bool = { privacy.withLock { !$0.awaitingUnlock } }
        manager.checkCaptureAfterWake(ownsSession: allowed)
        #expect(fence.validate(commandFrameGen: 7))
        privacy.withLock { $0.leave(.inactive, at: 1_010) }
        manager.checkCaptureAfterWake(ownsSession: allowed)
        manager.checkCaptureAfterWake(ownsSession: allowed)
        #expect(fence.currentSnapshot().frameGen == 8)
        #expect(manager.requiresFreshFrame)
        privacy.withLock { $0.enter(.locked) }
        _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
        #expect(manager.beginWakeRefresh() == nil)
    }

    @Test func systemStopInvalidatesCurrentStreamWithoutDisablingAFutureWake() throws {
        let (manager, fence, stream) = fixture()
        manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                         code: SCStreamError.Code.internalError.rawValue))
        #expect(!manager.isStreamActive)
        #expect(!fence.validate(commandFrameGen: 7))
        #expect(manager.requiresFreshFrame)
        let probe = try #require(manager.beginWakeRefresh())
        #expect(manager.claimWakeRestart(probe, permitted: true) != nil)
    }

    @Test func unlockBeforeDesktopClearanceDefersExactlyOneRefresh() {
        let (manager, fence, _) = fixture()
        _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
        manager.checkCaptureAfterWake { true }
        manager.checkCaptureAfterWake { true }
        #expect(fence.currentSnapshot().frameGen == 7)
        #expect(manager.requiresFreshFrame)
        _ = manager.applyPrivacyDecision(.allowed, bundleID: nil)
        _ = manager.applyPrivacyDecision(.allowed, bundleID: nil)
        #expect(fence.currentSnapshot().frameGen == 8)
        #expect(manager.requiresFreshFrame)
    }

    @Test func systemStopDuringProbeKeepsOnlyTheExistingDeadline() throws {
        let (manager, _, stream) = fixture()
        let probe = try #require(manager.beginWakeRefresh())
        manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                         code: SCStreamError.Code.internalError.rawValue))
        #expect(manager.beginWakeRefresh() == nil)
        let restart = try #require(manager.claimWakeRestart(probe, permitted: true))
        #expect(restart.source == nil)
        #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
    }

    @Test func onlyAnAlreadyStoppedDetachedStreamCanBeRetiredDuringReplacement() {
        let ended = NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.attemptToStopStreamState.rawValue)
        #expect(ScreenCaptureManager.canRetireStream(after: ended, detached: true, replacing: true))
        #expect(!ScreenCaptureManager.canRetireStream(after: ended, detached: false, replacing: true))
        #expect(!ScreenCaptureManager.canRetireStream(after: ended, detached: true, replacing: false))
        let unknown = NSError(domain: "other", code: ended.code)
        #expect(!ScreenCaptureManager.canRetireStream(after: unknown, detached: true, replacing: true))
    }
}

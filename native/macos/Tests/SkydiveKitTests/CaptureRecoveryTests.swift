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

    @Test func foregroundFailureFencesHostAndArmsOnlyOneRestartOnTheOriginalDisplay() throws {
        let (manager, fence, stream) = fixture()
        let refreshes = OSAllocatedUnfairLock(initialState: [ScreenCaptureManager.WakeProbe]())
        let owner = OSAllocatedUnfairLock(initialState: true)
        manager.captureSessionGuard = { { owner.withLock { $0 } } }
        manager.onWakeRefresh = { probe in
            refreshes.withLock { $0.append(probe) }
            owner.withLock { $0 = false } // Never attempt a real capture in this fixture.
        }
        let error = NSError(domain: SCStreamErrorDomain, code: SCStreamError.Code.internalError.rawValue)
        manager.stream(stream, didStopWithError: error)
        manager.stream(stream, didStopWithError: error)
        #expect(refreshes.withLock { $0.count } == 1)
        let probe = try #require(refreshes.withLock { $0.first })
        #expect(probe.power == 0)
        #expect(probe.generation == 8)
        #expect(probe.generation == fence.currentSnapshot().frameGen)
        #expect(probe.displayID == 2)
        #expect(probe.source == nil)
        #expect(manager.requiresFreshFrame)
        #expect(manager.claimWakeRestart(probe, permitted: true) == probe)
        #expect(manager.claimWakeRestart(probe, permitted: true) == nil)

        // A failed replacement before the first usable frame cannot start another retry.
        let replacement = SCStream(filter: SCContentFilter(), configuration: SCStreamConfiguration(), delegate: nil)
        manager.configureForPeekCoalescingTesting(activeDisplayID: 2, knownDisplayIDs: [2],
                                                 isSwitching: false, frameGen: 8, stream: replacement)
        owner.withLock { $0 = true }
        manager.stream(replacement, didStopWithError: error)
        #expect(refreshes.withLock { $0.count } == 1)
    }

    @Test func recoverySurvivesTaskCleanupOnlyOnTheSameAvailableDisplay() throws {
        for change in ["unlock", "app", "otherDisplay", "privacy", "power", "generation"] {
            let (manager, fence, stream) = fixture()
            manager.setDisplayLock(locked: true, displayID: 2)
            let refresh = OSAllocatedUnfairLock(initialState: ScreenCaptureManager.WakeProbe?.none)
            let owner = OSAllocatedUnfairLock(initialState: true)
            manager.captureSessionGuard = { { owner.withLock { $0 } } }
            manager.onWakeRefresh = { probe in
                refresh.withLock { $0 = probe }
                owner.withLock { $0 = false } // Claim synchronously below, never start a real stream.
            }
            manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                             code: SCStreamError.Code.internalError.rawValue))
            let probe = try #require(refresh.withLock { $0 })
            // wake_refresh cancels the task. Its final session.lease releases the display.
            manager.setDisplayLock(locked: false)
            switch change {
            case "app": manager.foregroundChanged(at: probe.requestedAt + 1)
            case "otherDisplay": manager.setDisplayLock(locked: true, displayID: 1)
            case "privacy": _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
            case "power": _ = manager.wakeFromHibernate(startStream: false)
            case "generation": _ = fence.bumpGeneration()
            default: break
            }
            let claimed = manager.claimWakeRestart(probe, permitted: true)
            if change == "unlock" || change == "app" {
                #expect(claimed?.displayID == 2, "\(change)")
                #expect(claimed?.requestedAt == probe.requestedAt, "\(change)")
                #expect(manager.requiresFreshFrame)
            } else {
                #expect(claimed == nil, "\(change)")
            }
            #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
        }
    }

    @Test func retirementArmsRecoveryBeforeNotifyingTheHost() throws {
        for change in ["foreground", "lock", "otherDisplay"] {
            let (manager, _, stream) = fixture()
            let probes = OSAllocatedUnfairLock(initialState: [ScreenCaptureManager.WakeProbe]())
            let owner = OSAllocatedUnfairLock(initialState: true)
            manager.captureSessionGuard = { { owner.withLock { $0 } } }
            manager.onDisplayInvalidated = { [weak manager] in
                if change == "foreground" {
                    manager?.foregroundChanged(at: SkydiveProtocolConstants.monotonicNowMs())
                } else {
                    manager?.setDisplayLock(locked: true, displayID: change == "lock" ? 2 : 1)
                }
            }
            manager.onWakeRefresh = { probe in
                probes.withLock { $0.append(probe) }
                owner.withLock { $0 = false }
            }
            manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                             code: SCStreamError.Code.internalError.rawValue))
            let probe = try #require(probes.withLock { $0.first })
            #expect(probes.withLock { $0.count } == 1)
            let claimed = manager.claimWakeRestart(probe, permitted: true)
            if change == "otherDisplay" {
                #expect(claimed == nil)
            } else {
                #expect(claimed?.displayID == 2)
                #expect(claimed?.requestedAt == probe.requestedAt)
            }
            #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
        }
    }

    @Test func attachedWakeSurvivesSameDisplayLeaseCleanup() throws {
        let (manager, _, stream) = fixture()
        manager.setDisplayLock(locked: true, displayID: 2)
        let probe = try #require(manager.beginWakeRefresh())
        #expect(probe.source == ObjectIdentifier(stream))
        manager.setDisplayLock(locked: false)
        #expect(manager.claimWakeRestart(probe, permitted: true) == probe)
        #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
    }

    @Test func suppressedFailureDefersOneRecoveryUntilTheSameSessionIsAllowed() throws {
        for change in ["allowed", "lostOwner", "switchDisplay", "generation"] {
            let (manager, fence, stream) = fixture()
            let probes = OSAllocatedUnfairLock(initialState: [ScreenCaptureManager.WakeProbe]())
            let owner = OSAllocatedUnfairLock(initialState: true)
            manager.captureSessionGuard = { { owner.withLock { $0 } } }
            manager.onWakeRefresh = { probe in
                probes.withLock { $0.append(probe) }
                owner.withLock { $0 = false }
            }
            _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
            manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain,
                                                             code: SCStreamError.Code.internalError.rawValue))
            #expect(probes.withLock { $0.isEmpty })
            if change == "lostOwner" { owner.withLock { $0 = false } }
            if change == "switchDisplay" { manager.setDisplayLock(locked: true, displayID: 1) }
            if change == "generation" { _ = fence.bumpGeneration() }
            _ = manager.applyPrivacyDecision(.allowed, bundleID: nil)
            _ = manager.applyPrivacyDecision(.allowed, bundleID: nil)
            if change == "allowed" {
                let probe = try #require(probes.withLock { $0.first })
                #expect(probes.withLock { $0.count } == 1)
                #expect(manager.claimWakeRestart(probe, permitted: true) == probe)
                #expect(manager.claimWakeRestart(probe, permitted: true) == nil)
            } else {
                #expect(probes.withLock { $0.isEmpty })
            }
        }
    }

    @Test func automaticRecoveryRequiresAnOwnedActiveForegroundStream() {
        for change in ["session", "background", "switch", "drain", "privacy", "stop", "decline"] {
            let (manager, _, stream) = fixture()
            let refreshes = OSAllocatedUnfairLock(initialState: 0)
            manager.captureSessionGuard = { { change != "session" } }
            manager.onWakeRefresh = { _ in refreshes.withLock { $0 += 1 } }
            var release: (@Sendable () -> Void)?
            var code = SCStreamError.Code.internalError
            switch change {
            case "stop": code = .userStopped
            case "decline": code = .userDeclined
            case "privacy": _ = manager.applyPrivacyDecision(.suppressed(.secureInput), bundleID: nil)
            case "background", "switch":
                manager.configureForPeekCoalescingTesting(mode: change == "background" ? .background : .drive,
                    activeDisplayID: 2, knownDisplayIDs: [2], isSwitching: change == "switch", frameGen: 7, stream: stream)
            case "drain":
                release = manager.simulateInFlightCaptureForTesting()
                manager.drainAndHibernate()
            default: break
            }
            manager.stream(stream, didStopWithError: NSError(domain: SCStreamErrorDomain, code: code.rawValue))
            #expect(refreshes.withLock { $0 } == 0, "\(change)")
            release?()
        }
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

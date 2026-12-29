import ApplicationServices
import Foundation

/// Command-local evidence only. The caller never obtains a capability to
/// press a control. The readback can describe a change, never task success.
struct AXControlProbe {
    let target: AXUIElement
    let changed: () -> Bool?

    static func arm(_ command: ComputerCommand, pid: pid_t, builder: AXSnapshotBuilder) -> Self? {
        guard command.element == nil, command.verb == "click" || command.verb == "scroll",
              let point = NativeGuardian.points(for: command)?.first,
              AXIsProcessTrusted() else { return nil }
        let access = builder.currentWindowAccess
        guard access.allowsProcess(pid), !access.containsExcludedPoint(point) else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.04)
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success,
              var node = hit else { return nil }

        func permitted(_ element: AXUIElement) -> Bool {
            var owner: pid_t = 0
            return builder.currentWindowAccess == access &&
                AXUIElementGetPid(element, &owner) == .success && owner == pid &&
                access.permits(element, pid: pid)
        }
        func element(_ parent: AXUIElement, _ key: String) -> AXUIElement? {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(parent, key as CFString, &value) == .success,
                  let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
            return (value as! AXUIElement)
        }
        func role(_ item: AXUIElement) -> String? {
            guard permitted(item) else { return nil }
            AXUIElementSetMessagingTimeout(item, 0.04)
            let keys = [kAXRoleAttribute, kAXSubroleAttribute, kAXEnabledAttribute] as CFArray
            var result: CFArray?
            guard AXUIElementCopyMultipleAttributeValues(item, keys, [], &result) == .success,
                  let fields = result as? [AnyObject], fields.count == 3,
                  let role = fields[0] as? String,
                  !AXSecurityFilter.isSecureNode(role: role, subrole: fields[1] as? String),
                  (fields[2] as? Bool) != false else { return nil }
            return role
        }
        let scrolling = command.verb == "scroll"
        let bar = command.args.count > 3 && command.args[3].intValue == 0
            ? kAXHorizontalScrollBarAttribute : kAXVerticalScrollBarAttribute
        for _ in 0..<(scrolling ? 8 : 3) {
            guard let kind = role(node) else { return nil }
            let item = node
            if scrolling ? (kind == "AXScrollArea" || kind == "AXWebArea")
                         : (kind == "AXCheckBox" || kind == "AXRadioButton" || kind == "AXSwitch") {
                guard let window = element(item, kAXWindowAttribute), permitted(window) else { return nil }
                let control: AXUIElement
                if scrolling {
                    guard let child = element(item, bar) else {
                        // A web area or nested scroller can delegate this axis
                        // to a parent. Resolve a single target for both reads.
                        guard let parent = element(item, kAXParentAttribute) else { return nil }
                        node = parent
                        continue
                    }
                    guard role(child) == "AXScrollBar" else { return nil }
                    control = child
                } else {
                    control = item
                }
                func read() -> Double? {
                    guard role(item) == kind,
                          let current = element(item, kAXWindowAttribute), CFEqual(current, window),
                          permitted(current) else { return nil }
                    if scrolling {
                        guard let child = element(item, bar), CFEqual(control, child),
                              role(control) == "AXScrollBar" else { return nil }
                    }
                    // No editor, text, selection or label can enter this path.
                    var raw: CFTypeRef?
                    guard AXUIElementCopyAttributeValue(control, kAXValueAttribute as CFString, &raw) == .success,
                          let number = raw as? NSNumber, number.doubleValue.isFinite,
                          builder.currentWindowAccess == access else { return nil }
                    return number.doubleValue
                }
                if let initial = read() {
                    return Self(target: control, changed: { read().map { $0 != initial } })
                }
                guard scrolling, permitted(item) else { return nil }
            }
            if !scrolling && !["AXStaticText", "AXImage", "AXGroup"].contains(kind) { break }
            guard let parent = element(item, kAXParentAttribute) else { break }
            node = parent
        }
        return nil
    }
}

import Foundation

/// Redaction must not inherit the actionable table's element or depth limits.
/// Each branch carries the closest clipping viewport, so an unreadable subtree
/// cannot erase unrelated panes. With no trustworthy boundary reject the image.
enum AXPrivacyWalk {
    enum Step<Node> {
        case sensitive
        case unknown
        case children([Node], clips: Bool)
    }

    static func collect<Node: Hashable>(
        roots: [Node], current: () -> Bool, bounds: (Node) -> CGRect?,
        read: (Node) -> Step<Node>
    ) -> [CGRect]? {
        guard !roots.isEmpty else { return nil }
        var seen = Set<Node>()
        var masks: [CGRect] = []
        for root in roots {
            var pending: [(Node, Node?)] = [(root, nil)]
            while let (node, viewport) = pending.popLast() {
                guard current() else { return nil }
                guard seen.insert(node).inserted else { continue }
                let mask: Node
                var step = read(node)
                if case .unknown = step {
                    // A transient AX timeout must not eclipse a healthy pane.
                    guard current() else { return nil }
                    step = read(node)
                }
                switch step {
                case .sensitive: mask = node
                case .unknown:
                    guard let viewport else { return nil }
                    mask = viewport
                case .children(let children, let clips):
                    let boundary = clips ? node : viewport
                    // Limit the work list independently of provider depth.
                    guard children.count <= 16_384 - pending.count else {
                        guard let boundary else { return nil }
                        mask = boundary
                        break
                    }
                    pending.append(contentsOf: children.map { ($0, boundary) })
                    continue
                }
                guard let rect = bounds(mask), !rect.isEmpty, !rect.isInfinite,
                      rect.origin.x.isFinite, rect.origin.y.isFinite,
                      rect.width.isFinite, rect.height.isFinite else { return nil }
                if !masks.contains(rect) { masks.append(rect) }
            }
        }
        return current() ? masks : nil
    }
}

/// AXSheets is a separate relationship on some macOS versions. Empty sheet
/// shells can expose their content only via AXContents or AXVisibleChildren.
enum AXChildLinks {
    static func expand<Node: Equatable>(
        role: String, children: [Node], sheets: () -> [Node],
        contents: () -> [Node], visible: () -> [Node], focused: () -> Node?
    ) -> [Node] {
        var result = children
        if role == "AXWindow" {
            for sheet in sheets() where !result.contains(sheet) { result.append(sheet) }
        } else if result.isEmpty && (role == "AXSheet" || role == "AXDialog") {
            result = contents()
            if result.isEmpty { result = visible() }
            if result.isEmpty, let focus = focused() { result = [focus] }
        }
        return result
    }
}

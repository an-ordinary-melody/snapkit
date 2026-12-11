import AppKit
import SnapkitCore

/** OcrPanel.tsx: the recognized text, editable, to check before copying ("Show text first"). */
final class OcrPanelView: NSView, NSTextViewDelegate {
  /** Liquid Glass: what's under the panel, blurred (set by capture mode). */
  var backdrop: GlassBackdrop?
  static let size = CGSize(width: 320, height: 206)
  private let theme: Theme
  private let scroll = NSScrollView()
  let text = OcrTextView()
  private var ms: Int
  private(set) var presetId = "auto"
  private var rereading = false
  var onCopy: (String) -> Void = { _ in }
  var onClose: () -> Void = {}
  var onSelectPreset: (String, [String]?) -> Void = { _, _ in }

  init(lines: [TextRecognition.Line], ms: Int, theme: Theme) {
    self.theme = theme
    self.ms = ms
    super.init(frame: CGRect(origin: .zero, size: OcrPanelView.size))
    wantsLayer = true
    let s = NSShadow()
    s.shadowColor = theme.shadow
    s.shadowBlurRadius = 24
    s.shadowOffset = NSSize(width: 0, height: -6)
    shadow = s
    scroll.frame = CGRect(x: 10, y: 34, width: OcrPanelView.size.width - 20, height: OcrPanelView.size.height - 34 - 46)
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    scroll.drawsBackground = false
    scroll.wantsLayer = true
    scroll.layer?.cornerRadius = 6
    scroll.layer?.backgroundColor = theme.hover.cgColor
    text.frame = scroll.bounds
    text.autoresizingMask = [.width]
    text.isRichText = false
    text.allowsUndo = true
    text.drawsBackground = false
    text.font = NSFont.systemFont(ofSize: 13)
    text.textColor = theme.foreground
    text.insertionPointColor = theme.foreground
    text.textContainerInset = CGSize(width: 8, height: 8)
    text.isAutomaticSpellingCorrectionEnabled = false
    text.isContinuousSpellCheckingEnabled = false
    let para = NSMutableParagraphStyle()
    para.lineHeightMultiple = 1.5
    text.defaultParagraphStyle = para
    text.typingAttributes = [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: theme.foreground, .paragraphStyle: para]
    setLines(lines)
    text.delegate = self
    text.onCopyAll = { [weak self] in
      guard let self else { return }
      self.onCopy(self.text.string)
    }
    scroll.documentView = text
    addSubview(scroll)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var isFlipped: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func rightMouseDown(with event: NSEvent) {}

  private func setLines(_ lines: [TextRecognition.Line]) {
    text.string = lines.map(\.text).joined(separator: "\n")
    text.textStorage?.setAttributes(text.typingAttributes, range: NSRange(location: 0, length: (text.string as NSString).length))
  }

  /** Update state while re-reading or once a new language preset result arrives. */
  func update(lines: [TextRecognition.Line]?, ms: Int? = nil, presetId: String? = nil, rereading: Bool = false) {
    if let presetId { self.presetId = presetId }
    if let ms { self.ms = ms }
    self.rereading = rereading
    if let lines { setLines(lines) }
    needsDisplay = true
  }

  func selectPreset(_ id: String) {
    guard !rereading, let preset = OcrText.panelPresets.first(where: { $0.id == id }) else { return }
    onSelectPreset(preset.id, preset.languages)
  }

  var lineCount: Int {
    let t = text.string.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? 0 : t.components(separatedBy: "\n").count
  }

  private var presetLabel: String {
    (OcrText.panelPresets.first { $0.id == presetId }?.label ?? "Auto") + " ▾"
  }

  private var closeRect: CGRect { CGRect(x: bounds.maxX - 30, y: 8, width: 20, height: 20) }
  private var langRect: CGRect {
    let font = NSFont.systemFont(ofSize: 11, weight: .medium)
    let w = ceil(NSAttributedString(string: presetLabel, attributes: [.font: font]).size().width) + 14
    return CGRect(x: closeRect.minX - 6 - w, y: 8, width: w, height: 20)
  }

  private func buttonRect(_ id: String) -> CGRect {
    let font = NSFont.systemFont(ofSize: 12)
    let copyW = NSAttributedString(string: "Copy text", attributes: [.font: font]).size().width + 20
    let oneW = NSAttributedString(string: "One line", attributes: [.font: font]).size().width + 20
    let y = bounds.maxY - 10 - 26
    return id == "copy" ? CGRect(x: bounds.maxX - 10 - copyW, y: y, width: copyW, height: 26) : CGRect(x: bounds.maxX - 10 - copyW - 6 - oneW, y: y, width: oneW, height: 26)
  }

  func textDidChange(_ notification: Notification) { needsDisplay = true }

  func textView(_ tv: NSTextView, doCommandBy sel: Selector) -> Bool {
    if sel == #selector(cancelOperation(_:)) { onClose(); return true }
    return false
  }

  override func keyDown(with e: NSEvent) {
    if e.keyCode == 53 { onClose() } else { super.keyDown(with: e) }
  }

  override func performKeyEquivalent(with e: NSEvent) -> Bool {
    let mods = e.modifierFlags.intersection([.command, .control, .option, .shift])
    if (e.keyCode == 36 || e.keyCode == 76), (mods == [.command] || mods == [.control]) {
      onCopy(text.string)
      return true
    }
    if super.performKeyEquivalent(with: e) { return true }
    // Keep ⌘C / Ctrl+C on the OCR text even if focus moved off the text view while the panel is open.
    if (mods == [.command] || mods == [.control]), OcrTextView.shortcutKey(e) == "c" {
      text.copyOrAll()
      return true
    }
    return false
  }

  /** Join the lines into one (CJK-aware: no extra space between Han characters). */
  func oneLine() {
    text.string = OcrText.joinOneLine(text.string)
    needsDisplay = true
  }

  @objc private func pickPreset(_ item: NSMenuItem) {
    guard let id = item.representedObject as? String else { return }
    selectPreset(id)
  }

  private func showPresetMenu() {
    guard !rereading else { return }
    let menu = NSMenu()
    for p in OcrText.panelPresets {
      let item = NSMenuItem(title: p.label, action: #selector(pickPreset(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = p.id
      item.state = p.id == presetId ? .on : .off
      menu.addItem(item)
    }
    menu.popUp(positioning: nil, at: CGPoint(x: langRect.minX, y: langRect.maxY + 2), in: self)
  }

  override func mouseDown(with e: NSEvent) {
    let p = convert(e.locationInWindow, from: nil)
    if closeRect.contains(p) { onClose() }
    else if langRect.contains(p) { showPresetMenu() }
    else if buttonRect("copy").contains(p) { onCopy(text.string) }
    else if buttonRect("one").contains(p) { oneLine() }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let ctx = NSGraphicsContext.current?.cgContext else { return }
    theme.drawPanel(bounds, radius: theme.radius, backdrop: theme.glass ? backdrop?(self) : nil, in: ctx)
    let n = lineCount
    let headText = rereading ? "Reading…" : "\(n) line\(n == 1 ? "" : "s") · \(String(format: "%.1f", Double(ms) / 1000)) s"
    let head = NSAttributedString(string: headText,
                                  attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: theme.foreground.withAlphaComponent(0.65)])
    head.draw(at: CGPoint(x: 10, y: 18 - head.size().height / 2))

    // Language preset pill next to the close button
    let lr = langRect
    theme.hover.setFill()
    NSBezierPath(roundedRect: lr, xRadius: 5, yRadius: 5).fill()
    let ls = NSAttributedString(string: presetLabel,
                                attributes: [.font: NSFont.systemFont(ofSize: 11, weight: .medium),
                                             .foregroundColor: theme.foreground.withAlphaComponent(rereading ? 0.45 : 0.85)])
    ls.draw(at: CGPoint(x: lr.midX - ls.size().width / 2, y: lr.midY - ls.size().height / 2))

    Icons.draw("close", in: closeRect, size: 14, color: theme.foreground.withAlphaComponent(0.65), ctx: ctx)
    for (id, label, primary) in [("one", "One line", false), ("copy", "Copy text", true)] {
      let r = buttonRect(id)
      (primary ? theme.activeBackground : theme.hover).setFill()
      NSBezierPath(roundedRect: r, xRadius: 6, yRadius: 6).fill()
      let s = NSAttributedString(string: label, attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: primary ? theme.activeForeground : theme.foreground])
      s.draw(at: CGPoint(x: r.midX - s.size().width / 2, y: r.midY - s.size().height / 2))
    }
  }

  /** Where the panel fits: right of the selection, else left, else below, kept on screen. */
  static func place(sel: LRect, screen: CGSize) -> CGPoint {
    let gap = 10.0, w = size.width, h = size.height
    var x = sel.x + sel.w + gap
    if x + w > screen.width - 8 { x = sel.x - gap - w }
    var y = sel.y
    if x < 8 {
      x = sel.x
      y = sel.y + sel.h + gap
    }
    return CGPoint(x: max(8, min(x, screen.width - w - 8)), y: max(8, min(y, screen.height - h - 8)))
  }
}

/**
 * Editable OCR text view. Snapkit is a menu-bar (.accessory) app with no Edit menu, and capture mode
 * runs in a non-activating panel, so NSTextView needs explicit ⌘C / ⌘V / ⌘X / ⌘A / ⌘Z handling
 * (same as InvisibleTextView). Also accepts Ctrl+C (matching capture mode's Ctrl/⌘C) and copies all
 * recognized text when nothing is selected.
 */
final class OcrTextView: NSTextView {
  var onCopyAll: () -> Void = {}

  static func shortcutKey(_ e: NSEvent) -> String? {
    if let c = e.charactersIgnoringModifiers?.lowercased(), c.count == 1, c.unicodeScalars.first?.isASCII == true {
      return c
    }
    // Non-ASCII layouts (e.g. Korean, Russian) when Control is held without Command: fall back to physical key.
    switch e.keyCode {
    case 0: return "a"
    case 6: return "z"
    case 7: return "x"
    case 8: return "c"
    case 9: return "v"
    case 16: return "y"
    default: return nil
    }
  }

  @discardableResult
  func copySelection() -> Bool {
    let ns = string as NSString
    let parts = selectedRanges.compactMap { v -> String? in
      let r = v.rangeValue
      guard r.length > 0, NSMaxRange(r) <= ns.length else { return nil }
      return ns.substring(with: r)
    }
    guard !parts.isEmpty else { return false }
    let pb = Output.pasteboard
    pb.clearContents()
    pb.setString(parts.joined(separator: "\n"), forType: .string)
    return true
  }

  func copyOrAll() {
    if !copySelection() { onCopyAll() }
  }

  private func handleShortcut(_ e: NSEvent) -> Bool {
    let mods = e.modifierFlags.intersection([.command, .control, .option, .shift])
    if (e.keyCode == 36 || e.keyCode == 76), (mods == [.command] || mods == [.control]) {
      onCopyAll()
      return true
    }
    let key = OcrTextView.shortcutKey(e)
    // Ctrl+C copies (matching capture mode); other Ctrl shortcuts stay free for macOS text navigation.
    if mods == [.control], key == "c" {
      copyOrAll()
      return true
    }
    guard mods.contains(.command), !mods.contains(.option), !mods.contains(.control), let key else { return false }
    switch key {
    case "c" where !mods.contains(.shift):
      copyOrAll()
    case "v" where !mods.contains(.shift):
      if let s = Output.pasteboard.string(forType: .string) { insertText(s, replacementRange: selectedRange()) }
    case "x" where !mods.contains(.shift):
      if copySelection() { delete(nil) }
    case "a" where !mods.contains(.shift):
      selectAll(nil)
    case "z":
      if mods.contains(.shift) { undoManager?.redo() } else { undoManager?.undo() }
    case "y" where !mods.contains(.shift):
      undoManager?.redo()
    default:
      return false
    }
    return true
  }

  override func performKeyEquivalent(with e: NSEvent) -> Bool {
    guard window?.firstResponder === self else { return super.performKeyEquivalent(with: e) }
    if handleShortcut(e) { return true }
    return super.performKeyEquivalent(with: e)
  }

  override func keyDown(with e: NSEvent) {
    if handleShortcut(e) { return }
    super.keyDown(with: e)
  }
}

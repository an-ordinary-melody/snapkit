import Foundation

/**
 * OCR language catalog, panel presets, and CJK-aware text joining (mirror of src/shared/ocr.ts).
 */
public enum OcrText {
  public struct LanguageInfo: Equatable {
    public let id: String
    public let label: String
    public let nativeLabel: String
    public let visionCode: String
  }

  public static let languages: [LanguageInfo] = [
    .init(id: "en", label: "English", nativeLabel: "English", visionCode: "en-US"),
    .init(id: "vi", label: "Vietnamese", nativeLabel: "Tiếng Việt", visionCode: "vi-VT"),
    .init(id: "ko", label: "Korean", nativeLabel: "한국어", visionCode: "ko-KR"),
    .init(id: "zh-Hans", label: "Chinese (Simplified)", nativeLabel: "简体中文", visionCode: "zh-Hans"),
    .init(id: "zh-Hant", label: "Chinese (Traditional)", nativeLabel: "繁體中文", visionCode: "zh-Hant")
  ]

  public static let defaultLanguages = ["vi", "en", "ko", "zh-Hans", "zh-Hant"]

  public struct PanelPreset: Equatable {
    public let id: String
    public let label: String
    /** nil = use the languages configured in Settings. */
    public let languages: [String]?
  }

  public static let panelPresets: [PanelPreset] = [
    .init(id: "auto", label: "Auto", languages: nil),
    .init(id: "vi+en", label: "English / Vietnamese", languages: ["vi", "en"]),
    .init(id: "ko", label: "Korean", languages: ["ko", "en"]),
    .init(id: "zh-Hans", label: "Chinese (Simplified)", languages: ["zh-Hans", "en"]),
    .init(id: "zh-Hant", label: "Chinese (Traditional)", languages: ["zh-Hant", "en"])
  ]

  /** Map Snapkit language ids to Apple Vision recognition language tags. */
  public static func visionLanguages(for ids: [String]) -> [String] {
    let known = Dictionary(uniqueKeysWithValues: languages.map { ($0.id, $0.visionCode) })
    var out: [String] = []
    for id in ids {
      guard let code = known[id], !out.contains(code) else { continue }
      out.append(code)
    }
    return out.isEmpty ? defaultLanguages.compactMap { known[$0] } : out
  }

  /** Whether a scalar is Han ideograph or CJK punctuation (no space inserted when joining wrapped Chinese lines). */
  private static func isCjkNoSpace(_ scalar: Unicode.Scalar) -> Bool {
    let v = scalar.value
    // CJK Unified Ideographs + Extension A/B + Compatibility Ideographs + CJK Symbols/Punctuation + Fullwidth Forms
    return (0x4E00...0x9FFF).contains(v)
      || (0x3400...0x4DBF).contains(v)
      || (0x20000...0x2A6DF).contains(v)
      || (0xF900...0xFAFF).contains(v)
      || (0x3000...0x303F).contains(v)
      || (0xFF01...0xFF60).contains(v)
  }

  /** Join OCR lines into one line without inserting spaces between adjacent Han / CJK punctuation characters. */
  public static func joinOneLine(_ text: String) -> String {
    let lines = text.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    guard let first = lines.first else { return "" }
    var out = first
    for line in lines.dropFirst() {
      let prevLast = out.unicodeScalars.last
      let nextFirst = line.unicodeScalars.first
      let glue = (prevLast.map(isCjkNoSpace) == true && nextFirst.map(isCjkNoSpace) == true) ? "" : " "
      out += glue + line
    }
    return out
  }
}

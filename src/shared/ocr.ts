/** Supported OCR language ids, shared between settings, engines, and the UI. */
export type OcrLanguage = 'en' | 'vi' | 'ko' | 'zh-Hans' | 'zh-Hant'

export interface OcrLanguageInfo {
  id: OcrLanguage
  label: string
  nativeLabel: string
  shortLabel: string
}

export const OCR_LANGUAGES: readonly OcrLanguageInfo[] = [
  { id: 'en', label: 'English', nativeLabel: 'English', shortLabel: 'EN' },
  { id: 'vi', label: 'Vietnamese', nativeLabel: 'Tiếng Việt', shortLabel: 'VI' },
  { id: 'ko', label: 'Korean', nativeLabel: '한국어', shortLabel: '한' },
  { id: 'zh-Hans', label: 'Chinese (Simplified)', nativeLabel: '简体中文', shortLabel: '简' },
  { id: 'zh-Hant', label: 'Chinese (Traditional)', nativeLabel: '繁體中文', shortLabel: '繁' }
] as const

export const OCR_LANGUAGE_IDS: readonly OcrLanguage[] = OCR_LANGUAGES.map((l) => l.id)

/** Default macOS OCR languages (Apple Vision detects all of them automatically in one pass). */
export const DEFAULT_MAC_OCR_LANGUAGES: OcrLanguage[] = ['vi', 'en', 'ko', 'zh-Hans', 'zh-Hant']

/** Quick re-read presets in the OCR panel header. */
export interface OcrPanelPreset {
  id: string
  label: string
  /** Null means use the languages from Settings. */
  languages: OcrLanguage[] | null
}

export const OCR_PANEL_PRESETS: readonly OcrPanelPreset[] = [
  { id: 'auto', label: 'Auto', languages: null },
  { id: 'vi+en', label: 'English / Vietnamese', languages: ['vi', 'en'] },
  { id: 'ko', label: 'Korean', languages: ['ko', 'en'] },
  { id: 'zh-Hans', label: 'Chinese (Simplified)', languages: ['zh-Hans', 'en'] },
  { id: 'zh-Hant', label: 'Chinese (Traditional)', languages: ['zh-Hant', 'en'] }
] as const

export function isOcrLanguage(v: unknown): v is OcrLanguage {
  return typeof v === 'string' && (OCR_LANGUAGE_IDS as readonly string[]).includes(v)
}

/** Map a Snapkit language id to Apple Vision's recognition language code. */
export function visionLanguageCode(lang: string): string {
  switch (lang) {
    case 'vi':
      return 'vi-VT'
    case 'en':
      return 'en-US'
    case 'ko':
      return 'ko-KR'
    case 'zh-Hans':
      return 'zh-Hans'
    case 'zh-Hant':
      return 'zh-Hant'
    default:
      return lang
  }
}

/** Whether a Windows OCR installed language tag list (from `snapkit-ocr.exe --languages`) covers `lang`. */
export function windowsHasLanguage(lang: OcrLanguage, installedTags: readonly string[]): boolean {
  const tags = installedTags.map((t) => t.toLowerCase().replace(/_/g, '-'))
  switch (lang) {
    case 'en':
      return tags.some((t) => t === 'en' || t.startsWith('en-'))
    case 'vi':
      return tags.some((t) => t === 'vi' || t.startsWith('vi-'))
    case 'ko':
      return tags.some((t) => t === 'ko' || t.startsWith('ko-'))
    case 'zh-Hans':
      return tags.some((t) => t.startsWith('zh-hans') || t === 'zh-cn' || t === 'zh-sg')
    case 'zh-Hant':
      return tags.some((t) => t.startsWith('zh-hant') || t === 'zh-tw' || t === 'zh-hk' || t === 'zh-mo')
  }
}

/** Whether `text` contains Korean Hangul or Chinese Han characters. */
export function hasCjkCharacters(text: string): boolean {
  return /[\p{Script=Hangul}\p{Script=Han}]/u.test(text)
}

/** Whether `requested` includes Korean or Chinese. */
export function wantsCjkOcr(requested: readonly OcrLanguage[]): boolean {
  return requested.some((l) => l === 'ko' || l === 'zh-Hans' || l === 'zh-Hant')
}

/**
 * Pick the best automatic engine on Windows for `requested` languages:
 * - Korean / Chinese: RapidOCR (ONNX PP-OCRv5) for high accuracy on subtitles and complex backgrounds without Windows Language Packs.
 * - Vietnamese (without Korean/Chinese): Tesseract (full Vietnamese diacritics).
 * - English only: Windows OCR when available, else Tesseract.
 */
export function selectWindowsOcrEngine(requested: readonly OcrLanguage[], installedWindowsTags: readonly string[]): 'windows' | 'rapidocr' | 'tesseract' {
  if (wantsCjkOcr(requested)) return 'rapidocr'
  if (requested.includes('vi')) return 'tesseract'
  return installedWindowsTags.length > 0 ? 'windows' : 'tesseract'
}

/** Keep only valid, unique language ids in order. */
export function sanitizeOcrLanguages(langs: unknown): OcrLanguage[] {
  if (!Array.isArray(langs)) return []
  const out: OcrLanguage[] = []
  for (const l of langs) if (isOcrLanguage(l) && !out.includes(l)) out.push(l)
  return out
}

/** Map OS preferred BCP-47 language tags (e.g. ko-KR, zh-Hans-CN, zh-TW, vi-VN) to Snapkit OCR languages. */
export function detectSystemOcrLanguages(preferred: readonly string[]): OcrLanguage[] {
  const out: OcrLanguage[] = []
  const add = (l: OcrLanguage) => {
    if (!out.includes(l)) out.push(l)
  }
  for (const raw of preferred) {
    const tag = raw.toLowerCase().replace(/_/g, '-')
    if (tag.startsWith('vi')) add('vi')
    else if (tag.startsWith('ko')) add('ko')
    else if (tag.startsWith('zh-hant') || tag === 'zh-tw' || tag === 'zh-hk' || tag === 'zh-mo' || tag.includes('-tw') || tag.includes('-hk') || tag.includes('-mo')) add('zh-Hant')
    else if (tag.startsWith('zh')) add('zh-Hans')
    else if (tag.startsWith('en')) add('en')
  }
  return out
}

/**
 * Effective OCR languages to recognize from settings + OS locale.
 * - Explicit non-empty `ocr.languages` always wins.
 * - Empty `ocr.languages` (default on Windows) derives from OS preferred languages + legacy `vietnamese`, always keeping English.
 */
export function resolveOcrLanguages(
  ocr: { languages?: readonly string[]; vietnamese?: 'auto' | 'on' | 'off' },
  platform: string,
  systemLanguages: readonly string[]
): OcrLanguage[] {
  const explicit = sanitizeOcrLanguages(ocr.languages)
  if (explicit.length > 0) return explicit
  if (platform === 'darwin') return [...DEFAULT_MAC_OCR_LANGUAGES]

  const detected = detectSystemOcrLanguages(systemLanguages)
  const out: OcrLanguage[] = [...detected]
  if (ocr.vietnamese === 'on' && !out.includes('vi')) out.unshift('vi')
  if (ocr.vietnamese === 'off') {
    const i = out.indexOf('vi')
    if (i >= 0) out.splice(i, 1)
  }
  if (!out.includes('en')) out.push('en')
  return out
}

/** CJK Han characters and CJK punctuation that should not have spaces inserted between them. */
const CJK_NO_SPACE_CHAR = /[\p{Script=Han}\u3000-\u303F\uFF01-\uFF60]/u
const CJK_BETWEEN_SPACES = /(?<=[\p{Script=Han}\u3000-\u303F\uFF01-\uFF60])[ \t]+(?=[\p{Script=Han}\u3000-\u303F\uFF01-\uFF60])/gu

/**
 * Tesseract inserts spaces between adjacent Chinese characters ("你 好 世 界").
 * Strip spaces strictly between Han / CJK punctuation while keeping spaces in Korean, Vietnamese, English, and around Latin/numbers.
 */
export function normalizeTesseractCjkText(text: string, languages: readonly string[]): string {
  const hasChinese = languages.some((l) => l === 'zh-Hans' || l === 'zh-Hant' || l === 'chi_sim' || l === 'chi_tra')
  if (!hasChinese) return text
  return text.replace(CJK_BETWEEN_SPACES, '')
}

/**
 * Join multiple OCR lines into one line:
 * - No space when joining Han/CJK-punctuation directly to Han/CJK-punctuation (Chinese wrapped lines).
 * - Single space otherwise (English, Vietnamese, Korean Hangul, numbers).
 */
export function joinOcrOneLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length <= 1) return lines[0] ?? ''
  let out = lines[0]
  for (let i = 1; i < lines.length; i++) {
    const prevLast = Array.from(out).at(-1) ?? ''
    const nextFirst = Array.from(lines[i])[0] ?? ''
    const glue = CJK_NO_SPACE_CHAR.test(prevLast) && CJK_NO_SPACE_CHAR.test(nextFirst) ? '' : ' '
    out += glue + lines[i]
  }
  return out
}

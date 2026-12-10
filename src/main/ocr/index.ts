import { execFileSync } from 'child_process'
import { app, clipboard } from 'electron'
import { existsSync } from 'fs'
import type { OcrResult } from '@shared/ipc'
import { hasCjkCharacters, resolveOcrLanguages, sanitizeOcrLanguages, selectWindowsOcrEngine, visionLanguageCode, wantsCjkOcr, type OcrLanguage } from '@shared/ocr'
import { log } from '../log'
import { getSettings } from '../settings'
import { helperEngine, helperPath } from './helper'
import { rapidocr } from './rapidocr'
import { tesseract } from './tesseract'
import type { OcrEngine } from './types'

/** macOS: Apple's Vision (native/ocr-mac). Language codes are Vision's (Vietnamese is vi-VT, Korean ko-KR, Chinese zh-Hans/zh-Hant). */
const vision = helperEngine({
  id: 'vision',
  label: 'Apple Vision',
  platform: 'darwin',
  file: 'snapkit-ocr',
  languageArgs: (langs) => langs.map(visionLanguageCode)
})

/** Windows: the OCR built into Windows 10+ (native/ocr-win). Non-English goes first since CJK engines also read English/numbers. */
const windows = helperEngine({
  id: 'windows',
  label: 'Windows OCR',
  platform: 'win32',
  file: 'snapkit-ocr.exe',
  languageArgs: (langs) => [...langs.filter((l) => l !== 'en'), ...langs.filter((l) => l === 'en')]
})

/** Every engine Snapkit knows. Add new ones here. */
export const OCR_ENGINES: OcrEngine[] = [vision, windows, rapidocr, tesseract]

/** For the settings window: this OS's engines and whether each can run here. */
export function ocrEngineInfo() {
  return OCR_ENGINES.filter((e) => e.platforms.includes(process.platform)).map((e) => ({ id: e.id, label: e.label, available: e.available() }))
}

let cachedWindowsLangs: string[] | null = null

/** Windows: BCP-47 tags of installed Windows OCR language packs (cached once per run). Empty on other OSes. */
export function windowsOcrLanguages(): string[] {
  if (process.platform !== 'win32') return []
  if (cachedWindowsLangs) return cachedWindowsLangs
  const exe = helperPath('snapkit-ocr.exe')
  if (!existsSync(exe)) return (cachedWindowsLangs = [])
  try {
    const raw = execFileSync(exe, ['--languages'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const parsed = JSON.parse(raw)
    cachedWindowsLangs = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch (err) {
    log('[ocr] failed to list Windows OCR languages:', String(err))
    cachedWindowsLangs = []
  }
  return cachedWindowsLangs
}

/** Effective OCR languages from Settings + OS locale. */
export function activeOcrLanguages(): OcrLanguage[] {
  return resolveOcrLanguages(getSettings().ocr, process.platform, app.getPreferredSystemLanguages())
}

/**
 * 'auto' picks this OS's own engine, except on Windows where RapidOCR (ONNX) reads
 * Korean/Chinese (including stylized subtitles) and Tesseract reads Vietnamese.
 * An engine id forces that one.
 */
export function ocrEngineFor(choice = 'auto', languages: readonly OcrLanguage[] = activeOcrLanguages()): OcrEngine | null {
  const usable = OCR_ENGINES.filter((e) => e.platforms.includes(process.platform) && e.available())
  const auto = process.platform === 'win32' ? selectWindowsOcrEngine(languages, windowsOcrLanguages()) : null
  return usable.find((e) => e.id === choice) ?? usable.find((e) => e.id === auto) ?? usable[0] ?? null
}

/** Read `png` and copy its text. Returns the number of lines copied (0: no text), or -1 if it couldn't be read. */
export async function copyTextFrom(png: Buffer): Promise<number> {
  try {
    const { lines } = await recognizeText(png)
    if (lines.length) clipboard.writeText(lines.map((l) => l.text).join('\n'))
    return lines.length
  } catch (err) {
    log('[ocr] failed:', String(err))
    return -1
  }
}

/** The text in `png` (top to bottom), with the engine that read it and how long it took. */
export async function recognizeText(png: Buffer, overrideLanguages?: readonly OcrLanguage[]): Promise<OcrResult> {
  const { engine: choice } = getSettings().ocr
  const override = sanitizeOcrLanguages(overrideLanguages)
  const languages = override.length > 0 ? override : activeOcrLanguages()
  const engine = ocrEngineFor(choice, languages)
  if (!engine) throw new Error('No text recognition on this computer')
  const t0 = Date.now()
  let used = engine
  let lines = await engine.recognize(png, languages)
  // Windows auto hybrid: if both Vietnamese and Korean/Chinese are enabled, RapidOCR runs first.
  // When no Korean/Chinese characters were found, hand off to Tesseract so Vietnamese diacritics stay intact.
  if (
    process.platform === 'win32' &&
    choice === 'auto' &&
    engine.id === 'rapidocr' &&
    languages.includes('vi') &&
    wantsCjkOcr(languages) &&
    !hasCjkCharacters(lines.map((l) => l.text).join(''))
  ) {
    const viLines = await tesseract.recognize(png, ['vi', 'en'])
    if (viLines.length > 0) {
      lines = viLines
      used = tesseract
    }
  }
  const ms = Date.now() - t0
  log(`[ocr] ${used.id} (${languages.join(',')}): ${lines.length} line(s) in ${ms} ms`)
  return { lines, engine: used.id, ms }
}

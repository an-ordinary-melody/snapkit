import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAC_OCR_LANGUAGES,
  detectSystemOcrLanguages,
  hasCjkCharacters,
  joinOcrOneLine,
  normalizeTesseractCjkText,
  resolveOcrLanguages,
  selectWindowsOcrEngine,
  visionLanguageCode,
  wantsCjkOcr,
  windowsHasLanguage
} from './ocr'

describe('visionLanguageCode', () => {
  it('maps Snapkit language ids to Apple Vision codes', () => {
    expect(visionLanguageCode('en')).toBe('en-US')
    expect(visionLanguageCode('vi')).toBe('vi-VT')
    expect(visionLanguageCode('ko')).toBe('ko-KR')
    expect(visionLanguageCode('zh-Hans')).toBe('zh-Hans')
    expect(visionLanguageCode('zh-Hant')).toBe('zh-Hant')
  })
})

describe('detectSystemOcrLanguages', () => {
  it('detects Vietnamese, Korean, Simplified and Traditional Chinese from BCP-47 tags', () => {
    expect(detectSystemOcrLanguages(['vi-VN', 'en-US'])).toEqual(['vi', 'en'])
    expect(detectSystemOcrLanguages(['ko-KR'])).toEqual(['ko'])
    expect(detectSystemOcrLanguages(['zh-Hans-CN', 'zh-Hant-TW'])).toEqual(['zh-Hans', 'zh-Hant'])
    expect(detectSystemOcrLanguages(['zh-CN', 'zh-HK', 'zh-MO'])).toEqual(['zh-Hans', 'zh-Hant'])
    expect(detectSystemOcrLanguages(['zh-SG'])).toEqual(['zh-Hans'])
  })
})

describe('resolveOcrLanguages', () => {
  it('uses explicit languages when set', () => {
    expect(resolveOcrLanguages({ languages: ['ko', 'en'], vietnamese: 'on' }, 'win32', ['vi-VN'])).toEqual(['ko', 'en'])
    expect(resolveOcrLanguages({ languages: ['zh-Hans', 'en'] }, 'darwin', ['en-US'])).toEqual(['zh-Hans', 'en'])
  })

  it('defaults to all 5 languages on macOS when empty', () => {
    expect(resolveOcrLanguages({ languages: [] }, 'darwin', ['en-US'])).toEqual(DEFAULT_MAC_OCR_LANGUAGES)
  })

  it('resolves from OS locale and legacy vietnamese setting on Windows when empty', () => {
    expect(resolveOcrLanguages({ languages: [], vietnamese: 'auto' }, 'win32', ['en-US'])).toEqual(['en'])
    expect(resolveOcrLanguages({ languages: [], vietnamese: 'on' }, 'win32', ['en-US'])).toEqual(['vi', 'en'])
    expect(resolveOcrLanguages({ languages: [], vietnamese: 'off' }, 'win32', ['vi-VN', 'en-US'])).toEqual(['en'])
    expect(resolveOcrLanguages({ languages: [], vietnamese: 'auto' }, 'win32', ['ko-KR'])).toEqual(['ko', 'en'])
    expect(resolveOcrLanguages({ languages: [], vietnamese: 'auto' }, 'win32', ['zh-Hant-TW'])).toEqual(['zh-Hant', 'en'])
  })
})

describe('Windows OCR routing', () => {
  it('matches installed Windows BCP-47 tags', () => {
    expect(windowsHasLanguage('ko', ['en-US', 'ko-KR'])).toBe(true)
    expect(windowsHasLanguage('ko', ['en-US'])).toBe(false)
    expect(windowsHasLanguage('zh-Hans', ['zh-Hans-CN'])).toBe(true)
    expect(windowsHasLanguage('zh-Hant', ['zh-Hans-CN'])).toBe(false)
    expect(windowsHasLanguage('zh-Hant', ['zh-Hant-TW'])).toBe(true)
    expect(windowsHasLanguage('vi', ['en-US', 'ko-KR'])).toBe(false)
  })

  it('picks RapidOCR for Korean/Chinese, Tesseract for Vietnamese, and Windows OCR for English', () => {
    expect(selectWindowsOcrEngine(['en'], ['en-US'])).toBe('windows')
    expect(selectWindowsOcrEngine(['en'], [])).toBe('tesseract')
    expect(selectWindowsOcrEngine(['ko', 'en'], ['en-US', 'ko-KR'])).toBe('rapidocr')
    expect(selectWindowsOcrEngine(['ko', 'en'], ['en-US'])).toBe('rapidocr')
    expect(selectWindowsOcrEngine(['zh-Hans', 'en'], ['en-US', 'zh-Hans-CN'])).toBe('rapidocr')
    expect(selectWindowsOcrEngine(['zh-Hant', 'en'], ['en-US'])).toBe('rapidocr')
    expect(selectWindowsOcrEngine(['vi', 'en'], ['en-US'])).toBe('tesseract')
    expect(selectWindowsOcrEngine(['vi', 'ko', 'en'], ['en-US'])).toBe('rapidocr')
    expect(wantsCjkOcr(['vi', 'en'])).toBe(false)
    expect(wantsCjkOcr(['vi', 'ko', 'en'])).toBe(true)
    expect(hasCjkCharacters('언니가 불편해?')).toBe(true)
    expect(hasCjkCharacters('你好世界')).toBe(true)
    expect(hasCjkCharacters('Hóa đơn số 2041')).toBe(false)
  })
})

describe('normalizeTesseractCjkText', () => {
  it('removes spurious spaces between Chinese characters while keeping Latin and Korean spacing', () => {
    expect(normalizeTesseractCjkText('你 好 ， 这 是 测 试 2041 USD', ['zh-Hans', 'en'])).toBe('你好，这是测试 2041 USD')
    expect(normalizeTesseractCjkText('繁 體 中 文 測 試 ： 1280', ['zh-Hant'])).toBe('繁體中文測試： 1280')
    expect(normalizeTesseractCjkText('안녕하세요 한국어 테스트', ['ko', 'zh-Hans'])).toBe('안녕하세요 한국어 테스트')
    expect(normalizeTesseractCjkText('你 好', ['en', 'vi'])).toBe('你 好')
  })
})

describe('joinOcrOneLine', () => {
  it('joins Latin, Vietnamese, and Korean lines with a space', () => {
    expect(joinOcrOneLine('Invoice 2041\nHóa đơn số 2041\n안녕하세요 한국어')).toBe('Invoice 2041 Hóa đơn số 2041 안녕하세요 한국어')
  })

  it('joins adjacent Chinese lines without inserting spaces', () => {
    expect(joinOcrOneLine('你好，这是简体中文\n欢迎使用截图工具')).toBe('你好，这是简体中文欢迎使用截图工具')
    expect(joinOcrOneLine('繁體中文測試\nSnapkit 2041')).toBe('繁體中文測試 Snapkit 2041')
  })
})

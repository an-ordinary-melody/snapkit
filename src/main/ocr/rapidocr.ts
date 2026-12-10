import { app } from 'electron'
import { join } from 'path'
import { log } from '../log'
import { runRapidOcr, type RapidRecModel } from './rapidocrCore'
import type { OcrEngine } from './types'

const modelDir = () => join(app.getPath('userData'), 'ocr-data', 'rapidocr')

/** Map requested Snapkit language ids to the RapidOCR recognition model(s) needed. */
export function rapidRecModelsFor(languages: readonly string[]): RapidRecModel[] {
  const models: RapidRecModel[] = []
  if (languages.includes('ko')) models.push('korean')
  if (languages.includes('zh-Hans') || languages.includes('zh-Hant')) models.push('chinese')
  return models.length ? models : ['korean', 'chinese']
}

/**
 * RapidOCR / PaddleOCR (PP-OCRv4 Det + PP-OCRv5 Rec via ONNX Runtime, CPU).
 * Used on Windows for Korean and Chinese (including video subtitles and complex backgrounds),
 * downloading mobile ONNX models on first use (~4.8 MB det + 13–17 MB per script).
 */
export const rapidocr: OcrEngine = {
  id: 'rapidocr',
  label: 'RapidOCR (ONNX)',
  platforms: ['win32'],
  available: () => true,
  async recognize(png, languages) {
    return runRapidOcr(png, {
      modelDir: modelDir(),
      recModels: rapidRecModelsFor(languages),
      log: (m) => log(m)
    })
  }
}

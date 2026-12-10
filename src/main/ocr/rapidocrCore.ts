import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'fs'
import { dirname, join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import type { ReadableStream as WebReadableStream } from 'stream/web'
import UPNG from 'upng-js'
import type { OcrLine } from '@shared/ipc'

export type RapidRecModel = 'korean' | 'chinese'

export interface RapidModelSpec {
  file: string
  urls: string[]
}

/**
 * Official RapidOCR / PaddleOCR mobile ONNX models:
 * - Primary: HuggingFace global CDN (fast worldwide)
 * - Fallback: ModelScope (RapidAI official v3.10.0 release)
 */
export const RAPID_MODELS = {
  det: {
    file: 'ch_PP-OCRv4_det_infer.onnx',
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
      'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_mobile.onnx'
    ]
  },
  koreanRec: {
    file: 'korean_PP-OCRv5_rec_mobile.onnx',
    urls: [
      'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/korean/rec.onnx',
      'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile.onnx'
    ]
  },
  koreanDict: {
    file: 'korean_PP-OCRv5_dict.txt',
    urls: [
      'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/korean/dict.txt',
      'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/paddle/PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile/ppocrv5_korean_dict.txt'
    ]
  },
  chineseRec: {
    file: 'ch_PP-OCRv5_rec_mobile.onnx',
    urls: [
      'https://huggingface.co/bluecopa/rapidocr-onnx/resolve/main/ch_PP-OCRv5_rec_mobile_infer.onnx',
      'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx'
    ]
  },
  chineseDict: {
    file: 'ch_PP-OCRv5_dict.txt',
    urls: [
      'https://huggingface.co/bluecopa/rapidocr-onnx/resolve/main/ppocrv5_dict.txt',
      'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/paddle/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile/ppocrv5_dict.txt'
    ]
  }
} as const satisfies Record<string, RapidModelSpec>

const inFlightDownloads = new Map<string, Promise<string>>()

/** Download a model or dictionary file into `dir` if missing (atomic write, with mirror fallback). */
export function ensureModelFile(dir: string, spec: RapidModelSpec, logFn: (msg: string) => void = () => {}): Promise<string> {
  const dest = join(dir, spec.file)
  if (existsSync(dest)) return Promise.resolve(dest)
  const existing = inFlightDownloads.get(dest)
  if (existing) return existing

  const task = (async () => {
    mkdirSync(dirname(dest), { recursive: true })
    let lastErr: unknown = null
    for (const url of spec.urls) {
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`
      try {
        logFn(`[ocr] rapidocr downloading ${spec.file} from ${new URL(url).host}`)
        const res = await fetch(url, { redirect: 'follow' })
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), createWriteStream(tmp))
        renameSync(tmp, dest)
        return dest
      } catch (err) {
        lastErr = err
        try {
          if (existsSync(tmp)) unlinkSync(tmp)
        } catch {}
      }
    }
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
    throw new Error(`Couldn't download OCR model (${spec.file}) — check your internet connection (${msg})`)
  })()

  inFlightDownloads.set(dest, task)
  task.finally(() => inFlightDownloads.delete(dest))
  return task
}

export interface RgbaImage {
  data: Uint8Array
  width: number
  height: number
}

/** Decode PNG bytes into an opaque RGBA buffer using upng-js (no native image dependencies). */
export function decodePng(png: Buffer): RgbaImage {
  const bytes = new Uint8Array(png.byteLength)
  bytes.set(png)
  const decoded = UPNG.decode(bytes.buffer)
  const rgba = new Uint8Array(UPNG.toRGBA8(decoded)[0])
  return { data: rgba, width: decoded.width, height: decoded.height }
}

/** Pad an image by `pad` px on each side (replicating edge pixels) so text touching selection borders is still detected. */
export function padImage(img: RgbaImage, pad: number): RgbaImage {
  if (pad <= 0) return img
  const w = img.width + pad * 2
  const h = img.height + pad * 2
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const sy = Math.max(0, Math.min(img.height - 1, y - pad))
    for (let x = 0; x < w; x++) {
      const sx = Math.max(0, Math.min(img.width - 1, x - pad))
      const si = (sy * img.width + sx) * 4
      const di = (y * w + x) * 4
      out[di] = img.data[si]
      out[di + 1] = img.data[si + 1]
      out[di + 2] = img.data[si + 2]
      out[di + 3] = 255
    }
  }
  return { data: out, width: w, height: h }
}

/** Bilinear resize an RGBA image to `(dstW, dstH)`. */
export function resizeRgba(img: RgbaImage, dstW: number, dstH: number): RgbaImage {
  if (img.width === dstW && img.height === dstH) return img
  const out = new Uint8Array(dstW * dstH * 4)
  const xRatio = img.width / dstW
  const yRatio = img.height / dstH
  for (let y = 0; y < dstH; y++) {
    const fy = (y + 0.5) * yRatio - 0.5
    const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(fy)))
    const y1 = Math.max(0, Math.min(img.height - 1, y0 + 1))
    const wy = Math.max(0, fy - y0)
    const wy0 = 1 - wy
    for (let x = 0; x < dstW; x++) {
      const fx = (x + 0.5) * xRatio - 0.5
      const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(fx)))
      const x1 = Math.max(0, Math.min(img.width - 1, x0 + 1))
      const wx = Math.max(0, fx - x0)
      const wx0 = 1 - wx

      const i00 = (y0 * img.width + x0) * 4
      const i10 = (y0 * img.width + x1) * 4
      const i01 = (y1 * img.width + x0) * 4
      const i11 = (y1 * img.width + x1) * 4
      const di = (y * dstW + x) * 4
      for (let c = 0; c < 3; c++) {
        const top = img.data[i00 + c] * wx0 + img.data[i10 + c] * wx
        const bot = img.data[i01 + c] * wx0 + img.data[i11 + c] * wx
        out[di + c] = Math.round(top * wy0 + bot * wy)
      }
      out[di + 3] = 255
    }
  }
  return { data: out, width: dstW, height: dstH }
}

/** Crop a sub-rectangle `(x0, y0, x1, y1)` out of an RGBA image. */
export function cropRgba(img: RgbaImage, x0: number, y0: number, x1: number, y1: number): RgbaImage {
  const cx0 = Math.max(0, Math.min(img.width - 1, Math.floor(x0)))
  const cy0 = Math.max(0, Math.min(img.height - 1, Math.floor(y0)))
  const cx1 = Math.max(cx0 + 1, Math.min(img.width, Math.ceil(x1)))
  const cy1 = Math.max(cy0 + 1, Math.min(img.height, Math.ceil(y1)))
  const w = cx1 - cx0
  const h = cy1 - cy0
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const srcStart = ((cy0 + y) * img.width + cx0) * 4
    out.set(img.data.subarray(srcStart, srcStart + w * 4), y * w * 4)
  }
  return { data: out, width: w, height: h }
}

/** Build the [1, 3, H, W] BGR ImageNet-normalized tensor expected by PaddleOCR DBNet. */
export function buildDetTensor(img: RgbaImage): { data: Float32Array; width: number; height: number; scaleX: number; scaleY: number } {
  const maxSide = Math.max(img.width, img.height)
  // Scale down very large images (max 960) and scale up small crops (< 400) so subtitles are sharp for DBNet.
  let ratio = 1
  if (maxSide > 960) ratio = 960 / maxSide
  else if (maxSide < 400) ratio = Math.min(2, 400 / maxSide)

  const targetW = Math.max(32, Math.round((img.width * ratio) / 32) * 32)
  const targetH = Math.max(32, Math.round((img.height * ratio) / 32) * 32)
  const resized = resizeRgba(img, targetW, targetH)

  const plane = targetW * targetH
  const data = new Float32Array(3 * plane)
  // PaddleOCR DBNet normalizes BGR channels with ImageNet mean/std.
  const mean = [0.485, 0.456, 0.406]
  const std = [0.229, 0.224, 0.225]
  for (let i = 0; i < plane; i++) {
    const p = i * 4
    const b = resized.data[p + 2] / 255
    const g = resized.data[p + 1] / 255
    const r = resized.data[p] / 255
    data[i] = (b - mean[0]) / std[0]
    data[plane + i] = (g - mean[1]) / std[1]
    data[2 * plane + i] = (r - mean[2]) / std[2]
  }
  return { data, width: targetW, height: targetH, scaleX: img.width / targetW, scaleY: img.height / targetH }
}

export interface DetectedBox {
  x0: number
  y0: number
  x1: number
  y1: number
  score: number
}

/**
 * Extract unclipped text boxes from a DBNet probability map using connected components.
 * Coordinates are returned in the padded image pixel space.
 */
export function extractDetBoxes(
  prob: Float32Array,
  mapW: number,
  mapH: number,
  scaleX: number,
  scaleY: number,
  imgW: number,
  imgH: number,
  opts: { thresh?: number; boxThresh?: number; unclipRatio?: number } = {}
): DetectedBox[] {
  const thresh = opts.thresh ?? 0.3
  const boxThresh = opts.boxThresh ?? 0.5
  const unclipRatio = opts.unclipRatio ?? 1.6

  const visited = new Uint8Array(mapW * mapH)
  const stack = new Int32Array(mapW * mapH)
  const boxes: DetectedBox[] = []

  for (let startY = 0; startY < mapH; startY++) {
    for (let startX = 0; startX < mapW; startX++) {
      const startIdx = startY * mapW + startX
      if (visited[startIdx] || prob[startIdx] < thresh) continue

      let top = 0
      stack[top++] = startIdx
      visited[startIdx] = 1
      let minX = startX,
        maxX = startX,
        minY = startY,
        maxY = startY
      let count = 0
      let sumProb = 0

      while (top > 0) {
        const idx = stack[--top]
        const y = Math.floor(idx / mapW)
        const x = idx - y * mapW
        count++
        sumProb += prob[idx]
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y

        // 4-connected neighbors
        if (x > 0 && !visited[idx - 1] && prob[idx - 1] >= thresh) {
          visited[idx - 1] = 1
          stack[top++] = idx - 1
        }
        if (x + 1 < mapW && !visited[idx + 1] && prob[idx + 1] >= thresh) {
          visited[idx + 1] = 1
          stack[top++] = idx + 1
        }
        if (y > 0 && !visited[idx - mapW] && prob[idx - mapW] >= thresh) {
          visited[idx - mapW] = 1
          stack[top++] = idx - mapW
        }
        if (y + 1 < mapH && !visited[idx + mapW] && prob[idx + mapW] >= thresh) {
          visited[idx + mapW] = 1
          stack[top++] = idx + mapW
        }
      }

      const bw = maxX - minX + 1
      const bh = maxY - minY + 1
      if (bw < 3 || bh < 3 || count < 9) continue
      const score = sumProb / count
      if (score < boxThresh) continue

      // Unclip (DBNet shrunk kernel -> full text box)
      const dist = (bw * bh * unclipRatio) / (2 * (bw + bh))
      const padX = dist * 1.15
      const padY = dist * 1.05
      const x0 = Math.max(0, (minX - padX) * scaleX)
      const y0 = Math.max(0, (minY - padY) * scaleY)
      const x1 = Math.min(imgW, (maxX + 1 + padX) * scaleX)
      const y1 = Math.min(imgH, (maxY + 1 + padY) * scaleY)
      if (x1 - x0 < 6 || y1 - y0 < 6) continue
      boxes.push({ x0, y0, x1, y1, score })
    }
  }

  // Sort top-to-bottom, then left-to-right within the same line band.
  boxes.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
  for (let i = 0; i < boxes.length - 1; i++) {
    for (let j = i; j >= 0; j--) {
      const a = boxes[j]
      const b = boxes[j + 1]
      const minH = Math.min(a.y1 - a.y0, b.y1 - b.y0)
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
      if (overlap > minH * 0.45 && b.x0 < a.x0) {
        boxes[j] = b
        boxes[j + 1] = a
      } else {
        break
      }
    }
  }
  return boxes
}

/** Build the [1, 3, 48, W] BGR [-1, 1] tensor expected by PP-OCRv4/v5 recognition models. */
export function buildRecTensor(crop: RgbaImage): { data: Float32Array; width: number; height: number } {
  const recH = 48
  const recW = Math.max(48, Math.min(2048, Math.ceil((crop.width * recH) / Math.max(1, crop.height))))
  const resized = resizeRgba(crop, recW, recH)
  const plane = recW * recH
  const data = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const p = i * 4
    data[i] = resized.data[p + 2] / 127.5 - 1
    data[plane + i] = resized.data[p + 1] / 127.5 - 1
    data[2 * plane + i] = resized.data[p] / 127.5 - 1
  }
  return { data, width: recW, height: recH }
}

/** Load a PaddleOCR character dictionary file (one token per line, keeping blank/space lines). */
export function loadDict(filePath: string): string[] {
  const raw = readFileSync(filePath, 'utf8')
  const lines = raw.split(/\r?\n/)
  // Drop only a trailing empty element caused by a final newline.
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** CTC greedy decode for PaddleOCR output tensor `[1, T, C]`. */
export function decodeCtc(logits: Float32Array, steps: number, classes: number, dict: readonly string[]): { text: string; confidence: number } {
  let prev = 0
  let text = ''
  let confSum = 0
  let confCount = 0

  for (let t = 0; t < steps; t++) {
    const base = t * classes
    let bestIdx = 0
    let bestVal = logits[base]
    for (let c = 1; c < classes; c++) {
      const v = logits[base + c]
      if (v > bestVal) {
        bestVal = v
        bestIdx = c
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      const charIdx = bestIdx - 1
      if (charIdx < dict.length) {
        text += dict[charIdx]
        confSum += bestVal
        confCount++
      } else if (charIdx === dict.length) {
        text += ' '
        confSum += bestVal
        confCount++
      }
    }
    prev = bestIdx
  }

  return { text: text.trim(), confidence: confCount > 0 ? confSum / confCount : 0 }
}

/**
 * Group boxes that lie on the same horizontal text line (e.g. two adjacent words detected separately)
 * and convert padded pixel coordinates back into normalized `[0..1]` OcrLine boxes of the original image.
 */
export function boxesToOcrLines(
  items: { box: DetectedBox; text: string }[],
  pad: number,
  origW: number,
  origH: number
): OcrLine[] {
  if (!items.length) return []
  const merged: { box: DetectedBox; texts: string[] }[] = []
  for (const item of items) {
    if (!item.text) continue
    const last = merged[merged.length - 1]
    if (last) {
      const a = last.box
      const b = item.box
      const minH = Math.min(a.y1 - a.y0, b.y1 - b.y0)
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
      const horizGap = b.x0 - a.x1
      if (overlap > minH * 0.5 && horizGap >= -minH * 0.5 && horizGap < minH * 2.5) {
        last.box = {
          x0: Math.min(a.x0, b.x0),
          y0: Math.min(a.y0, b.y0),
          x1: Math.max(a.x1, b.x1),
          y1: Math.max(a.y1, b.y1),
          score: Math.max(a.score, b.score)
        }
        last.texts.push(item.text)
        continue
      }
    }
    merged.push({ box: item.box, texts: [item.text] })
  }

  return merged.map(({ box, texts }) => {
    const x0 = Math.max(0, Math.min(origW, box.x0 - pad))
    const y0 = Math.max(0, Math.min(origH, box.y0 - pad))
    const x1 = Math.max(x0, Math.min(origW, box.x1 - pad))
    const y1 = Math.max(y0, Math.min(origH, box.y1 - pad))
    return {
      text: texts.join(' '),
      x: x0 / origW,
      y: y0 / origH,
      w: (x1 - x0) / origW,
      h: (y1 - y0) / origH
    }
  })
}

export interface RapidRecognizeOptions {
  modelDir: string
  recModels: RapidRecModel[]
  log?: (msg: string) => void
}

type OrtModule = typeof import('onnxruntime-node')
type OrtSession = import('onnxruntime-node').InferenceSession

interface LoadedRec {
  session: OrtSession
  dict: string[]
}

const sessionCache = new Map<string, Promise<OrtSession>>()
const dictCache = new Map<string, string[]>()
let idleTimer: NodeJS.Timeout | null = null

function touchIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => void releaseRapidSessions(), 120_000)
  idleTimer.unref()
}

export async function releaseRapidSessions() {
  const entries = [...sessionCache.values()]
  sessionCache.clear()
  for (const p of entries) {
    try {
      await (await p).release()
    } catch {}
  }
}

async function getSession(ort: OrtModule, modelPath: string): Promise<OrtSession> {
  let p = sessionCache.get(modelPath)
  if (!p) {
    p = ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] }).catch((err) => {
      sessionCache.delete(modelPath)
      throw err
    })
    sessionCache.set(modelPath, p)
  }
  touchIdleTimer()
  return p
}

async function getRec(ort: OrtModule, modelDir: string, kind: RapidRecModel, logFn: (m: string) => void): Promise<LoadedRec> {
  const recSpec = kind === 'korean' ? RAPID_MODELS.koreanRec : RAPID_MODELS.chineseRec
  const dictSpec = kind === 'korean' ? RAPID_MODELS.koreanDict : RAPID_MODELS.chineseDict
  const [recPath, dictPath] = await Promise.all([
    ensureModelFile(modelDir, recSpec, logFn),
    ensureModelFile(modelDir, dictSpec, logFn)
  ])
  let dict = dictCache.get(dictPath)
  if (!dict) {
    dict = loadDict(dictPath)
    dictCache.set(dictPath, dict)
  }
  const session = await getSession(ort, recPath)
  return { session, dict }
}

/**
 * Run PaddleOCR/RapidOCR (PP-OCRv4 Det + PP-OCRv5 Rec) on a PNG buffer via onnxruntime-node.
 * When multiple rec models are passed (e.g. Korean + Chinese), runs detection once and picks
 * the higher-confidence recognition result per detected text box.
 */
export async function runRapidOcr(png: Buffer, opts: RapidRecognizeOptions): Promise<OcrLine[]> {
  const logFn = opts.log ?? (() => {})
  const ort = await import('onnxruntime-node')
  const detPath = await ensureModelFile(opts.modelDir, RAPID_MODELS.det, logFn)
  const [detSession, recs] = await Promise.all([
    getSession(ort, detPath),
    Promise.all(opts.recModels.map((m) => getRec(ort, opts.modelDir, m, logFn)))
  ])

  const orig = decodePng(png)
  if (!orig.width || !orig.height) return []

  const pad = 16
  const padded = padImage(orig, pad)
  const detInput = buildDetTensor(padded)
  const detTensor = new ort.Tensor('float32', detInput.data, [1, 3, detInput.height, detInput.width])
  const detFeeds: Record<string, import('onnxruntime-node').Tensor> = { [detSession.inputNames[0]]: detTensor }
  const detOut = await detSession.run(detFeeds)
  const probTensor = detOut[detSession.outputNames[0]]
  const prob = probTensor.data as Float32Array
  const mapH = probTensor.dims[2]
  const mapW = probTensor.dims[3]

  let boxes = extractDetBoxes(prob, mapW, mapH, detInput.scaleX, detInput.scaleY, padded.width, padded.height)
  // Fallback: if the selection is a very tight single-line strip where DBNet found no box, recognize the whole image.
  if (boxes.length === 0 && orig.height <= 120 && orig.width >= 20) {
    boxes = [{ x0: pad, y0: pad, x1: pad + orig.width, y1: pad + orig.height, score: 1 }]
  }

  const recognized: { box: DetectedBox; text: string }[] = []
  for (const box of boxes) {
    const crop = cropRgba(padded, box.x0, box.y0, box.x1, box.y1)
    const recIn = buildRecTensor(crop)
    const recTensor = new ort.Tensor('float32', recIn.data, [1, 3, recIn.height, recIn.width])

    let best = { text: '', confidence: 0 }
    for (const rec of recs) {
      const recOut = await rec.session.run({ [rec.session.inputNames[0]]: recTensor })
      const outTensor = recOut[rec.session.outputNames[0]]
      const decoded = decodeCtc(outTensor.data as Float32Array, outTensor.dims[1], outTensor.dims[2], rec.dict)
      if (decoded.text && decoded.confidence > best.confidence) best = decoded
    }
    if (best.text && best.confidence >= 0.35) {
      recognized.push({ box, text: best.text })
    }
  }

  return boxesToOcrLines(recognized, pad, orig.width, orig.height)
}

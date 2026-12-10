import { describe, expect, it } from 'vitest'
import { boxesToOcrLines, buildDetTensor, buildRecTensor, decodeCtc, extractDetBoxes, padImage } from './rapidocrCore'

describe('rapidocrCore', () => {
  it('decodes CTC sequences with blanks, repeats, and trailing space token', () => {
    const dict = ['언', '니', '가']
    // classes = 1 (blank) + 3 (dict) + 1 (space) = 5
    const classes = 5
    const seq = [0, 1, 1, 0, 2, 3, 4, 1] // 언, 니, 가, ' ', 언
    const logits = new Float32Array(seq.length * classes)
    seq.forEach((cls, t) => {
      logits[t * classes + cls] = 0.95
    })
    const res = decodeCtc(logits, seq.length, classes, dict)
    expect(res.text).toBe('언니가 언')
    expect(res.confidence).toBeCloseTo(0.95, 5)
  })

  it('extracts and orders unclipped boxes from a DBNet probability map', () => {
    const w = 64
    const h = 64
    const prob = new Float32Array(w * h)
    // Two synthetic text blobs: line 1 at y=10..18, line 2 at y=40..48
    for (let y = 10; y < 18; y++) for (let x = 8; x < 30; x++) prob[y * w + x] = 0.9
    for (let y = 40; y < 48; y++) for (let x = 12; x < 44; x++) prob[y * w + x] = 0.85
    const boxes = extractDetBoxes(prob, w, h, 2, 2, 128, 128)
    expect(boxes).toHaveLength(2)
    expect(boxes[0].y0).toBeLessThan(boxes[1].y0)
    expect(boxes[0].x0).toBeLessThan(16)
    expect(boxes[0].x1).toBeGreaterThan(60)
  })

  it('merges adjacent boxes on the same line and removes image padding', () => {
    const lines = boxesToOcrLines(
      [
        { box: { x0: 26, y0: 36, x1: 96, y1: 66, score: 0.9 }, text: '언니가' },
        { box: { x0: 106, y0: 37, x1: 186, y1: 65, score: 0.9 }, text: '불편해?' }
      ],
      16,
      200,
      100
    )
    expect(lines).toHaveLength(1)
    expect(lines[0].text).toBe('언니가 불편해?')
    expect(lines[0].x).toBeCloseTo(10 / 200, 4)
    expect(lines[0].y).toBeCloseTo(20 / 100, 4)
    expect(lines[0].w).toBeCloseTo(160 / 200, 4)
    expect(lines[0].h).toBeCloseTo(30 / 100, 4)
  })

  it('builds 32-aligned det tensors and height-48 rec tensors', () => {
    const img = { data: new Uint8Array(60 * 30 * 4).fill(200), width: 60, height: 30 }
    const padded = padImage(img, 16)
    expect(padded.width).toBe(92)
    expect(padded.height).toBe(62)
    const det = buildDetTensor(padded)
    expect(det.width % 32).toBe(0)
    expect(det.height % 32).toBe(0)
    const rec = buildRecTensor(img)
    expect(rec.height).toBe(48)
    expect(rec.width).toBe(96)
  })
})

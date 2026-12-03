import {
	computePDFCRC32,
	computePDFGrid,
	encodePDFPNG,
	PDF_DEFAULT_LIMITS,
	renderPDFReceivedValue,
	resolvePDFLimits,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import { captureThrown, decodeRGB24PNGForTest, encodeASCIIBytes } from '../../setup.js'

describe('computePDFGrid', () => {
	it('computes 32-aligned Qwen3.5 vision grids for presets, DPI, and token caps', () => {
		const fast = computePDFGrid(612, 792, { preset: 'fast' })
		expect([fast.width, fast.height, fast.tokens]).toStrictEqual([480, 640, 300])
		expect(fast.scale).toStrictEqual([480 / 612, 640 / 792])
		const balanced = computePDFGrid(612, 792)
		expect(balanced.width % 32).toBe(0)
		expect(balanced.tokens).toBeLessThanOrEqual(512)
		const dense = computePDFGrid(612, 792, { preset: 'dense' })
		expect([dense.width, dense.height, dense.tokens]).toStrictEqual([896, 1152, 1008])
		const capped = computePDFGrid(612, 792, { tokens: 64 })
		expect(capped.tokens).toBeLessThanOrEqual(64)
		const byDpi = computePDFGrid(612, 792, { dpi: 72 })
		expect(byDpi.height % 32).toBe(0)
	})

	it('refuses non-positive page sizes and token caps with FORMAT', () => {
		expect(captureThrown(() => computePDFGrid(0, 792))).toMatchObject({ code: 'FORMAT' })
		expect(captureThrown(() => computePDFGrid(612, Number.NaN))).toMatchObject({ code: 'FORMAT' })
		expect(captureThrown(() => computePDFGrid(612, 792, { tokens: 0 }))).toMatchObject({
			code: 'FORMAT',
		})
	})
})

describe('encodePDFPNG', () => {
	it('encodes RGB24 pixels into a round-trippable PNG with a valid CRC-32', async () => {
		expect(computePDFCRC32(encodeASCIIBytes('IEND'))).toBe(0xae426082)
		const width = 96
		const height = 160
		const pixels = Uint8Array.from({ length: width * height * 3 }, (_, idx) => (idx * 37) & 255)
		const decoded = decodeRGB24PNGForTest(await encodePDFPNG(width, height, pixels))
		expect([decoded.width, decoded.height]).toStrictEqual([width, height])
		expect(decoded.pixels).toStrictEqual(pixels)
	})

	it('refuses a pixel buffer whose length mismatches the size with FORMAT', async () => {
		await expect(encodePDFPNG(2, 2, new Uint8Array(3))).rejects.toMatchObject({ code: 'FORMAT' })
	})
})

describe('resolvePDFLimits', () => {
	it('answers the defaults when omitted and merges nested overrides', () => {
		expect(resolvePDFLimits()).toBe(PDF_DEFAULT_LIMITS)
		const merged = resolvePDFLimits({ stream: { bytes: 1024 }, extent: 10_000 })
		expect(merged.stream).toStrictEqual({ ...PDF_DEFAULT_LIMITS.stream, bytes: 1024 })
		expect(merged.extent).toBe(10_000)
		expect(merged.depth).toStrictEqual(PDF_DEFAULT_LIMITS.depth)
	})

	it('refuses a non-record, an undeclared key, and a malformed cap by key path', () => {
		expect(captureThrown(() => resolvePDFLimits(JSON.parse('[1]')))).toMatchObject({
			code: 'LIMIT',
			message: expect.stringContaining('limits must be a plain record'),
		})
		expect(captureThrown(() => resolvePDFLimits(JSON.parse('{"maxStreamBytes":1}')))).toMatchObject(
			{
				code: 'LIMIT',
				message: expect.stringContaining('"maxStreamBytes"'),
			},
		)
		expect(
			captureThrown(() => resolvePDFLimits({ stream: JSON.parse('{"ratioFloor":1}') })),
		).toMatchObject({ code: 'LIMIT', message: expect.stringContaining('limits.stream') })
		expect(captureThrown(() => resolvePDFLimits({ hops: -1 }))).toMatchObject({
			code: 'LIMIT',
			message: expect.stringContaining(
				'limits.hops must be a non-negative integer; it received -1',
			),
		})
		expect(captureThrown(() => resolvePDFLimits({ stream: { ratio: Number.NaN } }))).toMatchObject({
			code: 'LIMIT',
			message: expect.stringContaining('limits.stream.ratio'),
		})
		expect(captureThrown(() => resolvePDFLimits({ depth: { pages: 1.5 } }))).toMatchObject({
			code: 'LIMIT',
			message: expect.stringContaining('limits.depth.pages'),
		})
	})
})

describe('renderPDFReceivedValue', () => {
	it('quotes strings and describes composite values', () => {
		expect(renderPDFReceivedValue('64')).toBe('"64"')
		expect(renderPDFReceivedValue(Number.NaN)).toBe('NaN')
		expect(renderPDFReceivedValue(undefined)).toBe('undefined')
		expect(renderPDFReceivedValue([1])).toBe('an array')
		expect(renderPDFReceivedValue({})).toBe('an object')
	})
})

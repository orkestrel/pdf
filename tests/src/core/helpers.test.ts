import type { PDFRasterStrip } from '@src/core'
import {
	buildPDFPNGChunk,
	buildPDFRangeHeaders,
	buildPDFSourceError,
	checkPDFLimitGroup,
	checkPDFRead,
	checkPDFSignal,
	checkPDFSourcePiece,
	checkPDFSourceSize,
	computePDFCRC32,
	computePDFGrid,
	computePDFPieces,
	encodePDFPNG,
	PDF_DEFAULT_LIMITS,
	PDF_PIECE_LIMIT,
	PDFError,
	quotePDFFaultText,
	readPDFBigEndianUint,
	readPDFName,
	readPDFResponseBytes,
	renderPDFRangeResponse,
	renderPDFReceivedValue,
	requestPDFRange,
	resolvePDFLimit,
	resolvePDFLimits,
	resolvePDFRenderDimensions,
	skipPDFTrivia,
	snapPDFGridSide,
	isPDFPositiveInteger,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	captureThrown,
	createRangeFetchStub,
	decodeRGB24PNGForTest,
	encodeASCIIBytes,
} from '../../setup.js'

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
		expect(renderPDFReceivedValue(null)).toBe('null')
		expect(renderPDFReceivedValue(() => 1)).toBe('a function')
	})
})

describe('quotePDFFaultText', () => {
	it('quotes short text as JSON and clips text past 160 characters with an ellipsis', () => {
		expect(quotePDFFaultText('a"b')).toBe('"a\\"b"')
		const clipped = quotePDFFaultText('x'.repeat(200))
		expect(clipped).toBe(`"${'x'.repeat(157)}..."`)
		expect(quotePDFFaultText('y'.repeat(160))).toBe(`"${'y'.repeat(160)}"`)
	})
})

describe('buildPDFSourceError and checkPDFSignal', () => {
	it('answers ABORT for an aborted signal, passes a PDFError through, and wraps any other cause as SOURCE', () => {
		const reason = new Error('stop')
		const aborted = buildPDFSourceError(new Error('x'), 'failed', AbortSignal.abort(reason))
		expect(aborted).toMatchObject({ code: 'ABORT', cause: reason })
		const original = new PDFError('inner', { code: 'FORMAT' })
		expect(buildPDFSourceError(original, 'failed')).toBe(original)
		const cause = new Error('socket')
		const wrapped = buildPDFSourceError(cause, 'failed')
		expect(wrapped).toMatchObject({ code: 'SOURCE', message: 'failed', cause })
	})

	it('returns for an absent or live signal and throws ABORT with the subject and reason once aborted', () => {
		expect(() => checkPDFSignal(undefined, 'The read')).not.toThrow()
		expect(() => checkPDFSignal(new AbortController().signal, 'The read')).not.toThrow()
		const reason = new Error('stop')
		expect(
			captureThrown(() => checkPDFSignal(AbortSignal.abort(reason), 'The read')),
		).toMatchObject({ code: 'ABORT', message: 'The read was aborted.', cause: reason })
	})
})

describe('PDF source argument checks', () => {
	it('accepts reads inside the source and refuses a fractional, negative, or overrunning read with SOURCE', () => {
		expect(() => checkPDFRead(0, 4, 4)).not.toThrow()
		expect(() => checkPDFRead(4, 0, 4)).not.toThrow()
		expect(captureThrown(() => checkPDFRead(-1, 2, 4))).toMatchObject({ code: 'SOURCE' })
		expect(captureThrown(() => checkPDFRead(0, 1.5, 4))).toMatchObject({ code: 'SOURCE' })
		expect(captureThrown(() => checkPDFRead(3, 2, 4))).toMatchObject({
			code: 'SOURCE',
			context: { offset: 3, length: 2, size: 4 },
		})
	})

	it('accepts a non-negative integer size and a piece up to the limit and refuses anything else with SOURCE', () => {
		expect(() => checkPDFSourceSize(0, 'The source')).not.toThrow()
		expect(captureThrown(() => checkPDFSourceSize(-1, 'The source'))).toMatchObject({
			code: 'SOURCE',
			message: expect.stringContaining('The source takes a non-negative integer size'),
		})
		expect(() => checkPDFSourcePiece(1, 'The source')).not.toThrow()
		expect(() => checkPDFSourcePiece(PDF_PIECE_LIMIT, 'The source')).not.toThrow()
		expect(captureThrown(() => checkPDFSourcePiece(0, 'The source'))).toMatchObject({
			code: 'SOURCE',
		})
		expect(
			captureThrown(() => checkPDFSourcePiece(PDF_PIECE_LIMIT + 1, 'The source')),
		).toMatchObject({ code: 'SOURCE' })
	})

	it('splits a span into piece-sized windows with a short last window', () => {
		expect(computePDFPieces(10, 25, 10)).toStrictEqual([
			[10, 10],
			[20, 10],
			[30, 5],
		])
		expect(computePDFPieces(0, 0, 10)).toStrictEqual([])
		expect(computePDFPieces(5, 10, 10)).toStrictEqual([[5, 10]])
	})
})

describe('PDF range request helpers', () => {
	it('replaces a caller Range header of any case with the requested byte span', () => {
		expect(
			buildPDFRangeHeaders({ Range: 'bytes=9-9', authorization: 'token' }, 0, 7),
		).toStrictEqual({
			authorization: 'token',
			range: 'bytes=0-7',
		})
		expect(buildPDFRangeHeaders(undefined, 4, 5)).toStrictEqual({ range: 'bytes=4-5' })
	})

	it('describes a response by its status and quoted Content-Range', () => {
		expect(renderPDFRangeResponse(new Response(null, { status: 200 }))).toBe(
			'status 200 and Content-Range "null"',
		)
		expect(
			renderPDFRangeResponse(
				new Response(null, { status: 206, headers: { 'content-range': 'bytes 0-0/9' } }),
			),
		).toBe('status 206 and Content-Range "bytes 0-0/9"')
	})

	it('requests a span through the supplied fetch and wraps a transport fault as SOURCE or ABORT', async () => {
		const bytes = encodeASCIIBytes('%PDF-1.4 sample')
		const fetcher = createRangeFetchStub({ bytes })
		const response = await requestPDFRange(fetcher, 'https://example.test/a.pdf', {
			range: 'bytes=0-3',
		})
		expect(response.status).toBe(206)
		expect(new TextDecoder().decode(await readPDFResponseBytes(response))).toBe('%PDF')

		// Port 1 on the loopback interface refuses every connection, a real transport fault.
		const refused = 'http://127.0.0.1:1/a.pdf'
		await expect(requestPDFRange(fetch, refused, { range: 'bytes=0-3' })).rejects.toMatchObject({
			code: 'SOURCE',
			cause: expect.any(Error),
		})
		await expect(requestPDFRange(fetch, refused, {}, AbortSignal.abort())).rejects.toMatchObject({
			code: 'ABORT',
		})
	})

	it('refuses a response body that was already consumed with SOURCE', async () => {
		const response = new Response('abc')
		await response.arrayBuffer()
		await expect(readPDFResponseBytes(response)).rejects.toMatchObject({ code: 'SOURCE' })
	})
})

describe('PDF limit resolution', () => {
	it('accepts a record whose keys are declared and refuses a non-record or an undeclared key with LIMIT', () => {
		expect(() =>
			checkPDFLimitGroup({ bytes: 1 }, 'limits.stream', ['bytes', 'ratio']),
		).not.toThrow()
		expect(captureThrown(() => checkPDFLimitGroup(7, 'limits.stream', ['bytes']))).toMatchObject({
			code: 'LIMIT',
			message: expect.stringContaining('limits.stream must be a plain record of bytes'),
		})
		expect(
			captureThrown(() => checkPDFLimitGroup({ extra: 1 }, 'limits.stream', ['bytes'])),
		).toMatchObject({ code: 'LIMIT', context: { path: 'limits.stream', key: 'extra' } })
	})

	it('answers the fallback for undefined, the value when the guard holds, and refuses otherwise with LIMIT', () => {
		expect(resolvePDFLimit(undefined, 8, 'limits.hops', isPDFPositiveInteger, 'an integer')).toBe(8)
		expect(resolvePDFLimit(3, 8, 'limits.hops', isPDFPositiveInteger, 'an integer')).toBe(3)
		expect(
			captureThrown(() =>
				resolvePDFLimit('3', 8, 'limits.hops', isPDFPositiveInteger, 'an integer'),
			),
		).toMatchObject({
			code: 'LIMIT',
			message: 'The PDF limit limits.hops must be an integer; it received "3".',
		})
	})
})

describe('PDF grid and render sizing', () => {
	it('snaps a side to the nearest multiple and never below one multiple', () => {
		expect(snapPDFGridSide(100, 32)).toBe(96)
		expect(snapPDFGridSide(112, 32)).toBe(128)
		expect(snapPDFGridSide(1, 32)).toBe(32)
	})

	it('derives the missing side from the page aspect when only one explicit side is given', () => {
		const byWidth = computePDFGrid(612, 792, { width: 100 })
		expect([
			byWidth.width,
			byWidth.height,
			byWidth.columns,
			byWidth.rows,
			byWidth.tokens,
		]).toStrictEqual([96, 128, 3, 4, 12])
		const byHeight = computePDFGrid(612, 792, { height: 200 })
		expect([byHeight.width, byHeight.height]).toStrictEqual([160, 192])
		const both = computePDFGrid(612, 792, { width: 64, height: 96, align: 16 })
		expect([both.width, both.height, both.columns, both.rows]).toStrictEqual([64, 96, 4, 6])
	})

	it('snaps a DPI size to the grid and refuses a malformed align, size, or DPI with FORMAT', () => {
		const byDpi = computePDFGrid(612, 792, { dpi: 72 })
		expect([byDpi.width, byDpi.height, byDpi.columns, byDpi.rows, byDpi.tokens]).toStrictEqual([
			608, 800, 19, 25, 475,
		])
		expect(captureThrown(() => computePDFGrid(612, 792, { align: 0 }))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => computePDFGrid(612, 792, { width: -1 }))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => computePDFGrid(612, 792, { dpi: 0 }))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => computePDFGrid(612, 792, { tokens: 1.5 }))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('keeps explicit pixel sizes and DPI unsnapped unless align is requested', () => {
		expect(resolvePDFRenderDimensions(612, 792, { width: 227.4, height: 149.6 })).toStrictEqual({
			width: 227,
			height: 150,
		})
		expect(resolvePDFRenderDimensions(144, 72, { dpi: 72 })).toStrictEqual({
			width: 144,
			height: 72,
		})
		expect(
			resolvePDFRenderDimensions(612, 792, { width: 100, height: 100, align: 32 }),
		).toStrictEqual({
			width: 96,
			height: 96,
		})
		expect(resolvePDFRenderDimensions(612, 792, { preset: 'fast' })).toStrictEqual({
			width: 480,
			height: 640,
		})
		expect(
			captureThrown(() => resolvePDFRenderDimensions(612, 792, { width: 0, height: 5 })),
		).toMatchObject({ code: 'FORMAT' })
		expect(captureThrown(() => resolvePDFRenderDimensions(612, 792, { dpi: -1 }))).toMatchObject({
			code: 'FORMAT',
		})
	})
})

describe('PDF PNG chunk and strip encoding', () => {
	it('frames a chunk with its length, type, payload, and CRC-32', () => {
		expect(buildPDFPNGChunk('IEND', new Uint8Array(0))).toStrictEqual(
			Uint8Array.of(0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82),
		)
		const chunk = buildPDFPNGChunk('tEXt', Uint8Array.of(1, 2, 3))
		expect(chunk.length).toBe(15)
		expect(new DataView(chunk.buffer).getUint32(0, false)).toBe(3)
	})

	it('chains a CRC-32 across a seed so a split buffer matches the whole', () => {
		const whole = encodeASCIIBytes('IEND-chain')
		expect(computePDFCRC32(whole.subarray(4), computePDFCRC32(whole.subarray(0, 4)))).toBe(
			computePDFCRC32(whole),
		)
	})

	it('encodes a strip sequence equal to the one-buffer encoding and refuses a mismatched strip with FORMAT', async () => {
		const pixels = Uint8Array.from({ length: 2 * 4 * 3 }, (_, index) => index * 11)
		const strips: PDFRasterStrip[] = [0, 2].map((y) => ({
			y,
			width: 2,
			height: 2,
			channels: 3,
			pixels: pixels.slice(y * 6, (y + 2) * 6),
			peak: 12,
		}))
		expect(await encodePDFPNG(2, 4, strips)).toStrictEqual(await encodePDFPNG(2, 4, pixels))
		const narrow: PDFRasterStrip[] = [
			{ y: 0, width: 1, height: 1, channels: 3, pixels: new Uint8Array(3), peak: 3 },
		]
		await expect(encodePDFPNG(2, 4, narrow)).rejects.toMatchObject({ code: 'FORMAT' })
	})

	it('refuses a non-positive size with FORMAT and an aborted signal with ABORT', async () => {
		await expect(encodePDFPNG(0, 1, new Uint8Array(0))).rejects.toMatchObject({ code: 'FORMAT' })
		await expect(encodePDFPNG(1, 1.5, new Uint8Array(3))).rejects.toMatchObject({ code: 'FORMAT' })
		await expect(encodePDFPNG(1, 1, new Uint8Array(3), AbortSignal.abort())).rejects.toMatchObject({
			code: 'ABORT',
		})
	})
})

describe('PDF byte scanning helpers', () => {
	it('skips whitespace and comments up to the next token and stays put on a token', () => {
		expect(skipPDFTrivia(encodeASCIIBytes('  %note\r\n \t/X'), 0)).toBe(11)
		expect(skipPDFTrivia(encodeASCIIBytes('/X'), 0)).toBe(0)
		expect(skipPDFTrivia(encodeASCIIBytes('   '), 0)).toBe(3)
		expect(skipPDFTrivia(encodeASCIIBytes('%only a comment'), 0)).toBe(15)
	})

	it('reads a name up to a delimiter, decodes #xx escapes, and refuses a malformed escape with FORMAT', () => {
		expect(readPDFName(encodeASCIIBytes('/A#20B rest'), 0)).toStrictEqual([
			{ category: 'name', value: 'A B' },
			6,
		])
		expect(readPDFName(encodeASCIIBytes('/Name(x)'), 0)).toStrictEqual([
			{ category: 'name', value: 'Name' },
			5,
		])
		expect(readPDFName(encodeASCIIBytes('/'), 0)).toStrictEqual([
			{ category: 'name', value: '' },
			1,
		])
		expect(captureThrown(() => readPDFName(encodeASCIIBytes('/A#2'), 0))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('reads a big-endian unsigned integer and pads bytes past the end with zero', () => {
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 0, 3)).toBe(0x010203)
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 1, 2)).toBe(0x0203)
		expect(readPDFBigEndianUint(Uint8Array.of(1), 0, 2)).toBe(0x0100)
		expect(readPDFBigEndianUint(Uint8Array.of(255, 255, 255, 255), 0, 4)).toBe(0xffffffff)
	})
})

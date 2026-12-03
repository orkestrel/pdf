import type {
	PDFBox,
	PDFContentToken,
	PDFContour,
	PDFMatrix,
	PDFObject,
	PDFOutline,
	PDFResolvedFont,
	PDFRasterStrip,
} from '@src/core'
import {
	accumulatePDFScanlineCoverage,
	advancePDFScan,
	applyPDFFormMatrix,
	checkPDFPageExtent,
	extractPDFStandardContours,
	flattenPDFCubic,
	flattenPDFOutline,
	flattenPDFQuadratic,
	applyPDFPNGPredictor,
	applyPDFTIFFPredictor,
	buildPDFCircleContour,
	buildPDFClipRegion,
	buildPDFDecodedImage,
	buildPDFInflateTable,
	buildPDFJPEGHuffmanTable,
	compositePDFImageIntoStrip,
	computePDFCFFSubrBias,
	computePDFChromaRowPair,
	computePDFJPEGIDCTBlock,
	computePDFPageTransform,
	convertPDFColorToRGB,
	dashPDFContours,
	decryptPDFType1Cipher,
	extendPDFJPEGValue,
	findPDFCMapRunEnd,
	fitPDFGridSides,
	groupPDFContentTokens,
	growPDFInflateOutput,
	intersectPDFBox,
	invertPDFMatrix,
	measurePDFContours,
	multiplyPDFMatrix,
	normalizePDFRotate,
	popPDFNumbers,
	rasterizePDFContoursIntoStrip,
	readPDFInflateBits,
	readPDFInflateSymbol,
	readPDFLastNumber,
	readPDFTrueTypeCoords,
	scanPDFCMapTokens,
	strokePDFContours,
	validatePDFBox,
	PDF_SCAN_INITIAL,
	PDF_SCAN_SAFE_OPERATORS,
	peekPDFInflateBits,
	readPDFBigEndianBits,
	resolvePDFCIDGlyphId,
	resolvePDFDashStart,
	transformPDFPoint,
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
import type {
	PDFAnalysisState,
	PDFContentStep,
	PDFPageProfile,
	PDFResourceBundle,
	PDFStream,
	PDFTextRun,
} from '@src/core'
import {
	advancePDFAnalysis,
	advancePDFText,
	collectPDFTextBlocks,
	collectPDFTextLines,
	computePDFCoverage,
	computePDFPageAnalysis,
	cutPDFTextRuns,
	decodePDFGlyph,
	findPDFGaps,
	inferPDFPageCategory,
	isPDFError,
	listPDFDifferences,
	measurePDFUnitSquare,
	normalizePDFText,
	parsePDFContentTokens,
	PDF_MAX_GRAPHICS_DEPTH,
	PDF_PAGE_THRESHOLDS,
	PDF_TEXT_INITIAL,
	PDF_TEXT_LAYOUT,
	renderPDFText,
	resolvePDFTextLayout,
	showPDFText,
} from '@src/core'
import {
	collectPDFJobBuffers,
	compactPDFBytes,
	PDF_ERROR_CODES,
	PDF_JOB_REFUSAL_CODES,
	toPDFJobRefusal,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	captureThrown,
	createRangeFetchStub,
	decodeRGB24PNGForTest,
	encodeASCIIBytes,
} from '../../setup.js'

// A simple font with explicit widths for the text walk, and a composite font with a /ToUnicode map.
const WALK_FONTS: ReadonlyMap<string, PDFResolvedFont> = new Map([
	[
		'F1',
		{
			composite: false,
			baseFont: 'Helvetica',
			defaultWidth: 500,
			widths: new Map([
				[65, 600],
				[32, 250],
			]),
			codeToName: new Map(),
			codeToUnicode: new Map([
				[65, 65],
				[32, 32],
			]),
		},
	],
	[
		'F2',
		{
			composite: true,
			baseFont: 'Wide',
			defaultWidth: 1000,
			widths: new Map([[258, 400]]),
			toUnicode: new Map([[258, 'fi']]),
			codeToName: new Map(),
			codeToUnicode: new Map(),
		},
	],
])

const EMPTY_BUNDLE: PDFResourceBundle = {
	fonts: WALK_FONTS,
	xobjects: new Map(),
	extGStates: new Map(),
	colorSpaces: new Map(),
}

const START: PDFAnalysisState = {
	ctm: [1, 0, 0, -1, 0, 200],
	stack: [],
	text: PDF_TEXT_INITIAL,
	marks: [],
}

// A heading above two columns whose paragraph gap is wider than the heading gap.
const COLUMN_RUNS: readonly PDFTextRun[] = [
	{ box: [320, 160, 400, 170], text: 'Right delta one', size: 10, hidden: false },
	{ box: [72, 104, 150, 114], text: 'Left alpha one', size: 10, hidden: false },
	{ box: [320, 104, 400, 114], text: 'Right gamma one', size: 10, hidden: false },
	{ box: [72, 118, 150, 128], text: 'Left alpha two', size: 10, hidden: false },
	{ box: [320, 118, 400, 128], text: 'Right gamma two', size: 10, hidden: false },
	{ box: [72, 160, 150, 170], text: 'Left beta one', size: 10, hidden: false },
	{ box: [72, 58, 430, 76], text: 'Quarterly Report Summary', size: 18, hidden: false },
]

const PROFILE: PDFPageProfile = {
	glyphs: 0,
	unmapped: 0,
	hidden: 0,
	images: 0,
	paths: 0,
	coverage: 0,
}

describe('computePDFGrid', () => {
	it('computes 32-aligned vision-encoder patch grids for presets, DPI, and token caps', () => {
		const sparse = computePDFGrid(612, 792, { preset: 'sparse' })
		expect([sparse.width, sparse.height, sparse.tokens]).toStrictEqual([480, 640, 300])
		expect(sparse.scale).toStrictEqual([480 / 612, 640 / 792])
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
		expect(resolvePDFRenderDimensions(612, 792, { preset: 'sparse' })).toStrictEqual({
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

	it('rejects with ABORT and settles the compressor when the signal aborts between strips', async () => {
		const controller = new AbortController()
		const strip: PDFRasterStrip = {
			y: 0,
			width: 2,
			height: 2,
			channels: 3,
			pixels: new Uint8Array(12),
			peak: 12,
		}
		const strips: Iterable<PDFRasterStrip> = [0, 1, 2].values().map((index) => {
			if (index === 1) controller.abort()
			return strip
		})
		await expect(encodePDFPNG(2, 6, strips, controller.signal)).rejects.toMatchObject({
			code: 'ABORT',
		})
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

	it('reads a big-endian unsigned integer and pads bytes past the end with zero', () => {
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 0, 3)).toBe(0x010203)
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 1, 2)).toBe(0x0203)
		expect(readPDFBigEndianUint(Uint8Array.of(1), 0, 2)).toBe(0x0100)
		expect(readPDFBigEndianUint(Uint8Array.of(255, 255, 255, 255), 0, 4)).toBe(0xffffffff)
	})
})

describe('fitPDFGridSides', () => {
	it('trims one side at a time toward the aspect until the grid fits the budget', () => {
		expect(fitPDFGridSides(20, 25, 400, 0.8)).toStrictEqual([18, 22])
		expect(fitPDFGridSides(4, 4, 16, 1)).toStrictEqual([4, 4])
		expect(fitPDFGridSides(3, 3, 0, 1)).toStrictEqual([1, 1])
	})

	it('stops after 1024 trims', () => {
		const [columns, rows] = fitPDFGridSides(5000, 5000, 1, 1)
		expect(columns + rows).toBe(10_000 - 1024)
	})
})

describe('PDF matrix helpers', () => {
	it('multiplies, transforms, and inverts affine matrices', () => {
		expect(multiplyPDFMatrix([2, 0, 0, 2, 0, 0], [1, 0, 0, 1, 5, 7])).toStrictEqual([
			2, 0, 0, 2, 10, 14,
		])
		expect(transformPDFPoint([2, 0, 0, 3, 10, 20], 1, 1)).toStrictEqual([12, 23])
		const scale: PDFMatrix = [2, 0, 0, 4, 6, 8]
		const inverse = invertPDFMatrix(scale)
		expect(inverse).toBeDefined()
		const identity = inverse === undefined ? [] : multiplyPDFMatrix(scale, inverse)
		for (const [index, expected] of [1, 0, 0, 1, 0, 0].entries()) {
			expect(identity[index]).toBeCloseTo(expected, 12)
		}
		expect(invertPDFMatrix([1, 2, 2, 4, 0, 0])).toBeUndefined()
	})

	it('maps page space to a top-left pixel origin for each rotation', () => {
		const upright = computePDFPageTransform([0, 0, 100, 200], 0, 50, 100)
		expect(transformPDFPoint(upright, 0, 200)).toStrictEqual([0, 0])
		expect(transformPDFPoint(upright, 100, 0)).toStrictEqual([50, 100])
		const turned = computePDFPageTransform([0, 0, 100, 200], 90, 200, 100)
		expect(transformPDFPoint(turned, 0, 0)).toStrictEqual([0, 0])
		expect(transformPDFPoint(turned, 100, 200)).toStrictEqual([200, 100])
		const half = computePDFPageTransform([0, 0, 100, 200], 180, 100, 200)
		expect(transformPDFPoint(half, 100, 0)).toStrictEqual([0, 0])
		const quarter = computePDFPageTransform([0, 0, 100, 200], 270, 200, 100)
		expect(transformPDFPoint(quarter, 100, 200)).toStrictEqual([0, 0])
	})

	it('scales by the smaller factor and centers when isotropic', () => {
		const fitted = computePDFPageTransform([0, 0, 100, 100], 0, 200, 100, true)
		expect(transformPDFPoint(fitted, 0, 100)).toStrictEqual([50, 0])
		expect(transformPDFPoint(fitted, 100, 0)).toStrictEqual([150, 100])
	})
})

describe('advancePDFScan', () => {
	it('counts a Do image drawn under the saved and restored matrices without changing its input', () => {
		const tokens: readonly PDFContentToken[] = [
			{ category: 'operator', value: 'q' },
			...[2, 0, 0, 2, 10, 20].map((value): PDFContentToken => ({ category: 'number', value })),
			{ category: 'operator', value: 'cm' },
			{ category: 'name', value: 'Im0' },
			{ category: 'operator', value: 'Do' },
			{ category: 'operator', value: 'Q' },
		]
		const state = tokens.reduce(advancePDFScan, PDF_SCAN_INITIAL)
		expect(state.count).toBe(1)
		expect(state.name).toBe('Im0')
		expect(state.drawn).toStrictEqual([2, 0, 0, 2, 10, 20])
		expect(state.ctm).toStrictEqual([1, 0, 0, 1, 0, 0])
		expect(state.stack).toHaveLength(0)
		expect(state.numbers).toHaveLength(0)
		expect(PDF_SCAN_INITIAL.count).toBe(0)
		expect(PDF_SCAN_INITIAL.stack).toHaveLength(0)
	})

	it('records an inline image, ignores Do without a name, and keeps cm short of six operands', () => {
		const dictionary = new Map<string, never>()
		const raw = Uint8Array.of(1)
		const inline = advancePDFScan(PDF_SCAN_INITIAL, { category: 'image', dictionary, raw })
		expect(inline.count).toBe(1)
		expect(inline.inline).toStrictEqual({ category: 'stream', dictionary, raw })
		const bare = advancePDFScan(PDF_SCAN_INITIAL, { category: 'operator', value: 'Do' })
		expect(bare.count).toBe(0)
		const numbers = advancePDFScan(PDF_SCAN_INITIAL, { category: 'number', value: 3 })
		expect(numbers.numbers).toStrictEqual([3])
		const short = advancePDFScan(numbers, { category: 'operator', value: 'cm' })
		expect(short.ctm).toStrictEqual([1, 0, 0, 1, 0, 0])
		expect(short.numbers).toHaveLength(0)
		const restored = advancePDFScan(PDF_SCAN_INITIAL, { category: 'operator', value: 'Q' })
		expect(restored.ctm).toStrictEqual([1, 0, 0, 1, 0, 0])
		const cleared = advancePDFScan(numbers, { category: 'bytes', value: Uint8Array.of(65) })
		expect(cleared.numbers).toHaveLength(0)
	})

	it('lists the text-showing and path-painting operators', () => {
		expect(PDF_SCAN_SAFE_OPERATORS).toContain('Tj')
		expect(PDF_SCAN_SAFE_OPERATORS).toContain('b*')
		expect(PDF_SCAN_SAFE_OPERATORS).not.toContain('Do')
	})
})

describe('deflate helpers', () => {
	it('peeks least-significant-bit-first bits and pads past the end with zero', () => {
		expect(peekPDFInflateBits(Uint8Array.of(0b10110101), 0, 3)).toBe(5)
		expect(peekPDFInflateBits(Uint8Array.of(0b10110101), 3, 5)).toBe(22)
		expect(peekPDFInflateBits(Uint8Array.of(0xff), 4, 8)).toBe(15)
	})

	it('reads most-significant-bit-first bits for LZW codes', () => {
		expect(readPDFBigEndianBits(Uint8Array.of(0b10110101), 0, 3)).toBe(5)
		expect(readPDFBigEndianBits(Uint8Array.of(0b10110101), 3, 5)).toBe(21)
		expect(readPDFBigEndianBits(Uint8Array.of(0xff), 4, 9)).toBe(0b111100000)
	})

	it('builds a canonical Huffman table and refuses an oversubscribed one with FORMAT', () => {
		expect(Array.from(buildPDFInflateTable([1, 1]))).toStrictEqual([1, 17])
		expect(Array.from(buildPDFInflateTable([2, 1, 0, 2]))).toStrictEqual([
			(1 << 4) | 1,
			(0 << 4) | 2,
			(1 << 4) | 1,
			(3 << 4) | 2,
		])
		expect(captureThrown(() => buildPDFInflateTable([1, 1, 1]))).toMatchObject({ code: 'FORMAT' })
	})

	it('returns the buffer when it fits, grows it to the limit, and keeps the written bytes', () => {
		const output = Uint8Array.of(1, 2, 3, 4)
		expect(growPDFInflateOutput(output, 2, 2, 100)).toBe(output)
		const grown = growPDFInflateOutput(output, 4, 1, 1024)
		expect(grown.length).toBe(64)
		expect(Array.from(grown.subarray(0, 4))).toStrictEqual([1, 2, 3, 4])
		expect(growPDFInflateOutput(output, 4, 1, 10).length).toBe(10)
	})
})

describe('font and image helpers', () => {
	it('picks the CFF subroutine bias at each size boundary', () => {
		expect(computePDFCFFSubrBias(0)).toBe(107)
		expect(computePDFCFFSubrBias(1239)).toBe(107)
		expect(computePDFCFFSubrBias(1240)).toBe(1131)
		expect(computePDFCFFSubrBias(33_899)).toBe(1131)
		expect(computePDFCFFSubrBias(33_900)).toBe(32_768)
	})

	it('maps a CID through /CIDToGIDMap or keeps it when the font has none', () => {
		const font: PDFResolvedFont = {
			composite: true,
			baseFont: 'F',
			defaultWidth: 1000,
			widths: new Map(),
			codeToName: new Map(),
			codeToUnicode: new Map(),
		}
		expect(resolvePDFCIDGlyphId(font, 5)).toBe(5)
		const mapped = { ...font, cidToGid: Uint8Array.of(0, 0, 1, 2) }
		expect(resolvePDFCIDGlyphId(mapped, 1)).toBe(0x0102)
		expect(resolvePDFCIDGlyphId(mapped, 9)).toBe(0)
	})

	it('decrypts Type 1 cipher bytes, dropping the leading random bytes', () => {
		expect(Array.from(decryptPDFType1Cipher(Uint8Array.of(0, 0), 55_665, 0))).toStrictEqual([
			217, 219,
		])
		expect(decryptPDFType1Cipher(Uint8Array.of(0, 0, 0, 0), 55_665, 4)).toHaveLength(0)
		expect(decryptPDFType1Cipher(Uint8Array.of(0, 0, 0), 55_665, 1)).toHaveLength(2)
	})

	it('extends JPEG magnitudes into signed coefficients', () => {
		expect(extendPDFJPEGValue(0, 0)).toBe(0)
		expect(extendPDFJPEGValue(0, 1)).toBe(-1)
		expect(extendPDFJPEGValue(1, 1)).toBe(1)
		expect(extendPDFJPEGValue(0b01, 2)).toBe(-2)
		expect(extendPDFJPEGValue(0b10, 2)).toBe(2)
	})

	it('builds a JPEG Huffman table with fast entries, code bounds, and offsets', () => {
		const table = buildPDFJPEGHuffmanTable(Uint8Array.of(0, 2), Uint8Array.of(5, 9))
		expect(table.fast[0]).toBe((5 << 4) | 2)
		expect(table.fast[63]).toBe((5 << 4) | 2)
		expect(table.fast[64]).toBe((9 << 4) | 2)
		expect(table.fast[128]).toBe(-1)
		expect(table.codes).toStrictEqual([0, 1])
		expect(table.maxCode[2]).toBe(1)
		expect(table.maxCode[1]).toBe(-1)
		expect(Array.from(table.values)).toStrictEqual([5, 9])
	})
})

describe('resolvePDFDashStart', () => {
	it('finds the pattern slot and the length left in it for a phase', () => {
		expect(resolvePDFDashStart([3, 2], 0)).toStrictEqual({ index: 0, remaining: 3 })
		expect(resolvePDFDashStart([3, 2], 4)).toStrictEqual({ index: 1, remaining: 1 })
		expect(resolvePDFDashStart([3, 2], 5)).toStrictEqual({ index: 0, remaining: 3 })
		expect(resolvePDFDashStart([3, 2], -1)).toStrictEqual({ index: 1, remaining: 1 })
		expect(resolvePDFDashStart([0, 2], 0)).toStrictEqual({ index: 1, remaining: 2 })
	})

	it('falls back to the first slot for a pattern with no length or a non-finite phase', () => {
		expect(resolvePDFDashStart([0, 0], 3)).toStrictEqual({ index: 0, remaining: 1e-4 })
		expect(resolvePDFDashStart([], 3)).toStrictEqual({ index: 0, remaining: 1 })
		expect(resolvePDFDashStart([3, 2], Number.POSITIVE_INFINITY)).toStrictEqual({
			index: 0,
			remaining: 3,
		})
	})

	it('resolves a 50 000 element dash array under a very large phase without recursing', () => {
		const pattern = Array.from({ length: 50_000 }, (_, index) => (index % 2 === 0 ? 2 : 1))
		const start = resolvePDFDashStart(pattern, 1e9)
		const cycle = 75_000
		const phase = 1e9 % cycle
		const walked = Math.floor(phase / 3) * 2
		const into = phase - Math.floor(phase / 3) * 3
		expect(start.index).toBe(into < 2 ? walked : walked + 1)
		expect(start.remaining).toBeCloseTo(into < 2 ? 2 - into : 3 - into, 6)
	})
})

describe('dashPDFContours', () => {
	it('splits a line into dashes and carries the pattern across segments', () => {
		const line: PDFContour = [
			[0, 0],
			[10, 0],
		]
		expect(dashPDFContours([line], [4, 2], 0, false)).toStrictEqual([
			{
				poly: [
					[0, 0],
					[4, 0],
				],
				closed: false,
			},
			{
				poly: [
					[6, 0],
					[10, 0],
				],
				closed: false,
			},
		])
		const bent: PDFContour = [
			[0, 0],
			[3, 0],
			[3, 3],
		]
		const dashes = dashPDFContours([bent], [2, 1], 0, false)
		expect(dashes).toHaveLength(2)
		expect(dashes[0]?.poly).toStrictEqual([
			[0, 0],
			[2, 0],
		])
		expect(dashes[1]?.poly).toStrictEqual([
			[3, 0],
			[3, 2],
		])
	})

	it('honors a dash phase that starts inside a gap', () => {
		const line: PDFContour = [
			[0, 0],
			[10, 0],
		]
		const dashes = dashPDFContours([line], [4, 2], 4, false)
		expect(dashes[0]?.poly[0]).toStrictEqual([2, 0])
	})

	it('returns the polylines unchanged for a pattern with no length', () => {
		const line: PDFContour = [
			[0, 0],
			[10, 0],
		]
		expect(dashPDFContours([line], [0, 0], 0, true)).toStrictEqual([{ poly: line, closed: true }])
	})

	it('dashes a 50 000 element pattern over a long polyline in linear passes', () => {
		const pattern = Array.from({ length: 50_000 }, (_, index) => (index % 2 === 0 ? 2 : 1))
		const line: PDFContour = [
			[0, 0],
			[100, 0],
		]
		const dashes = dashPDFContours([line], pattern, 1e9, false)
		expect(dashes.length).toBeGreaterThan(0)
	})
})

describe('applyPDFPNGPredictor', () => {
	it('reverses every PNG row filter type', () => {
		const filtered = Uint8Array.of(
			...[0, 10, 20, 30],
			...[1, 5, 5, 5],
			...[2, 1, 1, 1],
			...[3, 2, 2, 2],
			...[4, 1, 1, 1],
		)
		expect(Array.from(applyPDFPNGPredictor(filtered, { columns: 3 }))).toStrictEqual([
			...[10, 20, 30],
			...[5, 10, 15],
			...[6, 11, 16],
			...[5, 10, 15],
			...[6, 11, 16],
		])
	})

	it('refuses an unknown row filter type and invalid geometry with FORMAT', () => {
		expect(
			captureThrown(() => applyPDFPNGPredictor(Uint8Array.of(5, 1, 1), { columns: 2 })),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => applyPDFPNGPredictor(new Uint8Array(4), { columns: 0 })),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('applyPDFTIFFPredictor', () => {
	it('sums 8-bit samples with the sample one pixel to the left, per color channel', () => {
		expect(Array.from(applyPDFTIFFPredictor(Uint8Array.of(1, 1, 1), { columns: 3 }))).toStrictEqual(
			[1, 2, 3],
		)
		const rgb = Uint8Array.of(1, 2, 3, 1, 1, 1)
		expect(Array.from(applyPDFTIFFPredictor(rgb, { colors: 3, columns: 2 }))).toStrictEqual([
			...[1, 2, 3],
			...[2, 3, 4],
		])
	})

	it('sums 16-bit samples', () => {
		const out = applyPDFTIFFPredictor(Uint8Array.of(0, 1, 0, 1), {
			bitsPerComponent: 16,
			columns: 2,
		})
		expect(Array.from(out)).toStrictEqual([0, 1, 0, 2])
	})

	it('packs each sub-byte output byte once, keeping padding bits zero', () => {
		const nibbles = applyPDFTIFFPredictor(Uint8Array.of(0x11, 0x11), {
			bitsPerComponent: 4,
			columns: 4,
		})
		expect(Array.from(nibbles)).toStrictEqual([0x12, 0x34])
		const bits = applyPDFTIFFPredictor(Uint8Array.of(0xff), { bitsPerComponent: 1, columns: 8 })
		expect(Array.from(bits)).toStrictEqual([0xaa])
		const padded = applyPDFTIFFPredictor(Uint8Array.of(0x54), { bitsPerComponent: 2, columns: 3 })
		expect(Array.from(padded)).toStrictEqual([0x6c])
	})

	it('refuses invalid geometry with FORMAT and an unsupported depth with UNSUPPORTED', () => {
		expect(
			captureThrown(() => applyPDFTIFFPredictor(new Uint8Array(4), { columns: 0 })),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => applyPDFTIFFPredictor(new Uint8Array(4), { bitsPerComponent: 3 })),
		).toMatchObject({ code: 'UNSUPPORTED' })
	})
})

describe('page box helpers', () => {
	it('validates a box with positive extent inside the limit and returns it', () => {
		const box: PDFBox = [0, 0, 612, 792]
		expect(validatePDFBox(box, 14_400)).toBe(box)
		expect(captureThrown(() => validatePDFBox([0, 0, 0, 10], 100))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => validatePDFBox([0, 0, 500, 10], 100))).toMatchObject({
			code: 'LIMIT',
		})
	})

	it('intersects a crop box with a media box and refuses an empty overlap', () => {
		expect(intersectPDFBox([0, 0, 100, 100], [10, 20, 200, 80])).toStrictEqual([10, 20, 100, 80])
		expect(captureThrown(() => intersectPDFBox([0, 0, 10, 10], [20, 20, 30, 30]))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('normalizes /Rotate into 0..359 and falls back when absent', () => {
		expect(normalizePDFRotate(undefined, 90)).toBe(90)
		expect(normalizePDFRotate(-90, 0)).toBe(270)
		expect(normalizePDFRotate(450, 0)).toBe(90)
		const name: PDFObject = { category: 'name', value: 'x' }
		expect(captureThrown(() => normalizePDFRotate(45, 0))).toMatchObject({ code: 'FORMAT' })
		expect(captureThrown(() => normalizePDFRotate(name, 0))).toMatchObject({ code: 'FORMAT' })
	})
})

describe('content operand helpers', () => {
	const one: PDFContentToken = { category: 'number', value: 1 }
	const two: PDFContentToken = { category: 'number', value: 2 }
	const label: PDFContentToken = { category: 'name', value: 'N' }

	it('reads the trailing numeric operands or undefined', () => {
		expect(popPDFNumbers([label, one, two], 2)).toStrictEqual([1, 2])
		expect(popPDFNumbers([one, label], 2)).toBeUndefined()
		expect(popPDFNumbers([one], 2)).toBeUndefined()
		expect(readPDFLastNumber([label, two])).toBe(2)
		expect(readPDFLastNumber([two, label])).toBeUndefined()
		expect(readPDFLastNumber([])).toBeUndefined()
	})

	it('groups tokens into operator and image steps with their operands', () => {
		const image: PDFContentToken = {
			category: 'image',
			dictionary: new Map(),
			raw: new Uint8Array(0),
		}
		const steps = groupPDFContentTokens([
			one,
			two,
			{ category: 'operator', value: 'm' },
			label,
			image,
			one,
			{ category: 'operator', value: 'g' },
			two,
		])
		expect(steps.map((step) => step.token.category)).toStrictEqual([
			'operator',
			'image',
			'operator',
		])
		expect(steps.map((step) => step.operands.length)).toStrictEqual([2, 0, 1])
	})

	it('groups a 100 000 token stream in one pass', () => {
		const tokens = Array.from({ length: 100_000 }, (_, index): PDFContentToken =>
			index % 2 === 0 ? one : { category: 'operator', value: 'g' },
		)
		expect(groupPDFContentTokens(tokens)).toHaveLength(50_000)
	})
})

describe('contour helpers', () => {
	it('measures the bounds of contours or returns undefined without points', () => {
		expect(
			measurePDFContours([
				[
					[1, 2],
					[5, 4],
				],
				[[-1, 9]],
			]),
		).toStrictEqual([-1, 2, 5, 9])
		expect(measurePDFContours([])).toBeUndefined()
		expect(measurePDFContours([[]])).toBeUndefined()
	})

	it('builds a regular polygon around a center', () => {
		const circle = buildPDFCircleContour(1, 1, 2, 4)
		expect(circle).toHaveLength(4)
		expect(circle[0]).toStrictEqual([3, 1])
		expect(circle[1]?.[0]).toBeCloseTo(1, 9)
		expect(circle[1]?.[1]).toBeCloseTo(3, 9)
		expect(circle[2]?.[0]).toBeCloseTo(-1, 9)
	})

	it('adds scanline coverage by the nonzero and even-odd rules', () => {
		const outer: PDFContour = [
			[0, 0],
			[4, 0],
			[4, 4],
			[0, 4],
		]
		const sameWay: PDFContour = [
			[1, 1],
			[3, 1],
			[3, 3],
			[1, 3],
		]
		const reversed: PDFContour = [
			[1, 1],
			[1, 3],
			[3, 3],
			[3, 1],
		]
		const cases: ReadonlyArray<readonly [readonly PDFContour[], boolean, readonly number[]]> = [
			[[outer, sameWay], false, [1, 1, 1, 1]],
			[[outer, sameWay], true, [1, 0, 0, 1]],
			[[outer, reversed], false, [1, 0, 0, 1]],
		]
		const rows = cases.map(([contours, evenOdd]) => {
			const row = new Float32Array(4)
			accumulatePDFScanlineCoverage(contours, 2, 1, evenOdd, 4, row)
			return Array.from(row)
		})
		expect(rows).toStrictEqual(cases.map(([, , expected]) => expected))
	})

	it('weights partial pixels, drops spans outside the row, and skips open polylines', () => {
		const half: PDFContour = [
			[0.5, 0],
			[1.5, 0],
			[1.5, 2],
			[0.5, 2],
		]
		const row = new Float32Array(4)
		accumulatePDFScanlineCoverage([half], 1, 0.5, false, 4, row)
		accumulatePDFScanlineCoverage([half], 1, 0.5, false, 4, row)
		expect(Array.from(row)).toStrictEqual([0.5, 0.5, 0, 0])
		const wide: PDFContour = [
			[-5, 0],
			[9, 0],
			[9, 2],
			[-5, 2],
		]
		const clipped = new Float32Array(4)
		accumulatePDFScanlineCoverage(
			[
				wide,
				[
					[0, 0],
					[4, 4],
				],
			],
			1,
			1,
			false,
			4,
			clipped,
		)
		expect(Array.from(clipped)).toStrictEqual([1, 1, 1, 1])
	})
})

describe('font and image leaf helpers', () => {
	it('reads delta-encoded TrueType coordinates and returns the next offset', () => {
		const sfnt = Uint8Array.of(5, 0xff, 0xfe)
		const dv = new DataView(sfnt.buffer)
		const [coords, next] = readPDFTrueTypeCoords(sfnt, dv, [18, 0], 0, 2, 16, 1)
		expect(Array.from(coords)).toStrictEqual([5, 3])
		expect(next).toBe(3)
		const negative = Uint8Array.of(2)
		const [down] = readPDFTrueTypeCoords(
			negative,
			new DataView(negative.buffer),
			[2],
			0,
			2,
			16,
			0.5,
		)
		expect(Array.from(down)).toStrictEqual([-1])
		const [repeat, stay] = readPDFTrueTypeCoords(
			negative,
			new DataView(negative.buffer),
			[16, 16],
			0,
			2,
			16,
			1,
		)
		expect(Array.from(repeat)).toStrictEqual([0, 0])
		expect(stay).toBe(0)
	})

	it('inverts an 8x8 DCT block into level-shifted samples', () => {
		const ones = new Int32Array(64).fill(1)
		expect(
			Array.from(computePDFJPEGIDCTBlock(new Int16Array(64), ones)).every((v) => v === 128),
		).toBe(true)
		const dc = new Int16Array(64)
		dc[0] = 8
		expect(Array.from(computePDFJPEGIDCTBlock(dc, ones)).every((v) => v === 129)).toBe(true)
		const horizontal = new Int16Array(64)
		horizontal[1] = 64
		const block = computePDFJPEGIDCTBlock(horizontal, ones)
		expect(block).toHaveLength(64)
		expect(block[0]).toBeGreaterThan(128)
		expect(block[7]).toBeLessThan(128)
		expect(Array.from(block.subarray(0, 8))).toStrictEqual(Array.from(block.subarray(56, 64)))
	})

	it('picks the near and far chroma rows for each subsampling scale', () => {
		expect(computePDFChromaRowPair(3, 1, 8)).toStrictEqual([3, 3])
		expect(computePDFChromaRowPair(20, 1, 8)).toStrictEqual([7, 7])
		expect(computePDFChromaRowPair(0, 0.5, 8)).toStrictEqual([0, 0])
		expect(computePDFChromaRowPair(3, 0.5, 8)).toStrictEqual([1, 2])
		expect(computePDFChromaRowPair(4, 0.5, 8)).toStrictEqual([2, 1])
		expect(computePDFChromaRowPair(15, 0.5, 8)).toStrictEqual([7, 7])
		expect(computePDFChromaRowPair(10, 0.25, 8)).toStrictEqual([2, 2])
	})
})

describe('convertPDFColorToRGB', () => {
	it('converts gray, CMYK, and RGB components to clamped 8-bit channels', () => {
		expect(convertPDFColorToRGB({ category: 'gray' }, [0.5])).toStrictEqual([128, 128, 128])
		expect(convertPDFColorToRGB({ category: 'cmyk' }, [1, 0, 0, 0])).toStrictEqual([0, 255, 255])
		expect(convertPDFColorToRGB({ category: 'cmyk' }, [0, 0, 0, 1])).toStrictEqual([0, 0, 0])
		expect(convertPDFColorToRGB({ category: 'rgb' }, [2, -1, 0.5])).toStrictEqual([255, 0, 128])
		expect(convertPDFColorToRGB({ category: 'rgb' }, [])).toStrictEqual([0, 0, 0])
	})

	it('looks an indexed color up in its base space and clamps the index to hival', () => {
		const space = {
			category: 'indexed',
			base: { category: 'rgb' },
			hival: 1,
			lookup: Uint8Array.of(255, 0, 0, 0, 0, 255),
		} as const
		expect(convertPDFColorToRGB(space, [0])).toStrictEqual([255, 0, 0])
		expect(convertPDFColorToRGB(space, [1])).toStrictEqual([0, 0, 255])
		expect(convertPDFColorToRGB(space, [9])).toStrictEqual([0, 0, 255])
		const gray = { ...space, base: { category: 'gray' }, lookup: Uint8Array.of(0, 255) } as const
		expect(convertPDFColorToRGB(gray, [1])).toStrictEqual([255, 255, 255])
	})
})

describe('buildPDFClipRegion', () => {
	it('reports the exact rectangle of an axis-aligned rectangle in either winding', () => {
		const rect = buildPDFClipRegion(
			[
				[
					[0, 0],
					[10, 0],
					[10, 5],
					[0, 5],
				],
			],
			'nonzero',
		)
		expect(rect?.rect).toStrictEqual([0, 0, 10, 5])
		expect(rect?.bounds).toStrictEqual([0, 0, 10, 5])
		const flipped = buildPDFClipRegion(
			[
				[
					[0, 0],
					[0, 5],
					[10, 5],
					[10, 0],
				],
			],
			'evenodd',
		)
		expect(flipped).toMatchObject({ rule: 'evenodd', rect: [0, 0, 10, 5] })
	})

	it('omits the rectangle for a diamond or a multi-contour clip and refuses empty contours', () => {
		const diamond = buildPDFClipRegion(
			[
				[
					[5, 0],
					[10, 5],
					[5, 10],
					[0, 5],
				],
			],
			'nonzero',
		)
		expect(diamond?.bounds).toStrictEqual([0, 0, 10, 10])
		expect(diamond?.rect).toBeUndefined()
		expect(buildPDFClipRegion([], 'nonzero')).toBeUndefined()
	})
})

describe('buildPDFDecodedImage', () => {
	const gray = { category: 'gray' } as const

	it('expands 8-bit and sub-byte gray samples to RGB24 without an alpha channel', () => {
		const eight = buildPDFDecodedImage(Uint8Array.of(0, 255), 2, 1, gray, 8)
		expect(eight.rgb).toStrictEqual(Uint8Array.of(0, 0, 0, 255, 255, 255))
		expect(eight.alpha).toBeUndefined()
		const one = buildPDFDecodedImage(Uint8Array.of(0b10100000), 4, 1, gray, 1)
		expect(Array.from(one.rgb).filter((_, index) => index % 3 === 0)).toStrictEqual([
			255, 0, 255, 0,
		])
	})

	it('applies a Decode array that inverts the samples', () => {
		const inverted = buildPDFDecodedImage(Uint8Array.of(0, 255), 2, 1, gray, 8, [1, 0])
		expect(inverted.rgb).toStrictEqual(Uint8Array.of(255, 255, 255, 0, 0, 0))
	})

	it('paints a stencil mask with the fill color where the sample is zero', () => {
		const mask = buildPDFDecodedImage(
			Uint8Array.of(0b01000000),
			2,
			1,
			gray,
			1,
			undefined,
			true,
			[9, 8, 7],
		)
		expect(mask.rgb).toStrictEqual(Uint8Array.of(9, 8, 7, 9, 8, 7))
		expect(mask.alpha).toStrictEqual(Uint8Array.of(255, 0))
	})

	it('makes color-keyed pixels transparent and scales a soft mask onto the alpha channel', () => {
		const keyed = buildPDFDecodedImage(
			Uint8Array.of(0, 255),
			2,
			1,
			gray,
			8,
			undefined,
			false,
			[0, 0, 0],
			[0, 0],
		)
		expect(keyed.alpha).toStrictEqual(Uint8Array.of(0, 255))
		const soft = buildPDFDecodedImage(
			Uint8Array.of(10, 20),
			2,
			1,
			gray,
			8,
			undefined,
			false,
			[0, 0, 0],
			undefined,
			{
				width: 1,
				height: 1,
				samples: Uint8Array.of(128),
			},
		)
		expect(soft.alpha).toStrictEqual(Uint8Array.of(128, 128))
		const binary = buildPDFDecodedImage(
			Uint8Array.of(10),
			1,
			1,
			gray,
			8,
			undefined,
			false,
			[0, 0, 0],
			undefined,
			{
				width: 1,
				height: 1,
				samples: Uint8Array.of(3),
				binaryMask: true,
			},
		)
		expect(binary.alpha).toStrictEqual(Uint8Array.of(255))
	})

	it('decodes 16-bit samples from their high byte', () => {
		const wide = buildPDFDecodedImage(Uint8Array.of(0x80, 0x00), 1, 1, gray, 16)
		expect(wide.rgb[0]).toBe(128)
	})
})

describe('strokePDFContours', () => {
	const line = [
		[
			[0, 0],
			[10, 0],
		],
	] as const
	const square = [
		[
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 10],
		],
	] as const

	it('covers an open line with one rectangle that a square cap extends past both ends', () => {
		expect(strokePDFContours(line, 2, 0, 0, 10, [], 0, false)).toStrictEqual([
			[
				[0, -1],
				[10, -1],
				[10, 1],
				[0, 1],
			],
		])
		const squareCap = strokePDFContours(line, 2, 2, 0, 10, [], 0, false)
		expect(squareCap[0]?.map((point) => point[0])).toStrictEqual([-1, 11, 11, -1])
	})

	it('adds a circle at each end for a round cap and none for a closed contour', () => {
		expect(strokePDFContours(line, 2, 1, 0, 10, [], 0, false)).toHaveLength(3)
		expect(strokePDFContours(line, 2, 1, 0, 10, [], 0, true)).toHaveLength(2)
	})

	it('splits a dashed line into one rectangle per dash', () => {
		expect(strokePDFContours(line, 2, 0, 0, 10, [4, 4], 0, false)).toHaveLength(2)
	})

	it('joins the corners of a closed square with miter quads, bevel triangles, or round circles', () => {
		const miter = strokePDFContours(square, 2, 0, 0, 10, [], 0, true)
		const bevel = strokePDFContours(square, 2, 0, 2, 10, [], 0, true)
		const round = strokePDFContours(square, 2, 0, 1, 10, [], 0, true)
		expect([miter.length, bevel.length, round.length]).toStrictEqual([8, 8, 8])
		expect(miter[1]).toHaveLength(4)
		expect(bevel[1]).toHaveLength(3)
		expect(round[1]?.length).toBeGreaterThan(4)
	})

	it('falls back to a bevel when the miter ratio exceeds the limit', () => {
		const spike = [
			[
				[0, 0],
				[10, 0],
				[0, 1],
			],
		] as const
		const limited = strokePDFContours(spike, 2, 0, 0, 1, [], 0, false)
		expect(limited[1]).toHaveLength(3)
	})
})

describe('rasterizePDFContoursIntoStrip', () => {
	const box = [
		[
			[0, 0],
			[4, 0],
			[4, 2],
			[0, 2],
		],
	] as const

	it('fills covered pixels with the color and leaves the rest of the strip untouched', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		rasterizePDFContoursIntoStrip(
			[
				[
					[0, 0],
					[2, 0],
					[2, 2],
					[0, 2],
				],
			],
			[255, 0, 0],
			1,
			false,
			[],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(strip.slice(3, 6)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(strip.slice(6, 9)).toStrictEqual(Uint8Array.of(255, 255, 255))
	})

	it('blends a translucent fill with the pixel beneath it', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		rasterizePDFContoursIntoStrip(
			box,
			[255, 0, 0],
			0.5,
			false,
			[],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 128, 128))
	})

	it('clips the fill to a rectangular clip region', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		const clip = buildPDFClipRegion(
			[
				[
					[0, 0],
					[1, 0],
					[1, 2],
					[0, 2],
				],
			],
			'nonzero',
		)
		rasterizePDFContoursIntoStrip(
			box,
			[0, 0, 255],
			1,
			false,
			clip === undefined ? [] : [clip],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(0, 0, 255))
		expect(strip.slice(3, 6)).toStrictEqual(Uint8Array.of(255, 255, 255))
	})

	it('clips the fill to a non-rectangular clip region', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		const clip = buildPDFClipRegion(
			[
				[
					[0, 0],
					[4, 0],
					[0, 4],
				],
			],
			'nonzero',
		)
		rasterizePDFContoursIntoStrip(
			box,
			[0, 0, 0],
			1,
			false,
			clip === undefined ? [] : [clip],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		expect(strip[0]).toBe(0)
		expect(strip[(1 * 4 + 3) * 3]).toBe(255)
	})

	it('leaves a hole under the even-odd rule that the nonzero rule fills', () => {
		const nested = [
			[
				[0, 0],
				[4, 0],
				[4, 4],
				[0, 4],
			],
			[
				[1, 1],
				[3, 1],
				[3, 3],
				[1, 3],
			],
		] as const
		const evenOdd = new Uint8Array(4 * 4 * 3).fill(255)
		const nonzero = new Uint8Array(4 * 4 * 3).fill(255)
		rasterizePDFContoursIntoStrip(
			nested,
			[0, 0, 0],
			1,
			true,
			[],
			4,
			0,
			4,
			evenOdd,
			new Float32Array(4),
			new Float32Array(4),
		)
		rasterizePDFContoursIntoStrip(
			nested,
			[0, 0, 0],
			1,
			false,
			[],
			4,
			0,
			4,
			nonzero,
			new Float32Array(4),
			new Float32Array(4),
		)
		const center = (4 * 1 + 1) * 3
		expect([evenOdd[0], evenOdd[center]]).toStrictEqual([0, 255])
		expect([nonzero[0], nonzero[center]]).toStrictEqual([0, 0])
	})

	it('draws nothing for empty contours or a zero alpha', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		rasterizePDFContoursIntoStrip(
			[],
			[0, 0, 0],
			1,
			false,
			[],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		rasterizePDFContoursIntoStrip(
			box,
			[0, 0, 0],
			0,
			false,
			[],
			4,
			0,
			2,
			strip,
			new Float32Array(4),
			new Float32Array(4),
		)
		expect(strip.every((byte) => byte === 255)).toBe(true)
	})
})

describe('compositePDFImageIntoStrip', () => {
	const red = { width: 1, height: 1, rgb: Uint8Array.of(255, 0, 0) }

	it('paints an image across the pixels its matrix covers', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		compositePDFImageIntoStrip([2, 0, 0, 2, 0, 0], red, 1, [], 4, 0, 2, strip)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(strip.slice(3, 6)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(strip.slice(6, 9)).toStrictEqual(Uint8Array.of(255, 255, 255))
	})

	it('blends by the image alpha channel and the page alpha', () => {
		const strip = new Uint8Array(2 * 2 * 3).fill(255)
		const half = { ...red, alpha: Uint8Array.of(255) }
		compositePDFImageIntoStrip([2, 0, 0, 2, 0, 0], half, 0.5, [], 2, 0, 2, strip)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 128, 128))
		const clear = new Uint8Array(2 * 2 * 3).fill(255)
		compositePDFImageIntoStrip(
			[2, 0, 0, 2, 0, 0],
			{ ...red, alpha: Uint8Array.of(0) },
			1,
			[],
			2,
			0,
			2,
			clear,
		)
		expect(clear.every((byte) => byte === 255)).toBe(true)
	})

	it('stays inside its clip region and skips a singular matrix, an empty image, or zero alpha', () => {
		const strip = new Uint8Array(4 * 2 * 3).fill(255)
		const clip = buildPDFClipRegion(
			[
				[
					[0, 0],
					[1, 0],
					[1, 2],
					[0, 2],
				],
			],
			'nonzero',
		)
		compositePDFImageIntoStrip(
			[4, 0, 0, 2, 0, 0],
			red,
			1,
			clip === undefined ? [] : [clip],
			4,
			0,
			2,
			strip,
		)
		expect(strip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 0, 0))
		expect(strip.slice(3, 6)).toStrictEqual(Uint8Array.of(255, 255, 255))
		const untouched = new Uint8Array(4 * 2 * 3).fill(255)
		compositePDFImageIntoStrip([0, 0, 0, 0, 0, 0], red, 1, [], 4, 0, 2, untouched)
		compositePDFImageIntoStrip([2, 0, 0, 2, 0, 0], { ...red, width: 0 }, 1, [], 4, 0, 2, untouched)
		compositePDFImageIntoStrip([2, 0, 0, 2, 0, 0], red, 0, [], 4, 0, 2, untouched)
		expect(untouched.every((byte) => byte === 255)).toBe(true)
	})
})

describe('readPDFInflateBits and readPDFInflateSymbol', () => {
	it('reads least-significant-bit-first bits and refuses a read past the stream end with FORMAT', () => {
		expect(readPDFInflateBits(Uint8Array.of(0b101), 0, 3)).toBe(5)
		expect(readPDFInflateBits(Uint8Array.of(0xff, 0x01), 4, 9)).toBe(0x01f)
		expect(captureThrown(() => readPDFInflateBits(Uint8Array.of(1), 4, 8))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('reads a table entry and refuses an undefined or truncated code with FORMAT', () => {
		const table = Int32Array.of((7 << 4) | 1, 0)
		expect(readPDFInflateSymbol(Uint8Array.of(0), 0, table)).toBe((7 << 4) | 1)
		expect(captureThrown(() => readPDFInflateSymbol(Uint8Array.of(1), 0, table))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => readPDFInflateSymbol(new Uint8Array(0), 0, table))).toMatchObject({
			code: 'FORMAT',
		})
	})
})

describe('scanPDFCMapTokens and findPDFCMapRunEnd', () => {
	it('scans hex strings, brackets, and keywords in order and strips whitespace inside hex strings', () => {
		const tokens = scanPDFCMapTokens('beginbfrange <00 41>\n[<42> ] 12 end')
		expect(tokens).toStrictEqual([
			{ category: 'keyword', value: 'beginbfrange' },
			{ category: 'hex', value: '0041' },
			{ category: 'bracket', value: '[' },
			{ category: 'hex', value: '42' },
			{ category: 'bracket', value: ']' },
			{ category: 'keyword', value: 'end' },
		])
		expect(scanPDFCMapTokens('<>')).toStrictEqual([{ category: 'hex', value: '' }])
	})

	it('refuses text with more tokens than the limit with LIMIT', () => {
		expect(scanPDFCMapTokens('<1> <2>', 2)).toHaveLength(2)
		expect(captureThrown(() => scanPDFCMapTokens('<1> <2> <3>', 2))).toMatchObject({
			code: 'LIMIT',
		})
	})

	it('finds the end of a run of hex strings and answers its start when none begins there', () => {
		const tokens = scanPDFCMapTokens('<41> <42> ] <43>')
		expect(findPDFCMapRunEnd(tokens, 0)).toBe(2)
		expect(findPDFCMapRunEnd(tokens, 2)).toBe(2)
		expect(findPDFCMapRunEnd(tokens, 3)).toBe(4)
		expect(findPDFCMapRunEnd(tokens, 9)).toBe(9)
	})
})

describe('listPDFDifferences', () => {
	it('numbers each name from the last number, skips other entries, and drops codes outside 0..255', () => {
		const euro: PDFObject = { category: 'name', value: 'Euro' }
		const b: PDFObject = { category: 'name', value: 'B' }
		const c: PDFObject = { category: 'name', value: 'C' }
		const first: PDFObject = { category: 'name', value: 'first' }
		const x: PDFObject = { category: 'name', value: 'x' }
		const y: PDFObject = { category: 'name', value: 'y' }
		const z: PDFObject = { category: 'name', value: 'z' }
		const w: PDFObject = { category: 'name', value: 'w' }
		expect(listPDFDifferences([65, euro, b, null, c])).toStrictEqual([
			[65, 'Euro'],
			[66, 'B'],
			[67, 'C'],
		])
		expect(listPDFDifferences([first, 10, x, 254, y, z, w])).toStrictEqual([
			[0, 'first'],
			[10, 'x'],
			[254, 'y'],
			[255, 'z'],
		])
		expect(listPDFDifferences([-1, euro, b, 1.9, c])).toStrictEqual([
			[0, 'B'],
			[1, 'C'],
		])
		expect(listPDFDifferences([])).toStrictEqual([])
	})
})

describe('decodePDFGlyph', () => {
	it('prefers /ToUnicode, falls back to the simple encoding, and maps nothing else', () => {
		const simple = WALK_FONTS.get('F1')
		const composite = WALK_FONTS.get('F2')
		if (simple === undefined || composite === undefined) throw new Error('Missing walk fonts.')
		expect(decodePDFGlyph(simple, 65)).toBe('A')
		expect(decodePDFGlyph(simple, 66)).toBeUndefined()
		expect(decodePDFGlyph(composite, 258)).toBe('fi')
		expect(decodePDFGlyph(composite, 259)).toBeUndefined()
		expect(decodePDFGlyph({ ...simple, toUnicode: new Map([[66, 'x']]) }, 66)).toBe('x')
	})
})

describe('advancePDFText', () => {
	it('places glyphs with character, word, and horizontal scaling and clears them on the next step', () => {
		const steps = groupPDFContentTokens(
			parsePDFContentTokens(
				encodeASCIIBytes('BT /F1 10 Tf 2 Tc 3 Tw 50 Tz 100 200 Td (A A) Tj ET'),
			),
		)
		const shown = steps
			.slice(0, -1)
			.reduce((state, step) => advancePDFText(state, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(shown.glyphs).toStrictEqual([
			{ code: 65, matrix: [5, 0, 0, 10, 100, 200], width: 0.6 },
			{ code: 32, matrix: [5, 0, 0, 10, 104, 200], width: 0.25 },
			{ code: 65, matrix: [5, 0, 0, 10, 107.75, 200], width: 0.6 },
		])
		expect(shown.matrix).toStrictEqual([1, 0, 0, 1, 111.75, 200])
		expect(shown.line).toStrictEqual([1, 0, 0, 1, 100, 200])
		const ended = steps.at(-1)
		expect(
			ended === undefined ? undefined : advancePDFText(shown, ended, WALK_FONTS).glyphs,
		).toStrictEqual([])
		expect(PDF_TEXT_INITIAL.glyphs).toHaveLength(0)
		expect(PDF_TEXT_INITIAL.matrix).toStrictEqual([1, 0, 0, 1, 0, 0])
	})

	it('moves right by a TJ adjustment and still kerns when the font is missing', () => {
		const kerned = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('BT /F1 10 Tf [(A) -500 (A)] TJ')),
		).reduce((state, step) => advancePDFText(state, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(kerned.glyphs.map((glyph) => glyph.matrix[4])).toStrictEqual([0, 11])
		expect(kerned.matrix[4]).toBe(17)
		const missing = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('BT /Nope 10 Tf [(AB) -1000] TJ')),
		).reduce((state, step) => advancePDFText(state, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(missing.glyphs).toStrictEqual([])
		expect(missing.matrix[4]).toBe(10)
	})

	it('steps lines through TD, T*, the quote operators, and Tm', () => {
		const state = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('/F1 10 Tf 5 5 Td 0 -14 TD T* (A) \' 1 2 (A) "')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(state.style.leading).toBe(14)
		expect(state.style.word).toBe(1)
		expect(state.style.character).toBe(2)
		expect(state.line).toStrictEqual([1, 0, 0, 1, 5, -51])
		expect(state.glyphs.map((glyph) => glyph.matrix.slice(4))).toStrictEqual([[5, -51]])
		expect(state.matrix[4]).toBe(13)
		const quoted = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes("/F1 10 Tf 0 12 TD (A) '")),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(quoted.glyphs.map((glyph) => glyph.matrix[5])).toStrictEqual([24])
		const placed = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('2 0 0 2 30 40 Tm 4 Ts 12 TL')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(placed.matrix).toStrictEqual([2, 0, 0, 2, 30, 40])
		expect(placed.line).toStrictEqual([2, 0, 0, 2, 30, 40])
		expect([placed.style.rise, placed.style.leading]).toStrictEqual([4, 12])
		const reset = groupPDFContentTokens(parsePDFContentTokens(encodeASCIIBytes('BT'))).reduce(
			(current, step) => advancePDFText(current, step, WALK_FONTS),
			placed,
		)
		expect(reset.matrix).toStrictEqual([1, 0, 0, 1, 0, 0])
	})

	it('saves and restores the style with q and Q and keeps it on an unmatched Q', () => {
		const state = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('/F1 10 Tf 3 Tr q /F2 20 Tf 7 Tr Q Q')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect([state.style.font, state.style.size, state.style.mode]).toStrictEqual(['F1', 10, 3])
		expect(state.stack).toHaveLength(0)
	})

	it('reads two-byte codes for a composite font and refuses q nesting past the depth cap with LIMIT', () => {
		const wide = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('/F2 10 Tf <010203> Tj')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(wide.glyphs).toStrictEqual([{ code: 258, matrix: [10, 0, 0, 10, 0, 0], width: 0.4 }])
		const nested = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('q '.repeat(PDF_MAX_GRAPHICS_DEPTH + 1))),
		)
		const thrown = captureThrown(() =>
			nested.reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL),
		)
		expect(isPDFError(thrown) ? thrown.code : undefined).toBe('LIMIT')
	})

	it('shows only number items without a font and drops an odd trailing byte of a composite string', () => {
		expect(
			showPDFText(PDF_TEXT_INITIAL, [{ category: 'number', value: -1000 }], new Map()).matrix,
		).toStrictEqual([1, 0, 0, 1, 12, 0])
		const style = { ...PDF_TEXT_INITIAL.style, font: 'F2', size: 10 }
		const shown = showPDFText(
			{ ...PDF_TEXT_INITIAL, style },
			[{ category: 'bytes', value: Uint8Array.of(1, 2, 3) }],
			WALK_FONTS,
		)
		expect(shown.glyphs.map((glyph) => glyph.code)).toStrictEqual([258])
	})
})

describe('advancePDFAnalysis', () => {
	it('tracks the matrix through q, cm, and Q and records painted paths only', () => {
		const steps: readonly PDFContentStep[] = groupPDFContentTokens(
			parsePDFContentTokens(encodeASCIIBytes('q 2 0 0 2 10 10 cm 0 0 1 1 re f n')),
		)
		const states = steps.reduce<readonly PDFAnalysisState[]>(
			(log, step) => [...log, advancePDFAnalysis(log.at(-1) ?? START, step, EMPTY_BUNDLE)],
			[],
		)
		expect(states[1]?.ctm).toStrictEqual([2, 0, 0, -2, 10, 190])
		expect(states[1]?.stack).toStrictEqual([START.ctm])
		expect(states.map((state) => state.marks)).toStrictEqual([
			[],
			[],
			[],
			[{ category: 'path' }],
			[],
		])
		const restored = advancePDFAnalysis(
			states.at(-1) ?? START,
			{ token: { category: 'operator', value: 'Q' }, operands: [] },
			EMPTY_BUNDLE,
		)
		expect(restored.ctm).toStrictEqual(START.ctm)
		expect(START.stack).toHaveLength(0)
	})

	it('records inline and XObject images, a form with its matrix, and nothing for an unknown name', () => {
		const image: PDFStream = {
			category: 'stream',
			dictionary: new Map([['Subtype', { category: 'name', value: 'Image' }]]),
			raw: new Uint8Array(0),
		}
		const form: PDFStream = {
			category: 'stream',
			dictionary: new Map([['Subtype', { category: 'name', value: 'Form' }]]),
			raw: new Uint8Array(0),
		}
		const bundle: PDFResourceBundle = {
			...EMPTY_BUNDLE,
			xobjects: new Map([
				['Im', image],
				['Fm', form],
			]),
		}
		const scaled: PDFAnalysisState = { ...START, ctm: [2, 0, 0, -2, 10, 190] }
		const inline = advancePDFAnalysis(
			scaled,
			{ token: { category: 'image', dictionary: new Map(), raw: Uint8Array.of(0) }, operands: [] },
			bundle,
		)
		expect(inline.marks).toStrictEqual([{ category: 'image', box: [10, 188, 12, 190] }])
		const drawn = ['Im', 'Fm', 'Gone'].map(
			(name) =>
				advancePDFAnalysis(
					scaled,
					{
						token: { category: 'operator', value: 'Do' },
						operands: [{ category: 'name', value: name }],
					},
					bundle,
				).marks,
		)
		expect(drawn).toStrictEqual([
			[{ category: 'image', box: [10, 188, 12, 190] }],
			[{ category: 'form', stream: form, ctm: scaled.ctm, text: PDF_TEXT_INITIAL }],
			[],
		])
	})

	it('records glyph boxes in page coordinates with their size, mapping, and the invisible mode', () => {
		const [invisible, clipping, filled] = [3, 7, 0].map(
			(mode) =>
				groupPDFContentTokens(
					parsePDFContentTokens(encodeASCIIBytes(`BT /F1 10 Tf ${mode} Tr 20 30 Td (AB) Tj`)),
				).reduce((state, step) => advancePDFAnalysis(state, step, EMPTY_BUNDLE), START).marks,
		)
		expect(invisible).toStrictEqual([
			{
				category: 'glyph',
				run: { box: [20, 162, 26, 172], text: 'A', size: 10, hidden: true },
				mapped: true,
			},
			{
				category: 'glyph',
				run: { box: [26, 162, 31, 172], text: '', size: 10, hidden: true },
				mapped: false,
			},
		])
		expect(clipping?.length).toBe(2)
		expect(clipping?.some((mark) => mark.category === 'glyph' && mark.run.hidden)).toBe(false)
		expect(filled?.some((mark) => mark.category === 'glyph' && mark.run.hidden)).toBe(false)
	})
})

describe('checkPDFPageExtent', () => {
	it('accepts a positive finite extent and refuses any other with FORMAT', () => {
		expect(captureThrown(() => checkPDFPageExtent(612, 792))).toBeUndefined()
		for (const [width, height] of [
			[0, 792],
			[612, 0],
			[-1, 792],
			[612, Number.NaN],
			[Number.POSITIVE_INFINITY, 792],
		] as const) {
			expect(captureThrown(() => checkPDFPageExtent(width, height))).toMatchObject({
				code: 'FORMAT',
			})
		}
	})

	it('stops render sizing at a page with no extent even when an explicit DPI is given', () => {
		expect(captureThrown(() => resolvePDFRenderDimensions(0, 792, { dpi: 72 }))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => resolvePDFRenderDimensions(612, -1, { dpi: 72 }))).toMatchObject({
			code: 'FORMAT',
		})
		expect(resolvePDFRenderDimensions(612, 792, { dpi: 72 })).toStrictEqual({
			width: 612,
			height: 792,
		})
	})
})

describe('applyPDFFormMatrix', () => {
	it('multiplies the form matrix onto the current matrix and reads a non-number entry as 0', () => {
		expect(applyPDFFormMatrix([1, 0, 0, 1, 10, 0], [2, 0, 0, 2, 5, 7])).toStrictEqual([
			2, 0, 0, 2, 15, 7,
		])
		expect(
			applyPDFFormMatrix([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, { category: 'name', value: 'x' }, 3]),
		).toStrictEqual([1, 0, 0, 1, 0, 3])
	})

	it('keeps the current matrix for a missing matrix or an array of another length', () => {
		const ctm: PDFMatrix = [3, 0, 0, 3, 1, 1]
		expect(applyPDFFormMatrix(ctm, null)).toBe(ctm)
		expect(applyPDFFormMatrix(ctm, [1, 0, 0])).toBe(ctm)
		expect(applyPDFFormMatrix(ctm, 5)).toBe(ctm)
	})
})

describe('flattenPDFQuadratic and flattenPDFCubic', () => {
	it('answers only the end point for a curve already within tolerance of its chord', () => {
		expect(flattenPDFQuadratic([0, 0], [5, 0], [10, 0], 0.1)).toStrictEqual([[10, 0]])
		expect(flattenPDFCubic([0, 0], [3, 0], [6, 0], [9, 0], 0.1)).toStrictEqual([[9, 0]])
	})

	it('subdivides a bent curve into points that end at the end point and stay within its hull', () => {
		const quadratic = flattenPDFQuadratic([0, 0], [10, 20], [20, 0], 0.1)
		expect(quadratic.length).toBeGreaterThan(4)
		expect(quadratic.at(-1)).toStrictEqual([20, 0])
		expect(Math.max(...quadratic.map((point) => point[1]))).toBeCloseTo(10, 0)
		const cubic = flattenPDFCubic([0, 0], [0, 20], [20, 20], [20, 0], 0.1)
		expect(cubic.length).toBeGreaterThan(4)
		expect(cubic.at(-1)).toStrictEqual([20, 0])
		expect(Math.max(...cubic.map((point) => point[1]))).toBeCloseTo(15, 0)
	})

	it('stops subdividing at depth 6 however tight the tolerance', () => {
		expect(flattenPDFQuadratic([0, 0], [10, 20], [20, 0], 0).length).toBe(64)
		expect(flattenPDFCubic([0, 0], [0, 20], [20, 20], [20, 0], 0).length).toBe(64)
		expect(flattenPDFQuadratic([0, 0], [10, 20], [20, 0], 0, 6)).toStrictEqual([[20, 0]])
	})
})

describe('flattenPDFOutline', () => {
	const IDENTITY: PDFMatrix = [1, 0, 0, 1, 0, 0]

	it('keeps each closed contour of three or more points and drops shorter ones', () => {
		const outline: PDFOutline = [
			{ command: 'M', x: 0, y: 0 },
			{ command: 'L', x: 4, y: 0 },
			{ command: 'L', x: 4, y: 4 },
			{ command: 'Z' },
			{ command: 'M', x: 9, y: 9 },
			{ command: 'L', x: 10, y: 10 },
			{ command: 'Z' },
		]
		expect(flattenPDFOutline(outline, IDENTITY)).toStrictEqual([
			[
				[0, 0],
				[4, 0],
				[4, 4],
			],
		])
	})

	it('maps points through the matrix and ends an unclosed contour at the next move', () => {
		const outline: PDFOutline = [
			{ command: 'M', x: 0, y: 0 },
			{ command: 'L', x: 1, y: 0 },
			{ command: 'L', x: 1, y: 1 },
			{ command: 'M', x: 5, y: 5 },
			{ command: 'L', x: 6, y: 5 },
			{ command: 'L', x: 6, y: 6 },
		]
		const contours = flattenPDFOutline(outline, [2, 0, 0, -2, 10, 10])
		expect(contours).toStrictEqual([
			[
				[10, 10],
				[12, 10],
				[12, 8],
			],
			[
				[20, 0],
				[22, 0],
				[22, -2],
			],
		])
	})

	it('flattens a quadratic and a cubic from the point drawn before them', () => {
		const quadratic: PDFOutline = [
			{ command: 'M', x: 0, y: 0 },
			{ command: 'Q', x1: 10, y1: 20, x: 20, y: 0 },
			{ command: 'Z' },
		]
		const [curve] = flattenPDFOutline(quadratic, IDENTITY, 0.1)
		expect(curve?.slice(0, 1)).toStrictEqual([[0, 0]])
		expect(curve?.at(-1)).toStrictEqual([20, 0])
		expect(curve?.length).toBe(1 + flattenPDFQuadratic([0, 0], [10, 20], [20, 0], 0.1).length)
		const cubic: PDFOutline = [
			{ command: 'M', x: 0, y: 0 },
			{ command: 'C', x1: 0, y1: 20, x2: 20, y2: 20, x: 20, y: 0 },
		]
		expect(flattenPDFOutline(cubic, IDENTITY, 0.1)[0]?.length).toBe(
			1 + flattenPDFCubic([0, 0], [0, 20], [20, 20], [20, 0], 0.1).length,
		)
	})

	it('answers nothing for an empty outline', () => {
		expect(flattenPDFOutline([], IDENTITY)).toStrictEqual([])
	})
})

describe('extractPDFStandardContours', () => {
	it('strokes a mapped ASCII glyph into filled contours inside the scaled em box', () => {
		const contours = extractPDFStandardContours(65, [100, 0, 0, -100, 0, 100], 0.667)
		expect(contours.length).toBeGreaterThan(0)
		const bounds = measurePDFContours(contours)
		expect(bounds?.[0]).toBeGreaterThan(-5)
		expect(bounds?.[2]).toBeLessThan(105)
	})

	it('answers nothing for a code point with no strokes and clamps the advance width', () => {
		expect(extractPDFStandardContours(0x20ac, [10, 0, 0, -10, 0, 10], 0.5)).toStrictEqual([])
		const narrow = measurePDFContours(extractPDFStandardContours(73, [100, 0, 0, -100, 0, 100], 0))
		const clamped = measurePDFContours(
			extractPDFStandardContours(73, [100, 0, 0, -100, 0, 100], 0.35),
		)
		expect(narrow).toStrictEqual(clamped)
	})
})

describe('measurePDFUnitSquare', () => {
	it('bounds the four mapped corners of the unit square', () => {
		expect(measurePDFUnitSquare([2, 0, 0, -3, 10, 20])).toStrictEqual([10, 17, 12, 20])
		expect(measurePDFUnitSquare([0, 1, -1, 0, 5, 5])).toStrictEqual([4, 5, 5, 6])
	})
})

describe('findPDFGaps', () => {
	it('reports empty intervals between merged spans at least the minimum wide', () => {
		expect(
			findPDFGaps(
				[
					[0, 10],
					[30, 40],
					[12, 20],
				],
				5,
			),
		).toStrictEqual([[20, 30]])
		expect(
			findPDFGaps(
				[
					[0, 10],
					[30, 40],
					[12, 20],
				],
				0,
			),
		).toStrictEqual([
			[10, 12],
			[20, 30],
		])
		expect(
			findPDFGaps(
				[
					[0, 10],
					[5, 20],
					[25, 30],
				],
				0,
			),
		).toStrictEqual([[20, 25]])
		expect(
			findPDFGaps(
				[
					[0, 10],
					[10, 20],
				],
				0,
			),
		).toStrictEqual([])
		expect(findPDFGaps([], 0)).toStrictEqual([])
	})
})

describe('resolvePDFTextLayout', () => {
	it('fills the defaults and keeps given thresholds, zero included', () => {
		expect(resolvePDFTextLayout()).toStrictEqual(PDF_TEXT_LAYOUT)
		expect(resolvePDFTextLayout({ gutter: 2, word: 0 })).toStrictEqual({
			...PDF_TEXT_LAYOUT,
			gutter: 2,
			word: 0,
		})
	})

	it('refuses a negative, NaN, or infinite threshold with FORMAT', () => {
		for (const options of [
			{ word: -1 },
			{ line: Number.NaN },
			{ block: Number.POSITIVE_INFINITY },
		]) {
			const thrown = captureThrown(() => resolvePDFTextLayout(options))
			expect(isPDFError(thrown) ? thrown.code : undefined).toBe('FORMAT')
		}
	})
})

describe('cutPDFTextRuns', () => {
	it('keeps a full-width heading above the columns and reads each column to its end', () => {
		const regions = cutPDFTextRuns(COLUMN_RUNS, PDF_TEXT_LAYOUT)
		expect(regions.map((region) => region.map((run) => run.text))).toStrictEqual([
			['Quarterly Report Summary'],
			['Left alpha one', 'Left alpha two'],
			['Left beta one'],
			['Right gamma one', 'Right gamma two'],
			['Right delta one'],
		])
	})

	it('answers no region for no runs and one region for one run', () => {
		const only = COLUMN_RUNS.slice(0, 1)
		expect(cutPDFTextRuns([], PDF_TEXT_LAYOUT)).toStrictEqual([])
		expect(cutPDFTextRuns(only, PDF_TEXT_LAYOUT)).toStrictEqual([only])
	})

	it('keeps columns together when the gutter threshold is wider than the gutter', () => {
		const regions = cutPDFTextRuns(COLUMN_RUNS.slice(1, 5), { ...PDF_TEXT_LAYOUT, gutter: 100 })
		expect(regions).toHaveLength(1)
	})
})

describe('collectPDFTextLines', () => {
	it('joins runs left to right with a space only across a word gap', () => {
		const lines = collectPDFTextLines(
			[
				{ box: [20, 0, 30, 10], text: 'b', size: 10, hidden: false },
				{ box: [0, 20, 10, 30], text: 'c', size: 10, hidden: false },
				{ box: [0, 0, 10, 10], text: 'a', size: 10, hidden: false },
				{ box: [30.5, 0, 40, 10], text: 'd', size: 10, hidden: false },
				{ box: [41, -3, 45, 5], text: '2', size: 6, hidden: false },
				{ box: [0, 40, 10, 50], text: ' ', size: 10, hidden: false },
			],
			PDF_TEXT_LAYOUT,
		)
		expect(lines).toStrictEqual(['a bd2', 'c'])
	})
})

describe('normalizePDFText', () => {
	it('composes to NFC, collapses whitespace, and trims', () => {
		expect(normalizePDFText('  Due \n Date:\t2026-12-19 ')).toBe('Due Date: 2026-12-19')
		expect(normalizePDFText('Café')).toBe('Café')
		expect(normalizePDFText(' \t ')).toBe('')
	})
})

describe('collectPDFTextBlocks', () => {
	it('collects blocks with their boxes in reading order and drops whitespace runs', () => {
		const blocks = collectPDFTextBlocks([
			...COLUMN_RUNS,
			{ box: [200, 104, 300, 114], text: '   ', size: 10, hidden: false },
		])
		expect(blocks.map((block) => block.lines)).toStrictEqual([
			['Quarterly Report Summary'],
			['Left alpha one', 'Left alpha two'],
			['Left beta one'],
			['Right gamma one', 'Right gamma two'],
			['Right delta one'],
		])
		expect(blocks[0]?.box).toStrictEqual([72, 58, 430, 76])
		expect(blocks[1]?.box).toStrictEqual([72, 104, 150, 128])
		expect(collectPDFTextBlocks([])).toStrictEqual([])
	})

	it('refuses an invalid threshold with FORMAT', () => {
		const thrown = captureThrown(() => collectPDFTextBlocks([], { gutter: -1 }))
		expect(isPDFError(thrown) ? thrown.code : undefined).toBe('FORMAT')
	})
})

describe('renderPDFText', () => {
	it('joins lines with a line feed, blocks with a blank line, and drops empty blocks', () => {
		const text = renderPDFText({
			index: 0,
			width: 612,
			height: 792,
			blocks: [
				{ box: [0, 0, 1, 1], lines: ['Invoice', ' Total  Due '] },
				{ box: [0, 2, 1, 3], lines: ['  '] },
				{ box: [0, 4, 1, 5], lines: ['Paid'] },
			],
			glyphs: 21,
			unmapped: 0,
		})
		expect(text).toBe('Invoice\nTotal Due\n\nPaid')
		expect(
			renderPDFText({ index: 0, width: 1, height: 1, blocks: [], glyphs: 0, unmapped: 0 }),
		).toBe('')
	})
})

describe('computePDFCoverage', () => {
	it('measures the union of boxes clipped to the page', () => {
		expect(
			computePDFCoverage(
				[
					[0, 0, 50, 100],
					[25, 0, 75, 100],
				],
				100,
				100,
			),
		).toBe(0.75)
		expect(computePDFCoverage([[-50, -50, 50, 50]], 100, 100)).toBe(0.25)
		expect(
			computePDFCoverage(
				[
					[0, 0, 100, 100],
					[10, 10, 20, 20],
				],
				100,
				100,
			),
		).toBe(1)
		expect(
			computePDFCoverage(
				[
					[0, 0, 10, 10],
					[0, 20, 10, 30],
				],
				100,
				100,
			),
		).toBe(0.02)
	})

	it('answers 0 for no boxes, empty boxes, or a page with no area', () => {
		expect(computePDFCoverage([], 100, 100)).toBe(0)
		expect(computePDFCoverage([[10, 10, 10, 50]], 100, 100)).toBe(0)
		expect(computePDFCoverage([[0, 0, 10, 10]], 0, 100)).toBe(0)
	})
})

describe('computePDFPageAnalysis', () => {
	it('counts glyphs, unmapped and invisible ones, images, and paths, and keeps mapped runs', () => {
		const visible: PDFTextRun = { box: [0, 0, 1, 1], text: 'A', size: 1, hidden: true }
		const analysis = computePDFPageAnalysis(
			[
				{ category: 'glyph', run: visible, mapped: true },
				{ category: 'glyph', run: { ...visible, text: '', hidden: false }, mapped: false },
				{ category: 'image', box: [0, 0, 10, 10] },
				{ category: 'path' },
			],
			10,
			10,
		)
		expect(analysis.runs).toStrictEqual([visible])
		expect(analysis.profile).toStrictEqual({
			glyphs: 2,
			unmapped: 1,
			hidden: 1,
			images: 1,
			paths: 1,
			coverage: 1,
		})
	})
})

describe('inferPDFPageCategory', () => {
	it('crosses each default threshold at its boundary', () => {
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 16, coverage: 0.49 })).toBe('digital')
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 15, coverage: 0.49, paths: 7 })).toBe('blank')
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 15, coverage: 0.49, paths: 8 })).toBe('mixed')
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 15, coverage: 0.5 })).toBe('scanned')
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 16, coverage: 0.5 })).toBe('mixed')
		expect(inferPDFPageCategory(PROFILE)).toBe('blank')
	})

	it('reads a scan under an invisible OCR layer as scanned until visible glyphs reach the threshold', () => {
		expect(
			inferPDFPageCategory({ ...PROFILE, glyphs: 200, hidden: 200, images: 1, coverage: 1 }),
		).toBe('scanned')
		expect(
			inferPDFPageCategory({ ...PROFILE, glyphs: 200, hidden: 185, images: 1, coverage: 1 }),
		).toBe('scanned')
		expect(
			inferPDFPageCategory({ ...PROFILE, glyphs: 200, hidden: 184, images: 1, coverage: 1 }),
		).toBe('mixed')
	})

	it('applies given thresholds in place of the defaults', () => {
		const thresholds = { glyphs: 1, coverage: 0.9, paths: 1 }
		expect(inferPDFPageCategory({ ...PROFILE, glyphs: 1 }, thresholds)).toBe('digital')
		expect(inferPDFPageCategory({ ...PROFILE, coverage: 0.8 }, thresholds)).toBe('blank')
		expect(PDF_PAGE_THRESHOLDS).toStrictEqual({ glyphs: 16, coverage: 0.5, paths: 8 })
	})
})

describe('compactPDFBytes', () => {
	it('returns the same array when it spans its whole buffer from offset zero', () => {
		const bytes = Uint8Array.of(1, 2, 3)
		expect(compactPDFBytes(bytes)).toBe(bytes)
	})

	it('copies a subarray view into a buffer of its own length', () => {
		const whole = Uint8Array.of(1, 2, 3, 4, 5)
		const compact = compactPDFBytes(whole.subarray(1, 3))
		expect(compact).toEqual(Uint8Array.of(2, 3))
		expect(compact.byteOffset).toBe(0)
		expect(compact.buffer.byteLength).toBe(2)
		expect(compact.buffer).not.toBe(whole.buffer)
	})

	it('copies a view that starts at zero but ends before its buffer does', () => {
		const whole = Uint8Array.of(1, 2, 3, 4)
		const compact = compactPDFBytes(whole.subarray(0, 2))
		expect(compact.buffer.byteLength).toBe(2)
		expect(compact.buffer).not.toBe(whole.buffer)
	})

	it('copies a view over a SharedArrayBuffer into a plain ArrayBuffer', () => {
		const shared = new Uint8Array(new SharedArrayBuffer(3))
		shared.set([7, 8, 9])
		const compact = compactPDFBytes(shared)
		expect(compact).toEqual(Uint8Array.of(7, 8, 9))
		expect(compact.buffer).toBeInstanceOf(ArrayBuffer)
	})
})

describe('collectPDFJobBuffers', () => {
	it('collects the pixel buffer of a render result and the PNG buffer of a png result', () => {
		const pixels = new Uint8Array(12)
		const png = new Uint8Array(4)
		expect(
			collectPDFJobBuffers({
				operation: 'render',
				index: 0,
				width: 2,
				height: 2,
				channels: 3,
				pixels,
				peak: 12,
			}),
		).toEqual([pixels.buffer])
		expect(collectPDFJobBuffers({ operation: 'png', index: 0, width: 1, height: 1, png })).toEqual([
			png.buffer,
		])
	})

	it('collects both scan buffers once each and none for an undefined image', () => {
		const pixels = new Uint8Array(3)
		const jpeg = new Uint8Array(2)
		const buffers = collectPDFJobBuffers({
			operation: 'scan',
			index: 0,
			image: { encoding: 'jpeg', width: 1, height: 1, pixels, jpeg },
		})
		expect(buffers).toEqual([pixels.buffer, jpeg.buffer])
		expect(buffers[0]).toBe(pixels.buffer)
		expect(buffers[1]).toBe(jpeg.buffer)
		expect(collectPDFJobBuffers({ operation: 'scan', index: 0, image: undefined })).toEqual([])
		expect(
			collectPDFJobBuffers({
				operation: 'scan',
				index: 0,
				image: { encoding: 'decoded', width: 1, height: 1, pixels },
			}),
		).toEqual([pixels.buffer])
	})

	it('lists a buffer two arrays share only once', () => {
		const pixels = new Uint8Array(3)
		const buffers = collectPDFJobBuffers({
			operation: 'scan',
			index: 0,
			image: { encoding: 'jpeg', width: 1, height: 1, pixels, jpeg: pixels },
		})
		expect(buffers.length).toBe(1)
		expect(buffers[0]).toBe(pixels.buffer)
	})

	it('skips a view that does not span its whole buffer from offset zero', () => {
		const whole = new Uint8Array(8)
		expect(
			collectPDFJobBuffers({
				operation: 'png',
				index: 0,
				width: 1,
				height: 1,
				png: whole.subarray(2),
			}),
		).toEqual([])
		expect(
			collectPDFJobBuffers({
				operation: 'png',
				index: 0,
				width: 1,
				height: 1,
				png: whole.subarray(0, 4),
			}),
		).toEqual([])
	})

	it('collects nothing from a count, text, or profile result or a refusal', () => {
		expect(collectPDFJobBuffers({ operation: 'count', count: 1, version: '1.4' })).toEqual([])
		expect(
			collectPDFJobBuffers({
				operation: 'text',
				text: { index: 0, width: 1, height: 1, blocks: [], glyphs: 0, unmapped: 0 },
			}),
		).toEqual([])
		expect(
			collectPDFJobBuffers({
				operation: 'profile',
				index: 0,
				profile: { glyphs: 0, unmapped: 0, hidden: 0, images: 0, paths: 0, coverage: 0 },
			}),
		).toEqual([])
		expect(collectPDFJobBuffers({ operation: 'png', code: 'FORMAT', message: 'Bad.' })).toEqual([])
	})
})

describe('toPDFJobRefusal', () => {
	it.for(PDF_JOB_REFUSAL_CODES)('projects a %s error onto a refusal', (code) => {
		expect(toPDFJobRefusal('text', new PDFError(`Refused with ${code}.`, { code }))).toEqual({
			operation: 'text',
			code,
			message: `Refused with ${code}.`,
		})
	})

	it('answers undefined for ABORT and SOURCE errors, which the caller rethrows', () => {
		expect(toPDFJobRefusal('count', new PDFError('Aborted.', { code: 'ABORT' }))).toBeUndefined()
		expect(toPDFJobRefusal('count', new PDFError('Gone.', { code: 'SOURCE' }))).toBeUndefined()
		expect(
			PDF_ERROR_CODES.filter(
				(code) => toPDFJobRefusal('count', new PDFError('x', { code })) === undefined,
			),
		).toEqual(['ABORT', 'SOURCE'])
	})

	it('answers undefined for a plain error, a look-alike, and a non-error', () => {
		expect(toPDFJobRefusal('count', new Error('Encrypted.'))).toBeUndefined()
		expect(
			toPDFJobRefusal('count', { name: 'PDFError', code: 'ENCRYPTED', message: 'Encrypted.' }),
		).toBeUndefined()
		expect(toPDFJobRefusal('count', 'ENCRYPTED')).toBeUndefined()
		expect(toPDFJobRefusal('count', undefined)).toBeUndefined()
	})
})

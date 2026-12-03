import type {
	PDFBox,
	PDFContentToken,
	PDFContour,
	PDFMatrix,
	PDFObject,
	PDFResolvedFont,
	PDFRasterStrip,
} from '@src/core'
import {
	accumulatePDFScanlineCoverage,
	advancePDFScan,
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
	parsePDFHexDigit,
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
	createPDFDocument,
	cutPDFTextRuns,
	decodePDFGlyph,
	findPDFGaps,
	inferPDFPageCategory,
	isPDFDict,
	isPDFError,
	measurePDFUnitSquare,
	normalizePDFText,
	parsePDFContentTokens,
	PDF_MAX_GRAPHICS_DEPTH,
	PDF_PAGE_THRESHOLDS,
	PDF_TEXT_INITIAL,
	PDF_TEXT_LAYOUT,
	PDFFontProgram,
	readPDFColorSpace,
	readPDFEntries,
	readPDFFont,
	readPDFFontProgram,
	readPDFObject,
	readPDFResources,
	renderPDFText,
	resolvePDFFontEncoding,
	resolvePDFTextLayout,
	showPDFText,
} from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildMinimalTrueTypeSFNT,
	buildPDFStreamObject,
	captureThrown,
	createRangeFetchStub,
	decodeRGB24PNGForTest,
	encodeASCIIBytes,
} from '../../setup.js'

// One page whose resources name a simple, an embedded TrueType, and a composite font, two
// XObjects, two graphics states, and three color spaces, for the resource readers.
const FONT_PDF = buildClassicPDF(
	[
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
		{
			id: 3,
			body: encodeASCIIBytes(
				'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources 16 0 R /Contents 12 0 R >>',
			),
		},
		{
			id: 4,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 65 /Widths [700 650] /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [65 /uni20AC /g9 300 /A] >> >>',
			),
		},
		{
			id: 5,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /TrueType /BaseFont /Custom /FontDescriptor 13 0 R >>',
			),
		},
		{
			id: 6,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /Type0 /BaseFont /Wide /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>',
			),
		},
		{
			id: 7,
			body: encodeASCIIBytes(
				'<< /Type /Font /Subtype /CIDFontType2 /DW 900 /W [1 [450]] /CIDToGIDMap 15 0 R >>',
			),
		},
		buildPDFStreamObject(
			8,
			'',
			encodeASCIIBytes('begincmap\n1 beginbfchar\n<0001> <0048>\nendbfchar\nendcmap'),
		),
		buildPDFStreamObject(
			9,
			'/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
			Uint8Array.of(0),
		),
		buildPDFStreamObject(
			10,
			'/Type /XObject /Subtype /Form /BBox [0 0 200 200]',
			encodeASCIIBytes('0 0 10 10 re f'),
		),
		buildPDFStreamObject(11, '/N 1', Uint8Array.of(0)),
		buildPDFStreamObject(12, '', encodeASCIIBytes('BT /F1 12 Tf 10 10 Td (AB) Tj ET')),
		{
			id: 13,
			body: encodeASCIIBytes(
				'<< /Type /FontDescriptor /FontName /Custom /MissingWidth 333 /FontFile2 14 0 R >>',
			),
		},
		buildPDFStreamObject(14, '', buildMinimalTrueTypeSFNT()),
		buildPDFStreamObject(15, '', Uint8Array.of(0, 0, 0, 5)),
		{
			id: 16,
			body: encodeASCIIBytes(
				'<< /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R /Bad 9 0 R >> /XObject << /Im1 9 0 R /Fm1 10 0 R /Odd 4 0 R >> /ExtGState << /G1 << /ca 0.5 >> /G2 9 0 R >> /ColorSpace << /CS1 [/Indexed /DeviceRGB 1 <000000FFFFFF>] /CS2 [/ICCBased 11 0 R] /CS3 /DeviceCMYK >> >>',
			),
		},
	],
	1,
)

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

describe('parsePDFHexDigit', () => {
	it('maps upper- and lowercase hex digits and refuses other bytes', () => {
		expect(parsePDFHexDigit(48)).toBe(0)
		expect(parsePDFHexDigit(70)).toBe(15)
		expect(parsePDFHexDigit(102)).toBe(15)
		expect(parsePDFHexDigit(71)).toBeUndefined()
		expect(parsePDFHexDigit(Number.NaN)).toBeUndefined()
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

describe('readPDFObject', () => {
	it('resolves a reference, keeps a direct value, and answers null for absence', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const stream = await readPDFObject(document, { category: 'ref', id: 12, generation: 0 })
		expect(stream !== null && typeof stream === 'object' && 'category' in stream).toBe(true)
		expect(await readPDFObject(document, 42)).toBe(42)
		expect(await readPDFObject(document, undefined)).toBeNull()
		expect(await readPDFObject(document, null)).toBeNull()
	})
})

describe('resolvePDFFontEncoding', () => {
	it('defaults to WinAnsiEncoding and reads the MacRoman and Standard base encodings', () => {
		const winAnsi = resolvePDFFontEncoding(undefined)
		expect(winAnsi.codeToUnicode.get(65)).toBe(65)
		expect(winAnsi.codeToUnicode.get(0x80)).toBe(0x20ac)
		expect(winAnsi.codeToName.size).toBe(0)
		const macRoman = resolvePDFFontEncoding({ category: 'name', value: 'MacRomanEncoding' })
		expect(macRoman.codeToUnicode.get(0x80)).toBe(0xc4)
		const standard = resolvePDFFontEncoding({ category: 'name', value: 'StandardEncoding' })
		expect(standard.codeToName.get(65)).toBe('A')
		expect(standard.codeToUnicode.get(39)).toBe(0x2019)
	})

	it('uses the program encoding without a base name and no WinAnsi table beside it', () => {
		const encoding = resolvePDFFontEncoding(undefined, new Map([[65, 'B']]))
		expect(encoding.codeToName.get(65)).toBe('B')
		expect(encoding.codeToUnicode.get(65)).toBe(66)
		expect(encoding.codeToUnicode.has(67)).toBe(false)
		const unnamed = resolvePDFFontEncoding(new Map<string, PDFObject>())
		expect(unnamed.codeToUnicode.size).toBe(0)
	})

	it('applies /Differences over the base, removes unmapped names, and drops codes outside 0..255', () => {
		const encoding = resolvePDFFontEncoding(
			new Map<string, PDFObject>([
				['BaseEncoding', { category: 'name', value: 'WinAnsiEncoding' }],
				[
					'Differences',
					[
						65,
						{ category: 'name', value: 'uni20AC' },
						{ category: 'name', value: 'g9' },
						300,
						{ category: 'name', value: 'A' },
						-5,
						{ category: 'name', value: 'B' },
						1.7,
						{ category: 'name', value: 'one.oldstyle' },
					],
				],
			]),
		)
		expect(encoding.codeToUnicode.get(65)).toBe(0x20ac)
		expect(encoding.codeToName.get(66)).toBe('g9')
		expect(encoding.codeToUnicode.has(66)).toBe(false)
		expect(encoding.codeToUnicode.get(67)).toBe(67)
		expect(encoding.codeToName.has(300)).toBe(false)
		expect(encoding.codeToName.has(-5)).toBe(false)
		expect(encoding.codeToUnicode.get(1)).toBe(0x31)
	})
})

describe('PDF font and resource readers', () => {
	it('reads a simple font with /Widths, /Differences, and the Standard-14 width fallback', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const dictionary = await readPDFObject(document, { category: 'ref', id: 4, generation: 0 })
		if (!isPDFDict(dictionary)) throw new Error('Font 4 is no dictionary.')
		const font = await readPDFFont(document, dictionary, (bytes) => new PDFFontProgram(bytes))
		expect(font.composite).toBe(false)
		expect(font.baseFont).toBe('Helvetica')
		expect(font.defaultWidth).toBe(500)
		expect([...font.widths]).toStrictEqual([
			[65, 700],
			[66, 650],
		])
		expect(font.codeToUnicode.get(65)).toBe(0x20ac)
		expect(font.codeToUnicode.has(66)).toBe(false)
		expect(font.codeToName.has(300)).toBe(false)
		expect(font.standardWidths?.get(65)).toBe(667)
		expect(font.program).toBeUndefined()
	})

	it('reads an embedded TrueType program and a composite font with /W, /ToUnicode, and /CIDToGIDMap', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const trueType = await readPDFObject(document, { category: 'ref', id: 5, generation: 0 })
		const composite = await readPDFObject(document, { category: 'ref', id: 6, generation: 0 })
		if (!isPDFDict(trueType) || !isPDFDict(composite)) throw new Error('Fonts are no dictionaries.')
		const embedded = await readPDFFont(document, trueType, (bytes) => new PDFFontProgram(bytes))
		expect(embedded.program).toBeInstanceOf(PDFFontProgram)
		expect(embedded.defaultWidth).toBe(333)
		const wide = await readPDFFont(document, composite, (bytes) => new PDFFontProgram(bytes))
		expect(wide.composite).toBe(true)
		expect(wide.defaultWidth).toBe(900)
		expect(wide.widths.get(1)).toBe(450)
		expect(wide.toUnicode?.get(1)).toBe('H')
		expect(wide.cidToGid).toStrictEqual(Uint8Array.of(0, 0, 0, 5))
		const orphan = await readPDFFont(
			document,
			new Map<string, PDFObject>([['Subtype', { category: 'name', value: 'Type0' }]]),
			(bytes) => new PDFFontProgram(bytes),
		)
		expect(orphan.composite).toBe(true)
		expect(orphan.defaultWidth).toBe(1000)
		expect(orphan.widths.size).toBe(0)
	})

	it('skips a program the loader refuses as UNSUPPORTED and rethrows any other refusal', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const descriptor = await readPDFObject(document, { category: 'ref', id: 13, generation: 0 })
		if (!isPDFDict(descriptor)) throw new Error('Descriptor 13 is no dictionary.')
		const skipped = await readPDFFontProgram(document, descriptor, () => {
			throw new PDFError('Unknown font format.', { code: 'UNSUPPORTED' })
		})
		expect(skipped).toBeUndefined()
		const refused = await readPDFFontProgram(document, descriptor, () => {
			throw new PDFError('Broken font table.', { code: 'FORMAT' })
		}).catch((error: unknown) => error)
		expect(isPDFError(refused) ? refused.code : undefined).toBe('FORMAT')
		expect(
			await readPDFFontProgram(document, new Map(), () => new PDFFontProgram(Uint8Array.of())),
		).toBeUndefined()
	})

	it('reads color spaces through references for /Indexed and /ICCBased arrays', async () => {
		const document = await createPDFDocument(FONT_PDF)
		expect(await readPDFEntries(document, undefined)).toStrictEqual([])
		expect(await readPDFEntries(document, 7)).toStrictEqual([])
		const resources = await readPDFObject(document, { category: 'ref', id: 16, generation: 0 })
		if (!isPDFDict(resources)) throw new Error('Resources 16 are no dictionary.')
		const spaces = await readPDFEntries(document, resources.get('ColorSpace'))
		expect(spaces.map(([name]) => name)).toStrictEqual(['CS1', 'CS2', 'CS3'])
		const indexed = await readPDFColorSpace(document, spaces[0]?.[1])
		expect(
			indexed.category === 'indexed' ? [indexed.hival, indexed.lookup.length] : [],
		).toStrictEqual([1, 6])
		expect(await readPDFColorSpace(document, spaces[1]?.[1])).toStrictEqual({ category: 'gray' })
		expect(await readPDFColorSpace(document, spaces[2]?.[1])).toStrictEqual({ category: 'cmyk' })
		expect(await readPDFColorSpace(document, undefined)).toStrictEqual({ category: 'rgb' })
	})

	it('reads a resource bundle keeping only fonts, streams, and dictionaries of the right kind', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const page = await document.page(0)
		const bundle = await readPDFResources(
			document,
			await page.resources(),
			(bytes) => new PDFFontProgram(bytes),
		)
		expect([...bundle.fonts.keys()]).toStrictEqual(['F1', 'F2', 'F3'])
		expect([...bundle.xobjects.keys()]).toStrictEqual(['Im1', 'Fm1'])
		expect([...bundle.extGStates.keys()]).toStrictEqual(['G1'])
		expect([...bundle.colorSpaces.keys()]).toStrictEqual(['CS1', 'CS2', 'CS3'])
		const empty = await readPDFResources(document, undefined, (bytes) => new PDFFontProgram(bytes))
		expect([empty.fonts.size, empty.xobjects.size, empty.colorSpaces.size]).toStrictEqual([0, 0, 0])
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

	it('records glyph boxes in page coordinates with their size, mapping, and invisible modes', () => {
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
		expect(clipping?.every((mark) => mark.category === 'glyph' && mark.run.hidden)).toBe(true)
		expect(filled?.some((mark) => mark.category === 'glyph' && mark.run.hidden)).toBe(false)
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

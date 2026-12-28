import type {
	PDFBox,
	PDFContentToken,
	PDFContour,
	PDFMatrix,
	PDFObject,
	PDFOutline,
	PDFRasterStrip,
	PDFResolvedFont,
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
	buildPDFRasterStream,
	pdfRasterToRaster,
	compositePDFImageIntoStrip,
	computePDFCFFSubroutineBias,
	computePDFPageTransform,
	colorToPDFRGB,
	dashPDFContours,
	decryptPDFType1Cipher,
	findPDFCMapRunEnd,
	computePDFGridSides,
	groupPDFContentTokens,
	intersectPDFBox,
	invertPDFMatrix,
	measurePDFContours,
	multiplyPDFMatrix,
	normalizePDFRotate,
	readPDFNumberSlice,
	rasterizePDFContoursIntoStrip,
	findPDFLastNumber,
	readPDFTrueTypeCoordinates,
	scanPDFCMapTokens,
	strokePDFContours,
	checkPDFBox,
	PDF_SCAN_INITIAL,
	PDF_SCAN_BLOCKING_OPERATORS,
	readPDFBigEndianBits,
	resolvePDFCIDGlyphId,
	resolvePDFDashStart,
	transformPDFPoint,
	buildPDFRangeHeaders,
	buildPDFSourceError,
	checkPDFLimitGroup,
	checkPDFRead,
	checkPDFSignal,
	checkPDFSourcePiece,
	checkPDFSourceSize,
	computePDFGrid,
	computePDFPieces,
	PDF_DEFAULT_LIMIT_POLICY,
	PDF_PIECE_LIMIT,
	PDFError,
	quotePDFFaultText,
	readPDFBigEndianUint,
	readPDFResponseBytes,
	describePDFRangeResponse,
	describePDFReceivedValue,
	matchesPDF,
	PDF_TAIL_SCAN_BYTES,
	requestPDFRange,
	resolvePDFLimit,
	resolvePDFLimits,
	resolvePDFRenderDimensions,
	advancePDFTrivia,
	snapPDFGridSide,
	isPDFPositiveInteger,
} from '@src/core'
import type {
	PDFAnalysisState,
	PDFContentStep,
	PDFPageProfile,
	PDFResourceBundle,
	PDFStream,
	PDFTextPage,
	PDFTextRun,
} from '@src/core'
import {
	advancePDFAnalysis,
	advancePDFText,
	collectPDFPathEdges,
	collectPDFTextBlocks,
	collectPDFTextLines,
	collectPDFTextTables,
	computePDFCoverage,
	computePDFPageAnalysis,
	cutPDFTextRuns,
	decodePDFGlyph,
	escapePDFMarkdown,
	extractPDFTextRows,
	findPDFGaps,
	inferPDFPageCategory,
	isPDFError,
	joinPDFTextLines,
	collectPDFDifferences,
	measurePDFUnitSquare,
	normalizePDFText,
	readPDFContentTokens,
	PDF_GRAPHICS_DEPTH_LIMIT,
	PDF_DEFAULT_PAGE_THRESHOLD,
	PDF_PAGE_EDGE_LIMIT,
	PDF_PATH_EDGE_LIMIT,
	PDF_TABLE_CELL_LIMIT,
	PDF_TEXT_INITIAL,
	PDF_DEFAULT_TEXT_LAYOUT,
	renderPDFMarkdown,
	renderPDFText,
	resolvePDFTextLayout,
	showPDFText,
	turnPDFBox,
} from '@src/core'
import { collectPDFJobBuffers, compactPDFBytes } from '@src/core'
import {
	createPDFDocument,
	decodePDFHexBytes,
	decodePDFToUnicodeHex,
	extractPDFCFFFont,
	extractPDFCIDWidths,
	extractPDFTrueTypeFont,
	extractPDFType1Font,
	isPDFDictionary,
	offsetPDFToUnicodeHex,
	PDF_CMAP_ENTRY_LIMIT,
	PDFFontProgram,
	readPDFCFFDictionary,
	readPDFCFFIndex,
	readPDFCFFReal,
	readPDFColorSpace,
	readPDFContentArray,
	readPDFDecodePolicy,
	readPDFEntries,
	readPDFFont,
	readPDFFontProgram,
	readPDFHexString,
	readPDFIndirectObject,
	readPDFInlineImage,
	readPDFName,
	readPDFObject,
	readPDFObjectStreamSlices,
	readPDFResources,
	readPDFToken,
	readPDFToUnicodeCMap,
	readPDFValue,
	readPDFXRefStreamEntries,
	readPDFXRefTable,
	resolvePDFCFFString,
	resolvePDFColorSpace,
	resolvePDFFontEncoding,
} from '@src/core'
import { isArray } from '@orkestrel/contract'
import { isRaster } from '@orkestrel/image'
import { describe, expect, it } from 'vitest'
import {
	asPDFMap,
	buildClassicPDF,
	buildMinimalCFFFont,
	buildMinimalTrueTypeSFNT,
	buildPDFStreamObject,
	captureThrown,
	createRangeFetchStub,
	encodeASCIIBytes,
	singlePDFStripStream,
} from '../../setup.js'

// A simple font with explicit widths for the text walk, and a composite font with a /ToUnicode map.
const WALK_FONTS: ReadonlyMap<string, PDFResolvedFont> = new Map([
	[
		'F1',
		{
			composite: false,
			widths: {
				missing: 500,
				codes: new Map([
					[65, 600],
					[32, 250],
				]),
			},
			encoding: {
				names: new Map(),
				unicodes: new Map([
					[65, 65],
					[32, 32],
				]),
			},
		},
	],
	[
		'F2',
		{
			composite: true,
			widths: { missing: 1000, codes: new Map([[258, 400]]) },
			toUnicode: new Map([[258, 'fi']]),
			encoding: { names: new Map(), unicodes: new Map() },
		},
	],
])

const EMPTY_BUNDLE: PDFResourceBundle = {
	fonts: WALK_FONTS,
	xobjects: new Map(),
	states: new Map(),
	spaces: new Map(),
}

// A PFA Type 1 program: glyph `A` calls a subroutine, and the eexec section is hex encoded.
const TYPE1_HEAD =
	'%!PS-AdobeFont-1.0: Minimal\n/FontMatrix [0.001 0 0 0.001 0 0] readonly def\ndup 65 /A put\ncurrentfile eexec\n'
const TYPE1_EEXEC =
	'd9d66f6370c127631d461395c0f5a29fb936938b631100c8c7e3d246e91fa6931d012bc2ca2115e64198b841d7824ee75dcee48408b4f9610f20a7e9d98864e232193d3e2265d2b189295afe7cf3989bedc916ad4751a403df282e780b9b0833fd671de59115ba569edaca7a58df61f676b80bae5f2f'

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

describe('resolvePDFLimits', () => {
	it('answers the defaults when omitted and merges nested overrides', () => {
		expect(resolvePDFLimits()).toBe(PDF_DEFAULT_LIMIT_POLICY)
		const merged = resolvePDFLimits({ stream: { bytes: 1024 }, extent: 10_000 })
		expect(merged.stream).toStrictEqual({ ...PDF_DEFAULT_LIMIT_POLICY.stream, bytes: 1024 })
		expect(merged.extent).toBe(10_000)
		expect(merged.depth).toStrictEqual(PDF_DEFAULT_LIMIT_POLICY.depth)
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

describe('describePDFReceivedValue', () => {
	it('quotes strings and describes composite values', () => {
		expect(describePDFReceivedValue('64')).toBe('"64"')
		expect(describePDFReceivedValue(Number.NaN)).toBe('NaN')
		expect(describePDFReceivedValue(undefined)).toBe('undefined')
		expect(describePDFReceivedValue([1])).toBe('an array')
		expect(describePDFReceivedValue({})).toBe('an object')
		expect(describePDFReceivedValue(null)).toBe('null')
		expect(describePDFReceivedValue(() => 1)).toBe('a function')
	})
})

describe('quotePDFFaultText', () => {
	it('quotes short text as JSON and clips text past 160 characters with an ellipsis', () => {
		expect(quotePDFFaultText('a"b')).toBe('"a\\"b"')
		const clipped = quotePDFFaultText('x'.repeat(200))
		expect(clipped).toBe(`"${'x'.repeat(159)}…"`)
		expect(quotePDFFaultText('y'.repeat(160))).toBe(`"${'y'.repeat(160)}"`)
		expect(quotePDFFaultText(`${'z'.repeat(158)}\u{1F600}tail`)).toBe(`"${'z'.repeat(158)}…"`)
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

	it('returns for an absent or live signal and throws ABORT with the subject and reason after aborting', () => {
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
		expect(describePDFRangeResponse(new Response(null, { status: 200 }))).toBe(
			'status 200 and Content-Range "null"',
		)
		expect(
			describePDFRangeResponse(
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

describe('PDF byte scanning helpers', () => {
	it('skips whitespace and comments up to the next token and stays put on a token', () => {
		expect(advancePDFTrivia(encodeASCIIBytes('  %note\r\n \t/X'), 0)).toBe(11)
		expect(advancePDFTrivia(encodeASCIIBytes('/X'), 0)).toBe(0)
		expect(advancePDFTrivia(encodeASCIIBytes('   '), 0)).toBe(3)
		expect(advancePDFTrivia(encodeASCIIBytes('%only a comment'), 0)).toBe(15)
	})

	it('reads a big-endian unsigned integer and pads bytes past the end with zero', () => {
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 0, 3)).toBe(0x010203)
		expect(readPDFBigEndianUint(Uint8Array.of(1, 2, 3), 1, 2)).toBe(0x0203)
		expect(readPDFBigEndianUint(Uint8Array.of(1), 0, 2)).toBe(0x0100)
		expect(readPDFBigEndianUint(Uint8Array.of(255, 255, 255, 255), 0, 4)).toBe(0xffffffff)
	})
})

describe('matchesPDF', () => {
	it('matches valid PDF byte buffers with 1.x or 2.x headers and trailing startxref markers', () => {
		expect(
			matchesPDF(encodeASCIIBytes('%PDF-1.4\n1 0 obj\n<<>>\nendobj\nstartxref\n0\n%%EOF')),
		).toBe(true)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7\r\n%binary\r\nstartxref\n42\n%%EOF\r\n'))).toBe(
			true,
		)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7\rstartxref\n0\n%%EOF'))).toBe(true)
		expect(matchesPDF(encodeASCIIBytes('%PDF-2.0\nstartxref\n0\n%%EOF\n'))).toBe(true)
		expect(matchesPDF(FONT_PDF)).toBe(true)

		// Buffers larger than PDF_TAIL_SCAN_BYTES still match when startxref sits in the trailing window.
		const large = new Uint8Array(PDF_TAIL_SCAN_BYTES + 128)
		large.set(encodeASCIIBytes('%PDF-1.7\n'), 0)
		const tail = encodeASCIIBytes('\nstartxref\n0\n%%EOF\n')
		large.set(tail, large.length - tail.length)
		expect(matchesPDF(large)).toBe(true)
	})

	it('rejects non-PDF, malformed-header, truncated, empty, and non-Uint8Array inputs without throwing', () => {
		expect(matchesPDF(encodeASCIIBytes('leading prose %PDF-1.7\nstartxref\n0\n%%EOF'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('{"body":"%PDF-1.7\\nstartxref\\n0\\n%%EOF"}'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7\n'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7\n% missing trailer padding bytes'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-3.0\nstartxref\n0\n%%EOF'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-0.9\nstartxref\n0\n%%EOF'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7abc\nstartxref\n0\n%%EOF'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7 startxref\n0\n%%EOF'))).toBe(false)
		expect(matchesPDF(encodeASCIIBytes('%PDF-1.7\nstartx'))).toBe(false)
		expect(matchesPDF(new Uint8Array(0))).toBe(false)
		expect(matchesPDF(JSON.parse('null'))).toBe(false)
		expect(matchesPDF(JSON.parse('"not-bytes"'))).toBe(false)
		expect(matchesPDF(JSON.parse('{}'))).toBe(false)
	})
})

describe('computePDFGridSides', () => {
	it('trims one side at a time toward the aspect until the grid fits the budget', () => {
		expect(computePDFGridSides(20, 25, 400, 0.8)).toStrictEqual([18, 22])
		expect(computePDFGridSides(4, 4, 16, 1)).toStrictEqual([4, 4])
		expect(computePDFGridSides(3, 3, 0, 1)).toStrictEqual([1, 1])
	})

	it('stops after 1024 trims', () => {
		const [columns, rows] = computePDFGridSides(5000, 5000, 1, 1)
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

	it('caps numeric operands to the last six and allows Tr 3 invisible OCR text while blocking visible text', () => {
		const manyNumbers: readonly PDFContentToken[] = Array.from({ length: 100 }, (_, index) => ({
			category: 'number',
			value: index,
		}))
		const numState = manyNumbers.reduce(advancePDFScan, PDF_SCAN_INITIAL)
		expect(numState.numbers).toStrictEqual([94, 95, 96, 97, 98, 99])

		const ocrTokens: readonly PDFContentToken[] = [
			{ category: 'number', value: 3 },
			{ category: 'operator', value: 'Tr' },
			{ category: 'operator', value: 'Tj' },
			{ category: 'name', value: 'Im0' },
			{ category: 'operator', value: 'Do' },
		]
		const ocrState = ocrTokens.reduce(advancePDFScan, PDF_SCAN_INITIAL)
		expect(ocrState.blocked).toBeUndefined()
		expect(ocrState.count).toBe(1)

		const visibleTokens: readonly PDFContentToken[] = [
			{ category: 'number', value: 0 },
			{ category: 'operator', value: 'Tr' },
			{ category: 'operator', value: 'Tj' },
		]
		expect(visibleTokens.reduce(advancePDFScan, PDF_SCAN_INITIAL).blocked).toBe(true)
	})

	it('lists the text-showing and path-painting operators', () => {
		expect(PDF_SCAN_BLOCKING_OPERATORS).toContain('Tj')
		expect(PDF_SCAN_BLOCKING_OPERATORS).toContain('b*')
		expect(PDF_SCAN_BLOCKING_OPERATORS).not.toContain('Do')
	})
})

describe('bit scanning helpers', () => {
	it('reads most-significant-bit-first bits for LZW codes', () => {
		expect(readPDFBigEndianBits(Uint8Array.of(0b10110101), 0, 3)).toBe(5)
		expect(readPDFBigEndianBits(Uint8Array.of(0b10110101), 3, 5)).toBe(21)
		expect(readPDFBigEndianBits(Uint8Array.of(0xff), 4, 9)).toBe(0b111100000)
	})
})

describe('font helpers', () => {
	it('picks the CFF subroutine bias at each size boundary', () => {
		expect(computePDFCFFSubroutineBias(0)).toBe(107)
		expect(computePDFCFFSubroutineBias(1239)).toBe(107)
		expect(computePDFCFFSubroutineBias(1240)).toBe(1131)
		expect(computePDFCFFSubroutineBias(33_899)).toBe(1131)
		expect(computePDFCFFSubroutineBias(33_900)).toBe(32_768)
	})

	it('maps a CID through /CIDToGIDMap or keeps it when the font has none', () => {
		const font: PDFResolvedFont = {
			composite: true,
			widths: { missing: 1000, codes: new Map() },
			encoding: { names: new Map(), unicodes: new Map() },
		}
		expect(resolvePDFCIDGlyphId(font, 5)).toBe(5)
		const mapped = { ...font, cidToGID: Uint8Array.of(0, 0, 1, 2) }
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
})

describe('resolvePDFDashStart', () => {
	it('finds the pattern slot and the length left in it for a phase', () => {
		expect(resolvePDFDashStart([3, 2], 0)).toStrictEqual({ index: 0, left: 3 })
		expect(resolvePDFDashStart([3, 2], 4)).toStrictEqual({ index: 1, left: 1 })
		expect(resolvePDFDashStart([3, 2], 5)).toStrictEqual({ index: 0, left: 3 })
		expect(resolvePDFDashStart([3, 2], -1)).toStrictEqual({ index: 1, left: 1 })
		expect(resolvePDFDashStart([0, 2], 0)).toStrictEqual({ index: 1, left: 2 })
	})

	it('falls back to the first slot for a pattern with no length or a non-finite phase', () => {
		expect(resolvePDFDashStart([0, 0], 3)).toStrictEqual({ index: 0, left: 1e-4 })
		expect(resolvePDFDashStart([], 3)).toStrictEqual({ index: 0, left: 1 })
		expect(resolvePDFDashStart([3, 2], Number.POSITIVE_INFINITY)).toStrictEqual({
			index: 0,
			left: 3,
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
		expect(start.left).toBeCloseTo(into < 2 ? 2 - into : 3 - into, 6)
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
				points: [
					[0, 0],
					[4, 0],
				],
				closed: false,
			},
			{
				points: [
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
		expect(dashes[0]?.points).toStrictEqual([
			[0, 0],
			[2, 0],
		])
		expect(dashes[1]?.points).toStrictEqual([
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
		expect(dashes[0]?.points[0]).toStrictEqual([2, 0])
	})

	it('returns the polylines unchanged for a pattern with no length', () => {
		const line: PDFContour = [
			[0, 0],
			[10, 0],
		]
		expect(dashPDFContours([line], [0, 0], 0, true)).toStrictEqual([{ points: line, closed: true }])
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
		expect(
			Array.from(applyPDFPNGPredictor(Uint8Array.of(0, 10, 20, 30, 1, 99), { columns: 3 })),
		).toStrictEqual([10, 20, 30])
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
		expect(checkPDFBox(box, 14_400)).toBe(box)
		expect(captureThrown(() => checkPDFBox([0, 0, 0, 10], 100))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => checkPDFBox([0, 0, 500, 10], 100))).toMatchObject({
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
		expect(readPDFNumberSlice([label, one, two], 2)).toStrictEqual([1, 2])
		expect(readPDFNumberSlice([one, label], 2)).toBeUndefined()
		expect(readPDFNumberSlice([one], 2)).toBeUndefined()
		expect(findPDFLastNumber([label, two])).toBe(2)
		expect(findPDFLastNumber([two, label])).toBeUndefined()
		expect(findPDFLastNumber([])).toBeUndefined()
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
		const [coords, next] = readPDFTrueTypeCoordinates(sfnt, dv, [18, 0], 0, 2, 16, 1)
		expect(Array.from(coords)).toStrictEqual([5, 3])
		expect(next).toBe(3)
		const negative = Uint8Array.of(2)
		const [down] = readPDFTrueTypeCoordinates(
			negative,
			new DataView(negative.buffer),
			[2],
			0,
			2,
			16,
			0.5,
		)
		expect(Array.from(down)).toStrictEqual([-1])
		const [repeat, stay] = readPDFTrueTypeCoordinates(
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
})

describe('colorToPDFRGB', () => {
	it('converts gray, CMYK, and RGB components to clamped 8-bit channels', () => {
		expect(colorToPDFRGB({ category: 'gray' }, [0.5])).toStrictEqual([128, 128, 128])
		expect(colorToPDFRGB({ category: 'cmyk' }, [1, 0, 0, 0])).toStrictEqual([0, 255, 255])
		expect(colorToPDFRGB({ category: 'cmyk' }, [0, 0, 0, 1])).toStrictEqual([0, 0, 0])
		expect(colorToPDFRGB({ category: 'rgb' }, [2, -1, 0.5])).toStrictEqual([255, 0, 128])
		expect(colorToPDFRGB({ category: 'rgb' }, [])).toStrictEqual([0, 0, 0])
	})

	it('looks an indexed color up in its base space and clamps the index to hival', () => {
		const space = {
			category: 'indexed',
			base: { category: 'rgb' },
			hival: 1,
			lookup: Uint8Array.of(255, 0, 0, 0, 0, 255),
		} as const
		expect(colorToPDFRGB(space, [0])).toStrictEqual([255, 0, 0])
		expect(colorToPDFRGB(space, [1])).toStrictEqual([0, 0, 255])
		expect(colorToPDFRGB(space, [9])).toStrictEqual([0, 0, 255])
		const gray = { ...space, base: { category: 'gray' }, lookup: Uint8Array.of(0, 255) } as const
		expect(colorToPDFRGB(gray, [1])).toStrictEqual([255, 255, 255])
	})

	it('evaluates Separation and DeviceN tint functions before converting to RGB', () => {
		const expSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'SpotRed' },
			{ category: 'name', value: 'DeviceCMYK' },
			new Map<string, PDFObject>([
				['FunctionType', 2],
				['Domain', [0, 1]],
				['C0', [0, 0, 0, 0]],
				['C1', [0, 0.9, 0.8, 0]],
				['N', 1],
			]),
		])
		expect(colorToPDFRGB(expSpot, [1])).toStrictEqual([255, 25, 51])
		expect(colorToPDFRGB(expSpot, [0])).toStrictEqual([255, 255, 255])

		const curvedSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'SpotRed' },
			{ category: 'name', value: 'DeviceCMYK' },
			new Map<string, PDFObject>([
				['FunctionType', 2],
				['Domain', [0, 1]],
				['C0', [0, 0, 0, 0]],
				['C1', [0, 0.9, 0.8, 0]],
				['N', 2],
			]),
		])
		expect(colorToPDFRGB(curvedSpot, [0.5])).toStrictEqual([255, 198, 204])

		const sampledSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'SampledTeal' },
			{ category: 'name', value: 'DeviceRGB' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 0],
					['Domain', [0, 1]],
					['Range', [0, 1, 0, 1, 0, 1]],
					['Size', [2]],
					['BitsPerSample', 8],
				]),
				raw: Uint8Array.of(255, 255, 255, 0, 128, 128),
			},
		])
		expect(colorToPDFRGB(sampledSpot, [0.5])).toStrictEqual([128, 192, 192])

		const calcDeviceN = resolvePDFColorSpace([
			{ category: 'name', value: 'DeviceN' },
			[
				{ category: 'name', value: 'Warm' },
				{ category: 'name', value: 'Cool' },
			],
			{ category: 'name', value: 'DeviceCMYK' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1, 0, 1]],
					['Range', [0, 1, 0, 1, 0, 1, 0, 1]],
				]),
				raw: encodeASCIIBytes('{ 0 3 1 roll exch dup 0.5 mul }'),
			},
		])
		// Input [Warm=0.8, Cool=0.6] -> [0, 0.6, 0.8, 0.4] CMYK -> RGB [153, 61, 31].
		expect(colorToPDFRGB(calcDeviceN, [0.8, 0.6])).toStrictEqual([153, 61, 31])

		const calcSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'CalcSpot' },
			{ category: 'name', value: 'DeviceCMYK' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1]],
					['Range', [0, 1, 0, 1, 0, 1, 0, 1]],
				]),
				raw: encodeASCIIBytes('{ % spot red\n 0 exch dup 0.8 mul exch 0.4 mul 0 }'),
			},
		])
		expect(colorToPDFRGB(calcSpot, [1])).toStrictEqual([255, 51, 153])

		const indexedSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Indexed' },
			[
				{ category: 'name', value: 'Separation' },
				{ category: 'name', value: 'SpotRed' },
				{ category: 'name', value: 'DeviceCMYK' },
				new Map<string, PDFObject>([
					['FunctionType', 2],
					['Domain', [0, 1]],
					['C0', [0, 0, 0, 0]],
					['C1', [0, 1, 1, 0]],
					['N', 1],
				]),
			],
			1,
			Uint8Array.of(0, 255),
		])
		expect(colorToPDFRGB(indexedSpot, [0])).toStrictEqual([255, 255, 255])
		expect(colorToPDFRGB(indexedSpot, [1])).toStrictEqual([255, 0, 0])

		// 2-input DeviceN bilinear sampled FunctionType 0 at 12 BitsPerSample.
		// 2x2 grid in DeviceRGB (3 outputs/sample * 12 bits = 36 bits/sample; 4 samples = 144 bits = 18 bytes).
		// (0,0)=[0,0,0], (1,0)=[1,0,0], (0,1)=[0,1,0], (1,1)=[1,1,1] (all 0 or 4095 = 0xfff).
		const sampled2D = resolvePDFColorSpace([
			{ category: 'name', value: 'DeviceN' },
			[
				{ category: 'name', value: 'R' },
				{ category: 'name', value: 'G' },
			],
			{ category: 'name', value: 'DeviceRGB' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 0],
					['Domain', [0, 1, 0, 1]],
					['Range', [0, 1, 0, 1, 0, 1]],
					['Size', [2, 2]],
					['BitsPerSample', 12],
				]),
				// Bits (12 per comp, 3 comps per sample):
				// S(0,0): 000,000,000 -> 00 00 00 00 0 (4.5 bytes)
				// S(1,0): fff,000,000 -> ff f0 00 00 0
				// S(0,1): 000,fff,000 -> 00 0f ff 00 0
				// S(1,1): fff,fff,fff -> ff ff ff ff f
				raw: Uint8Array.of(
					0x00,
					0x00,
					0x00,
					0x00,
					0x0f,
					0xff,
					0x00,
					0x00,
					0x00,
					0x00,
					0x0f,
					0xff,
					0x00,
					0x0f,
					0xff,
					0xff,
					0xff,
					0xff,
				),
			},
		])
		expect(colorToPDFRGB(sampled2D, [0.5, 0.5])).toStrictEqual([128, 128, 64])

		const decodedSpotImg = buildPDFDecodedImage(Uint8Array.of(0, 255), 2, 1, expSpot, 8)
		expect(decodedSpotImg.rgb).toStrictEqual(Uint8Array.of(255, 255, 255, 255, 25, 51))
	})

	it('falls back to the alternate default when a FunctionType 4 program uses an unsupported operator', () => {
		const unsupported = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'BadSpot' },
			{ category: 'name', value: 'DeviceCMYK' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1]],
					['Range', [0, 1, 0, 1, 0, 1, 0, 1]],
				]),
				raw: encodeASCIIBytes('{ bogusop 0 0 0 }'),
			},
		])
		// Fallback to CMYK default [0, 0, 0, 0] -> white [255, 255, 255], never pure cyan [0, 255, 255].
		expect(colorToPDFRGB(unsupported, [1])).toStrictEqual([255, 255, 255])

		const conditional = resolvePDFColorSpace([
			{ category: 'name', value: 'DeviceN' },
			[
				{ category: 'name', value: 'A' },
				{ category: 'name', value: 'B' },
			],
			{ category: 'name', value: 'DeviceRGB' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1, 0, 1]],
					['Range', [0, 1, 0, 1, 0, 1]],
				]),
				raw: encodeASCIIBytes('{ 2 copy gt { pop 0.2 0.4 } { exch pop 0.8 0.1 } ifelse }'),
			},
		])
		// When A=0.9 > B=0.1: true branch leaves [0.9, 0.2, 0.4] -> [230, 51, 102]
		expect(colorToPDFRGB(conditional, [0.9, 0.1])).toStrictEqual([230, 51, 102])
		// When A=0.1 <= B=0.7: false branch leaves [0.7, 0.8, 0.1] -> [179, 204, 26]
		expect(colorToPDFRGB(conditional, [0.1, 0.7])).toStrictEqual([179, 204, 26])

		// Stack overflow in Type 4 calculator falls back cleanly to alternate default.
		const overflow = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'OverflowSpot' },
			{ category: 'name', value: 'DeviceCMYK' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1]],
					['Range', [0, 1, 0, 1, 0, 1, 0, 1]],
				]),
				raw: encodeASCIIBytes('{ 1 2 copy 4 copy 8 copy 16 copy 32 copy 64 copy 128 copy 1 }'),
			},
		])
		expect(colorToPDFRGB(overflow, [1])).toStrictEqual([255, 255, 255])

		// Trig, math, bitwise, and stack operators (sin/cos/atan/exp/ln/log/sqrt/bitshift/index/copy/if).
		const mathSpot = resolvePDFColorSpace([
			{ category: 'name', value: 'Separation' },
			{ category: 'name', value: 'MathSpot' },
			{ category: 'name', value: 'DeviceRGB' },
			{
				category: 'stream',
				dictionary: new Map<string, PDFObject>([
					['FunctionType', 4],
					['Domain', [0, 1]],
					['Range', [0, 1, 0, 1, 0, 1]],
				]),
				// t=1 -> R = 90 sin (1.0), G = 0.25 sqrt (0.5), B = 1 2 bitshift 4 div (4 / 4 = 1.0? wait 1 1 bitshift = 2, 4 div = 0.5 -> [255, 128, 128])
				raw: encodeASCIIBytes('{ pop 90 sin 0.25 sqrt 1 1 bitshift 4 div }'),
			},
		])
		expect(colorToPDFRGB(mathSpot, [1])).toStrictEqual([255, 128, 128])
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
		expect(rect?.rectangle).toStrictEqual([0, 0, 10, 5])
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
		expect(flipped).toMatchObject({ rule: 'evenodd', rectangle: [0, 0, 10, 5] })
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
		expect(diamond?.rectangle).toBeUndefined()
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
				width: 2,
				height: 1,
				samples: Uint8Array.of(0, 1),
				binary: true,
			},
		)
		expect(binary.alpha).toStrictEqual(Uint8Array.of(255, 0))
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

	it('applies ISO miter limit correctly (miters a 170 degree gentle bend and bevels a 10 degree spike) and respects per-subpath closed flags', () => {
		// Gentle 170-degree interior bend: turn = 10 deg, 1/sin(85 deg) = 1.0038 <= 10 -> miter quad (4 pts).
		const gentleAngle = (10 * Math.PI) / 180
		const gentle = strokePDFContours(
			[
				[
					[0, 0],
					[20, 0],
					[20 + 20 * Math.cos(gentleAngle), 20 * Math.sin(gentleAngle)],
				],
			],
			4,
			0,
			0,
			10,
			[],
			0,
			false,
		)
		expect(gentle).toHaveLength(3)
		expect(gentle[1]).toHaveLength(4)

		// Sharp 10-degree interior spike: turn = 170 deg, 1/sin(5 deg) = 11.47 > 10 -> bevel triangle (3 pts).
		const spikeAngle = (170 * Math.PI) / 180
		const spike = strokePDFContours(
			[
				[
					[0, 0],
					[20, 0],
					[20 + 20 * Math.cos(spikeAngle), 20 * Math.sin(spikeAngle)],
				],
			],
			4,
			0,
			0,
			10,
			[],
			0,
			false,
		)
		expect(spike).toHaveLength(3)
		expect(spike[1]).toHaveLength(3)

		// Compound path: first contour closed (3 sides + 3 joins = 6), second open (1 side = 1).
		const compound = strokePDFContours(
			[
				[
					[0, 0],
					[10, 0],
					[10, 10],
				],
				[
					[20, 0],
					[30, 0],
				],
			],
			2,
			0,
			2,
			10,
			[],
			0,
			[true, false],
		)
		expect(compound).toHaveLength(7)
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

	it('honors polygon clips, intersects overlapping fractional rectClips, and box-averages minified checkerboards', () => {
		// Circular polygon clip over a 32x32 red image leaves corners white and center red.
		const circle = Array.from({ length: 32 }, (_, idx) => {
			const angle = (idx / 32) * Math.PI * 2
			return [16 + 10 * Math.cos(angle), 16 + 10 * Math.sin(angle)] as const
		})
		const polyClip = buildPDFClipRegion([circle], 'nonzero')
		if (polyClip === undefined) throw new Error('expected polygon clip')
		const polyStrip = new Uint8Array(32 * 32 * 3).fill(255)
		compositePDFImageIntoStrip(
			[32, 0, 0, 32, 0, 0],
			red,
			1,
			[polyClip],
			32,
			0,
			32,
			polyStrip,
			new Float32Array(32),
		)
		expect(polyStrip.slice(0, 3)).toStrictEqual(Uint8Array.of(255, 255, 255))
		const centerOff = (16 * 32 + 16) * 3
		expect(polyStrip.slice(centerOff, centerOff + 3)).toStrictEqual(Uint8Array.of(255, 0, 0))

		// Two identical fractional rectClips intersect to 0.7 coverage on column 10 (not 0.7 * 0.7 = 0.49).
		const rectClip = buildPDFClipRegion(
			[
				[
					[10.3, 0],
					[20, 0],
					[20, 10],
					[10.3, 10],
				],
			],
			'nonzero',
		)
		if (rectClip === undefined) throw new Error('expected rect clip')
		const rectStrip = new Uint8Array(24 * 10 * 3).fill(255)
		compositePDFImageIntoStrip(
			[24, 0, 0, 10, 0, 0],
			{ width: 1, height: 1, rgb: Uint8Array.of(0, 0, 0) },
			1,
			[rectClip, rectClip],
			24,
			0,
			10,
			rectStrip,
		)
		expect(rectStrip[(5 * 24 + 10) * 3]).toBeLessThanOrEqual(80)

		// 256x256 1px B/W checkerboard downscaled into 64x64 box-averages to mid-gray ~128.
		const checkerRgb = new Uint8Array(256 * 256 * 3)
		for (let y = 0; y < 256; y += 1) {
			for (let x = 0; x < 256; x += 1) {
				const v = ((x + y) & 1) === 0 ? 0 : 255
				const off = (y * 256 + x) * 3
				checkerRgb[off] = v
				checkerRgb[off + 1] = v
				checkerRgb[off + 2] = v
			}
		}
		const downStrip = new Uint8Array(64 * 64 * 3).fill(255)
		compositePDFImageIntoStrip(
			[64, 0, 0, 64, 0, 0],
			{ width: 256, height: 256, rgb: checkerRgb },
			1,
			[],
			64,
			0,
			64,
			downStrip,
		)
		const sampleOff = (32 * 64 + 32) * 3
		expect(downStrip[sampleOff]).toBeGreaterThanOrEqual(127)
		expect(downStrip[sampleOff]).toBeLessThanOrEqual(129)
	})

	it('maps PDFRasterStrip windows through buildPDFRasterStream', async () => {
		const strips = singlePDFStripStream({
			y: 0,
			width: 2,
			height: 1,
			channels: 3,
			pixels: Uint8Array.of(1, 2, 3, 4, 5, 6),
			peak: 6,
		})
		const rasters = []
		for await (const raster of buildPDFRasterStream(strips)) rasters.push(raster)
		expect(rasters).toStrictEqual([
			{ width: 2, height: 1, samples: Uint8Array.of(1, 2, 3, 4, 5, 6) },
		])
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

describe('collectPDFDifferences', () => {
	it('numbers each name from the last number, skips other entries, and drops codes outside 0..255', () => {
		const euro: PDFObject = { category: 'name', value: 'Euro' }
		const b: PDFObject = { category: 'name', value: 'B' }
		const c: PDFObject = { category: 'name', value: 'C' }
		const first: PDFObject = { category: 'name', value: 'first' }
		const x: PDFObject = { category: 'name', value: 'x' }
		const y: PDFObject = { category: 'name', value: 'y' }
		const z: PDFObject = { category: 'name', value: 'z' }
		const w: PDFObject = { category: 'name', value: 'w' }
		expect(collectPDFDifferences([65, euro, b, null, c])).toStrictEqual([
			[65, 'Euro'],
			[66, 'B'],
			[67, 'C'],
		])
		expect(collectPDFDifferences([first, 10, x, 254, y, z, w])).toStrictEqual([
			[0, 'first'],
			[10, 'x'],
			[254, 'y'],
			[255, 'z'],
		])
		expect(collectPDFDifferences([-1, euro, b, 1.9, c])).toStrictEqual([
			[0, 'B'],
			[1, 'C'],
		])
		expect(collectPDFDifferences([])).toStrictEqual([])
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
			readPDFContentTokens(encodeASCIIBytes('BT /F1 10 Tf 2 Tc 3 Tw 50 Tz 100 200 Td (A A) Tj ET')),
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
			readPDFContentTokens(encodeASCIIBytes('BT /F1 10 Tf [(A) -500 (A)] TJ')),
		).reduce((state, step) => advancePDFText(state, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(kerned.glyphs.map((glyph) => glyph.matrix[4])).toStrictEqual([0, 11])
		expect(kerned.matrix[4]).toBe(17)
		const missing = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('BT /Nope 10 Tf [(AB) -1000] TJ')),
		).reduce((state, step) => advancePDFText(state, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(missing.glyphs).toStrictEqual([])
		expect(missing.matrix[4]).toBe(10)
	})

	it('steps lines through TD, T*, the quote operators, and Tm', () => {
		const state = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('/F1 10 Tf 5 5 Td 0 -14 TD T* (A) \' 1 2 (A) "')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(state.style.leading).toBe(14)
		expect(state.style.word).toBe(1)
		expect(state.style.character).toBe(2)
		expect(state.line).toStrictEqual([1, 0, 0, 1, 5, -51])
		expect(state.glyphs.map((glyph) => glyph.matrix.slice(4))).toStrictEqual([[5, -51]])
		expect(state.matrix[4]).toBe(13)
		const quoted = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes("/F1 10 Tf 0 12 TD (A) '")),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(quoted.glyphs.map((glyph) => glyph.matrix[5])).toStrictEqual([24])
		const placed = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('2 0 0 2 30 40 Tm 4 Ts 12 TL')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(placed.matrix).toStrictEqual([2, 0, 0, 2, 30, 40])
		expect(placed.line).toStrictEqual([2, 0, 0, 2, 30, 40])
		expect([placed.style.rise, placed.style.leading]).toStrictEqual([4, 12])
		const reset = groupPDFContentTokens(readPDFContentTokens(encodeASCIIBytes('BT'))).reduce(
			(current, step) => advancePDFText(current, step, WALK_FONTS),
			placed,
		)
		expect(reset.matrix).toStrictEqual([1, 0, 0, 1, 0, 0])
	})

	it('saves and restores the style with q and Q and keeps it on an unmatched Q', () => {
		const state = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('/F1 10 Tf 3 Tr q /F2 20 Tf 7 Tr Q Q')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect([state.style.font, state.style.size, state.style.mode]).toStrictEqual(['F1', 10, 3])
		expect(state.stack).toHaveLength(0)
	})

	it('reads two-byte codes for a composite font and refuses q nesting past the depth cap with LIMIT', () => {
		const wide = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('/F2 10 Tf <010203> Tj')),
		).reduce((current, step) => advancePDFText(current, step, WALK_FONTS), PDF_TEXT_INITIAL)
		expect(wide.glyphs).toStrictEqual([{ code: 258, matrix: [10, 0, 0, 10, 0, 0], width: 0.4 }])
		const nested = groupPDFContentTokens(
			readPDFContentTokens(encodeASCIIBytes('q '.repeat(PDF_GRAPHICS_DEPTH_LIMIT + 1))),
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
			readPDFContentTokens(encodeASCIIBytes('q 2 0 0 2 10 10 cm 0 0 1 1 re f n')),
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
					readPDFContentTokens(encodeASCIIBytes(`BT /F1 10 Tf ${mode} Tr 20 30 Td (AB) Tj`)),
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
		expect(resolvePDFTextLayout()).toStrictEqual(PDF_DEFAULT_TEXT_LAYOUT)
		expect(resolvePDFTextLayout({ gutter: 2, word: 0 })).toStrictEqual({
			...PDF_DEFAULT_TEXT_LAYOUT,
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
		const regions = cutPDFTextRuns(COLUMN_RUNS, PDF_DEFAULT_TEXT_LAYOUT)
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
		expect(cutPDFTextRuns([], PDF_DEFAULT_TEXT_LAYOUT)).toStrictEqual([])
		expect(cutPDFTextRuns(only, PDF_DEFAULT_TEXT_LAYOUT)).toStrictEqual([only])
	})

	it('keeps columns together when the gutter threshold is wider than the gutter', () => {
		const regions = cutPDFTextRuns(COLUMN_RUNS.slice(1, 5), {
			...PDF_DEFAULT_TEXT_LAYOUT,
			gutter: 100,
		})
		expect(regions).toHaveLength(1)
	})

	it('keeps aligned tabular grids row-ordered across column gutters while cutting multi-column prose vertically', () => {
		const ledger: readonly PDFTextRun[] = [
			{ box: [72, 40, 260, 54], text: 'Ledger title', size: 14, hidden: false },
			{ box: [72, 62, 220, 73], text: 'Serial 10482', size: 11, hidden: false },
			{ box: [72, 86, 140, 97], text: 'Field label', size: 11, hidden: false },
			{ box: [330, 86, 360, 97], text: 'Value', size: 11, hidden: false },
			{ box: [430, 86, 452, 97], text: 'Unit', size: 11, hidden: false },
			{ box: [72, 108, 138, 119], text: 'Gross weight', size: 11, hidden: false },
			{ box: [330, 108, 348, 119], text: '42', size: 11, hidden: false },
			{ box: [430, 108, 465, 119], text: 'tonnes', size: 11, hidden: false },
			{ box: [72, 128, 130, 139], text: 'Crew count', size: 11, hidden: false },
			{ box: [330, 128, 342, 139], text: '8', size: 11, hidden: false },
		]
		const ledgerCuts = cutPDFTextRuns(ledger, PDF_DEFAULT_TEXT_LAYOUT)
		expect(ledgerCuts).toHaveLength(2)
		expect(ledgerCuts[0]?.map((run) => run.text)).toStrictEqual(['Ledger title', 'Serial 10482'])
		expect(ledgerCuts[1]?.length).toBe(8)

		const formGrid: readonly PDFTextRun[] = [
			{ box: [72, 40, 220, 54], text: 'Application form', size: 14, hidden: false },
			{ box: [72, 76, 104, 87], text: 'Serial', size: 11, hidden: false },
			{ box: [300, 76, 336, 87], text: '91420', size: 11, hidden: false },
			{ box: [72, 102, 125, 113], text: 'Reference', size: 11, hidden: false },
			{ box: [300, 102, 336, 113], text: '44812', size: 11, hidden: false },
		]
		const formCuts = cutPDFTextRuns(formGrid, PDF_DEFAULT_TEXT_LAYOUT)
		expect(formCuts).toHaveLength(2)

		const marginMemo: readonly PDFTextRun[] = [
			{ box: [72, 80, 102, 88], text: 'Margin', size: 8, hidden: false },
			{ box: [120, 80, 240, 91], text: '* First reading: 12', size: 11, hidden: false },
			{ box: [120, 93, 240, 104], text: '* Second reading: 24', size: 11, hidden: false },
			{ box: [120, 106, 240, 117], text: '* Third reading: 36', size: 11, hidden: false },
		]
		const memoCuts = cutPDFTextRuns(marginMemo, PDF_DEFAULT_TEXT_LAYOUT)
		expect(memoCuts.map((region) => region.map((run) => run.text))).toStrictEqual([
			['Margin'],
			['* First reading: 12', '* Second reading: 24', '* Third reading: 36'],
		])

		const threeColProse: readonly PDFTextRun[] = [
			{ box: [72, 80, 180, 91], text: 'Col one line one', size: 11, hidden: false },
			{ box: [72, 93, 180, 104], text: 'Col one line two', size: 11, hidden: false },
			{ box: [72, 120, 180, 131], text: 'Col one para two', size: 11, hidden: false },
			{ box: [230, 80, 340, 91], text: 'Col two line one', size: 11, hidden: false },
			{ box: [230, 93, 340, 104], text: 'Col two line two', size: 11, hidden: false },
			{ box: [230, 120, 340, 131], text: 'Col two para two', size: 11, hidden: false },
			{ box: [406, 80, 520, 91], text: 'Col three line one', size: 11, hidden: false },
			{ box: [406, 93, 520, 104], text: 'Col three line two', size: 11, hidden: false },
		]
		expect(cutPDFTextRuns(threeColProse, PDF_DEFAULT_TEXT_LAYOUT)).toHaveLength(5)

		const spaciousGrid: readonly PDFTextRun[] = [
			{ box: [54, 40, 220, 54], text: 'Application form', size: 14, hidden: false },
			{ box: [54, 76, 90, 86], text: 'Serial', size: 10, hidden: false },
			{ box: [300, 76, 336, 86], text: '91420', size: 10, hidden: false },
			{ box: [54, 102, 110, 112], text: 'Reference', size: 10, hidden: false },
			{ box: [300, 102, 336, 112], text: '44812', size: 10, hidden: false },
			{ box: [54, 128, 118, 138], text: 'Net mass', size: 10, hidden: false },
			{ box: [300, 128, 348, 138], text: '12.5 kg', size: 10, hidden: false },
		]
		const spaciousCuts = cutPDFTextRuns(spaciousGrid, PDF_DEFAULT_TEXT_LAYOUT)
		expect(spaciousCuts).toHaveLength(2)
		expect(spaciousCuts[0]?.map((run) => run.text)).toStrictEqual(['Application form'])
		expect(spaciousCuts[1]?.length).toBe(6)

		const indexedGrid: readonly PDFTextRun[] = [
			{ box: [54, 40, 210, 54], text: 'Indexed worksheet', size: 14, hidden: false },
			{ box: [54, 76, 120, 86], text: '(a) Mass', size: 10, hidden: false },
			{ box: [330, 76, 368, 86], text: '12 kg', size: 10, hidden: false },
			{ box: [54, 102, 120, 112], text: '(b) Height', size: 10, hidden: false },
			{ box: [330, 102, 368, 112], text: '4.5 m', size: 10, hidden: false },
		]
		expect(cutPDFTextRuns(indexedGrid, PDF_DEFAULT_TEXT_LAYOUT)).toHaveLength(2)

		const twoColBulletin: readonly PDFTextRun[] = [
			{ box: [54, 80, 190, 90], text: 'Metric A: 12 meters.', size: 10, hidden: false },
			{ box: [342, 80, 480, 90], text: 'Metric B: 24 meters.', size: 10, hidden: false },
			{ box: [54, 104, 190, 114], text: 'Metric C: 36 meters.', size: 10, hidden: false },
			{ box: [342, 104, 480, 114], text: 'Metric D: 48 meters.', size: 10, hidden: false },
		]
		expect(
			cutPDFTextRuns(twoColBulletin, PDF_DEFAULT_TEXT_LAYOUT).map((r) => r.map((x) => x.text)),
		).toStrictEqual([
			['Metric A: 12 meters.'],
			['Metric C: 36 meters.'],
			['Metric B: 24 meters.'],
			['Metric D: 48 meters.'],
		])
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
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(lines).toStrictEqual(['a bd2', 'c'])
	})

	it('aligns multi-row column gutters (>=2 spaces) and preserves leading indentation', () => {
		const tableLines = collectPDFTextLines(
			[
				{ box: [72, 100, 125, 111], text: 'Reference', size: 11, hidden: false },
				{ box: [130, 100, 190, 111], text: 'Field label', size: 11, hidden: false },
				{ box: [360, 100, 390, 111], text: 'Value', size: 11, hidden: false },
				{ box: [450, 100, 472, 111], text: 'Unit', size: 11, hidden: false },
				{ box: [72, 122, 98, 133], text: 'RF-A', size: 11, hidden: false },
				{ box: [130, 122, 200, 133], text: 'Gross weight', size: 11, hidden: false },
				{ box: [360, 122, 378, 133], text: '42', size: 11, hidden: false },
				{ box: [450, 122, 485, 133], text: 'tonnes', size: 11, hidden: false },
				{ box: [72, 142, 98, 153], text: 'RF-B', size: 11, hidden: false },
				{ box: [130, 142, 190, 153], text: 'Crew count', size: 11, hidden: false },
				{ box: [360, 142, 372, 153], text: '8', size: 11, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(tableLines).toHaveLength(3)
		expect(tableLines[0]).toMatch(/^Reference {2,}Field label {2,}Value {2,}Unit$/u)
		expect(tableLines[1]).toMatch(/^RF-A {2,}Gross weight {2,}42 {2,}tonnes$/u)
		expect(tableLines[2]).toMatch(/^RF-B {2,}Crew count {2,}8$/u)
		expect(tableLines[0]?.indexOf('Field label')).toBe(tableLines[1]?.indexOf('Gross weight'))
		expect(tableLines[0]?.indexOf('Value')).toBe(tableLines[2]?.indexOf('8'))

		const indentedLines = collectPDFTextLines(
			[
				{ box: [72, 60, 200, 71], text: 'Schedule', size: 11, hidden: false },
				{ box: [84, 78, 220, 89], text: '- Crew count: 8', size: 11, hidden: false },
				{ box: [96, 92, 230, 103], text: '(a) Deck: 5', size: 11, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(indentedLines).toStrictEqual(['Schedule', '  - Crew count: 8', '    (a) Deck: 5'])
	})
})

describe('normalizePDFText', () => {
	it('composes to NFC, normalizes breaks, preserves leading indents and multi-space gutters, and trims ends', () => {
		expect(normalizePDFText('  Due \n Date:\t2026-12-19 ')).toBe('  Due Date:  2026-12-19')
		expect(normalizePDFText(' Total  Due ')).toBe(' Total  Due')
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
		expect(text).toBe('Invoice\n Total  Due\n\nPaid')
		expect(
			renderPDFText({ index: 0, width: 1, height: 1, blocks: [], glyphs: 0, unmapped: 0 }),
		).toBe('')
	})
})

describe('turnPDFBox and rotated text orientation', () => {
	it('projects boxes across 90, 180, and 270 degree quarter-turns and restores via inverse turns', () => {
		const box: PDFBox = [10, 20, 30, 50]
		expect(turnPDFBox(box, 90)).toStrictEqual([20, -30, 50, -10])
		expect(turnPDFBox(turnPDFBox(box, 90), 270)).toStrictEqual(box)
		expect(turnPDFBox(turnPDFBox(box, 180), 180)).toStrictEqual(box)
		expect(turnPDFBox(turnPDFBox(box, 270), 90)).toStrictEqual(box)
	})

	it('classifies 90, 180, 270 runs, omits rotate on upright and 45 oblique runs, and ignores input order', () => {
		const font: PDFResolvedFont = {
			composite: false,
			widths: { missing: 500, codes: new Map() },
			encoding: {
				names: new Map(),
				unicodes: new Map([
					[65, 65],
					[66, 66],
				]),
			},
		}
		const bundle: PDFResourceBundle = {
			fonts: new Map([['F1', font]]),
			xobjects: new Map(),
			states: new Map(),
			spaces: new Map(),
		}
		const btState = advancePDFAnalysis(
			{ ctm: [1, 0, 0, 1, 0, 0], stack: [], text: PDF_TEXT_INITIAL, marks: [] },
			{ token: { category: 'operator', value: 'BT' }, operands: [] },
			bundle,
		)
		const rot90 = advancePDFAnalysis(
			btState,
			{
				token: { category: 'operator', value: 'Tf' },
				operands: [
					{ category: 'name', value: 'F1' },
					{ category: 'number', value: 10 },
				],
			},
			bundle,
		)
		const withTm90 = advancePDFAnalysis(
			rot90,
			{
				token: { category: 'operator', value: 'Tm' },
				operands: [0, 1, -1, 0, 20, 200].map((value) => ({ category: 'number', value })),
			},
			bundle,
		)
		const withGlyph90 = advancePDFAnalysis(
			withTm90,
			{
				token: { category: 'operator', value: 'Tj' },
				operands: [{ category: 'bytes', value: Uint8Array.from([65]) }],
			},
			bundle,
		)
		const glyphMark90 = withGlyph90.marks.find((mark) => mark.category === 'glyph')
		expect(glyphMark90?.category === 'glyph' ? glyphMark90.run.rotate : undefined).toBe(90)

		const withTm180 = advancePDFAnalysis(
			rot90,
			{
				token: { category: 'operator', value: 'Tm' },
				operands: [-1, 0, 0, -1, 200, 200].map((value) => ({ category: 'number', value })),
			},
			bundle,
		)
		const withGlyph180 = advancePDFAnalysis(
			withTm180,
			{
				token: { category: 'operator', value: 'Tj' },
				operands: [{ category: 'bytes', value: Uint8Array.from([65]) }],
			},
			bundle,
		)
		const glyphMark180 = withGlyph180.marks.find((mark) => mark.category === 'glyph')
		expect(glyphMark180?.category === 'glyph' ? glyphMark180.run.rotate : undefined).toBe(180)

		const withTm270 = advancePDFAnalysis(
			rot90,
			{
				token: { category: 'operator', value: 'Tm' },
				operands: [0, -1, 1, 0, 200, 20].map((value) => ({ category: 'number', value })),
			},
			bundle,
		)
		const withGlyph270 = advancePDFAnalysis(
			withTm270,
			{
				token: { category: 'operator', value: 'Tj' },
				operands: [{ category: 'bytes', value: Uint8Array.from([65]) }],
			},
			bundle,
		)
		const glyphMark270 = withGlyph270.marks.find((mark) => mark.category === 'glyph')
		expect(glyphMark270?.category === 'glyph' ? glyphMark270.run.rotate : undefined).toBe(270)

		const withTm45 = advancePDFAnalysis(
			rot90,
			{
				token: { category: 'operator', value: 'Tm' },
				operands: [0.707, 0.707, -0.707, 0.707, 100, 100].map((value) => ({
					category: 'number',
					value,
				})),
			},
			bundle,
		)
		const withGlyph45 = advancePDFAnalysis(
			withTm45,
			{
				token: { category: 'operator', value: 'Tj' },
				operands: [{ category: 'bytes', value: Uint8Array.from([66]) }],
			},
			bundle,
		)
		const glyphMark45 = withGlyph45.marks.find((mark) => mark.category === 'glyph')
		expect(glyphMark45?.category === 'glyph' ? glyphMark45.run.rotate : 'missing').toBeUndefined()

		const uprightRun: PDFTextRun = { box: [40, 20, 100, 32], text: 'Body', size: 10, hidden: false }
		const rotated90A: PDFTextRun = {
			box: [10, 112, 20, 150],
			text: 'Alpha',
			size: 10,
			hidden: false,
			rotate: 90,
		}
		const rotated90B: PDFTextRun = {
			box: [10, 70, 20, 108],
			text: 'Beta',
			size: 10,
			hidden: false,
			rotate: 90,
		}
		const rotated180: PDFTextRun = {
			box: [80, 300, 140, 312],
			text: 'Flip',
			size: 10,
			hidden: false,
			rotate: 180,
		}
		const rotated270: PDFTextRun = {
			box: [560, 40, 570, 90],
			text: 'RightMargin',
			size: 10,
			hidden: false,
			rotate: 270,
		}
		const ordered = collectPDFTextBlocks([
			rotated270,
			rotated90B,
			rotated180,
			uprightRun,
			rotated90A,
		])
		expect(ordered.map((block) => [block.rotate, block.lines[0]])).toStrictEqual([
			[undefined, 'Body'],
			[90, 'Beta Alpha'],
			[180, 'Flip'],
			[270, 'RightMargin'],
		])
		expect(collectPDFTextBlocks([rotated90A, uprightRun, rotated90B])).toStrictEqual(
			collectPDFTextBlocks([rotated90B, rotated90A, uprightRun]),
		)
	})

	it('attaches raised footnote superscripts to host lines while keeping small-body lines distinct', () => {
		const lines = collectPDFTextLines(
			[
				{ box: [40, 100, 90, 112], text: 'Eligible', size: 10, hidden: false },
				{ box: [92, 100, 130, 112], text: 'tests)', size: 10, hidden: false },
				{ box: [130.5, 97, 134.5, 105], text: '2', size: 6, hidden: false },
				{ box: [40, 120, 120, 132], text: 'Next row', size: 10, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(lines).toStrictEqual(['Eligible tests)2', 'Next row'])

		const uniformSmall = collectPDFTextLines(
			[
				{ box: [40, 200, 120, 206], text: 'Footnote one', size: 6, hidden: false },
				{ box: [40, 208, 120, 214], text: 'Footnote two', size: 6, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(uniformSmall).toStrictEqual(['Footnote one', 'Footnote two'])

		const stackedMicroLabel = collectPDFTextLines(
			[
				{ box: [40, 93, 95, 99], text: 'Small label', size: 5, hidden: false },
				{ box: [40, 100, 100, 112], text: 'Main value', size: 10, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(stackedMicroLabel).toStrictEqual(['Small label', 'Main value'])
	})
})

describe('collectPDFPathEdges', () => {
	it('extracts CTM-scoped stroked/filled thin bars, handles q..cm..re f Q without doubling CTM, ignores sibling/clip leakage, and enforces cap', () => {
		const rawSteps: ReadonlyArray<readonly [string, ...number[]]> = [
			['re', 0, 0, 300, 300],
			['W'],
			['n'],
			['q'],
			['cm', 1, 0, 0, 1, 40, 50],
			['re', 0, 0, 100, 2],
			['Q'],
			['f'],
			['re', 0, 0, 2, 2],
			['f'],
			['re', 0, 0, 20, 20],
			['f'],
			['re', 10, 10, 60, 0],
			['W'],
			['S'],
		]
		const steps: PDFContentStep[] = rawSteps.map(([opName, ...nums]) => ({
			token: { category: 'operator', value: opName },
			operands: nums.map((value): PDFContentToken => ({ category: 'number', value })),
		}))
		expect(collectPDFPathEdges(steps, 2, [1, 0, 0, 1, 0, 0])).toStrictEqual([])
		expect(collectPDFPathEdges(steps, 7, [1, 0, 0, 1, 0, 0])).toStrictEqual([[40, 51, 140, 51]])
		expect(collectPDFPathEdges(steps, 9, [1, 0, 0, 1, 0, 0])).toStrictEqual([])
		expect(collectPDFPathEdges(steps, 11, [1, 0, 0, 1, 0, 0])).toStrictEqual([])
		expect(collectPDFPathEdges(steps, 14, [1, 0, 0, 1, 0, 0])).toStrictEqual([[10, 10, 70, 10]])

		// P0-1 regression: paint INSIDE q..cm..Q where ctm already includes cm, preceded by closed sibling q..re f Q
		const nestedSteps: PDFContentStep[] = [
			{ token: { category: 'operator', value: 'q' }, operands: [] },
			{
				token: { category: 'operator', value: 're' },
				operands: [0, 0, 80, 2].map((value): PDFContentToken => ({ category: 'number', value })),
			},
			{ token: { category: 'operator', value: 'f' }, operands: [] },
			{ token: { category: 'operator', value: 'Q' }, operands: [] },
			{ token: { category: 'operator', value: 'q' }, operands: [] },
			{
				token: { category: 'operator', value: 'cm' },
				operands: [1, 0, 0, 1, 40, 50].map((value): PDFContentToken => ({
					category: 'number',
					value,
				})),
			},
			{
				token: { category: 'operator', value: 're' },
				operands: [0, 0, 100, 2].map((value): PDFContentToken => ({ category: 'number', value })),
			},
			{ token: { category: 'operator', value: 'f' }, operands: [] },
			{ token: { category: 'operator', value: 'Q' }, operands: [] },
		]
		expect(collectPDFPathEdges(nestedSteps, 7, [1, 0, 0, 1, 40, 50])).toStrictEqual([
			[40, 51, 140, 51],
		])

		const denseSteps: PDFContentStep[] = []
		for (let i = 0; i < PDF_PATH_EDGE_LIMIT + 120; i += 1) {
			denseSteps.push({
				token: { category: 'operator', value: 'm' },
				operands: [
					{ category: 'number', value: 0 },
					{ category: 'number', value: i },
				],
			})
			denseSteps.push({
				token: { category: 'operator', value: 'l' },
				operands: [
					{ category: 'number', value: 50 },
					{ category: 'number', value: i },
				],
			})
		}
		denseSteps.push({ token: { category: 'operator', value: 'S' }, operands: [] })
		expect(collectPDFPathEdges(denseSteps, denseSteps.length - 1, [1, 0, 0, 1, 0, 0]).length).toBe(
			PDF_PATH_EDGE_LIMIT,
		)
	})
})

describe('collectPDFTextTables and extractPDFTextRows', () => {
	it('reconstructs ruled tables with span fill-down, walled empty cells, banner/footnote trimming, grouped headers, and subdivisions', () => {
		expect(PDF_TABLE_CELL_LIMIT).toBe(4096)
		const spannedEdges: PDFBox[] = [
			// outer & horizontal dividers y = 40 (top banner), 60 (header), 80, 100, 120 (bottom), 200 (tall footnote box)
			[40, 40, 340, 40],
			[40, 60, 340, 60],
			[40, 80, 340, 80],
			[140, 100, 340, 100], // col 0 spans rows 1 & 2 (missing interior horizontal divider)
			[40, 120, 340, 120],
			[40, 200, 340, 200], // tall un-divided footnote box at bottom
			// verticals x = 40, 140, 240, 340 across data area 60..120 plus outer borders 40..200
			[40, 40, 40, 200],
			[340, 40, 340, 200],
			[140, 60, 140, 120],
			[240, 60, 240, 120],
		]
		const spannedRuns: PDFTextRun[] = [
			{ box: [50, 44, 200, 54], text: 'Table 1 Title Banner', size: 10, hidden: false },
			{ box: [50, 65, 100, 75], text: 'Status', size: 10, hidden: false },
			{ box: [150, 65, 190, 75], text: 'Age', size: 10, hidden: false },
			{ box: [250, 65, 300, 75], text: 'Limit', size: 10, hidden: false },
			{ box: [50, 85, 90, 95], text: 'Single', size: 10, hidden: false },
			{ box: [150, 85, 200, 95], text: 'under 65', size: 10, hidden: false },
			{ box: [250, 85, 295, 95], text: '$15,750', size: 10, hidden: false },
			{ box: [150, 105, 210, 115], text: '65 or older', size: 10, hidden: false },
			// walled empty cell at (row 2, col 2) stays ''
			{ box: [50, 130, 300, 142], text: '* Footnote outside data grid', size: 9, hidden: false },
		]
		const blocks = collectPDFTextBlocks(spannedRuns, PDF_DEFAULT_TEXT_LAYOUT, spannedEdges)
		const tableBlock = blocks.find((block) => block.rows !== undefined)
		expect(tableBlock?.rows).toStrictEqual([
			['Status', 'Age', 'Limit'],
			['Single', 'under 65', '$15,750'],
			['Single', '65 or older', ''],
		])
		const proseText = blocks
			.filter((block) => block.rows === undefined)
			.flatMap((block) => block.lines)
			.join('\n')
		expect(proseText).toContain('Table 1 Title Banner')
		expect(proseText).toContain('* Footnote outside data grid')

		// Grouped super-header + tall boxed unruled subdivision
		const groupedEdges: PDFBox[] = [
			[40, 40, 340, 40],
			[140, 58, 340, 58], // Item spans vertically across rows 0..1
			[40, 76, 340, 76],
			[40, 178, 340, 178], // tall unruled band (height 102pt >= 3*10) with multi-line wrapped rows
			[40, 40, 40, 178],
			[140, 40, 140, 178],
			[240, 58, 240, 178],
			[340, 40, 340, 178],
		]
		const groupedTables = collectPDFTextTables(
			[
				{ box: [50, 52, 85, 62], text: 'Item', size: 10, hidden: false },
				{ box: [190, 44, 240, 54], text: 'Values', size: 10, hidden: false },
				{ box: [150, 62, 185, 72], text: 'Min', size: 10, hidden: false },
				{ box: [250, 62, 285, 72], text: 'Max', size: 10, hidden: false },
				{ box: [50, 82, 80, 90], text: 'Row A', size: 8, hidden: false },
				{ box: [50, 92, 80, 100], text: 'part 1', size: 8, hidden: false },
				{ box: [150, 82, 170, 90], text: '10', size: 8, hidden: false },
				{ box: [250, 82, 270, 90], text: '20', size: 8, hidden: false },
				{ box: [50, 114, 80, 122], text: 'Row B', size: 8, hidden: false },
				{ box: [50, 124, 80, 132], text: 'part 2', size: 8, hidden: false },
				{ box: [150, 114, 170, 122], text: '30', size: 8, hidden: false },
				{ box: [250, 114, 270, 122], text: '40', size: 8, hidden: false },
				{ box: [50, 146, 80, 154], text: 'Row C', size: 8, hidden: false },
				{ box: [50, 156, 80, 164], text: 'part 3', size: 8, hidden: false },
				{ box: [150, 146, 170, 154], text: '50', size: 8, hidden: false },
				{ box: [250, 146, 270, 154], text: '60', size: 8, hidden: false },
			],
			groupedEdges,
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(groupedTables[0]?.rows).toStrictEqual([
			['Item', 'Values\nMin', 'Values\nMax'],
			['Row A\npart 1', '10', '20'],
			['Row B\npart 2', '30', '40'],
			['Row C\npart 3', '50', '60'],
		])
		// P0-2 regression: grouped super-header tier text must remain in lines/renderPDFText
		const groupedLinesText = groupedTables[0]?.lines.join('\n') ?? ''
		expect(groupedLinesText).toContain('Item')
		expect(groupedLinesText).toContain('Values')
		expect(groupedLinesText).toContain('Min')
		expect(groupedLinesText).toContain('Max')

		// P1-1 regression: vertical row label span without partial horizontal colspan must NOT merge rows 0 & 1
		const noColspanTables = collectPDFTextTables(
			[
				{ box: [50, 44, 80, 54], text: 'Jan', size: 10, hidden: false },
				{ box: [150, 44, 180, 54], text: '10', size: 10, hidden: false },
				{ box: [150, 64, 180, 74], text: '20', size: 10, hidden: false },
				{ box: [50, 84, 80, 94], text: 'Feb', size: 10, hidden: false },
				{ box: [150, 84, 180, 94], text: '30', size: 10, hidden: false },
			],
			[
				[40, 40, 240, 40],
				[140, 58, 240, 58],
				[40, 78, 240, 78],
				[40, 98, 240, 98],
				[40, 40, 40, 98],
				[140, 40, 140, 98],
				[240, 40, 240, 98],
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(noColspanTables[0]?.rows).toStrictEqual([
			['Jan', '10'],
			['Jan', '20'],
			['Feb', '30'],
		])

		// P1-5c regression: L-shaped merged region around walled (0, 0) never overwrites (0, 0)
		const lShapedTables = collectPDFTextTables(
			[
				{ box: [50, 44, 90, 54], text: 'Corner', size: 10, hidden: false },
				{ box: [150, 44, 190, 54], text: 'TopRight', size: 10, hidden: false },
				{ box: [50, 84, 90, 94], text: 'BotLeft', size: 10, hidden: false },
				{ box: [150, 84, 190, 94], text: 'BotRight', size: 10, hidden: false },
			],
			[
				[40, 40, 240, 40],
				[40, 60, 140, 60], // wall below (0,0) only; (0,1)+(1,1)+(1,0) open L-shape
				[40, 80, 240, 80],
				[40, 100, 240, 100],
				[40, 40, 40, 100],
				[140, 40, 140, 60],
				[140, 80, 140, 100],
				[240, 40, 240, 100],
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(lShapedTables[0]?.rows?.[0]?.[0]).toBe('Corner')

		// Rotated 90-degree table round-trip through collectPDFTextBlocks
		const rotTableRuns: PDFTextRun[] = [
			{ box: [65, 50, 75, 85], text: 'ColA', size: 10, hidden: false, rotate: 90 },
			{ box: [65, 150, 75, 185], text: 'ColB', size: 10, hidden: false, rotate: 90 },
			{ box: [45, 50, 55, 70], text: '1', size: 10, hidden: false, rotate: 90 },
			{ box: [45, 150, 55, 170], text: '2', size: 10, hidden: false, rotate: 90 },
		]
		const rotTableEdges: PDFBox[] = [
			[40, 40, 40, 240],
			[60, 40, 60, 240],
			[80, 40, 80, 240],
			[40, 40, 80, 40],
			[40, 140, 80, 140],
			[40, 240, 80, 240],
		]
		const rotBlocks = collectPDFTextBlocks(rotTableRuns, PDF_DEFAULT_TEXT_LAYOUT, rotTableEdges)
		const rotTable = rotBlocks.find((block) => block.rows !== undefined)
		expect(rotTable?.rotate).toBe(90)
		expect(rotTable?.rows).toStrictEqual([
			['ColA', 'ColB'],
			['1', '2'],
		])
	})

	it('rejects all 5 negative-control traps (banner, prose box, sparse form, flowchart, empty column)', () => {
		// 1. Bordered title banner (no interior vertical wall)
		expect(
			collectPDFTextTables(
				[
					{ box: [50, 44, 150, 54], text: 'Banner Heading', size: 10, hidden: false },
					{ box: [50, 64, 150, 74], text: 'Subheading', size: 10, hidden: false },
					{ box: [50, 84, 150, 94], text: 'Line 3', size: 10, hidden: false },
					{ box: [50, 104, 150, 114], text: 'Line 4', size: 10, hidden: false },
				],
				[
					[40, 40, 300, 40],
					[40, 60, 300, 60],
					[40, 120, 300, 120],
					[40, 40, 40, 120],
					[300, 40, 300, 120],
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toStrictEqual([])

		// 2. Bordered prose box with only 1 column split on a tiny ornament
		expect(
			collectPDFTextTables(
				[
					{ box: [50, 45, 250, 55], text: 'Notice paragraph one', size: 10, hidden: false },
					{ box: [50, 65, 250, 75], text: 'Notice paragraph two', size: 10, hidden: false },
					{ box: [50, 85, 250, 95], text: 'Notice paragraph three', size: 10, hidden: false },
					{ box: [50, 105, 250, 115], text: 'Notice paragraph four', size: 10, hidden: false },
				],
				[
					[40, 40, 300, 40],
					[40, 120, 300, 120],
					[40, 40, 40, 120],
					[300, 40, 300, 120],
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toStrictEqual([])

		// 3. Sparse form/worksheet (< 35% cell fill)
		expect(
			collectPDFTextTables(
				[
					{ box: [50, 44, 90, 54], text: 'Name:', size: 10, hidden: false },
					{ box: [250, 44, 280, 54], text: 'Year', size: 10, hidden: false },
					{ box: [50, 64, 90, 74], text: '1a', size: 10, hidden: false },
					{ box: [50, 84, 90, 94], text: '2b', size: 10, hidden: false },
					{ box: [50, 104, 90, 114], text: '3c', size: 10, hidden: false },
					{ box: [50, 124, 90, 134], text: '4d', size: 10, hidden: false },
				],
				[
					[40, 40, 340, 40],
					[40, 60, 340, 60],
					[40, 80, 340, 80],
					[40, 100, 340, 100],
					[40, 120, 340, 120],
					[40, 140, 340, 140],
					[40, 40, 40, 140],
					[140, 40, 140, 140],
					[240, 40, 240, 140],
					[340, 40, 340, 140],
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toStrictEqual([])

		// 4. Flowchart disconnected horizontal boxes & stems
		expect(
			collectPDFTextTables(
				[
					{ box: [50, 45, 90, 55], text: 'Start', size: 10, hidden: false },
					{ box: [190, 45, 230, 55], text: 'Branch', size: 10, hidden: false },
					{ box: [50, 105, 90, 115], text: 'Yes', size: 10, hidden: false },
					{ box: [190, 105, 230, 115], text: 'No', size: 10, hidden: false },
				],
				[
					[40, 40, 110, 40],
					[180, 40, 250, 40],
					[145, 50, 145, 110],
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toStrictEqual([])

		// 5. Divided frame whose second column is 100% empty
		expect(
			collectPDFTextTables(
				[
					{ box: [50, 45, 100, 55], text: 'Line 1', size: 10, hidden: false },
					{ box: [50, 65, 100, 75], text: 'Line 2', size: 10, hidden: false },
					{ box: [50, 85, 100, 95], text: 'Line 3', size: 10, hidden: false },
					{ box: [50, 105, 100, 115], text: 'Line 4', size: 10, hidden: false },
				],
				[
					[40, 40, 300, 40],
					[40, 60, 300, 60],
					[40, 80, 300, 80],
					[40, 100, 300, 100],
					[40, 120, 300, 120],
					[40, 40, 40, 120],
					[170, 40, 170, 120],
					[300, 40, 300, 120],
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toStrictEqual([])
	})

	it('extracts valid >= 3x3 borderless tables and rejects 2x3, incomplete headers, and TOC dot leaders', () => {
		const valid = extractPDFTextRows(
			[
				{ box: [40, 40, 70, 50], text: 'Code', size: 10, hidden: false },
				{ box: [120, 40, 160, 50], text: 'Name', size: 10, hidden: false },
				{ box: [220, 40, 250, 50], text: 'Qty', size: 10, hidden: false },
				{ box: [40, 58, 70, 68], text: 'A-1', size: 10, hidden: false },
				{ box: [120, 58, 170, 68], text: 'Widget', size: 10, hidden: false },
				{ box: [220, 58, 240, 68], text: '12', size: 10, hidden: false },
				{ box: [40, 76, 70, 86], text: 'B-2', size: 10, hidden: false },
				{ box: [120, 76, 170, 86], text: 'Gadget', size: 10, hidden: false },
				{ box: [220, 76, 240, 86], text: '34', size: 10, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(valid).toStrictEqual([
			['Code', 'Name', 'Qty'],
			['A-1', 'Widget', '12'],
			['B-2', 'Gadget', '34'],
		])

		// 2-column grid rejected (< 3 columns)
		expect(
			extractPDFTextRows(
				[
					{ box: [40, 40, 80, 50], text: 'Key', size: 10, hidden: false },
					{ box: [140, 40, 190, 50], text: 'Value', size: 10, hidden: false },
					{ box: [40, 58, 80, 68], text: 'One', size: 10, hidden: false },
					{ box: [140, 58, 180, 68], text: '1', size: 10, hidden: false },
					{ box: [40, 76, 80, 86], text: 'Two', size: 10, hidden: false },
					{ box: [140, 76, 180, 86], text: '2', size: 10, hidden: false },
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toBeUndefined()

		// 3x3 borderless table with raised footnote superscript attached in header (P1-4 sync)
		const withSuper = extractPDFTextRows(
			[
				{ box: [40, 40, 70, 50], text: 'Code', size: 10, hidden: false },
				{ box: [120, 40, 160, 50], text: 'Name', size: 10, hidden: false },
				{ box: [160.5, 37, 164.5, 45], text: '1', size: 6, hidden: false },
				{ box: [220, 40, 250, 50], text: 'Qty', size: 10, hidden: false },
				{ box: [40, 58, 70, 68], text: 'A-1', size: 10, hidden: false },
				{ box: [120, 58, 170, 68], text: 'Widget', size: 10, hidden: false },
				{ box: [220, 58, 240, 68], text: '12', size: 10, hidden: false },
				{ box: [40, 76, 70, 86], text: 'B-2', size: 10, hidden: false },
				{ box: [120, 76, 170, 86], text: 'Gadget', size: 10, hidden: false },
				{ box: [220, 76, 240, 86], text: '34', size: 10, hidden: false },
			],
			PDF_DEFAULT_TEXT_LAYOUT,
		)
		expect(withSuper).toStrictEqual([
			['Code', 'Name1', 'Qty'],
			['A-1', 'Widget', '12'],
			['B-2', 'Gadget', '34'],
		])

		// TOC dot leaders rejected
		expect(
			extractPDFTextRows(
				[
					{ box: [40, 40, 80, 50], text: 'Sec', size: 10, hidden: false },
					{ box: [120, 40, 180, 50], text: 'Topic', size: 10, hidden: false },
					{ box: [260, 40, 290, 50], text: 'Page', size: 10, hidden: false },
					{ box: [40, 58, 70, 68], text: 'Ch 1', size: 10, hidden: false },
					{ box: [120, 58, 220, 68], text: 'Intro . . . . .', size: 10, hidden: false },
					{ box: [260, 58, 280, 68], text: '1', size: 10, hidden: false },
					{ box: [40, 76, 70, 86], text: 'Ch 2', size: 10, hidden: false },
					{ box: [120, 76, 220, 86], text: 'Rules . . . . .', size: 10, hidden: false },
					{ box: [260, 76, 280, 86], text: '5', size: 10, hidden: false },
				],
				PDF_DEFAULT_TEXT_LAYOUT,
			),
		).toBeUndefined()
	})
})

describe('joinPDFTextLines, escapePDFMarkdown, and renderPDFMarkdown', () => {
	it('joins soft hyphens at line wraps, restores mid-line U+00AD as hyphen, and gates ASCII wrap joining behind dehyphenated', () => {
		expect(joinPDFTextLines(['exam\u00AD', 'ple', '555\u00AD1234', '\u00AD5'])).toStrictEqual([
			'example',
			'555-1234',
			'-5',
		])
		expect(joinPDFTextLines(['compu-', 'ter', 'in-', 'come-producing'], false)).toStrictEqual([
			'compu-',
			'ter',
			'in-',
			'come-producing',
		])
		expect(
			joinPDFTextLines(
				['compu-', 'ter', 'in-', 'come-producing', 'Form W-', '4', 'a-', 'half'],
				true,
			),
		).toStrictEqual(['computer', 'income-producing', 'Form W-', '4', 'a-', 'half'])
	})

	it('escapes Markdown delimiters and ATX prefixes while keeping bullet prefixes intact', () => {
		expect(escapePDFMarkdown('a | b * c_1 [x] <y> \\ z')).toBe(
			'a \\| b \\* c\\_1 \\[x\\] \\<y> \\\\ z',
		)
		expect(escapePDFMarkdown('# Not heading')).toBe('\\# Not heading')
		expect(escapePDFMarkdown('> Quote')).toBe('\\> Quote')
		expect(escapePDFMarkdown('---')).toBe('\\---')
		expect(escapePDFMarkdown('-')).toBe('\\-')
		expect(escapePDFMarkdown('--')).toBe('\\--')
		expect(escapePDFMarkdown('=')).toBe('\\=')
		expect(escapePDFMarkdown('- - -')).toBe('\\- - -')
		expect(escapePDFMarkdown('~~~js [x]')).toBe('\\~~~js \\[x\\]')
		expect(escapePDFMarkdown('- Keep | bullet')).toBe('- Keep \\| bullet')
		expect(escapePDFMarkdown('* Star *item*')).toBe('* Star \\*item\\*')
		expect(escapePDFMarkdown('+ Plus [a]')).toBe('+ Plus \\[a\\]')
		expect(escapePDFMarkdown('1. Step [one]')).toBe('1. Step \\[one\\]')
	})

	it('renders pipe tables and dehyphenated prose cleanly, and validates options', () => {
		const page: PDFTextPage = {
			index: 0,
			width: 612,
			height: 792,
			blocks: [
				{ box: [0, 0, 100, 12], lines: ['docu\u00AD', 'ment compu-', 'ter note | v1'] },
				{
					box: [0, 20, 200, 80],
					lines: ['Col A  Col B'],
					rows: [
						['Col A', 'Col B | Ref'],
						['in-\ncome-producing', 'multi\nline'],
					],
				},
			],
			glyphs: 40,
			unmapped: 0,
		}
		expect(renderPDFMarkdown(page)).toBe(
			'document compu-\nter note \\| v1\n\n| Col A | Col B \\| Ref |\n| --- | --- |\n| in-come-producing | multi line |',
		)
		expect(renderPDFMarkdown(page, { dehyphenated: true })).toBe(
			'document computer note \\| v1\n\n| Col A | Col B \\| Ref |\n| --- | --- |\n| income-producing | multi line |',
		)
		const badOpts = captureThrown(() => renderPDFMarkdown(page, JSON.parse('"bad"')))
		expect(isPDFError(badOpts) ? badOpts.code : undefined).toBe('FORMAT')
		const badFlag = captureThrown(() =>
			renderPDFMarkdown(page, JSON.parse('{"dehyphenated":"yes"}')),
		)
		expect(isPDFError(badFlag) ? badFlag.code : undefined).toBe('FORMAT')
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
		expect(analysis.edges).toBeUndefined()
		expect(analysis.profile).toStrictEqual({
			glyphs: 2,
			unmapped: 1,
			hidden: 1,
			images: 1,
			paths: 1,
			coverage: 1,
		})

		const cappedMarks = Array.from({ length: PDF_PAGE_EDGE_LIMIT + 32 }, (_, idx) => ({
			category: 'path' as const,
			edges: [
				[0, idx % 10, 40, idx % 10] as const,
				[-50, -50, -10, -10] as const, // off-page edge must be discarded before clamping
				[0, 120, 50, 120] as const,
			],
		}))
		const cappedAnalysis = computePDFPageAnalysis(cappedMarks, 100, 100)
		expect(cappedAnalysis.edges?.length).toBe(PDF_PAGE_EDGE_LIMIT)
		const offPageOnly = computePDFPageAnalysis(
			[
				{
					category: 'path',
					edges: [
						[-50, 0, -10, 50],
						[0, 120, 50, 120],
					],
				},
			],
			100,
			100,
		)
		expect(offPageOnly.edges).toBeUndefined()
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
		expect(PDF_DEFAULT_PAGE_THRESHOLD).toStrictEqual({ glyphs: 16, coverage: 0.5, paths: 8 })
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
			image: { format: 'jpeg', width: 1, height: 1, pixels, jpeg },
		})
		expect(buffers).toEqual([pixels.buffer, jpeg.buffer])
		expect(buffers[0]).toBe(pixels.buffer)
		expect(buffers[1]).toBe(jpeg.buffer)
		expect(collectPDFJobBuffers({ operation: 'scan', index: 0, image: undefined })).toEqual([])
		expect(
			collectPDFJobBuffers({
				operation: 'scan',
				index: 0,
				image: { format: 'jpeg', width: 1, height: 1, jpeg },
			}),
		).toEqual([jpeg.buffer])
		expect(
			collectPDFJobBuffers({
				operation: 'scan',
				index: 0,
				image: { format: 'raw', width: 1, height: 1, pixels },
			}),
		).toEqual([pixels.buffer])
	})

	it('lists a buffer two arrays share only once', () => {
		const pixels = new Uint8Array(3)
		const buffers = collectPDFJobBuffers({
			operation: 'scan',
			index: 0,
			image: { format: 'jpeg', width: 1, height: 1, pixels, jpeg: pixels },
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
				index: 0,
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

describe('readPDFToken', () => {
	it('reads delimiters and regular tokens after whitespace and comments', () => {
		expect(readPDFToken(encodeASCIIBytes('  % note\n<< /A'), 0)).toStrictEqual(['<<', 11])
		expect(readPDFToken(encodeASCIIBytes('obj 1'), 0)).toStrictEqual(['obj', 3])
		expect(readPDFToken(encodeASCIIBytes('   '), 0)).toBeUndefined()
	})

	it('reads the closing dictionary delimiter, a single delimiter, and a token that ends at a delimiter', () => {
		expect(readPDFToken(encodeASCIIBytes('>> x'), 0)).toStrictEqual(['>>', 2])
		expect(readPDFToken(encodeASCIIBytes('[1]'), 0)).toStrictEqual(['[', 1])
		expect(readPDFToken(encodeASCIIBytes('/Name'), 0)).toStrictEqual(['/', 1])
		expect(readPDFToken(encodeASCIIBytes('abc]'), 0)).toStrictEqual(['abc', 3])
		expect(readPDFToken(encodeASCIIBytes('abc'), 3)).toBeUndefined()
	})
})

describe('readPDFHexString', () => {
	it('pads an odd digit count and refuses a non-hex digit with FORMAT', () => {
		expect(readPDFHexString(encodeASCIIBytes('<41 4>'), 0)).toStrictEqual([
			Uint8Array.of(0x41, 0x40),
			6,
		])
		expect(readPDFHexString(encodeASCIIBytes('<41'), 0)).toBeUndefined()
		expect(captureThrown(() => readPDFHexString(encodeASCIIBytes('<4G>'), 0))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('skips embedded whitespace and accepts an empty string', () => {
		expect(readPDFHexString(encodeASCIIBytes('<4 1\n42>'), 0)).toStrictEqual([
			Uint8Array.of(0x41, 0x42),
			8,
		])
		expect(readPDFHexString(encodeASCIIBytes('<>'), 0)).toStrictEqual([new Uint8Array(0), 2])
	})
})

describe('readPDFValue', () => {
	it('reads names, strings, arrays, booleans, null, and references inside a dictionary', () => {
		const sample = encodeASCIIBytes(
			'<< /Name /A#20B /Lit (hi\\050!\\051) /Hex <41424> /Arr [1 -2.5 true null 3 0 R] >>',
		)
		const parsed = readPDFValue(sample)
		expect(parsed).toBeDefined()
		const map = asPDFMap(parsed?.[0])
		expect(map.get('Name')).toStrictEqual({ category: 'name', value: 'A B' })
		expect(map.get('Lit')).toStrictEqual(new Uint8Array([104, 105, 40, 33, 41]))
		expect(map.get('Hex')).toStrictEqual(new Uint8Array([0x41, 0x42, 0x40]))
		expect(map.get('Arr')).toStrictEqual([
			1,
			-2.5,
			true,
			null,
			{ category: 'reference', id: 3, generation: 0 },
		])
	})

	it('refuses nesting past the depth cap with LIMIT and answers undefined on truncation', () => {
		expect(captureThrown(() => readPDFValue(encodeASCIIBytes('[[[1]]]'), 0, 1))).toMatchObject({
			code: 'LIMIT',
		})
		expect(readPDFValue(encodeASCIIBytes('[1 2'))).toBeUndefined()
	})

	it('reads numbers, keeps an object number that is not followed by a reference, and answers undefined at the end', () => {
		expect(readPDFValue(encodeASCIIBytes('42'))).toStrictEqual([42, 2])
		expect(readPDFValue(encodeASCIIBytes('-7'))).toStrictEqual([-7, 2])
		expect(readPDFValue(encodeASCIIBytes('.5'))).toStrictEqual([0.5, 2])
		expect(readPDFValue(encodeASCIIBytes('12 0 obj'))).toStrictEqual([12, 2])
		expect(readPDFValue(encodeASCIIBytes('false'))).toStrictEqual([false, 5])
		expect(readPDFValue(encodeASCIIBytes('   '))).toBeUndefined()
		expect(readPDFValue(encodeASCIIBytes('7'), 5)).toBeUndefined()
	})

	it('reads a nested dictionary and answers undefined for an unclosed dictionary', () => {
		const parsed = readPDFValue(encodeASCIIBytes('<< /Inner << /K [1] >> >>'))
		const inner = asPDFMap(asPDFMap(parsed?.[0]).get('Inner'))
		expect(inner.get('K')).toStrictEqual([1])
		expect(readPDFValue(encodeASCIIBytes('<< /A 1'))).toBeUndefined()
		expect(readPDFValue(encodeASCIIBytes('<< /A'))).toBeUndefined()
	})

	it('refuses a non-name dictionary key and an unknown keyword with FORMAT', () => {
		expect(captureThrown(() => readPDFValue(encodeASCIIBytes('<< 1 2 >>')))).toMatchObject({
			code: 'FORMAT',
			message: expect.stringContaining('Expected PDF name key'),
		})
		expect(captureThrown(() => readPDFValue(encodeASCIIBytes('endobj')))).toMatchObject({
			code: 'FORMAT',
			message: expect.stringContaining('Unexpected PDF token "endobj"'),
		})
	})

	it('reads a 50 000 element array and a 5 000 entry dictionary without recursing per element', () => {
		const array = readPDFValue(encodeASCIIBytes(`[${'1 '.repeat(50_000)}]`))?.[0]
		expect(isArray(array) ? array.length : 0).toBe(50_000)
		const entries = Array.from({ length: 5000 }, (_, key) => `/K${key} ${key}`).join(' ')
		expect(asPDFMap(readPDFValue(encodeASCIIBytes(`<< ${entries} >>`))?.[0]).size).toBe(5000)
	})
})

describe('readPDFIndirectObject', () => {
	it('reads a value object and a stream object with the stream data offset', () => {
		const plain = readPDFIndirectObject(encodeASCIIBytes('4 0 obj 42 endobj'))
		expect(plain).toMatchObject({ id: 4, generation: 0, value: 42, next: 17 })
		const text = '5 2 obj << /Length 3 >> stream\nabc\nendstream endobj'
		const stream = readPDFIndirectObject(encodeASCIIBytes(text))
		expect(stream?.id).toBe(5)
		expect(stream?.generation).toBe(2)
		expect(stream?.stream).toBe(text.indexOf('abc'))
	})

	it('answers undefined when the buffer ends early and throws FORMAT on a bad header or keyword', () => {
		expect(readPDFIndirectObject(encodeASCIIBytes('4 0 obj 42'))).toBeUndefined()
		expect(readPDFIndirectObject(encodeASCIIBytes('4 0'))).toBeUndefined()
		expect(
			captureThrown(() => readPDFIndirectObject(encodeASCIIBytes('x 0 obj 1 endobj'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => readPDFIndirectObject(encodeASCIIBytes('4 0 obj 42 endstream'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => readPDFIndirectObject(encodeASCIIBytes('5 0 obj << >> streamX'))),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('readPDFXRefTable', () => {
	it('reads subsections of in-use and free entries and the trailer dictionary', () => {
		const text =
			'xref\n0 2\n0000000000 65535 f \n0000000015 00000 n \n7 1\n0000000099 00002 n \ntrailer\n<< /Size 8 >>'
		const parsed = readPDFXRefTable(encodeASCIIBytes(text))
		expect(parsed?.entries.get(0)).toStrictEqual({ category: 'free', next: 0, generation: 65535 })
		expect(parsed?.entries.get(1)).toStrictEqual({ category: 'inuse', offset: 15, generation: 0 })
		expect(parsed?.entries.get(7)).toStrictEqual({ category: 'inuse', offset: 99, generation: 2 })
		expect(parsed?.trailer.get('Size')).toBe(8)
	})

	it('walks thousands of subsections without recursing per subsection', () => {
		const body = Array.from({ length: 5000 }, (_, id) => `${id} 1\n0000000010 00000 n \n`).join('')
		const parsed = readPDFXRefTable(encodeASCIIBytes(`xref\n${body}trailer\n<< /Size 5000 >>`))
		expect(parsed?.entries.size).toBe(5000)
	})

	it('answers undefined when truncated and throws FORMAT on a bad header, entry flag, or trailer', () => {
		expect(readPDFXRefTable(encodeASCIIBytes('xref\n0 2\n0000000000 65535 f \n'))).toBeUndefined()
		expect(readPDFXRefTable(encodeASCIIBytes('xref\n0 1\n0000000000 65535 f \n'))).toBeUndefined()
		expect(captureThrown(() => readPDFXRefTable(encodeASCIIBytes('table')))).toMatchObject({
			code: 'FORMAT',
		})
		expect(
			captureThrown(() => readPDFXRefTable(encodeASCIIBytes('xref\n0 1\n0000000000 65535 x \n'))),
		).toMatchObject({ code: 'FORMAT' })
		expect(
			captureThrown(() => readPDFXRefTable(encodeASCIIBytes('xref\n0 0\ntrailer\n[1]'))),
		).toMatchObject({ code: 'FORMAT' })
	})

	it('refuses classic xref tables past the XRef entry limit with LIMIT', () => {
		const overLimit = 1_000_001
		const body = '0000000010 00000 n \n'.repeat(overLimit)
		expect(
			captureThrown(() =>
				readPDFXRefTable(
					encodeASCIIBytes(`xref\n0 ${overLimit}\n${body}trailer\n<< /Size ${overLimit} >>`),
				),
			),
		).toMatchObject({ code: 'LIMIT' })
	})
})

describe('readPDFXRefStreamEntries', () => {
	it('reads free, in-use, and compressed entries by the /W widths', () => {
		const dictionary = new Map<string, PDFObject>([
			['W', [1, 2, 1]],
			['Size', 3],
		])
		const entries = readPDFXRefStreamEntries(
			dictionary,
			Uint8Array.of(1, 0, 15, 0, 0, 0, 0, 255, 2, 0, 5, 3),
		)
		expect(entries.get(0)).toStrictEqual({ category: 'inuse', offset: 15, generation: 0 })
		expect(entries.get(1)).toStrictEqual({ category: 'free', next: 0, generation: 255 })
		expect(entries.get(2)).toStrictEqual({ category: 'compressed', stream: 5, index: 3 })
	})

	it('honors /Index and refuses bad /W, /Index, and short data with FORMAT', () => {
		const indexed = new Map<string, PDFObject>([
			['W', [1, 1, 0]],
			['Size', 20],
			['Index', [10, 1]],
		])
		expect(readPDFXRefStreamEntries(indexed, Uint8Array.of(1, 9)).get(10)).toStrictEqual({
			category: 'inuse',
			offset: 9,
			generation: 0,
		})
		const noWidths = new Map<string, PDFObject>([['Size', 1]])
		expect(
			captureThrown(() => readPDFXRefStreamEntries(noWidths, new Uint8Array(0))),
		).toMatchObject({
			code: 'FORMAT',
		})
		const odd = new Map<string, PDFObject>([
			['W', [1, 1, 0]],
			['Size', 3],
			['Index', [1]],
		])
		expect(captureThrown(() => readPDFXRefStreamEntries(odd, new Uint8Array(0)))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => readPDFXRefStreamEntries(indexed, Uint8Array.of(1)))).toMatchObject({
			code: 'FORMAT',
		})
	})

	it('refuses /XRef streams past the XRef entry limit with LIMIT', () => {
		const overLimit = 1_000_001
		const dictionary = new Map<string, PDFObject>([
			['W', [1, 0, 0]],
			['Size', overLimit],
		])
		const payload = new Uint8Array(overLimit).fill(1)
		expect(captureThrown(() => readPDFXRefStreamEntries(dictionary, payload))).toMatchObject({
			code: 'LIMIT',
		})
	})
})

describe('readPDFObjectStreamSlices', () => {
	it('slices each embedded object by its header offset', () => {
		const slices = readPDFObjectStreamSlices(encodeASCIIBytes('10 0 11 5 true false'), 2, 10)
		expect(new TextDecoder().decode(slices.get(10))).toBe('true ')
		expect(new TextDecoder().decode(slices.get(11))).toBe('false')
	})

	it('refuses bad bounds, short headers, and non-integer entries with FORMAT', () => {
		const bytes = encodeASCIIBytes('10 0 11 5 true false')
		expect(captureThrown(() => readPDFObjectStreamSlices(bytes, 2, 999))).toMatchObject({
			code: 'FORMAT',
		})
		expect(captureThrown(() => readPDFObjectStreamSlices(bytes, 9, 10))).toMatchObject({
			code: 'FORMAT',
		})
		expect(
			captureThrown(() => readPDFObjectStreamSlices(encodeASCIIBytes('1 0'), 2, 3)),
		).toMatchObject({ code: 'FORMAT', context: { index: 1, count: 2 } })
		expect(
			captureThrown(() => readPDFObjectStreamSlices(encodeASCIIBytes('a b'), 1, 3)),
		).toMatchObject({ code: 'FORMAT' })
	})
})

describe('decodePDFHexBytes', () => {
	it('pairs hex digits, skips every other byte, and drops a trailing odd digit', () => {
		expect(decodePDFHexBytes(encodeASCIIBytes('41 42\n4'))).toStrictEqual(Uint8Array.of(65, 66))
		expect(decodePDFHexBytes(encodeASCIIBytes('zz'))).toStrictEqual(new Uint8Array(0))
	})
})

describe('decodePDFToUnicodeHex and readPDFToUnicodeCMap', () => {
	it('decodes UTF-16BE hex units and a single short value', () => {
		expect(decodePDFToUnicodeHex('00480069')).toBe('Hi')
		expect(decodePDFToUnicodeHex('41')).toBe('A')
		expect(decodePDFToUnicodeHex('')).toBe('')
	})

	it('maps bfchar pairs and both bfrange forms', () => {
		const text = [
			'beginbfchar',
			'<01> <0041>',
			'endbfchar',
			'beginbfrange',
			'<10> <12> <0061>',
			'<20> <21> [<0058> <0059>]',
			'endbfrange',
		].join('\n')
		const map = readPDFToUnicodeCMap(encodeASCIIBytes(text))
		expect(map.get(1)).toBe('A')
		expect([map.get(0x10), map.get(0x11), map.get(0x12)]).toStrictEqual(['a', 'b', 'c'])
		expect([map.get(0x20), map.get(0x21)]).toStrictEqual(['X', 'Y'])
		expect(readPDFToUnicodeCMap(new Uint8Array(0)).size).toBe(0)
	})

	it('decodes a run of units longer than any call argument limit without overflowing the stack', () => {
		const units = 1_000_000
		const decoded = decodePDFToUnicodeHex('0041'.repeat(units))
		expect(decoded).toHaveLength(units)
		expect(decoded.startsWith('AAAA')).toBe(true)
		expect(decoded.endsWith('AAAA')).toBe(true)
	})

	it('maps a bfrange whose destination is a UTF-16BE surrogate pair', () => {
		const map = readPDFToUnicodeCMap(
			encodeASCIIBytes('beginbfrange\n<0001> <0003> <D83DDE00>\nendbfrange'),
		)
		expect([map.get(1), map.get(2), map.get(3)]).toStrictEqual([
			'\u{1F600}',
			'\u{1F601}',
			'\u{1F602}',
		])
	})

	it('stops a bfrange at the last code point instead of throwing a RangeError', () => {
		const map = readPDFToUnicodeCMap(
			encodeASCIIBytes('beginbfrange\n<01> <05> <DBFFDFFE>\nendbfrange'),
		)
		expect([...map.keys()]).toStrictEqual([1, 2])
		expect(map.get(2)).toBe('\u{10FFFF}')
	})

	it('maps a bfrange whose destination is a multi-unit ligature by advancing its final unit', () => {
		const map = readPDFToUnicodeCMap(
			encodeASCIIBytes('beginbfrange\n<10> <12> <00660069>\nendbfrange'),
		)
		expect([map.get(0x10), map.get(0x11), map.get(0x12)]).toStrictEqual(['fi', 'fj', 'fk'])
	})

	it('maps a bfrange destination array that spans several lines and several entries per line', () => {
		const text = [
			'beginbfrange',
			'<20> <23> [<0058>',
			'<0059> <005A>',
			'<00660069>]',
			'<30> <31> <0061> <40> <41> [<0041> <0042>]',
			'endbfrange',
		].join('\n')
		const map = readPDFToUnicodeCMap(encodeASCIIBytes(text))
		expect([0x20, 0x21, 0x22, 0x23].map((code) => map.get(code))).toStrictEqual([
			'X',
			'Y',
			'Z',
			'fi',
		])
		expect([0x30, 0x31].map((code) => map.get(code))).toStrictEqual(['a', 'b'])
		expect([0x40, 0x41].map((code) => map.get(code))).toStrictEqual(['A', 'B'])
	})

	it('maps several bfchar pairs written on one line and ignores other sections', () => {
		const text = [
			'begincodespacerange <00> <FF> endcodespacerange',
			'beginbfchar <01> <0041> <02> <0042> endbfchar',
			'<03> <0043>',
		].join('\n')
		const map = readPDFToUnicodeCMap(encodeASCIIBytes(text))
		expect([...map]).toStrictEqual([
			[1, 'A'],
			[2, 'B'],
		])
	})

	it('refuses a CMap that maps more codes than the cap with LIMIT', () => {
		const ranges = Array.from(
			{ length: Math.ceil(PDF_CMAP_ENTRY_LIMIT / 65_536) + 1 },
			(_, index) => `<${(index + 1).toString(16)}0000> <${(index + 1).toString(16)}FFFF> <0000>`,
		)
		const bomb = encodeASCIIBytes(`beginbfrange\n${ranges.join('\n')}\nendbfrange`)
		expect(captureThrown(() => readPDFToUnicodeCMap(bomb))).toMatchObject({ code: 'LIMIT' })
	})

	it('refuses a CMap with more tokens than any legitimate map needs with LIMIT', () => {
		const flood = encodeASCIIBytes(`beginbfchar ${'<1> '.repeat(PDF_CMAP_ENTRY_LIMIT * 3 + 1)}`)
		expect(captureThrown(() => readPDFToUnicodeCMap(flood))).toMatchObject({ code: 'LIMIT' })
	})

	it('scans an unterminated array and unterminated hex string in linear time', () => {
		const map = readPDFToUnicodeCMap(
			encodeASCIIBytes(`beginbfrange\n<1> <2> [<41> ${'<'.repeat(50_000)}`),
		)
		expect(map.get(1)).toBe('A')
	})
})

describe('offsetPDFToUnicodeHex', () => {
	it('advances a single-unit destination and refuses a result past the 16-bit range', () => {
		expect(offsetPDFToUnicodeHex('0061', 2)).toBe('c')
		expect(offsetPDFToUnicodeHex('41', 1)).toBe('B')
		expect(offsetPDFToUnicodeHex('FFFE', 1)).toBe('￿')
		expect(offsetPDFToUnicodeHex('FFFF', 1)).toBeUndefined()
		expect(offsetPDFToUnicodeHex('', 0)).toBeUndefined()
	})

	it('advances a surrogate pair as one code point and refuses a result past U+10FFFF', () => {
		expect(offsetPDFToUnicodeHex('D83DDE00', 0)).toBe('\u{1F600}')
		expect(offsetPDFToUnicodeHex('D83DDE00', 1)).toBe('\u{1F601}')
		expect(offsetPDFToUnicodeHex('DBFFDFFF', 0)).toBe('\u{10FFFF}')
		expect(offsetPDFToUnicodeHex('DBFFDFFF', 1)).toBeUndefined()
	})

	it('advances only the final unit of a multi-unit ligature destination', () => {
		expect(offsetPDFToUnicodeHex('00660069', 0)).toBe('fi')
		expect(offsetPDFToUnicodeHex('00660069', 1)).toBe('fj')
		expect(offsetPDFToUnicodeHex('006600FFFFFF', 1)).toBeUndefined()
	})
})

describe('readPDFCFFIndex, readPDFCFFReal, readPDFCFFDictionary, and resolvePDFCFFString', () => {
	it('reads an INDEX into item slices and refuses truncated or malformed structures', () => {
		const parsed = readPDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 3, 65, 66), 0)
		expect(parsed?.[0]).toStrictEqual([Uint8Array.of(65, 66)])
		expect(parsed?.[1]).toBe(7)
		expect(readPDFCFFIndex(Uint8Array.of(0, 0), 0)).toStrictEqual([[], 2])
		expect(readPDFCFFIndex(Uint8Array.of(0), 0)).toBeUndefined()
		expect(readPDFCFFIndex(Uint8Array.of(0, 1, 9, 1, 3), 0)).toBeUndefined()
		expect(readPDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 9, 65), 0)).toBeUndefined()
	})

	it('reads a binary-coded real and falls back to zero for unreadable digits', () => {
		expect(readPDFCFFReal(Uint8Array.of(0x1e, 0x0a, 0x20, 0x5f), 0)).toStrictEqual([0.205, 4])
		expect(readPDFCFFReal(Uint8Array.of(0x1e, 0xff), 0)).toStrictEqual([0, 2])
	})

	it('reads operands for one-byte, two-byte, and wide operators', () => {
		const dictionary = readPDFCFFDictionary(
			Uint8Array.of(139, 17, 28, 0xff, 0xfe, 247, 10, 12, 7, 29, 0, 1, 0, 0, 30, 0x1a, 0x5f, 15),
		)
		expect(dictionary.get(17)).toStrictEqual([0])
		expect(dictionary.get((12 << 8) | 7)).toStrictEqual([-2, 118])
		expect(dictionary.get(15)).toStrictEqual([65_536, 1.5])
		expect(readPDFCFFDictionary(new Uint8Array(0)).size).toBe(0)
	})

	it('names standard and custom strings and falls back to .notdef', () => {
		expect(resolvePDFCFFString(1, [])).toBe('space')
		expect(resolvePDFCFFString(391, ['Custom'])).toBe('Custom')
		expect(resolvePDFCFFString(9999, [])).toBe('.notdef')
	})
})

describe('readPDFContentArray, readPDFInlineImage, and readPDFContentTokens', () => {
	it('reads an array of strings, names, numbers, and nested arrays and refuses an unclosed one', () => {
		const parsed = readPDFContentArray(encodeASCIIBytes('[(A) -20 <42> /N [1]]'), 0)
		expect(parsed?.[0]).toMatchObject({ category: 'array' })
		expect(parsed?.[0]).toHaveProperty('value.length', 5)
		expect(readPDFContentArray(encodeASCIIBytes('[(A) 1'), 0)).toBeUndefined()
	})

	it('reads an inline image with abbreviated keys expanded and refuses a block without ID', () => {
		const bytes = encodeASCIIBytes('/W 1 /H 1 /CS /G /F [/Fl] ID \u0000 EI Q')
		const parsed = readPDFInlineImage(bytes, 0)
		const token = parsed?.[0]
		expect(token?.category).toBe('image')
		const dictionary = asPDFMap(
			token !== undefined && 'dictionary' in token ? token.dictionary : undefined,
		)
		expect(dictionary.get('Width')).toBe(1)
		expect(dictionary.get('ColorSpace')).toStrictEqual({ category: 'name', value: 'DeviceGray' })
		expect(dictionary.get('Filter')).toStrictEqual([{ category: 'name', value: 'FlateDecode' }])
		expect(readPDFInlineImage(encodeASCIIBytes('/W 1 /H 1'), 0)).toBeUndefined()
	})

	it('tokenizes operators, numbers, names, strings, dictionaries, and inline images in order', () => {
		const stream =
			'1 0 0 rg /F1 12 Tf (Hi) Tj <4142> Tj /OC << /A 1 >> BDC [1 2] TJ BI /W 1 ID x EI'
		const categories = readPDFContentTokens(encodeASCIIBytes(stream)).map((t) => t.category)
		expect(categories).toStrictEqual([
			'number',
			'number',
			'number',
			'operator',
			'name',
			'number',
			'operator',
			'bytes',
			'operator',
			'bytes',
			'operator',
			'name',
			'dictionary',
			'operator',
			'array',
			'operator',
			'image',
		])
	})

	it('stops at a truncated string and tokenizes a long operand run without recursing', () => {
		expect(readPDFContentTokens(encodeASCIIBytes('1 (open')).map((t) => t.category)).toStrictEqual([
			'number',
		])
		const run = `${'7 '.repeat(20_000)}re`
		expect(readPDFContentTokens(encodeASCIIBytes(run))).toHaveLength(20_001)
	})

	it('reads a 50 000 number array and refuses arrays nested past 16 levels without recursing deeply', () => {
		const flat = readPDFContentArray(encodeASCIIBytes(`[${'1 '.repeat(50_000)}]`), 0)
		expect(flat?.[0]).toHaveProperty('value.length', 50_000)
		const shallow = `${'['.repeat(16)}${']'.repeat(16)}`
		expect(readPDFContentArray(encodeASCIIBytes(shallow), 0)).toBeDefined()
		const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`
		expect(readPDFContentArray(encodeASCIIBytes(deep), 0)).toBeUndefined()
		expect(readPDFContentTokens(encodeASCIIBytes(`${deep} 1 g`))).toHaveLength(0)
	})

	it('parses signed integers, decimals, long digits, non-numeric operators, and varied operator lengths', () => {
		const stream =
			'0 -0 +42 -17 .5 5. +.25 -.75 123456789012345678 + - . +. -. 1..2 1e5 q cm BDC true false endobj longoperator >> ]'
		const tokens = readPDFContentTokens(encodeASCIIBytes(stream))
		expect(tokens).toStrictEqual([
			{ category: 'number', value: 0 },
			{ category: 'number', value: -0 },
			{ category: 'number', value: 42 },
			{ category: 'number', value: -17 },
			{ category: 'number', value: 0.5 },
			{ category: 'number', value: 5 },
			{ category: 'number', value: 0.25 },
			{ category: 'number', value: -0.75 },
			{ category: 'number', value: 123456789012345680 },
			{ category: 'operator', value: '+' },
			{ category: 'operator', value: '-' },
			{ category: 'operator', value: '.' },
			{ category: 'operator', value: '+.' },
			{ category: 'operator', value: '-.' },
			{ category: 'operator', value: '1..2' },
			{ category: 'operator', value: '1e5' },
			{ category: 'operator', value: 'q' },
			{ category: 'operator', value: 'cm' },
			{ category: 'operator', value: 'BDC' },
			{ category: 'operator', value: 'true' },
			{ category: 'operator', value: 'false' },
			{ category: 'operator', value: 'endobj' },
			{ category: 'operator', value: 'longoperator' },
			{ category: 'operator', value: '>>' },
			{ category: 'operator', value: ']' },
		])
	})
})

describe('readPDFDecodePolicy', () => {
	it('keeps only the numeric predictor and LZW entries', () => {
		const parameters = readPDFDecodePolicy(
			new Map<string, PDFObject>([
				['Predictor', 12],
				['Colors', 3],
				['BitsPerComponent', 8],
				['Columns', 4],
				['EarlyChange', 0],
				['Other', 9],
			]),
		)
		expect(parameters).toStrictEqual({
			predictor: 12,
			colors: 3,
			bitsPerComponent: 8,
			columns: 4,
			earlyChange: 0,
		})
		expect(
			readPDFDecodePolicy(
				new Map<string, PDFObject>([['Predictor', { category: 'name', value: 'x' }]]),
			),
		).toStrictEqual({})
	})

	it('returns undefined for an absent or null entry and refuses a non-dictionary with FORMAT', () => {
		expect(readPDFDecodePolicy(undefined)).toBeUndefined()
		expect(readPDFDecodePolicy(null)).toBeUndefined()
		expect(captureThrown(() => readPDFDecodePolicy(5))).toMatchObject({ code: 'FORMAT' })
	})
})

describe('resolvePDFColorSpace', () => {
	const none = new Map<string, PDFObject>()

	it('maps device and calibrated names and falls back to RGB for an unknown or absent value', () => {
		expect(resolvePDFColorSpace({ category: 'name', value: 'DeviceGray' })).toStrictEqual({
			category: 'gray',
		})
		expect(resolvePDFColorSpace({ category: 'name', value: 'G' })).toStrictEqual({
			category: 'gray',
		})
		expect(resolvePDFColorSpace({ category: 'name', value: 'DeviceCMYK' })).toStrictEqual({
			category: 'cmyk',
		})
		expect(resolvePDFColorSpace({ category: 'name', value: 'DeviceRGB' })).toStrictEqual({
			category: 'rgb',
		})
		expect(resolvePDFColorSpace(undefined)).toStrictEqual({ category: 'rgb' })
	})

	it('reads an ICCBased component count or alternate and defaults to RGB', () => {
		const profiles: ReadonlyArray<ReadonlyArray<readonly [string, PDFObject]>> = [
			[['N', 1]],
			[['N', 4]],
			[['Alternate', { category: 'name', value: 'DeviceCMYK' }]],
		]
		const spaces = profiles.map((entries) =>
			resolvePDFColorSpace([
				{ category: 'name', value: 'ICCBased' },
				{ category: 'stream', dictionary: new Map(entries), raw: new Uint8Array(0) },
			]),
		)
		expect(spaces).toStrictEqual([{ category: 'gray' }, { category: 'cmyk' }, { category: 'cmyk' }])
		expect(resolvePDFColorSpace([{ category: 'name', value: 'ICCBased' }])).toStrictEqual({
			category: 'rgb',
		})
		expect(resolvePDFColorSpace([{ category: 'name', value: 'CalGray' }, none])).toStrictEqual({
			category: 'gray',
		})
	})

	it('reads an Indexed lookup from bytes or a decoded stream and clamps hival', () => {
		const head = { category: 'name', value: 'Indexed' } as const
		const base = { category: 'name', value: 'DeviceRGB' } as const
		expect(resolvePDFColorSpace([head, base, 1, Uint8Array.of(1, 2, 3, 4, 5, 6)])).toStrictEqual({
			category: 'indexed',
			base: { category: 'rgb' },
			hival: 1,
			lookup: Uint8Array.of(1, 2, 3, 4, 5, 6),
		})
		const stream = { category: 'stream', dictionary: none, raw: Uint8Array.of(9) } as const
		expect(
			resolvePDFColorSpace([head, base, 999, stream], () => Uint8Array.of(7, 8, 9)),
		).toMatchObject({ hival: 255, lookup: Uint8Array.of(7, 8, 9) })
		expect(resolvePDFColorSpace([head, base, 1, stream])).toMatchObject({
			lookup: new Uint8Array(0),
		})
	})

	it('reads a Separation or DeviceN alternate space', () => {
		expect(
			resolvePDFColorSpace([
				{ category: 'name', value: 'Separation' },
				{ category: 'name', value: 'Spot' },
				{ category: 'name', value: 'DeviceGray' },
			]),
		).toStrictEqual({ category: 'gray' })
	})
})

describe('extractPDFCFFFont, extractPDFTrueTypeFont, and extractPDFType1Font', () => {
	it('extracts a CFF table into charstrings, charset names, and the default font matrix', () => {
		const font = extractPDFCFFFont(buildMinimalCFFFont())
		expect(font?.charStrings).toHaveLength(2)
		expect(font?.gids.name.get('A')).toBe(1)
		expect(font?.fontMatrix).toStrictEqual([0.001, 0, 0, 0.001, 0, 0])
	})

	it('refuses a CFF table that is too short or whose index is truncated', () => {
		expect(extractPDFCFFFont(new Uint8Array(0))).toBeUndefined()
		expect(extractPDFCFFFont(Uint8Array.of(1, 0, 4, 1, 0))).toBeUndefined()
	})

	it('extracts an SFNT into its glyph count and Unicode cmap', () => {
		const font = extractPDFTrueTypeFont(buildMinimalTrueTypeSFNT())
		expect([font?.unitsPerEm, font?.count]).toStrictEqual([1000, 2])
		expect(font?.gids.unicode.get(65)).toBe(1)
		expect(font?.cff).toBeUndefined()
	})

	it('refuses an SFNT that is too short or whose table directory runs past the end', () => {
		expect(extractPDFTrueTypeFont(new Uint8Array(11))).toBeUndefined()
		expect(
			extractPDFTrueTypeFont(Uint8Array.of(0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0)),
		).toBeUndefined()
	})

	it('extracts a hex-encoded Type 1 program into its subroutine, glyph, encoding, and matrix', () => {
		const font = extractPDFType1Font(encodeASCIIBytes(`${TYPE1_HEAD}${TYPE1_EEXEC}`))
		expect(font?.lenIV).toBe(4)
		expect(font?.encoding.get(65)).toBe('A')
		expect(font?.fontMatrix).toStrictEqual([0.001, 0, 0, 0.001, 0, 0])
		expect(font?.subroutines[0]).toStrictEqual(Uint8Array.of(239, 139, 5, 11))
		expect(font?.charStrings.get('A')).toStrictEqual(
			Uint8Array.of(239, 139, 21, 139, 10, 139, 239, 5, 14),
		)
	})

	it('refuses a Type 1 program that is too short or has no eexec section', () => {
		expect(extractPDFType1Font(encodeASCIIBytes('%!short'))).toBeUndefined()
		expect(
			extractPDFType1Font(encodeASCIIBytes('%!PS-AdobeFont-1.0: No Section Here\n')),
		).toBeUndefined()
	})
})

describe('extractPDFCIDWidths', () => {
	it('reads consecutive width arrays and ranges in one /W array', () => {
		const widths = extractPDFCIDWidths([1, [500, 600], 10, 12, 250])
		expect([...widths]).toStrictEqual([
			[1, 500],
			[2, 600],
			[10, 250],
			[11, 250],
			[12, 250],
		])
	})

	it('uses the number before an array, skips non-numeric entries, and refuses a non-array', () => {
		expect([...extractPDFCIDWidths([1, 2, [700]])]).toStrictEqual([[2, 700]])
		expect([
			...extractPDFCIDWidths([
				{ category: 'name', value: 'X' },
				5,
				[{ category: 'name', value: 'Y' }, 300],
			]),
		]).toStrictEqual([[6, 300]])
		expect(extractPDFCIDWidths(null).size).toBe(0)
		expect(extractPDFCIDWidths(42).size).toBe(0)
	})

	it('caps a range at 65 536 CIDs and gives an inverted range none', () => {
		expect(extractPDFCIDWidths([0, 1_000_000, 500]).size).toBe(65_536)
		expect(extractPDFCIDWidths([10, 5, 500]).size).toBe(0)
	})

	it('reads a range ahead of an array and keeps the numbers a run leaves for the array', () => {
		expect([...extractPDFCIDWidths([1, 2, 3, 4, [700, 800]])]).toStrictEqual([
			[1, 3],
			[2, 3],
			[4, 700],
			[5, 800],
		])
		expect([...extractPDFCIDWidths([1, 2, 3, [700]])]).toStrictEqual([
			[1, 3],
			[2, 3],
		])
		expect([...extractPDFCIDWidths([[700], 5, 6, 7, 9])]).toStrictEqual([
			[5, 7],
			[6, 7],
		])
	})
})

describe('readPDFName', () => {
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
})

describe('readPDFObject', () => {
	it('resolves a reference, keeps a direct value, and answers null for absence', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const stream = await readPDFObject(document, { category: 'reference', id: 12, generation: 0 })
		expect(stream !== null && typeof stream === 'object' && 'category' in stream).toBe(true)
		expect(await readPDFObject(document, 42)).toBe(42)
		expect(await readPDFObject(document, undefined)).toBeNull()
		expect(await readPDFObject(document, null)).toBeNull()
	})
})

describe('resolvePDFFontEncoding', () => {
	it('defaults to WinAnsiEncoding and reads the MacRoman and Standard base encodings', () => {
		const winAnsi = resolvePDFFontEncoding(undefined)
		expect(winAnsi.unicodes.get(65)).toBe(65)
		expect(winAnsi.unicodes.get(0x80)).toBe(0x20ac)
		expect(winAnsi.names.size).toBe(0)
		const macRoman = resolvePDFFontEncoding({ category: 'name', value: 'MacRomanEncoding' })
		expect(macRoman.unicodes.get(0x80)).toBe(0xc4)
		const standard = resolvePDFFontEncoding({ category: 'name', value: 'StandardEncoding' })
		expect(standard.names.get(65)).toBe('A')
		expect(standard.unicodes.get(39)).toBe(0x2019)
	})

	it('uses the program encoding without a base name and no WinAnsi table beside it', () => {
		const encoding = resolvePDFFontEncoding(undefined, new Map([[65, 'B']]))
		expect(encoding.names.get(65)).toBe('B')
		expect(encoding.unicodes.get(65)).toBe(66)
		expect(encoding.unicodes.has(67)).toBe(false)
	})

	it('starts an /Encoding dictionary without /BaseEncoding from WinAnsiEncoding', () => {
		const bare = resolvePDFFontEncoding(new Map<string, PDFObject>())
		expect(bare.unicodes.get(66)).toBe(66)
		expect(bare.unicodes.get(0x80)).toBe(0x20ac)
		const differences = resolvePDFFontEncoding(
			new Map<string, PDFObject>([['Differences', [65, { category: 'name', value: 'Euro' }]]]),
		)
		expect(differences.unicodes.get(65)).toBe(0x20ac)
		expect(differences.unicodes.get(66)).toBe(66)
		expect(differences.names.get(65)).toBe('Euro')
		const embedded = resolvePDFFontEncoding(
			new Map<string, PDFObject>([['Differences', [65, { category: 'name', value: 'Euro' }]]]),
			new Map([[66, 'C']]),
		)
		expect(embedded.unicodes.get(66)).toBe(67)
		expect(embedded.unicodes.has(67)).toBe(false)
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
		expect(encoding.unicodes.get(65)).toBe(0x20ac)
		expect(encoding.names.get(66)).toBe('g9')
		expect(encoding.unicodes.has(66)).toBe(false)
		expect(encoding.unicodes.get(67)).toBe(67)
		expect(encoding.names.has(300)).toBe(false)
		expect(encoding.names.has(-5)).toBe(false)
		expect(encoding.unicodes.get(1)).toBe(0x31)
	})
})

describe('PDF font and resource readers', () => {
	it('reads a simple font with /Widths, /Differences, and the Standard-14 width fallback', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const dictionary = await readPDFObject(document, {
			category: 'reference',
			id: 4,
			generation: 0,
		})
		if (!isPDFDictionary(dictionary)) throw new Error('Font 4 is no dictionary.')
		const font = await readPDFFont(document, dictionary, (bytes) => new PDFFontProgram(bytes))
		expect(font.composite).toBe(false)
		expect(font.widths.missing).toBe(500)
		expect([...font.widths.codes]).toStrictEqual([
			[65, 700],
			[66, 650],
		])
		expect(font.encoding.unicodes.get(65)).toBe(0x20ac)
		expect(font.encoding.unicodes.has(66)).toBe(false)
		expect(font.encoding.names.has(300)).toBe(false)
		expect(font.widths.standard?.get(65)).toBe(667)
		expect(font.program).toBeUndefined()
	})

	it('reads an embedded TrueType program and a composite font with /W, /ToUnicode, and /CIDToGIDMap', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const trueType = await readPDFObject(document, { category: 'reference', id: 5, generation: 0 })
		const composite = await readPDFObject(document, {
			category: 'reference',
			id: 6,
			generation: 0,
		})
		if (!isPDFDictionary(trueType) || !isPDFDictionary(composite)) {
			throw new Error('Fonts are no dictionaries.')
		}
		const embedded = await readPDFFont(document, trueType, (bytes) => new PDFFontProgram(bytes))
		expect(embedded.program).toBeInstanceOf(PDFFontProgram)
		expect(embedded.widths.missing).toBe(333)
		const wide = await readPDFFont(document, composite, (bytes) => new PDFFontProgram(bytes))
		expect(wide.composite).toBe(true)
		expect(wide.widths.missing).toBe(900)
		expect(wide.widths.codes.get(1)).toBe(450)
		expect(wide.toUnicode?.get(1)).toBe('H')
		expect(wide.cidToGID).toStrictEqual(Uint8Array.of(0, 0, 0, 5))
		const orphan = await readPDFFont(
			document,
			new Map<string, PDFObject>([['Subtype', { category: 'name', value: 'Type0' }]]),
			(bytes) => new PDFFontProgram(bytes),
		)
		expect(orphan.composite).toBe(true)
		expect(orphan.widths.missing).toBe(1000)
		expect(orphan.widths.codes.size).toBe(0)
	})

	it('skips a program the loader refuses as UNSUPPORTED and rethrows any other refusal', async () => {
		const document = await createPDFDocument(FONT_PDF)
		const descriptor = await readPDFObject(document, {
			category: 'reference',
			id: 13,
			generation: 0,
		})
		if (!isPDFDictionary(descriptor)) throw new Error('Descriptor 13 is no dictionary.')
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
		const resources = await readPDFObject(document, {
			category: 'reference',
			id: 16,
			generation: 0,
		})
		if (!isPDFDictionary(resources)) throw new Error('Resources 16 are no dictionary.')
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

	it('resolves indirect alternate color spaces and tint functions for Separation and DeviceN', async () => {
		const indirectSpotPdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources << /ColorSpace << /Spot [/Separation /SpotMagenta 4 0 R 5 0 R] /DevN [/DeviceN [/A /B] 4 0 R 6 0 R] >> >> >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('[/ICCBased 7 0 R]') },
				{
					id: 5,
					body: encodeASCIIBytes(
						'<< /FunctionType 2 /Domain 8 0 R /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>',
					),
				},
				buildPDFStreamObject(
					6,
					'/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1 0 1]',
					encodeASCIIBytes('{ 0 0 4 2 roll }'),
				),
				buildPDFStreamObject(7, '/N 4', Uint8Array.of(0)),
				{ id: 8, body: encodeASCIIBytes('[0 1]') },
			],
			1,
		)
		const document = await createPDFDocument(indirectSpotPdf)
		const resources = await (await document.page(0)).resources()
		const entries = await readPDFEntries(document, resources?.get('ColorSpace'))
		const spotSpace = await readPDFColorSpace(document, entries[0]?.[1])
		const devnSpace = await readPDFColorSpace(document, entries[1]?.[1])
		expect(colorToPDFRGB(spotSpace, [1])).toStrictEqual([255, 0, 255])
		expect(colorToPDFRGB(devnSpace, [1, 0.5])).toStrictEqual([128, 128, 0])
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
		expect([...bundle.states.keys()]).toStrictEqual(['G1'])
		expect([...bundle.spaces.keys()]).toStrictEqual(['CS1', 'CS2', 'CS3'])
		const empty = await readPDFResources(document, undefined, (bytes) => new PDFFontProgram(bytes))
		expect([empty.fonts.size, empty.xobjects.size, empty.spaces.size]).toStrictEqual([0, 0, 0])
	})

	it('adapts PDFRasterResult and PDFRasterStrip into @orkestrel/image Raster with zero byte copy', () => {
		const pixels = new Uint8Array(2 * 1 * 3).fill(120)
		const fromResult = pdfRasterToRaster({
			width: 2,
			height: 1,
			channels: 3,
			pixels,
			peak: 6,
			png: () => Promise.resolve(new Uint8Array(0)),
		})
		const strip: PDFRasterStrip = { y: 0, width: 2, height: 1, channels: 3, pixels, peak: 6 }
		const fromStrip = pdfRasterToRaster(strip)
		expect(fromResult.samples).toBe(pixels)
		expect(fromStrip.samples).toBe(pixels)
		expect(isRaster(fromResult)).toBe(true)
		expect(isRaster(fromStrip)).toBe(true)
	})
})

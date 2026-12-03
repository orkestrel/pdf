import type {
	PDFGridPreset,
	PDFLimitPolicy,
	PDFMatrix,
	PDFPageThreshold,
	PDFScanState,
	PDFTextLayoutOptions,
	PDFTextState,
} from './types.js'

/**
 * Lists the failure condition codes raised by {@link PDFError}.
 *
 * @example
 * ```ts
 * PDF_ERROR_CODES.includes('ENCRYPTED') // true
 * ```
 */
export const PDF_ERROR_CODES = Object.freeze([
	'FORMAT',
	'LIMIT',
	'CYCLE',
	'ENCRYPTED',
	'UNSUPPORTED',
	'ABORT',
	'SOURCE',
	'STATE',
] as const)

/**
 * Lists the operations a {@link PDFJob} can request: page count, raster, PNG, scan, text, and profile.
 *
 * @example
 * ```ts
 * PDF_JOB_OPERATIONS.includes('png') // true
 * ```
 */
export const PDF_JOB_OPERATIONS = Object.freeze([
	'count',
	'render',
	'png',
	'scan',
	'text',
	'profile',
] as const)

/**
 * Lists the {@link PDF_ERROR_CODES} members a job answers as a {@link PDFJobRefusal} value instead of throwing.
 *
 * @example
 * ```ts
 * PDF_JOB_REFUSAL_CODES.includes('ENCRYPTED') // true
 * PDF_JOB_REFUSAL_CODES.some((code) => code === 'ABORT') // false
 * ```
 */
export const PDF_JOB_REFUSAL_CODES = Object.freeze([
	'FORMAT',
	'LIMIT',
	'CYCLE',
	'ENCRYPTED',
	'UNSUPPORTED',
	'STATE',
] as const)

/**
 * Holds the message a {@link PDFError} with `ENCRYPTED` carries when a document names `/Encrypt`.
 *
 * @example
 * ```ts
 * PDF_ENCRYPTED_MESSAGE // 'Encrypted PDF documents are not supported.'
 * ```
 */
export const PDF_ENCRYPTED_MESSAGE = 'Encrypted PDF documents are not supported.'

/**
 * Bounds the milliseconds a worker host waits for an in-flight job to settle before it terminates the worker.
 *
 * @example
 * ```ts
 * PDF_WORKER_GRACE // 250
 * ```
 */
export const PDF_WORKER_GRACE = 250

/**
 * Bounds the array, dictionary, and stream nesting {@link isPDFObject} accepts.
 *
 * @example
 * ```ts
 * PDF_OBJECT_DEPTH_LIMIT // 64
 * ```
 */
export const PDF_OBJECT_DEPTH_LIMIT = 64

/**
 * Keys the global brand symbol attached to {@link PDFError} instances for cross-copy recognition.
 *
 * @example
 * ```ts
 * PDF_ERROR_BRAND === Symbol.for('@orkestrel/pdf.PDFError') // true
 * ```
 */
export const PDF_ERROR_BRAND: unique symbol = Symbol.for('@orkestrel/pdf.PDFError')

/**
 * Caps the maximum byte length requested in a single byte-source read operation.
 *
 * @example
 * ```ts
 * PDF_PIECE_LIMIT // 16777216
 * ```
 */
export const PDF_PIECE_LIMIT = 16_777_216

/**
 * Bounds the leading window scanned for the `%PDF-` file header signature.
 *
 * @example
 * ```ts
 * PDF_HEADER_SCAN_BYTES // 1024
 * ```
 */
export const PDF_HEADER_SCAN_BYTES = 1024

/**
 * Bounds the fast initial trailing window scanned from end-of-file for `startxref`.
 *
 * @example
 * ```ts
 * PDF_TAIL_INITIAL_BYTES // 2048
 * ```
 */
export const PDF_TAIL_INITIAL_BYTES = 2048

/**
 * Bounds the fallback trailing window scanned from end-of-file for `startxref` and `%%EOF`.
 *
 * @example
 * ```ts
 * PDF_TAIL_SCAN_BYTES // 65536
 * ```
 */
export const PDF_TAIL_SCAN_BYTES = 65_536

/**
 * Defines the initial window size in bytes fetched when reading an indirect object.
 *
 * @example
 * ```ts
 * PDF_OBJECT_WINDOW_BYTES // 1024
 * ```
 */
export const PDF_OBJECT_WINDOW_BYTES = 1024

/**
 * Defines the initial window size in bytes fetched when scanning a cross-reference section.
 *
 * @example
 * ```ts
 * PDF_XREF_WINDOW_BYTES // 4096
 * ```
 */
export const PDF_XREF_WINDOW_BYTES = 4096

/**
 * Caps the maximum number of decoded `/ObjStm` object streams kept in the document LRU cache.
 *
 * @example
 * ```ts
 * PDF_OBJECT_STREAM_CACHE_LIMIT // 32
 * ```
 */
export const PDF_OBJECT_STREAM_CACHE_LIMIT = 32

/**
 * Bounds the nesting of saved graphics states (`q` operators and form XObject entries) in one page render.
 *
 * @example
 * ```ts
 * PDF_GRAPHICS_DEPTH_LIMIT // 64
 * ```
 */
export const PDF_GRAPHICS_DEPTH_LIMIT = 64

/**
 * Bounds how deep form XObjects nest inside one page; a deeper form draws nothing.
 *
 * @example
 * ```ts
 * PDF_FORM_DEPTH_LIMIT // 8
 * ```
 */
export const PDF_FORM_DEPTH_LIMIT = 8

/**
 * Lists the path-painting operators that fill or stroke the current path.
 *
 * @example
 * ```ts
 * PDF_PAINT_OPERATORS.includes('f*') // true
 * ```
 */
export const PDF_PAINT_OPERATORS: readonly string[] = Object.freeze([
	'f',
	'F',
	'f*',
	'S',
	's',
	'B',
	'B*',
	'b',
	'b*',
])

/**
 * Holds how far a glyph box reaches below the baseline, in em.
 *
 * @example
 * ```ts
 * PDF_TEXT_DESCENT // 0.2
 * ```
 */
export const PDF_TEXT_DESCENT = 0.2

/**
 * Holds how far a glyph box reaches above the baseline, in em.
 *
 * @example
 * ```ts
 * PDF_TEXT_ASCENT // 0.8
 * ```
 */
export const PDF_TEXT_ASCENT = 0.8

/**
 * Holds the text state a content stream starts from: default style, identity matrices, and no glyphs.
 *
 * @example
 * ```ts
 * PDF_TEXT_INITIAL.style.size // 12
 * ```
 */
export const PDF_TEXT_INITIAL: PDFTextState = Object.freeze({
	style: Object.freeze({
		font: '',
		size: 12,
		character: 0,
		word: 0,
		scale: 100,
		leading: 0,
		mode: 0,
		rise: 0,
	}),
	matrix: Object.freeze<PDFMatrix>([1, 0, 0, 1, 0, 0]),
	line: Object.freeze<PDFMatrix>([1, 0, 0, 1, 0, 0]),
	stack: Object.freeze([]),
	glyphs: Object.freeze([]),
})

/**
 * Holds the default line grouping and reading-order thresholds, in em of the text size.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_TEXT_LAYOUT.gutter // 1
 * ```
 */
export const PDF_DEFAULT_TEXT_LAYOUT: Required<PDFTextLayoutOptions> = Object.freeze({
	word: 0.15,
	line: 0.5,
	gutter: 1,
	block: 1,
})

/**
 * Holds the default thresholds a page category derives from.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_PAGE_THRESHOLD.coverage // 0.5
 * ```
 */
export const PDF_DEFAULT_PAGE_THRESHOLD: PDFPageThreshold = Object.freeze({
	glyphs: 16,
	coverage: 0.5,
	paths: 8,
})

/**
 * Bounds the code mappings one `/ToUnicode` CMap may declare, counting each `bfrange` code individually.
 *
 * @example
 * ```ts
 * PDF_CMAP_ENTRY_LIMIT // 262144
 * ```
 */
export const PDF_CMAP_ENTRY_LIMIT = 262_144

/**
 * Bounds the codes one `bfrange` of a `/ToUnicode` CMap may map, the size of a two-byte code space.
 *
 * @example
 * ```ts
 * PDF_CMAP_SPAN_LIMIT // 65536
 * ```
 */
export const PDF_CMAP_SPAN_LIMIT = 65_536

/**
 * Matches one `/ToUnicode` CMap token in a single linear pass: a hex string, an array bracket, or a word.
 *
 * @example
 * ```ts
 * [...'<0041> [ ]'.matchAll(PDF_CMAP_TOKEN)].length // 3
 * ```
 */
export const PDF_CMAP_TOKEN = /<([0-9A-Fa-f\s]*)>|([[\]])|([A-Za-z]+)/gu

/**
 * Bounds the arguments one `String.fromCharCode` call receives when a long run of UTF-16 units decodes.
 *
 * @example
 * ```ts
 * PDF_CHARACTER_CHUNK // 8192
 * ```
 */
export const PDF_CHARACTER_CHUNK = 8192

/**
 * Holds the default safety caps applied when opening, parsing, and decoding PDF files.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_LIMIT_POLICY.stream.bytes // 67108864
 * ```
 */
export const PDF_DEFAULT_LIMIT_POLICY: PDFLimitPolicy = Object.freeze({
	stream: Object.freeze({ bytes: 64 * 1024 * 1024, ratio: 100, floor: 262_144 }),
	hops: 256,
	depth: Object.freeze({ pages: 64, objects: 64 }),
	extent: 20_000,
	contents: 10_000,
	cache: 256,
})

/**
 * Lists the RFC 1951 dynamic Huffman code-length alphabet permutation order.
 *
 * @example
 * ```ts
 * PDF_INFLATE_CODE_ORDER[0] // 16
 * ```
 */
export const PDF_INFLATE_CODE_ORDER: readonly number[] = Object.freeze([
	16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
])

/**
 * Maps RFC 1951 length symbols 257..285 to `[baseLength, extraBits]` pairs.
 *
 * @example
 * ```ts
 * PDF_INFLATE_LENGTH_CODES[0] // [3, 0]
 * ```
 */
export const PDF_INFLATE_LENGTH_CODES: ReadonlyArray<readonly [base: number, extra: number]> =
	Object.freeze<ReadonlyArray<readonly [base: number, extra: number]>>([
		Object.freeze([3, 0]),
		Object.freeze([4, 0]),
		Object.freeze([5, 0]),
		Object.freeze([6, 0]),
		Object.freeze([7, 0]),
		Object.freeze([8, 0]),
		Object.freeze([9, 0]),
		Object.freeze([10, 0]),
		Object.freeze([11, 1]),
		Object.freeze([13, 1]),
		Object.freeze([15, 1]),
		Object.freeze([17, 1]),
		Object.freeze([19, 2]),
		Object.freeze([23, 2]),
		Object.freeze([27, 2]),
		Object.freeze([31, 2]),
		Object.freeze([35, 3]),
		Object.freeze([43, 3]),
		Object.freeze([51, 3]),
		Object.freeze([59, 3]),
		Object.freeze([67, 4]),
		Object.freeze([83, 4]),
		Object.freeze([99, 4]),
		Object.freeze([115, 4]),
		Object.freeze([131, 5]),
		Object.freeze([163, 5]),
		Object.freeze([195, 5]),
		Object.freeze([227, 5]),
		Object.freeze([258, 0]),
	])

/**
 * Maps RFC 1951 distance symbols 0..29 to `[baseDistance, extraBits]` pairs.
 *
 * @example
 * ```ts
 * PDF_INFLATE_DISTANCE_CODES[0] // [1, 0]
 * ```
 */
export const PDF_INFLATE_DISTANCE_CODES: ReadonlyArray<readonly [base: number, extra: number]> =
	Object.freeze<ReadonlyArray<readonly [base: number, extra: number]>>([
		Object.freeze([1, 0]),
		Object.freeze([2, 0]),
		Object.freeze([3, 0]),
		Object.freeze([4, 0]),
		Object.freeze([5, 1]),
		Object.freeze([7, 1]),
		Object.freeze([9, 2]),
		Object.freeze([13, 2]),
		Object.freeze([17, 3]),
		Object.freeze([25, 3]),
		Object.freeze([33, 4]),
		Object.freeze([49, 4]),
		Object.freeze([65, 5]),
		Object.freeze([97, 5]),
		Object.freeze([129, 6]),
		Object.freeze([193, 6]),
		Object.freeze([257, 7]),
		Object.freeze([385, 7]),
		Object.freeze([513, 8]),
		Object.freeze([769, 8]),
		Object.freeze([1025, 9]),
		Object.freeze([1537, 9]),
		Object.freeze([2049, 10]),
		Object.freeze([3073, 10]),
		Object.freeze([4097, 11]),
		Object.freeze([6145, 11]),
		Object.freeze([8193, 12]),
		Object.freeze([12289, 12]),
		Object.freeze([16385, 13]),
		Object.freeze([24577, 13]),
	])

/**
 * Holds the RFC 1951 fixed Huffman literal/length bit lengths.
 *
 * @example
 * ```ts
 * PDF_INFLATE_FIXED_LITERAL_LENGTHS.length // 288
 * ```
 */
export const PDF_INFLATE_FIXED_LITERAL_LENGTHS: readonly number[] = Object.freeze(
	Array.from({ length: 288 }, (_, symbol) =>
		symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8,
	),
)

/**
 * Holds the RFC 1951 fixed Huffman distance bit lengths.
 *
 * @example
 * ```ts
 * PDF_INFLATE_FIXED_DISTANCE_LENGTHS.length // 32
 * ```
 */
export const PDF_INFLATE_FIXED_DISTANCE_LENGTHS: readonly number[] = Object.freeze(
	Array.from({ length: 32 }, () => 5),
)

/**
 * Maps named vision-encoder token budget presets to target patch-grid token counts.
 *
 * @example
 * ```ts
 * PDF_GRID_PRESET_TOKENS.balanced // 512
 * ```
 */
export const PDF_GRID_PRESET_TOKENS: Readonly<Record<PDFGridPreset, number>> = Object.freeze({
	sparse: 300,
	balanced: 512,
	dense: 1008,
})

/**
 * Defaults the vision-encoder patch-grid alignment multiple to 32 pixels.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_GRID_ALIGN // 32
 * ```
 */
export const PDF_DEFAULT_GRID_ALIGN = 32

/**
 * Defaults the rasterizer strip height to 64 pixel rows.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_STRIP_ROWS // 64
 * ```
 */
export const PDF_DEFAULT_STRIP_ROWS = 64

/**
 * Lists the text-showing and path-painting operators that rule a page out as a single-image scan.
 *
 * @example
 * ```ts
 * PDF_SCAN_BLOCKING_OPERATORS.includes('Tj') // true
 * ```
 */
export const PDF_SCAN_BLOCKING_OPERATORS: readonly string[] = Object.freeze([
	'Tj',
	'TJ',
	"'",
	'"',
	...PDF_PAINT_OPERATORS,
])

/**
 * Holds the state a scan of a page's content tokens starts from: no image drawn and the identity matrix.
 *
 * @example
 * ```ts
 * PDF_SCAN_INITIAL.count // 0
 * ```
 */
export const PDF_SCAN_INITIAL: PDFScanState = Object.freeze({
	count: 0,
	name: undefined,
	inline: undefined,
	ctm: Object.freeze<PDFMatrix>([1, 0, 0, 1, 0, 0]),
	drawn: Object.freeze<PDFMatrix>([1, 0, 0, 1, 0, 0]),
	stack: Object.freeze([]),
	numbers: Object.freeze([]),
	last: undefined,
})

/**
 * Holds the precomputed IEEE 802.3 CRC-32 lookup table used by PNG chunk encoding.
 *
 * @example
 * ```ts
 * PDF_CRC32_TABLE.length // 256
 * ```
 */
export const PDF_CRC32_TABLE: readonly number[] = Object.freeze(
	Array.from(
		{ length: 256 },
		(_, byte) =>
			Array.from({ length: 8 }).reduce<number>(
				(crc) => ((crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1),
				byte,
			) >>> 0,
	),
)

/**
 * Maps JPEG 8x8 zigzag indices to natural row-major 8x8 block positions.
 *
 * @example
 * ```ts
 * PDF_JPEG_ZIGZAG[0] // 0
 * ```
 */
export const PDF_JPEG_ZIGZAG: readonly number[] = Object.freeze([
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
	13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
	45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
])

/**
 * Maps PDF `WinAnsiEncoding` byte codes `0..255` to Unicode code points.
 *
 * @example
 * ```ts
 * PDF_WINANSI_UNICODE[0x80] // 0x20AC
 * ```
 */
export const PDF_WINANSI_UNICODE: readonly number[] = Object.freeze(
	Array.from({ length: 256 }, (_, code) => {
		const high: Readonly<Record<number, number>> = {
			0x80: 0x20ac,
			0x82: 0x201a,
			0x83: 0x0192,
			0x84: 0x201e,
			0x85: 0x2026,
			0x86: 0x2020,
			0x87: 0x2021,
			0x88: 0x02c6,
			0x89: 0x2030,
			0x8a: 0x0160,
			0x8b: 0x2039,
			0x8c: 0x0152,
			0x8e: 0x017d,
			0x91: 0x2018,
			0x92: 0x2019,
			0x93: 0x201c,
			0x94: 0x201d,
			0x95: 0x2022,
			0x96: 0x2013,
			0x97: 0x2014,
			0x98: 0x02dc,
			0x99: 0x2122,
			0x9a: 0x0161,
			0x9b: 0x203a,
			0x9c: 0x0153,
			0x9e: 0x017e,
			0x9f: 0x0178,
		}
		return high[code] ?? code
	}),
)

/**
 * Maps PDF `MacRomanEncoding` byte codes `0..255` to Unicode code points.
 *
 * @example
 * ```ts
 * PDF_MACROMAN_UNICODE[0x80] // 0x00C4
 * ```
 */
export const PDF_MACROMAN_UNICODE: readonly number[] = Object.freeze([
	...Array.from({ length: 128 }, (_, index) => index),
	0x00c4,
	0x00c5,
	0x00c7,
	0x00c9,
	0x00d1,
	0x00d6,
	0x00dc,
	0x00e1,
	0x00e0,
	0x00e2,
	0x00e4,
	0x00e3,
	0x00e5,
	0x00e7,
	0x00e9,
	0x00e8,
	0x00ea,
	0x00eb,
	0x00ed,
	0x00ec,
	0x00ee,
	0x00ef,
	0x00f1,
	0x00f3,
	0x00f2,
	0x00f4,
	0x00f6,
	0x00f5,
	0x00fa,
	0x00f9,
	0x00fb,
	0x00fc,
	0x2020,
	0x00b0,
	0x00a2,
	0x00a3,
	0x00a7,
	0x2022,
	0x00b6,
	0x00df,
	0x00ae,
	0x00a9,
	0x2122,
	0x00b4,
	0x00a8,
	0x2260,
	0x00c6,
	0x00d8,
	0x221e,
	0x00b1,
	0x2264,
	0x2265,
	0x00a5,
	0x00b5,
	0x2202,
	0x2211,
	0x220f,
	0x03c0,
	0x222b,
	0x00aa,
	0x00ba,
	0x03a9,
	0x00e6,
	0x00f8,
	0x00bf,
	0x00a1,
	0x00ac,
	0x221a,
	0x0192,
	0x2248,
	0x2206,
	0x00ab,
	0x00bb,
	0x2026,
	0x00a0,
	0x00c0,
	0x00c3,
	0x00d5,
	0x0152,
	0x0153,
	0x2013,
	0x2014,
	0x201c,
	0x201d,
	0x2018,
	0x2019,
	0x00f7,
	0x25ca,
	0x00ff,
	0x0178,
	0x2044,
	0x20ac,
	0x2039,
	0x203a,
	0xfb01,
	0xfb02,
	0x2021,
	0x00b7,
	0x201a,
	0x201e,
	0x2030,
	0x00c2,
	0x00ca,
	0x00c1,
	0x00cb,
	0x00c8,
	0x00cd,
	0x00ce,
	0x00cf,
	0x00cc,
	0x00d3,
	0x00d4,
	0xf8ff,
	0x00d2,
	0x00da,
	0x00db,
	0x00d9,
	0x0131,
	0x02c6,
	0x02dc,
	0x00af,
	0x02d8,
	0x02d9,
	0x02da,
	0x00b8,
	0x02dd,
	0x02db,
	0x02c7,
])

/**
 * Maps PDF Adobe `StandardEncoding` byte codes `0..255` to glyph names.
 *
 * @example
 * ```ts
 * PDF_STANDARD_ENCODING_NAMES.find(([code]) => code === 65)?.[1] // 'A'
 * ```
 */
export const PDF_STANDARD_ENCODING_NAMES: ReadonlyArray<readonly [code: number, name: string]> =
	Object.freeze(
		(
			[
				[32, 'space'],
				[33, 'exclam'],
				[34, 'quotedbl'],
				[35, 'numbersign'],
				[36, 'dollar'],
				[37, 'percent'],
				[38, 'ampersand'],
				[39, 'quoteright'],
				[40, 'parenleft'],
				[41, 'parenright'],
				[42, 'asterisk'],
				[43, 'plus'],
				[44, 'comma'],
				[45, 'hyphen'],
				[46, 'period'],
				[47, 'slash'],
				[48, 'zero'],
				[49, 'one'],
				[50, 'two'],
				[51, 'three'],
				[52, 'four'],
				[53, 'five'],
				[54, 'six'],
				[55, 'seven'],
				[56, 'eight'],
				[57, 'nine'],
				[58, 'colon'],
				[59, 'semicolon'],
				[60, 'less'],
				[61, 'equal'],
				[62, 'greater'],
				[63, 'question'],
				[64, 'at'],
				[65, 'A'],
				[66, 'B'],
				[67, 'C'],
				[68, 'D'],
				[69, 'E'],
				[70, 'F'],
				[71, 'G'],
				[72, 'H'],
				[73, 'I'],
				[74, 'J'],
				[75, 'K'],
				[76, 'L'],
				[77, 'M'],
				[78, 'N'],
				[79, 'O'],
				[80, 'P'],
				[81, 'Q'],
				[82, 'R'],
				[83, 'S'],
				[84, 'T'],
				[85, 'U'],
				[86, 'V'],
				[87, 'W'],
				[88, 'X'],
				[89, 'Y'],
				[90, 'Z'],
				[91, 'bracketleft'],
				[92, 'backslash'],
				[93, 'bracketright'],
				[94, 'asciicircum'],
				[95, 'underscore'],
				[96, 'quoteleft'],
				[97, 'a'],
				[98, 'b'],
				[99, 'c'],
				[100, 'd'],
				[101, 'e'],
				[102, 'f'],
				[103, 'g'],
				[104, 'h'],
				[105, 'i'],
				[106, 'j'],
				[107, 'k'],
				[108, 'l'],
				[109, 'm'],
				[110, 'n'],
				[111, 'o'],
				[112, 'p'],
				[113, 'q'],
				[114, 'r'],
				[115, 's'],
				[116, 't'],
				[117, 'u'],
				[118, 'v'],
				[119, 'w'],
				[120, 'x'],
				[121, 'y'],
				[122, 'z'],
				[123, 'braceleft'],
				[124, 'bar'],
				[125, 'braceright'],
				[126, 'asciitilde'],
				[161, 'exclamdown'],
				[162, 'cent'],
				[163, 'sterling'],
				[164, 'fraction'],
				[165, 'yen'],
				[166, 'florin'],
				[167, 'section'],
				[168, 'currency'],
				[169, 'quotesingle'],
				[170, 'quotedblleft'],
				[171, 'guillemotleft'],
				[172, 'guilsinglleft'],
				[173, 'guilsinglright'],
				[174, 'fi'],
				[175, 'fl'],
				[177, 'endash'],
				[178, 'dagger'],
				[179, 'daggerdbl'],
				[180, 'periodcentered'],
				[182, 'paragraph'],
				[183, 'bullet'],
				[184, 'quotesinglbase'],
				[185, 'quotedblbase'],
				[186, 'quotedblright'],
				[187, 'guillemotright'],
				[188, 'ellipsis'],
				[189, 'perthousand'],
				[191, 'questiondown'],
				[193, 'grave'],
				[194, 'acute'],
				[195, 'circumflex'],
				[196, 'tilde'],
				[197, 'macron'],
				[198, 'breve'],
				[199, 'dotaccent'],
				[200, 'dieresis'],
				[202, 'ring'],
				[203, 'cedilla'],
				[205, 'hungarumlaut'],
				[206, 'ogonek'],
				[207, 'caron'],
				[208, 'emdash'],
				[225, 'AE'],
				[227, 'ordfeminine'],
				[232, 'Lslash'],
				[233, 'Oslash'],
				[234, 'OE'],
				[235, 'ordmasculine'],
				[241, 'ae'],
				[245, 'dotlessi'],
				[248, 'lslash'],
				[249, 'oslash'],
				[250, 'oe'],
				[251, 'germandbls'],
			] as const
		).map(([code, name]) => Object.freeze([code, name] as const)),
	)

/**
 * Maps common PostScript and PDF Adobe Glyph List names to Unicode code points for constant-time lookup.
 *
 * @example
 * ```ts
 * PDF_GLYPH_UNICODES.get('Euro') // 0x20AC
 * ```
 */
export const PDF_GLYPH_UNICODES: ReadonlyMap<string, number> = Object.freeze(
	new Map<string, number>([
		['.notdef', 0],
		['space', 32],
		['exclam', 33],
		['quotedbl', 34],
		['numbersign', 35],
		['dollar', 36],
		['percent', 37],
		['ampersand', 38],
		['quotesingle', 39],
		['parenleft', 40],
		['parenright', 41],
		['asterisk', 42],
		['plus', 43],
		['comma', 44],
		['hyphen', 45],
		['minus', 0x2212],
		['period', 46],
		['slash', 47],
		['zero', 48],
		['one', 49],
		['two', 50],
		['three', 51],
		['four', 52],
		['five', 53],
		['six', 54],
		['seven', 55],
		['eight', 56],
		['nine', 57],
		['colon', 58],
		['semicolon', 59],
		['less', 60],
		['equal', 61],
		['greater', 62],
		['question', 63],
		['at', 64],
		...Array.from({ length: 26 }, (_, i): readonly [string, number] => [
			String.fromCharCode(65 + i),
			65 + i,
		]),
		['bracketleft', 91],
		['backslash', 92],
		['bracketright', 93],
		['asciicircum', 94],
		['underscore', 95],
		['grave', 96],
		...Array.from({ length: 26 }, (_, i): readonly [string, number] => [
			String.fromCharCode(97 + i),
			97 + i,
		]),
		['braceleft', 123],
		['bar', 124],
		['braceright', 125],
		['asciitilde', 126],
		['nonbreakingspace', 0x00a0],
		['exclamdown', 0x00a1],
		['cent', 0x00a2],
		['sterling', 0x00a3],
		['currency', 0x00a4],
		['yen', 0x00a5],
		['brokenbar', 0x00a6],
		['section', 0x00a7],
		['dieresis', 0x00a8],
		['copyright', 0x00a9],
		['ordfeminine', 0x00aa],
		['guillemotleft', 0x00ab],
		['logicalnot', 0x00ac],
		['registered', 0x00ae],
		['macron', 0x00af],
		['degree', 0x00b0],
		['plusminus', 0x00b1],
		['twosuperior', 0x00b2],
		['threesuperior', 0x00b3],
		['acute', 0x00b4],
		['mu', 0x00b5],
		['paragraph', 0x00b6],
		['periodcentered', 0x00b7],
		['cedilla', 0x00b8],
		['onesuperior', 0x00b9],
		['ordmasculine', 0x00ba],
		['guillemotright', 0x00bb],
		['onequarter', 0x00bc],
		['onehalf', 0x00bd],
		['threequarters', 0x00be],
		['questiondown', 0x00bf],
		['Agrave', 0x00c0],
		['Aacute', 0x00c1],
		['Acircumflex', 0x00c2],
		['Atilde', 0x00c3],
		['Adieresis', 0x00c4],
		['Aring', 0x00c5],
		['AE', 0x00c6],
		['Ccedilla', 0x00c7],
		['Egrave', 0x00c8],
		['Eacute', 0x00c9],
		['Ecircumflex', 0x00ca],
		['Edieresis', 0x00cb],
		['Igrave', 0x00cc],
		['Iacute', 0x00cd],
		['Icircumflex', 0x00ce],
		['Idieresis', 0x00cf],
		['Eth', 0x00d0],
		['Ntilde', 0x00d1],
		['Ograve', 0x00d2],
		['Oacute', 0x00d3],
		['Ocircumflex', 0x00d4],
		['Otilde', 0x00d5],
		['Odieresis', 0x00d6],
		['multiply', 0x00d7],
		['Oslash', 0x00d8],
		['Ugrave', 0x00d9],
		['Uacute', 0x00da],
		['Ucircumflex', 0x00db],
		['Udieresis', 0x00dc],
		['Yacute', 0x00dd],
		['Thorn', 0x00de],
		['germandbls', 0x00df],
		['agrave', 0x00e0],
		['aacute', 0x00e1],
		['acircumflex', 0x00e2],
		['atilde', 0x00e3],
		['adieresis', 0x00e4],
		['aring', 0x00e5],
		['ae', 0x00e6],
		['ccedilla', 0x00e7],
		['egrave', 0x00e8],
		['eacute', 0x00e9],
		['ecircumflex', 0x00ea],
		['edieresis', 0x00eb],
		['igrave', 0x00ec],
		['iacute', 0x00ed],
		['icircumflex', 0x00ee],
		['idieresis', 0x00ef],
		['eth', 0x00f0],
		['ntilde', 0x00f1],
		['ograve', 0x00f2],
		['oacute', 0x00f3],
		['ocircumflex', 0x00f4],
		['otilde', 0x00f5],
		['odieresis', 0x00f6],
		['divide', 0x00f7],
		['oslash', 0x00f8],
		['ugrave', 0x00f9],
		['uacute', 0x00fa],
		['ucircumflex', 0x00fb],
		['udieresis', 0x00fc],
		['yacute', 0x00fd],
		['thorn', 0x00fe],
		['ydieresis', 0x00ff],
		['dotlessi', 0x0131],
		['Lslash', 0x0141],
		['lslash', 0x0142],
		['OE', 0x0152],
		['oe', 0x0153],
		['Scaron', 0x0160],
		['scaron', 0x0161],
		['Ydieresis', 0x0178],
		['Zcaron', 0x017d],
		['zcaron', 0x017e],
		['florin', 0x0192],
		['circumflex', 0x02c6],
		['caron', 0x02c7],
		['breve', 0x02d8],
		['dotaccent', 0x02d9],
		['ring', 0x02da],
		['ogonek', 0x02db],
		['tilde', 0x02dc],
		['hungarumlaut', 0x02dd],
		['endash', 0x2013],
		['emdash', 0x2014],
		['quoteleft', 0x2018],
		['quoteright', 0x2019],
		['quotesinglbase', 0x201a],
		['quotedblleft', 0x201c],
		['quotedblright', 0x201d],
		['quotedblbase', 0x201e],
		['dagger', 0x2020],
		['daggerdbl', 0x2021],
		['bullet', 0x2022],
		['ellipsis', 0x2026],
		['perthousand', 0x2030],
		['guilsinglleft', 0x2039],
		['guilsinglright', 0x203a],
		['fraction', 0x2044],
		['Euro', 0x20ac],
		['trademark', 0x2122],
		['fi', 0xfb01],
		['fl', 0xfb02],
	]),
)

/**
 * Lists the CFF standard strings indexed by SID `0..390`.
 *
 * @example
 * ```ts
 * PDF_CFF_STANDARD_STRINGS[0] // '.notdef'
 * ```
 */
export const PDF_CFF_STANDARD_STRINGS: readonly string[] = Object.freeze([
	'.notdef',
	'space',
	'exclam',
	'quotedbl',
	'numbersign',
	'dollar',
	'percent',
	'ampersand',
	'quoteright',
	'parenleft',
	'parenright',
	'asterisk',
	'plus',
	'comma',
	'hyphen',
	'period',
	'slash',
	'zero',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'colon',
	'semicolon',
	'less',
	'equal',
	'greater',
	'question',
	'at',
	'A',
	'B',
	'C',
	'D',
	'E',
	'F',
	'G',
	'H',
	'I',
	'J',
	'K',
	'L',
	'M',
	'N',
	'O',
	'P',
	'Q',
	'R',
	'S',
	'T',
	'U',
	'V',
	'W',
	'X',
	'Y',
	'Z',
	'bracketleft',
	'backslash',
	'bracketright',
	'asciicircum',
	'underscore',
	'quoteleft',
	'a',
	'b',
	'c',
	'd',
	'e',
	'f',
	'g',
	'h',
	'i',
	'j',
	'k',
	'l',
	'm',
	'n',
	'o',
	'p',
	'q',
	'r',
	's',
	't',
	'u',
	'v',
	'w',
	'x',
	'y',
	'z',
	'braceleft',
	'bar',
	'braceright',
	'asciitilde',
	'exclamdown',
	'cent',
	'sterling',
	'fraction',
	'yen',
	'florin',
	'section',
	'currency',
	'quotesingle',
	'quotedblleft',
	'guillemotleft',
	'guilsinglleft',
	'guilsinglright',
	'fi',
	'fl',
	'endash',
	'dagger',
	'daggerdbl',
	'periodcentered',
	'paragraph',
	'bullet',
	'quotesinglbase',
	'quotedblbase',
	'quotedblright',
	'guillemotright',
	'ellipsis',
	'perthousand',
	'questiondown',
	'grave',
	'acute',
	'circumflex',
	'tilde',
	'macron',
	'breve',
	'dotaccent',
	'dieresis',
	'ring',
	'cedilla',
	'hungarumlaut',
	'ogonek',
	'caron',
	'emdash',
	'AE',
	'ordfeminine',
	'Lslash',
	'Oslash',
	'OE',
	'ordmasculine',
	'ae',
	'dotlessi',
	'lslash',
	'oslash',
	'oe',
	'germandbls',
	'onesuperior',
	'logicalnot',
	'mu',
	'trademark',
	'Eth',
	'onehalf',
	'plusminus',
	'Thorn',
	'onequarter',
	'divide',
	'brokenbar',
	'degree',
	'thorn',
	'threequarters',
	'twosuperior',
	'registered',
	'minus',
	'eth',
	'multiply',
	'threesuperior',
	'copyright',
	'Aacute',
	'Acircumflex',
	'Adieresis',
	'Agrave',
	'Aring',
	'Atilde',
	'Ccedilla',
	'Eacute',
	'Ecircumflex',
	'Edieresis',
	'Egrave',
	'Iacute',
	'Icircumflex',
	'Idieresis',
	'Igrave',
	'Ntilde',
	'Oacute',
	'Ocircumflex',
	'Odieresis',
	'Ograve',
	'Otilde',
	'Scaron',
	'Uacute',
	'Ucircumflex',
	'Udieresis',
	'Ugrave',
	'Yacute',
	'Ydieresis',
	'Zcaron',
	'aacute',
	'acircumflex',
	'adieresis',
	'agrave',
	'aring',
	'atilde',
	'ccedilla',
	'eacute',
	'ecircumflex',
	'edieresis',
	'egrave',
	'iacute',
	'icircumflex',
	'idieresis',
	'igrave',
	'ntilde',
	'oacute',
	'ocircumflex',
	'odieresis',
	'ograve',
	'otilde',
	'scaron',
	'uacute',
	'ucircumflex',
	'udieresis',
	'ugrave',
	'yacute',
	'ydieresis',
	'zcaron',
	'exclamsmall',
	'Hungarumlautsmall',
	'dollaroldstyle',
	'dollarsuperior',
	'ampersandsmall',
	'Acutesmall',
	'parenleftsuperior',
	'parenrightsuperior',
	'twodotenleader',
	'onedotenleader',
	'zerooldstyle',
	'oneoldstyle',
	'twooldstyle',
	'threeoldstyle',
	'fouroldstyle',
	'fiveoldstyle',
	'sixoldstyle',
	'sevenoldstyle',
	'eightoldstyle',
	'nineoldstyle',
	'commasuperior',
	'threequartersemdash',
	'periodsuperior',
	'questionsmall',
	'asuperior',
	'bsuperior',
	'centsuperior',
	'dsuperior',
	'esuperior',
	'isuperior',
	'lsuperior',
	'msuperior',
	'nsuperior',
	'osuperior',
	'rsuperior',
	'ssuperior',
	'tsuperior',
	'ff',
	'ffi',
	'ffl',
	'parenleftinferior',
	'parenrightinferior',
	'Circumflexsmall',
	'hyphensuperior',
	'Gravesmall',
	'Asmall',
	'Bsmall',
	'Csmall',
	'Dsmall',
	'Esmall',
	'Fsmall',
	'Gsmall',
	'Hsmall',
	'Ismall',
	'Jsmall',
	'Ksmall',
	'Lsmall',
	'Msmall',
	'Nsmall',
	'Osmall',
	'Psmall',
	'Qsmall',
	'Rsmall',
	'Ssmall',
	'Tsmall',
	'Usmall',
	'Vsmall',
	'Wsmall',
	'Xsmall',
	'Ysmall',
	'Zsmall',
	'colonmonetary',
	'onefitted',
	'rupiah',
	'Tildesmall',
	'exclamdownsmall',
	'centoldstyle',
	'Lslashsmall',
	'Scaronsmall',
	'Zcaronsmall',
	'Dieresissmall',
	'Brevesmall',
	'Caronsmall',
	'Dotaccentsmall',
	'Macronsmall',
	'figuredash',
	'hypheninferior',
	'Ogoneksmall',
	'Ringsmall',
	'Cedillasmall',
	'questiondownsmall',
	'oneeighth',
	'threeeighths',
	'fiveeighths',
	'seveneighths',
	'onethird',
	'twothirds',
	'zerosuperior',
	'foursuperior',
	'fivesuperior',
	'sixsuperior',
	'sevensuperior',
	'eightsuperior',
	'ninesuperior',
	'zeroinferior',
	'oneinferior',
	'twoinferior',
	'threeinferior',
	'fourinferior',
	'fiveinferior',
	'sixinferior',
	'seveninferior',
	'eightinferior',
	'nineinferior',
	'centinferior',
	'dollarinferior',
	'periodinferior',
	'commainferior',
	'Agravesmall',
	'Aacutesmall',
	'Acircumflexsmall',
	'Atildesmall',
	'Adieresissmall',
	'Aringsmall',
	'AEsmall',
	'Ccedillasmall',
	'Egravesmall',
	'Eacutesmall',
	'Ecircumflexsmall',
	'Edieresissmall',
	'Igravesmall',
	'Iacutesmall',
	'Icircumflexsmall',
	'Idieresissmall',
	'Ethsmall',
	'Ntildesmall',
	'Ogravesmall',
	'Oacutesmall',
	'Ocircumflexsmall',
	'Otildesmall',
	'Odieresissmall',
	'OEsmall',
	'Oslashsmall',
	'Ugravesmall',
	'Uacutesmall',
	'Ucircumflexsmall',
	'Udieresissmall',
	'Yacutesmall',
	'Thornsmall',
	'Ydieresissmall',
	'001.000',
	'001.001',
	'001.002',
	'001.003',
	'Black',
	'Bold',
	'Book',
	'Light',
	'Medium',
	'Regular',
	'Roman',
	'Semibold',
])

/**
 * Holds fallback glyph advance widths in 1/1000 em units for PDF Standard-14 Helvetica ASCII range.
 *
 * @example
 * ```ts
 * PDF_HELVETICA_WIDTHS[65] // 667
 * ```
 */
export const PDF_HELVETICA_WIDTHS: readonly number[] = Object.freeze([
	...Array.from({ length: 32 }, () => 278),
	278,
	278,
	355,
	556,
	556,
	889,
	667,
	191,
	333,
	333,
	389,
	584,
	278,
	333,
	278,
	278,
	556,
	556,
	556,
	556,
	556,
	556,
	556,
	556,
	556,
	556,
	278,
	278,
	584,
	584,
	584,
	556,
	1015,
	667,
	667,
	722,
	722,
	667,
	611,
	778,
	722,
	278,
	500,
	667,
	556,
	833,
	722,
	778,
	667,
	778,
	722,
	667,
	611,
	722,
	667,
	944,
	667,
	667,
	611,
	278,
	278,
	278,
	469,
	556,
	333,
	556,
	556,
	500,
	556,
	556,
	278,
	556,
	556,
	222,
	222,
	500,
	222,
	833,
	556,
	556,
	556,
	556,
	333,
	500,
	278,
	556,
	500,
	722,
	500,
	500,
	500,
	334,
	260,
	334,
	584,
])

/**
 * Maps printable ASCII code points (`33..126`) to normalized vector stroke polylines in a 1x1 em box.
 *
 * @example
 * ```ts
 * PDF_STANDARD_STROKES.get(65)?.length // 2
 * ```
 */
export const PDF_STANDARD_STROKES: ReadonlyMap<
	number,
	ReadonlyArray<ReadonlyArray<readonly [number, number]>>
> = Object.freeze(
	new Map<number, ReadonlyArray<ReadonlyArray<readonly [number, number]>>>(
		(
			[
				[
					33,
					[
						[
							[0.5, 0.72],
							[0.5, 0.22],
						],
						[
							[0.46, 0.08],
							[0.54, 0.08],
							[0.54, 0],
							[0.46, 0],
							[0.46, 0.08],
						],
					],
				],
				[
					34,
					[
						[
							[0.38, 0.72],
							[0.38, 0.52],
						],
						[
							[0.62, 0.72],
							[0.62, 0.52],
						],
					],
				],
				[
					35,
					[
						[
							[0.34, 0.7],
							[0.26, 0.02],
						],
						[
							[0.68, 0.7],
							[0.6, 0.02],
						],
						[
							[0.14, 0.48],
							[0.82, 0.48],
						],
						[
							[0.1, 0.24],
							[0.78, 0.24],
						],
					],
				],
				[
					36,
					[
						[
							[0.5, 0.78],
							[0.5, -0.06],
						],
						[
							[0.76, 0.6],
							[0.62, 0.68],
							[0.38, 0.68],
							[0.24, 0.58],
							[0.24, 0.46],
							[0.38, 0.38],
							[0.64, 0.34],
							[0.78, 0.24],
							[0.78, 0.12],
							[0.64, 0.04],
							[0.36, 0.04],
							[0.22, 0.12],
						],
					],
				],
				[
					37,
					[
						[
							[0.78, 0.7],
							[0.22, 0.02],
						],
						[
							[0.2, 0.64],
							[0.34, 0.64],
							[0.34, 0.5],
							[0.2, 0.5],
							[0.2, 0.64],
						],
						[
							[0.66, 0.2],
							[0.8, 0.2],
							[0.8, 0.06],
							[0.66, 0.06],
							[0.66, 0.2],
						],
					],
				],
				[
					38,
					[
						[
							[0.78, 0.02],
							[0.26, 0.54],
							[0.26, 0.66],
							[0.4, 0.72],
							[0.56, 0.66],
							[0.56, 0.54],
							[0.22, 0.28],
							[0.22, 0.1],
							[0.38, 0.02],
							[0.58, 0.06],
							[0.78, 0.26],
						],
					],
				],
				[
					39,
					[
						[
							[0.5, 0.72],
							[0.5, 0.52],
						],
					],
				],
				[
					40,
					[
						[
							[0.62, 0.74],
							[0.42, 0.54],
							[0.38, 0.36],
							[0.42, 0.16],
							[0.62, -0.06],
						],
					],
				],
				[
					41,
					[
						[
							[0.38, 0.74],
							[0.58, 0.54],
							[0.62, 0.36],
							[0.58, 0.16],
							[0.38, -0.06],
						],
					],
				],
				[
					42,
					[
						[
							[0.5, 0.68],
							[0.5, 0.28],
						],
						[
							[0.3, 0.58],
							[0.7, 0.38],
						],
						[
							[0.7, 0.58],
							[0.3, 0.38],
						],
					],
				],
				[
					43,
					[
						[
							[0.2, 0.36],
							[0.8, 0.36],
						],
						[
							[0.5, 0.66],
							[0.5, 0.06],
						],
					],
				],
				[
					44,
					[
						[
							[0.52, 0.12],
							[0.48, 0],
							[0.4, -0.08],
						],
					],
				],
				[
					45,
					[
						[
							[0.22, 0.34],
							[0.78, 0.34],
						],
					],
				],
				[
					46,
					[
						[
							[0.45, 0.08],
							[0.55, 0.08],
							[0.55, 0],
							[0.45, 0],
							[0.45, 0.08],
						],
					],
				],
				[
					47,
					[
						[
							[0.2, 0],
							[0.8, 0.74],
						],
					],
				],
				[
					48,
					[
						[
							[0.5, 0.72],
							[0.28, 0.64],
							[0.2, 0.36],
							[0.28, 0.08],
							[0.5, 0],
							[0.72, 0.08],
							[0.8, 0.36],
							[0.72, 0.64],
							[0.5, 0.72],
						],
						[
							[0.28, 0.14],
							[0.72, 0.58],
						],
					],
				],
				[
					49,
					[
						[
							[0.32, 0.56],
							[0.52, 0.72],
							[0.52, 0],
						],
						[
							[0.3, 0],
							[0.74, 0],
						],
					],
				],
				[
					50,
					[
						[
							[0.22, 0.56],
							[0.34, 0.7],
							[0.64, 0.7],
							[0.78, 0.56],
							[0.76, 0.4],
							[0.22, 0.02],
							[0.8, 0.02],
						],
					],
				],
				[
					51,
					[
						[
							[0.22, 0.58],
							[0.38, 0.7],
							[0.64, 0.7],
							[0.76, 0.58],
							[0.76, 0.44],
							[0.56, 0.36],
							[0.4, 0.36],
						],
						[
							[0.56, 0.36],
							[0.78, 0.28],
							[0.78, 0.12],
							[0.64, 0],
							[0.36, 0],
							[0.22, 0.12],
						],
					],
				],
				[
					52,
					[
						[
							[0.66, 0],
							[0.66, 0.72],
							[0.18, 0.24],
							[0.82, 0.24],
						],
					],
				],
				[
					53,
					[
						[
							[0.74, 0.7],
							[0.26, 0.7],
							[0.24, 0.4],
							[0.58, 0.44],
							[0.78, 0.34],
							[0.78, 0.12],
							[0.62, 0],
							[0.34, 0],
							[0.2, 0.12],
						],
					],
				],
				[
					54,
					[
						[
							[0.74, 0.62],
							[0.6, 0.72],
							[0.36, 0.7],
							[0.22, 0.48],
							[0.22, 0.12],
							[0.38, 0],
							[0.64, 0],
							[0.78, 0.14],
							[0.78, 0.32],
							[0.64, 0.42],
							[0.36, 0.42],
							[0.22, 0.3],
						],
					],
				],
				[
					55,
					[
						[
							[0.2, 0.7],
							[0.8, 0.7],
							[0.38, 0],
						],
					],
				],
				[
					56,
					[
						[
							[0.48, 0.38],
							[0.26, 0.46],
							[0.24, 0.62],
							[0.38, 0.72],
							[0.62, 0.72],
							[0.76, 0.62],
							[0.74, 0.46],
							[0.52, 0.38],
							[0.48, 0.38],
							[0.24, 0.28],
							[0.22, 0.1],
							[0.38, 0],
							[0.62, 0],
							[0.78, 0.1],
							[0.76, 0.28],
							[0.52, 0.38],
						],
					],
				],
				[
					57,
					[
						[
							[0.78, 0.4],
							[0.64, 0.3],
							[0.36, 0.3],
							[0.22, 0.42],
							[0.22, 0.6],
							[0.36, 0.72],
							[0.64, 0.72],
							[0.78, 0.6],
							[0.78, 0.22],
							[0.64, 0],
							[0.38, 0],
							[0.24, 0.08],
						],
					],
				],
				[
					58,
					[
						[
							[0.45, 0.42],
							[0.55, 0.42],
							[0.55, 0.34],
							[0.45, 0.34],
							[0.45, 0.42],
						],
						[
							[0.45, 0.08],
							[0.55, 0.08],
							[0.55, 0],
							[0.45, 0],
							[0.45, 0.08],
						],
					],
				],
				[
					59,
					[
						[
							[0.45, 0.42],
							[0.55, 0.42],
							[0.55, 0.34],
							[0.45, 0.34],
							[0.45, 0.42],
						],
						[
							[0.52, 0.12],
							[0.48, 0],
							[0.4, -0.08],
						],
					],
				],
				[
					60,
					[
						[
							[0.74, 0.6],
							[0.24, 0.36],
							[0.74, 0.12],
						],
					],
				],
				[
					61,
					[
						[
							[0.2, 0.46],
							[0.8, 0.46],
						],
						[
							[0.2, 0.24],
							[0.8, 0.24],
						],
					],
				],
				[
					62,
					[
						[
							[0.26, 0.6],
							[0.76, 0.36],
							[0.26, 0.12],
						],
					],
				],
				[
					63,
					[
						[
							[0.24, 0.56],
							[0.36, 0.72],
							[0.64, 0.72],
							[0.76, 0.58],
							[0.74, 0.44],
							[0.5, 0.34],
							[0.5, 0.2],
						],
						[
							[0.45, 0.08],
							[0.55, 0.08],
							[0.55, 0],
							[0.45, 0],
							[0.45, 0.08],
						],
					],
				],
				[
					64,
					[
						[
							[0.68, 0.2],
							[0.52, 0.18],
							[0.38, 0.24],
							[0.38, 0.42],
							[0.52, 0.5],
							[0.68, 0.44],
							[0.68, 0.2],
							[0.78, 0.2],
							[0.82, 0.52],
							[0.66, 0.7],
							[0.34, 0.7],
							[0.16, 0.5],
							[0.16, 0.18],
							[0.36, 0],
							[0.74, 0.02],
						],
					],
				],
				[
					65,
					[
						[
							[0.16, 0],
							[0.5, 0.72],
							[0.84, 0],
						],
						[
							[0.28, 0.26],
							[0.72, 0.26],
						],
					],
				],
				[
					66,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
							[0.6, 0.72],
							[0.74, 0.62],
							[0.74, 0.46],
							[0.6, 0.38],
							[0.22, 0.38],
						],
						[
							[0.6, 0.38],
							[0.78, 0.28],
							[0.78, 0.1],
							[0.6, 0],
							[0.22, 0],
						],
					],
				],
				[
					67,
					[
						[
							[0.8, 0.58],
							[0.64, 0.72],
							[0.36, 0.72],
							[0.2, 0.54],
							[0.2, 0.18],
							[0.36, 0],
							[0.64, 0],
							[0.8, 0.14],
						],
					],
				],
				[
					68,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
							[0.54, 0.72],
							[0.76, 0.58],
							[0.8, 0.36],
							[0.76, 0.14],
							[0.54, 0],
							[0.22, 0],
						],
					],
				],
				[
					69,
					[
						[
							[0.78, 0.72],
							[0.22, 0.72],
							[0.22, 0],
							[0.78, 0],
						],
						[
							[0.22, 0.38],
							[0.68, 0.38],
						],
					],
				],
				[
					70,
					[
						[
							[0.78, 0.72],
							[0.22, 0.72],
							[0.22, 0],
						],
						[
							[0.22, 0.38],
							[0.66, 0.38],
						],
					],
				],
				[
					71,
					[
						[
							[0.78, 0.58],
							[0.62, 0.72],
							[0.36, 0.72],
							[0.2, 0.54],
							[0.2, 0.18],
							[0.36, 0],
							[0.66, 0],
							[0.8, 0.16],
							[0.8, 0.36],
							[0.54, 0.36],
						],
					],
				],
				[
					72,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
						],
						[
							[0.78, 0],
							[0.78, 0.72],
						],
						[
							[0.22, 0.38],
							[0.78, 0.38],
						],
					],
				],
				[
					73,
					[
						[
							[0.34, 0.72],
							[0.66, 0.72],
						],
						[
							[0.5, 0.72],
							[0.5, 0],
						],
						[
							[0.34, 0],
							[0.66, 0],
						],
					],
				],
				[
					74,
					[
						[
							[0.72, 0.72],
							[0.72, 0.16],
							[0.58, 0],
							[0.36, 0],
							[0.22, 0.14],
						],
					],
				],
				[
					75,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
						],
						[
							[0.78, 0.72],
							[0.22, 0.32],
						],
						[
							[0.38, 0.44],
							[0.8, 0],
						],
					],
				],
				[
					76,
					[
						[
							[0.24, 0.72],
							[0.24, 0],
							[0.78, 0],
						],
					],
				],
				[
					77,
					[
						[
							[0.16, 0],
							[0.16, 0.72],
							[0.5, 0.18],
							[0.84, 0.72],
							[0.84, 0],
						],
					],
				],
				[
					78,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
							[0.78, 0],
							[0.78, 0.72],
						],
					],
				],
				[
					79,
					[
						[
							[0.5, 0.72],
							[0.26, 0.62],
							[0.18, 0.36],
							[0.26, 0.1],
							[0.5, 0],
							[0.74, 0.1],
							[0.82, 0.36],
							[0.74, 0.62],
							[0.5, 0.72],
						],
					],
				],
				[
					80,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
							[0.62, 0.72],
							[0.78, 0.62],
							[0.78, 0.44],
							[0.62, 0.34],
							[0.22, 0.34],
						],
					],
				],
				[
					81,
					[
						[
							[0.5, 0.72],
							[0.26, 0.62],
							[0.18, 0.36],
							[0.26, 0.1],
							[0.5, 0],
							[0.74, 0.1],
							[0.82, 0.36],
							[0.74, 0.62],
							[0.5, 0.72],
						],
						[
							[0.56, 0.16],
							[0.84, -0.06],
						],
					],
				],
				[
					82,
					[
						[
							[0.22, 0],
							[0.22, 0.72],
							[0.62, 0.72],
							[0.76, 0.62],
							[0.76, 0.44],
							[0.62, 0.34],
							[0.22, 0.34],
						],
						[
							[0.52, 0.34],
							[0.78, 0],
						],
					],
				],
				[
					83,
					[
						[
							[0.76, 0.6],
							[0.6, 0.72],
							[0.36, 0.72],
							[0.22, 0.6],
							[0.24, 0.46],
							[0.42, 0.38],
							[0.66, 0.32],
							[0.78, 0.2],
							[0.76, 0.08],
							[0.6, 0],
							[0.34, 0],
							[0.2, 0.12],
						],
					],
				],
				[
					84,
					[
						[
							[0.16, 0.72],
							[0.84, 0.72],
						],
						[
							[0.5, 0.72],
							[0.5, 0],
						],
					],
				],
				[
					85,
					[
						[
							[0.22, 0.72],
							[0.22, 0.18],
							[0.36, 0],
							[0.64, 0],
							[0.78, 0.18],
							[0.78, 0.72],
						],
					],
				],
				[
					86,
					[
						[
							[0.18, 0.72],
							[0.5, 0],
							[0.82, 0.72],
						],
					],
				],
				[
					87,
					[
						[
							[0.12, 0.72],
							[0.3, 0],
							[0.5, 0.48],
							[0.7, 0],
							[0.88, 0.72],
						],
					],
				],
				[
					88,
					[
						[
							[0.2, 0.72],
							[0.8, 0],
						],
						[
							[0.8, 0.72],
							[0.2, 0],
						],
					],
				],
				[
					89,
					[
						[
							[0.2, 0.72],
							[0.5, 0.36],
							[0.8, 0.72],
						],
						[
							[0.5, 0.36],
							[0.5, 0],
						],
					],
				],
				[
					90,
					[
						[
							[0.2, 0.72],
							[0.8, 0.72],
							[0.2, 0],
							[0.8, 0],
						],
					],
				],
				[
					91,
					[
						[
							[0.62, 0.74],
							[0.38, 0.74],
							[0.38, -0.06],
							[0.62, -0.06],
						],
					],
				],
				[
					92,
					[
						[
							[0.2, 0.74],
							[0.8, 0],
						],
					],
				],
				[
					93,
					[
						[
							[0.38, 0.74],
							[0.62, 0.74],
							[0.62, -0.06],
							[0.38, -0.06],
						],
					],
				],
				[
					94,
					[
						[
							[0.26, 0.52],
							[0.5, 0.74],
							[0.74, 0.52],
						],
					],
				],
				[
					95,
					[
						[
							[0.1, -0.06],
							[0.9, -0.06],
						],
					],
				],
				[
					96,
					[
						[
							[0.44, 0.74],
							[0.56, 0.6],
						],
					],
				],
				[
					97,
					[
						[
							[0.26, 0.44],
							[0.42, 0.52],
							[0.64, 0.52],
							[0.76, 0.4],
							[0.76, 0],
						],
						[
							[0.76, 0.3],
							[0.38, 0.3],
							[0.22, 0.2],
							[0.22, 0.08],
							[0.38, 0],
							[0.62, 0],
							[0.76, 0.1],
						],
					],
				],
				[
					98,
					[
						[
							[0.24, 0.72],
							[0.24, 0],
						],
						[
							[0.24, 0.4],
							[0.4, 0.52],
							[0.64, 0.52],
							[0.78, 0.38],
							[0.78, 0.14],
							[0.64, 0],
							[0.4, 0],
							[0.24, 0.12],
						],
					],
				],
				[
					99,
					[
						[
							[0.76, 0.42],
							[0.62, 0.52],
							[0.38, 0.52],
							[0.22, 0.38],
							[0.22, 0.14],
							[0.38, 0],
							[0.62, 0],
							[0.76, 0.1],
						],
					],
				],
				[
					100,
					[
						[
							[0.76, 0.72],
							[0.76, 0],
						],
						[
							[0.76, 0.4],
							[0.6, 0.52],
							[0.36, 0.52],
							[0.22, 0.38],
							[0.22, 0.14],
							[0.36, 0],
							[0.6, 0],
							[0.76, 0.12],
						],
					],
				],
				[
					101,
					[
						[
							[0.22, 0.28],
							[0.78, 0.28],
							[0.76, 0.42],
							[0.62, 0.52],
							[0.38, 0.52],
							[0.22, 0.38],
							[0.22, 0.14],
							[0.38, 0],
							[0.64, 0],
							[0.76, 0.08],
						],
					],
				],
				[
					102,
					[
						[
							[0.72, 0.7],
							[0.58, 0.74],
							[0.46, 0.66],
							[0.46, 0],
						],
						[
							[0.26, 0.48],
							[0.68, 0.48],
						],
					],
				],
				[
					103,
					[
						[
							[0.76, 0.52],
							[0.76, -0.06],
							[0.6, -0.18],
							[0.34, -0.18],
							[0.24, -0.1],
						],
						[
							[0.76, 0.4],
							[0.6, 0.52],
							[0.36, 0.52],
							[0.22, 0.38],
							[0.22, 0.14],
							[0.36, 0],
							[0.6, 0],
							[0.76, 0.12],
						],
					],
				],
				[
					104,
					[
						[
							[0.24, 0.72],
							[0.24, 0],
						],
						[
							[0.24, 0.38],
							[0.42, 0.52],
							[0.66, 0.52],
							[0.76, 0.38],
							[0.76, 0],
						],
					],
				],
				[
					105,
					[
						[
							[0.5, 0.5],
							[0.5, 0],
						],
						[
							[0.46, 0.7],
							[0.54, 0.7],
							[0.54, 0.62],
							[0.46, 0.62],
							[0.46, 0.7],
						],
					],
				],
				[
					106,
					[
						[
							[0.56, 0.5],
							[0.56, -0.08],
							[0.44, -0.18],
							[0.3, -0.16],
						],
						[
							[0.52, 0.7],
							[0.6, 0.7],
							[0.6, 0.62],
							[0.52, 0.62],
							[0.52, 0.7],
						],
					],
				],
				[
					107,
					[
						[
							[0.24, 0.72],
							[0.24, 0],
						],
						[
							[0.74, 0.52],
							[0.24, 0.18],
						],
						[
							[0.44, 0.32],
							[0.78, 0],
						],
					],
				],
				[
					108,
					[
						[
							[0.5, 0.72],
							[0.5, 0],
						],
					],
				],
				[
					109,
					[
						[
							[0.16, 0],
							[0.16, 0.52],
						],
						[
							[0.16, 0.4],
							[0.32, 0.52],
							[0.46, 0.46],
							[0.5, 0.36],
							[0.5, 0],
						],
						[
							[0.5, 0.4],
							[0.66, 0.52],
							[0.8, 0.46],
							[0.84, 0.36],
							[0.84, 0],
						],
					],
				],
				[
					110,
					[
						[
							[0.24, 0],
							[0.24, 0.52],
						],
						[
							[0.24, 0.38],
							[0.42, 0.52],
							[0.66, 0.52],
							[0.76, 0.38],
							[0.76, 0],
						],
					],
				],
				[
					111,
					[
						[
							[0.5, 0.52],
							[0.3, 0.44],
							[0.22, 0.26],
							[0.3, 0.08],
							[0.5, 0],
							[0.7, 0.08],
							[0.78, 0.26],
							[0.7, 0.44],
							[0.5, 0.52],
						],
					],
				],
				[
					112,
					[
						[
							[0.24, 0.52],
							[0.24, -0.18],
						],
						[
							[0.24, 0.4],
							[0.4, 0.52],
							[0.64, 0.52],
							[0.78, 0.38],
							[0.78, 0.14],
							[0.64, 0],
							[0.4, 0],
							[0.24, 0.12],
						],
					],
				],
				[
					113,
					[
						[
							[0.76, 0.52],
							[0.76, -0.18],
						],
						[
							[0.76, 0.4],
							[0.6, 0.52],
							[0.36, 0.52],
							[0.22, 0.38],
							[0.22, 0.14],
							[0.36, 0],
							[0.6, 0],
							[0.76, 0.12],
						],
					],
				],
				[
					114,
					[
						[
							[0.28, 0],
							[0.28, 0.52],
						],
						[
							[0.28, 0.36],
							[0.46, 0.52],
							[0.7, 0.52],
							[0.78, 0.44],
						],
					],
				],
				[
					115,
					[
						[
							[0.74, 0.42],
							[0.6, 0.52],
							[0.36, 0.52],
							[0.24, 0.42],
							[0.28, 0.32],
							[0.66, 0.24],
							[0.76, 0.14],
							[0.66, 0],
							[0.36, 0],
							[0.22, 0.1],
						],
					],
				],
				[
					116,
					[
						[
							[0.46, 0.7],
							[0.46, 0.1],
							[0.58, 0],
							[0.72, 0.04],
						],
						[
							[0.26, 0.5],
							[0.68, 0.5],
						],
					],
				],
				[
					117,
					[
						[
							[0.24, 0.52],
							[0.24, 0.14],
							[0.38, 0],
							[0.62, 0],
							[0.76, 0.14],
						],
						[
							[0.76, 0.52],
							[0.76, 0],
						],
					],
				],
				[
					118,
					[
						[
							[0.2, 0.52],
							[0.5, 0],
							[0.8, 0.52],
						],
					],
				],
				[
					119,
					[
						[
							[0.14, 0.52],
							[0.32, 0],
							[0.5, 0.36],
							[0.68, 0],
							[0.86, 0.52],
						],
					],
				],
				[
					120,
					[
						[
							[0.22, 0.52],
							[0.78, 0],
						],
						[
							[0.78, 0.52],
							[0.22, 0],
						],
					],
				],
				[
					121,
					[
						[
							[0.2, 0.52],
							[0.5, 0],
							[0.8, 0.52],
						],
						[
							[0.5, 0],
							[0.34, -0.18],
							[0.2, -0.16],
						],
					],
				],
				[
					122,
					[
						[
							[0.22, 0.52],
							[0.78, 0.52],
							[0.22, 0],
							[0.78, 0],
						],
					],
				],
				[
					123,
					[
						[
							[0.62, 0.74],
							[0.48, 0.7],
							[0.48, 0.42],
							[0.34, 0.34],
							[0.48, 0.26],
							[0.48, -0.02],
							[0.62, -0.06],
						],
					],
				],
				[
					124,
					[
						[
							[0.5, 0.74],
							[0.5, -0.06],
						],
					],
				],
				[
					125,
					[
						[
							[0.38, 0.74],
							[0.52, 0.7],
							[0.52, 0.42],
							[0.66, 0.34],
							[0.52, 0.26],
							[0.52, -0.02],
							[0.38, -0.06],
						],
					],
				],
				[
					126,
					[
						[
							[0.18, 0.32],
							[0.34, 0.42],
							[0.66, 0.24],
							[0.82, 0.34],
						],
					],
				],
			] as const
		).map(
			([code, strokes]) =>
				[
					code,
					Object.freeze(
						strokes.map((poly) => Object.freeze(poly.map((point) => Object.freeze(point)))),
					),
				] as const,
		),
	),
)

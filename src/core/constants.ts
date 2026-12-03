import type { PDFLimits } from './types.js'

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
] as const)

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
 * PDF_WINDOW_BYTES // 1024
 * ```
 */
export const PDF_WINDOW_BYTES = 1024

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
 * PDF_OBJSTM_CACHE_LIMIT // 32
 * ```
 */
export const PDF_OBJSTM_CACHE_LIMIT = 32

/**
 * Defaults the maximum decoded stream size cap to 64 MiB.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_STREAM_BYTES // 67108864
 * ```
 */
export const PDF_DEFAULT_MAX_STREAM_BYTES = 64 * 1024 * 1024

/**
 * Defaults the maximum stream decompression expansion ratio above the floor allowance.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_EXPANSION_RATIO // 100
 * ```
 */
export const PDF_DEFAULT_MAX_EXPANSION_RATIO = 100

/**
 * Defaults the small-stream byte floor below which expansion ratio checks do not reject.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_RATIO_FLOOR // 262144
 * ```
 */
export const PDF_DEFAULT_RATIO_FLOOR = 262_144

/**
 * Defaults the maximum number of `/Prev` cross-reference hops followed while opening a document.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_PREV_HOPS // 256
 * ```
 */
export const PDF_DEFAULT_MAX_PREV_HOPS = 256

/**
 * Defaults the maximum `/Pages` tree nesting depth allowed during traversal.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_PAGES_DEPTH // 64
 * ```
 */
export const PDF_DEFAULT_MAX_PAGES_DEPTH = 64

/**
 * Defaults the maximum array/dictionary syntactic nesting depth allowed during parsing.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_OBJECT_DEPTH // 64
 * ```
 */
export const PDF_DEFAULT_MAX_OBJECT_DEPTH = 64

/**
 * Defaults the maximum `/MediaBox` and `/CropBox` width or height in points.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_BOX_EXTENT // 20000
 * ```
 */
export const PDF_DEFAULT_MAX_BOX_EXTENT = 20_000

/**
 * Defaults the maximum number of content objects/streams resolved per page.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_OBJECTS_PER_PAGE // 10000
 * ```
 */
export const PDF_DEFAULT_MAX_OBJECTS_PER_PAGE = 10_000

/**
 * Defaults the maximum number of indirect objects held in the document LRU cache.
 *
 * @example
 * ```ts
 * PDF_DEFAULT_MAX_CACHE_ENTRIES // 256
 * ```
 */
export const PDF_DEFAULT_MAX_CACHE_ENTRIES = 256

/**
 * Holds the default hard safety caps applied when opening, parsing, and decoding PDF files.
 *
 * @example
 * ```ts
 * DEFAULT_PDF_LIMITS.maxStreamBytes // 67108864
 * ```
 */
export const DEFAULT_PDF_LIMITS: PDFLimits = Object.freeze({
	maxStreamBytes: PDF_DEFAULT_MAX_STREAM_BYTES,
	maxExpansionRatio: PDF_DEFAULT_MAX_EXPANSION_RATIO,
	maxPrevHops: PDF_DEFAULT_MAX_PREV_HOPS,
	maxPagesDepth: PDF_DEFAULT_MAX_PAGES_DEPTH,
	maxObjectDepth: PDF_DEFAULT_MAX_OBJECT_DEPTH,
	maxBoxExtent: PDF_DEFAULT_MAX_BOX_EXTENT,
	maxObjectsPerPage: PDF_DEFAULT_MAX_OBJECTS_PER_PAGE,
	maxCacheEntries: PDF_DEFAULT_MAX_CACHE_ENTRIES,
})

/**
 * Lists the RFC 1951 dynamic Huffman code-length alphabet permutation order.
 *
 * @example
 * ```ts
 * PDF_CODE_ORDER[0] // 16
 * ```
 */
export const PDF_CODE_ORDER: readonly number[] = Object.freeze([
	16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
])

/**
 * Maps RFC 1951 length symbols 257..285 to `[baseLength, extraBits]` pairs.
 *
 * @example
 * ```ts
 * PDF_LENGTH_CODES[0] // [3, 0]
 * ```
 */
export const PDF_LENGTH_CODES: ReadonlyArray<readonly [base: number, extra: number]> =
	Object.freeze([
		Object.freeze([3, 0] as const),
		Object.freeze([4, 0] as const),
		Object.freeze([5, 0] as const),
		Object.freeze([6, 0] as const),
		Object.freeze([7, 0] as const),
		Object.freeze([8, 0] as const),
		Object.freeze([9, 0] as const),
		Object.freeze([10, 0] as const),
		Object.freeze([11, 1] as const),
		Object.freeze([13, 1] as const),
		Object.freeze([15, 1] as const),
		Object.freeze([17, 1] as const),
		Object.freeze([19, 2] as const),
		Object.freeze([23, 2] as const),
		Object.freeze([27, 2] as const),
		Object.freeze([31, 2] as const),
		Object.freeze([35, 3] as const),
		Object.freeze([43, 3] as const),
		Object.freeze([51, 3] as const),
		Object.freeze([59, 3] as const),
		Object.freeze([67, 4] as const),
		Object.freeze([83, 4] as const),
		Object.freeze([99, 4] as const),
		Object.freeze([115, 4] as const),
		Object.freeze([131, 5] as const),
		Object.freeze([163, 5] as const),
		Object.freeze([195, 5] as const),
		Object.freeze([227, 5] as const),
		Object.freeze([258, 0] as const),
	])

/**
 * Maps RFC 1951 distance symbols 0..29 to `[baseDistance, extraBits]` pairs.
 *
 * @example
 * ```ts
 * PDF_DISTANCE_CODES[0] // [1, 0]
 * ```
 */
export const PDF_DISTANCE_CODES: ReadonlyArray<readonly [base: number, extra: number]> =
	Object.freeze([
		Object.freeze([1, 0] as const),
		Object.freeze([2, 0] as const),
		Object.freeze([3, 0] as const),
		Object.freeze([4, 0] as const),
		Object.freeze([5, 1] as const),
		Object.freeze([7, 1] as const),
		Object.freeze([9, 2] as const),
		Object.freeze([13, 2] as const),
		Object.freeze([17, 3] as const),
		Object.freeze([25, 3] as const),
		Object.freeze([33, 4] as const),
		Object.freeze([49, 4] as const),
		Object.freeze([65, 5] as const),
		Object.freeze([97, 5] as const),
		Object.freeze([129, 6] as const),
		Object.freeze([193, 6] as const),
		Object.freeze([257, 7] as const),
		Object.freeze([385, 7] as const),
		Object.freeze([513, 8] as const),
		Object.freeze([769, 8] as const),
		Object.freeze([1025, 9] as const),
		Object.freeze([1537, 9] as const),
		Object.freeze([2049, 10] as const),
		Object.freeze([3073, 10] as const),
		Object.freeze([4097, 11] as const),
		Object.freeze([6145, 11] as const),
		Object.freeze([8193, 12] as const),
		Object.freeze([12289, 12] as const),
		Object.freeze([16385, 13] as const),
		Object.freeze([24577, 13] as const),
	])

/**
 * Holds the RFC 1951 fixed Huffman literal/length bit lengths.
 *
 * @example
 * ```ts
 * PDF_FIXED_LITERAL_LENGTHS.length // 288
 * ```
 */
export const PDF_FIXED_LITERAL_LENGTHS: readonly number[] = Object.freeze(
	Array.from({ length: 288 }, (_, symbol) =>
		symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8,
	),
)

/**
 * Holds the RFC 1951 fixed Huffman distance bit lengths.
 *
 * @example
 * ```ts
 * PDF_FIXED_DISTANCE_LENGTHS.length // 32
 * ```
 */
export const PDF_FIXED_DISTANCE_LENGTHS: readonly number[] = Object.freeze(
	Array.from({ length: 32 }, () => 5),
)

import type { Raster } from '@orkestrel/image'
import type {
	PDFBox,
	PDFCFFFont,
	PDFClipRegion,
	PDFCMapToken,
	PDFColorSpace,
	PDFContentStep,
	PDFContentToken,
	PDFContour,
	PDFDashStart,
	PDFDashedContour,
	PDFDecodedImage,
	PDFDecodePolicy,
	PDFDictionary,
	PDFDocumentInterface,
	PDFFillRule,
	PDFFontEncoding,
	PDFFontProgramInterface,
	PDFGrid,
	PDFGridOptions,
	PDFImageMask,
	PDFIndirectObjectResult,
	PDFJobOutcome,
	PDFLimitInput,
	PDFLimitPolicy,
	PDFMatrix,
	PDFMarkdownOptions,
	PDFObject,
	PDFOutline,
	PDFPoint,
	PDFRasterResult,
	PDFRasterStrip,
	PDFReference,
	PDFResolvedFont,
	PDFResourceBundle,
	PDFScanState,
	PDFStreamDecodeFunction,
	PDFAnalysisState,
	PDFPageAnalysis,
	PDFPageCategory,
	PDFPageMark,
	PDFPageProfile,
	PDFPageThreshold,
	PDFTextBlock,
	PDFTextGlyph,
	PDFTextLayoutOptions,
	PDFTextPage,
	PDFTextRun,
	PDFTextState,
	PDFTrueTypeFont,
	PDFType1Font,
	PDFXRefEntry,
	PDFXRefSection,
} from './types.js'
import { decodeLatin1, decodeUTF8 } from '@orkestrel/codec'
import {
	INTRINSICS,
	isArray,
	isBoolean,
	isFiniteNumber,
	isFunction,
	isNonNegativeInteger,
	isRecord,
	isSafeInteger,
	isString,
	truncateFaultText,
} from '@orkestrel/contract'
import { isImageError, unfilterPNG } from '@orkestrel/image'
import {
	PDF_CFF_STANDARD_STRINGS,
	PDF_CHARACTER_CHUNK,
	PDF_CMAP_ENTRY_LIMIT,
	PDF_CMAP_SPAN_LIMIT,
	PDF_CMAP_TOKEN,
	PDF_DEFAULT_GRID_ALIGN,
	PDF_DEFAULT_LIMIT_POLICY,
	PDF_DEFAULT_PAGE_THRESHOLD,
	PDF_DEFAULT_TEXT_LAYOUT,
	PDF_GRAPHICS_DEPTH_LIMIT,
	PDF_GRID_PRESET_TOKENS,
	PDF_HELVETICA_WIDTHS,
	PDF_MACROMAN_UNICODE,
	PDF_PAGE_EDGE_LIMIT,
	PDF_PAINT_OPERATORS,
	PDF_PATH_EDGE_LIMIT,
	PDF_PIECE_LIMIT,
	PDF_STANDARD_ENCODING_NAMES,
	PDF_STANDARD_STROKES,
	PDF_TABLE_CELL_LIMIT,
	PDF_TAIL_SCAN_BYTES,
	PDF_TEXT_ASCENT,
	PDF_TEXT_DESCENT,
	PDF_WINANSI_UNICODE,
	PDF_WORKER_HASH_LIMIT,
	PDF_WORKER_HASH_SAMPLE,
	PDF_WORKER_HASH_STRIDES,
	PDF_WORKER_HASH_WINDOW,
} from './constants.js'
import { PDFError, isPDFError } from './errors.js'
import {
	parsePDFGlyphName,
	parsePDFHexDigit,
	parsePDFLiteralString,
	parsePDFStartXRef,
} from './parsers.js'
import {
	isPDFByteArray,
	isPDFDictionary,
	isPDFName,
	isPDFPositiveInteger,
	isPDFPositiveNumber,
	isPDFReference,
	isPDFStream,
} from './validators.js'

/**
 * Quotes untrusted text as a JSON string truncated to 160 characters for safe diagnostic messages.
 *
 * @remarks
 * Truncates through {@link truncateFaultText}, which never splits a surrogate pair.
 *
 * @param text - Raw diagnostic text
 * @returns JSON-quoted bounded string
 *
 * @example
 * ```ts
 * quotePDFFaultText('bad\ninput') // '"bad\\ninput"'
 * ```
 */
export function quotePDFFaultText(text: string): string {
	return JSON.stringify(truncateFaultText(text, 160))
}

/**
 * Wraps a host read failure into a {@link PDFError}, mapping aborted signals to `ABORT`.
 *
 * @param cause - Caught host error
 * @param message - Diagnostic message when wrapped as `SOURCE`
 * @param signal - Optional abort signal associated with the operation
 * @returns Classified {@link PDFError}
 *
 * @example
 * ```ts
 * buildPDFSourceError(new Error('ENOENT'), 'Read failed.').code // 'SOURCE'
 * ```
 */
export function buildPDFSourceError(
	cause: unknown,
	message: string,
	signal?: AbortSignal,
): PDFError {
	if (signal?.aborted === true) {
		return new PDFError('The read was aborted by its signal.', {
			code: 'ABORT',
			cause: signal.reason,
		})
	}
	if (isPDFError(cause)) return cause
	return new PDFError(message, { code: 'SOURCE', cause })
}

/**
 * Throws a {@link PDFError} with code `ABORT` when `signal` has already aborted.
 *
 * @param signal - Optional abort signal
 * @param subject - Operation label included in the error message
 * @throws {@link PDFError} With `ABORT` when `signal.aborted` is `true`
 *
 * @example
 * ```ts
 * checkPDFSignal(undefined, 'The read')
 * ```
 */
export function checkPDFSignal(signal: AbortSignal | undefined, subject: string): void {
	if (signal?.aborted === true) {
		throw new PDFError(`${subject} was aborted.`, { code: 'ABORT', cause: signal.reason })
	}
}

/**
 * Validates that `[offset, offset + length)` is a non-negative integer byte range within `size`.
 *
 * @param offset - Starting byte offset
 * @param length - Byte count to read
 * @param size - Total source byte length
 * @throws {@link PDFError} With `SOURCE` when arguments are invalid or exceed `size`
 *
 * @example
 * ```ts
 * checkPDFRead(0, 4, 8)
 * ```
 */
export function checkPDFRead(offset: number, length: number, size: number): void {
	if (
		!isNonNegativeInteger(offset) ||
		!isSafeInteger(offset) ||
		!isNonNegativeInteger(length) ||
		!isSafeInteger(length)
	) {
		throw new PDFError(
			`A read takes a non-negative integer offset and length; received offset ${String(offset)} and length ${String(length)}.`,
			{ code: 'SOURCE', context: { offset, length } },
		)
	}
	if (offset + length > size) {
		throw new PDFError(
			`The read of bytes ${offset} to ${offset + length} ends past the ${size}-byte source.`,
			{ code: 'SOURCE', context: { offset, length, size } },
		)
	}
}

/**
 * Validates that a byte source `size` is a non-negative safe integer.
 *
 * @param size - Declared source byte length
 * @param subject - Source description used in the error message
 * @throws {@link PDFError} With `SOURCE` when `size` is invalid
 *
 * @example
 * ```ts
 * checkPDFSourceSize(1024, 'An HTTP source')
 * ```
 */
export function checkPDFSourceSize(size: number, subject: string): void {
	if (isNonNegativeInteger(size) && isSafeInteger(size)) return
	throw new PDFError(`${subject} takes a non-negative integer size; received ${String(size)}.`, {
		code: 'SOURCE',
		context: { size },
	})
}

/**
 * Validates that a source `piece` chunk size is an integer from `1` through {@link PDF_PIECE_LIMIT}.
 *
 * @param piece - Maximum bytes per chunk read
 * @param subject - Source description used in the error message
 * @throws {@link PDFError} With `SOURCE` when `piece` is out of bounds
 *
 * @example
 * ```ts
 * checkPDFSourcePiece(4096, 'An HTTP source')
 * ```
 */
export function checkPDFSourcePiece(piece: number, subject: string): void {
	if (isPDFPositiveInteger(piece) && piece <= PDF_PIECE_LIMIT) return
	throw new PDFError(
		`${subject} takes a piece from 1 to ${PDF_PIECE_LIMIT} bytes; received ${String(piece)}.`,
		{ code: 'SOURCE', context: { piece } },
	)
}

/**
 * Splits `[offset, offset + length)` into consecutive `[start, pieceLength]` chunks of at most `piece` bytes.
 *
 * @param offset - Starting byte offset
 * @param length - Total byte count
 * @param piece - Maximum bytes per piece
 * @returns Ordered array of `[offset, length]` tuples
 *
 * @example
 * ```ts
 * computePDFPieces(10, 5, 2) // [[10, 2], [12, 2], [14, 1]]
 * ```
 */
export function computePDFPieces(
	offset: number,
	length: number,
	piece: number,
): ReadonlyArray<readonly [offset: number, length: number]> {
	return Array.from(
		{ length: Math.ceil(length / piece) },
		(_, index) => [offset + index * piece, Math.min(piece, length - index * piece)] as const,
	)
}

/**
 * Builds HTTP headers merging caller headers (stripping any existing `range`) with `Range: bytes=first-last`.
 *
 * @param headers - Optional caller headers
 * @param first - Inclusive starting byte
 * @param last - Inclusive ending byte
 * @returns Normalized header record
 *
 * @example
 * ```ts
 * buildPDFRangeHeaders({ Range: 'ignored', Accept: '*\/*' }, 0, 0) // { Accept: '*\/*', range: 'bytes=0-0' }
 * ```
 */
export function buildPDFRangeHeaders(
	headers: Readonly<Record<string, string>> | undefined,
	first: number,
	last: number,
): Readonly<Record<string, string>> {
	return {
		...Object.fromEntries(
			Object.entries(headers ?? {}).filter(([name]) => name.toLowerCase() !== 'range'),
		),
		range: `bytes=${first}-${last}`,
	}
}

/**
 * Formats HTTP status and `Content-Range` header details for diagnostics.
 *
 * @param response - Fetch response
 * @returns Human-readable summary string
 *
 * @example
 * ```ts
 * describePDFRangeResponse(new Response(null, { status: 200 })) // 'status 200 and Content-Range "null"'
 * ```
 */
export function describePDFRangeResponse(response: Response): string {
	return `status ${response.status} and Content-Range ${quotePDFFaultText(String(response.headers.get('content-range')))}`
}

/**
 * Executes a single HTTP byte-range `fetch` request and maps failures to `ABORT` or `SOURCE`.
 *
 * @param fetcher - `fetch`-compatible function
 * @param url - Target URL string
 * @param headers - Request headers including `range`
 * @param signal - Optional abort signal
 * @returns HTTP response
 * @throws {@link PDFError} With `ABORT` or `SOURCE` on failure
 *
 * @example
 * ```ts
 * const response = await requestPDFRange(fetch, 'https://example.com/doc.pdf', { range: 'bytes=0-0' })
 * ```
 */
export async function requestPDFRange(
	fetcher: typeof fetch,
	url: string,
	headers: Readonly<Record<string, string>>,
	signal?: AbortSignal,
): Promise<Response> {
	try {
		return await fetcher(url, signal === undefined ? { headers } : { headers, signal })
	} catch (error) {
		throw buildPDFSourceError(error, `The request for ${quotePDFFaultText(url)} failed.`, signal)
	}
}

/**
 * Reads an HTTP response body into a fresh byte array, mapping failures to `ABORT` or `SOURCE`.
 *
 * @param response - Fetch response
 * @param signal - Optional abort signal
 * @returns Fresh `Uint8Array<ArrayBuffer>`
 * @throws {@link PDFError} With `ABORT` or `SOURCE` on failure
 *
 * @example
 * ```ts
 * const bytes = await readPDFResponseBytes(new Response(new Uint8Array([1, 2])))
 * ```
 */
export async function readPDFResponseBytes(
	response: Response,
	signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
	checkPDFSignal(signal, 'The read')
	const buffer = await response.arrayBuffer().catch((error: unknown) => {
		throw buildPDFSourceError(
			error,
			`The body of ${quotePDFFaultText(response.url)} could not be read.`,
			signal,
		)
	})
	checkPDFSignal(signal, 'The read')
	return new Uint8Array(buffer)
}

/**
 * Describes a received option value for a refusal message without serializing nested data.
 *
 * @param value - Value a caller supplied
 * @returns A quoted string, a primitive's text, or a short description of a composite value
 *
 * @example
 * ```ts
 * describePDFReceivedValue('64') // '"64"'
 * describePDFReceivedValue(Number.NaN) // 'NaN'
 * describePDFReceivedValue([1]) // 'an array'
 * ```
 */
export function describePDFReceivedValue(value: unknown): string {
	if (isString(value)) return quotePDFFaultText(value)
	if (value === null || typeof value !== 'object') {
		return typeof value === 'function' ? 'a function' : String(value)
	}
	return isArray(value) ? 'an array' : 'an object'
}

/**
 * Checks that a limit group is a plain record whose keys all belong to the declared group.
 *
 * @param value - Group value a caller supplied
 * @param path - Key path of the group, such as `limits.stream`
 * @param keys - Keys the group declares
 * @throws {@link PDFError} With `LIMIT` naming the path when the value is not a plain record or carries an undeclared key
 *
 * @example
 * ```ts
 * checkPDFLimitGroup({ bytes: 1 }, 'limits.stream', ['bytes', 'ratio', 'floor']) // passes
 * ```
 */
export function checkPDFLimitGroup(
	value: unknown,
	path: string,
	keys: readonly string[],
): asserts value is Readonly<Record<string, unknown>> {
	if (!isRecord(value)) {
		throw new PDFError(
			`The PDF limit ${path} must be a plain record of ${keys.join(', ')}; it received ${describePDFReceivedValue(value)}.`,
			{ code: 'LIMIT', context: { path } },
		)
	}
	const undeclared = Object.keys(value).find((key) => !keys.includes(key))
	if (undeclared !== undefined) {
		throw new PDFError(
			`The PDF limit ${path} carries the undeclared key ${quotePDFFaultText(undeclared)}; expected only ${keys.join(', ')}.`,
			{ code: 'LIMIT', context: { path, key: undeclared } },
		)
	}
}

/**
 * Returns one validated limit value, or its default when the caller omitted it.
 *
 * @param value - Value a caller supplied, or `undefined`
 * @param fallback - Default cap
 * @param path - Key path of the cap, such as `limits.stream.bytes`
 * @param guard - Guard the value must pass
 * @param expected - Shape the guard admits, written for the refusal message
 * @returns The supplied value, or `fallback` when `value` is `undefined`
 * @throws {@link PDFError} With `LIMIT` naming the path, the expected shape, and the received value
 *
 * @example
 * ```ts
 * resolvePDFLimit(undefined, 256, 'limits.hops', isNonNegativeInteger, 'a non-negative integer') // 256
 * ```
 */
export function resolvePDFLimit(
	value: unknown,
	fallback: number,
	path: string,
	guard: (value: unknown) => value is number,
	expected: string,
): number {
	if (value === undefined) return fallback
	if (!guard(value)) {
		throw new PDFError(
			`The PDF limit ${path} must be ${expected}; it received ${describePDFReceivedValue(value)}.`,
			{ code: 'LIMIT', context: { path } },
		)
	}
	return value
}

/**
 * Merges limit overrides with {@link PDF_DEFAULT_LIMIT_POLICY} after admitting the override record whole.
 *
 * @remarks
 * Refuses a value that is not a plain record, a key outside {@link PDFLimitPolicy}, and a cap of the wrong
 * shape, naming the key path in each refusal. Caps that count things are positive integers, `hops`
 * and `stream.floor` are non-negative integers, and `stream.ratio` and `extent` are positive numbers.
 *
 * @param limits - Optional limit overrides
 * @returns The complete validated limits
 * @throws {@link PDFError} With `LIMIT` when the overrides are malformed
 *
 * @example
 * ```ts
 * resolvePDFLimits({ extent: 10_000 }).extent // 10000
 * resolvePDFLimits({ stream: { bytes: 1024 } }).stream.ratio // 100
 * ```
 */
export function resolvePDFLimits(limits?: PDFLimitInput): PDFLimitPolicy {
	if (limits === undefined) return PDF_DEFAULT_LIMIT_POLICY
	const defaults = PDF_DEFAULT_LIMIT_POLICY
	checkPDFLimitGroup(limits, 'limits', Object.keys(defaults))
	const root = { ...limits }
	const rawStream = root.stream ?? {}
	const rawDepth = root.depth ?? {}
	checkPDFLimitGroup(rawStream, 'limits.stream', Object.keys(defaults.stream))
	checkPDFLimitGroup(rawDepth, 'limits.depth', Object.keys(defaults.depth))
	const stream = { ...rawStream }
	const depth = { ...rawDepth }
	const integer = 'a positive integer'
	return Object.freeze({
		stream: Object.freeze({
			bytes: resolvePDFLimit(
				stream.bytes,
				defaults.stream.bytes,
				'limits.stream.bytes',
				isPDFPositiveInteger,
				integer,
			),
			ratio: resolvePDFLimit(
				stream.ratio,
				defaults.stream.ratio,
				'limits.stream.ratio',
				isPDFPositiveNumber,
				'a positive finite number',
			),
			floor: resolvePDFLimit(
				stream.floor,
				defaults.stream.floor,
				'limits.stream.floor',
				(value): value is number => isNonNegativeInteger(value) && isSafeInteger(value),
				'a non-negative integer',
			),
		}),
		hops: resolvePDFLimit(
			root.hops,
			defaults.hops,
			'limits.hops',
			(value): value is number => isNonNegativeInteger(value) && isSafeInteger(value),
			'a non-negative integer',
		),
		depth: Object.freeze({
			pages: resolvePDFLimit(
				depth.pages,
				defaults.depth.pages,
				'limits.depth.pages',
				isPDFPositiveInteger,
				integer,
			),
			objects: resolvePDFLimit(
				depth.objects,
				defaults.depth.objects,
				'limits.depth.objects',
				isPDFPositiveInteger,
				integer,
			),
		}),
		extent: resolvePDFLimit(
			root.extent,
			defaults.extent,
			'limits.extent',
			isPDFPositiveNumber,
			'a positive finite number',
		),
		contents: resolvePDFLimit(
			root.contents,
			defaults.contents,
			'limits.contents',
			isPDFPositiveInteger,
			integer,
		),
		cache: resolvePDFLimit(
			root.cache,
			defaults.cache,
			'limits.cache',
			isPDFPositiveInteger,
			integer,
		),
	})
}

/**
 * Snaps a raw pixel length to the nearest positive multiple of `align`.
 *
 * @param value - Unaligned pixel length
 * @param align - Positive alignment step in pixels
 * @returns Aligned pixel length (`>= align`)
 *
 * @example
 * ```ts
 * snapPDFGridSide(620, 32) // 608
 * ```
 */
export function snapPDFGridSide(value: number, align: number): number {
	return Math.max(align, Math.round(value / align) * align)
}

/**
 * Trims a patch grid one column or row at a time until it fits `budget`, keeping the page aspect.
 *
 * @param columns - Starting number of grid columns (`>= 1`)
 * @param rows - Starting number of grid rows (`>= 1`)
 * @param budget - Maximum `columns * rows` the grid may hold
 * @param aspect - Page width over height the trimmed grid approaches
 * @param depth - Number of trims already made; trimming stops at `1024`. Default: `0`
 * @returns Tuple `[columns, rows]` whose product fits `budget`, or `[1, 1]` when none does
 *
 * @example
 * ```ts
 * computePDFGridSides(20, 25, 400, 0.8) // [18, 22]
 * ```
 */
export function computePDFGridSides(
	columns: number,
	rows: number,
	budget: number,
	aspect: number,
	depth = 0,
): readonly [columns: number, rows: number] {
	if (depth >= 1024 || columns * rows <= budget || (columns === 1 && rows === 1)) {
		return [columns, rows]
	}
	const dropColumn =
		columns > 1 ? Math.abs((columns - 1) / rows - aspect) : Number.POSITIVE_INFINITY
	const dropRow = rows > 1 ? Math.abs(columns / (rows - 1) - aspect) : Number.POSITIVE_INFINITY
	return dropColumn < dropRow
		? computePDFGridSides(columns - 1, rows, budget, aspect, depth + 1)
		: computePDFGridSides(columns, rows - 1, budget, aspect, depth + 1)
}

/**
 * Throws a {@link PDFError} with code `FORMAT` unless a page extent is positive and finite.
 *
 * @param widthPt - Page width in points
 * @param heightPt - Page height in points
 * @throws {@link PDFError} With `FORMAT` when either side is not a finite number above `0`
 *
 * @example
 * ```ts
 * checkPDFPageExtent(612, 792)
 * ```
 */
export function checkPDFPageExtent(widthPt: number, heightPt: number): void {
	if (!isFiniteNumber(widthPt) || widthPt <= 0 || !isFiniteNumber(heightPt) || heightPt <= 0) {
		throw new PDFError(`Invalid PDF page dimensions ${String(widthPt)}x${String(heightPt)}.`, {
			code: 'FORMAT',
			context: { widthPt, heightPt },
		})
	}
}

/**
 * Computes `align`-aligned pixel dimensions and vision-encoder patch-grid token counts for a PDF page size.
 *
 * @param widthPt - Page width in points (1/72 inch)
 * @param heightPt - Page height in points (1/72 inch)
 * @param options - Optional preset, token cap, DPI, explicit pixel dimensions, or alignment
 * @returns Aligned {@link PDFGrid} geometry and point-to-pixel scales
 * @throws {@link PDFError} With `FORMAT` when dimensions or options are non-positive or invalid
 *
 * @example
 * ```ts
 * computePDFGrid(612, 792, { preset: 'dense' }) // { width: 896, height: 1152, columns: 28, rows: 36, tokens: 1008, ... }
 * ```
 */
export function computePDFGrid(
	widthPt: number,
	heightPt: number,
	options?: PDFGridOptions,
): PDFGrid {
	checkPDFPageExtent(widthPt, heightPt)
	const {
		align = PDF_DEFAULT_GRID_ALIGN,
		width: rawW,
		height: rawH,
		dpi,
		tokens: rawTokens,
		preset = 'balanced',
	} = options ?? {}
	if (!isPDFPositiveInteger(align)) {
		throw new PDFError(`Invalid grid align multiple ${String(align)}.`, {
			code: 'FORMAT',
			context: { align },
		})
	}
	if (rawW !== undefined || rawH !== undefined) {
		if (
			(rawW !== undefined && (!isFiniteNumber(rawW) || rawW <= 0)) ||
			(rawH !== undefined && (!isFiniteNumber(rawH) || rawH <= 0))
		) {
			throw new PDFError('Grid explicit width and height must be positive finite numbers.', {
				code: 'FORMAT',
			})
		}
		const width =
			rawW !== undefined
				? snapPDFGridSide(rawW, align)
				: snapPDFGridSide(((rawH ?? align) * widthPt) / heightPt, align)
		const height =
			rawH !== undefined
				? snapPDFGridSide(rawH, align)
				: snapPDFGridSide((width * heightPt) / widthPt, align)
		const columns = width / align
		const rows = height / align
		return {
			width,
			height,
			columns,
			rows,
			tokens: columns * rows,
			scale: [width / widthPt, height / heightPt],
		}
	}
	if (dpi !== undefined) {
		if (!isFiniteNumber(dpi) || dpi <= 0) {
			throw new PDFError(`Invalid grid DPI ${String(dpi)}.`, { code: 'FORMAT' })
		}
		const width = snapPDFGridSide((widthPt * dpi) / 72, align)
		const height = snapPDFGridSide((heightPt * dpi) / 72, align)
		const columns = width / align
		const rows = height / align
		return {
			width,
			height,
			columns,
			rows,
			tokens: columns * rows,
			scale: [width / widthPt, height / heightPt],
		}
	}
	const budget = rawTokens ?? PDF_GRID_PRESET_TOKENS[preset]
	if (!isPDFPositiveInteger(budget)) {
		throw new PDFError(
			`Invalid grid tokens ${describePDFReceivedValue(budget)}; expected a positive integer.`,
			{
				code: 'FORMAT',
				context: { tokens: budget },
			},
		)
	}
	const targetArea = budget * align * align
	const scale = Math.sqrt(targetArea / (widthPt * heightPt))
	const idealCols = (widthPt * scale) / align
	const idealRows = (heightPt * scale) / align
	const aspect = widthPt / heightPt
	const [cols, rows] = computePDFGridSides(
		Math.max(1, Math.round(idealCols)),
		Math.max(1, Math.round(idealRows)),
		budget,
		aspect,
	)
	const width = cols * align
	const height = rows * align
	return {
		width,
		height,
		columns: cols,
		rows,
		tokens: cols * rows,
		scale: [width / widthPt, height / heightPt],
	}
}

/**
 * Resolves pixel buffer dimensions for page rasterization, honoring unaligned explicit pixel sizes.
 *
 * @param widthPt - Effective rotated page width in points
 * @param heightPt - Effective rotated page height in points
 * @param options - Optional render or grid options
 * @returns Resolved pixel width and height
 * @throws {@link PDFError} With `FORMAT` when a page side or an option is not positive and finite
 *
 * @example
 * ```ts
 * resolvePDFRenderDimensions(227, 149, { width: 227, height: 149 }) // { width: 227, height: 149 }
 * ```
 */
export function resolvePDFRenderDimensions(
	widthPt: number,
	heightPt: number,
	options?: PDFGridOptions,
): { readonly width: number; readonly height: number } {
	checkPDFPageExtent(widthPt, heightPt)
	if (options === undefined) {
		const grid = computePDFGrid(widthPt, heightPt)
		return { width: grid.width, height: grid.height }
	}
	const snapshot: PDFGridOptions = { ...options }
	const { align, width: rawWidth, height: rawHeight, dpi } = snapshot
	if (align === undefined) {
		if (rawWidth !== undefined && rawHeight !== undefined) {
			if (
				!isFiniteNumber(rawWidth) ||
				rawWidth <= 0 ||
				!isFiniteNumber(rawHeight) ||
				rawHeight <= 0
			) {
				throw new PDFError('Render width and height must be positive finite numbers.', {
					code: 'FORMAT',
				})
			}
			return {
				width: Math.max(1, Math.round(rawWidth)),
				height: Math.max(1, Math.round(rawHeight)),
			}
		}
		if (dpi !== undefined) {
			if (!isFiniteNumber(dpi) || dpi <= 0) {
				throw new PDFError(`Invalid render DPI ${String(dpi)}.`, { code: 'FORMAT' })
			}
			return {
				width: Math.max(1, Math.round((widthPt * dpi) / 72)),
				height: Math.max(1, Math.round((heightPt * dpi) / 72)),
			}
		}
	}
	const grid = computePDFGrid(widthPt, heightPt, snapshot)
	return { width: grid.width, height: grid.height }
}

/**
 * Advances past the PDF whitespace and `%` comment runs that start at `offset`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @returns Byte offset of the first non-whitespace, non-comment byte
 *
 * @example
 * ```ts
 * advancePDFTrivia(new TextEncoder().encode('  % c\n42'), 0) // 6
 * ```
 */
export function advancePDFTrivia(bytes: Uint8Array, offset: number): number {
	let pos = offset
	let inComment = false
	for (let step = offset; step < bytes.length; step += 1) {
		const byte = bytes[step] ?? 0
		if (inComment) {
			if (byte === 10 || byte === 13) inComment = false
			pos = step + 1
		} else if (
			byte === 0 ||
			byte === 9 ||
			byte === 10 ||
			byte === 12 ||
			byte === 13 ||
			byte === 32
		) {
			pos = step + 1
		} else if (byte === 37) {
			inComment = true
			pos = step + 1
		} else {
			break
		}
	}
	return pos
}

/**
 * Reads an unsigned big-endian integer of `width` bytes (`0 <= width <= 6`) from `bytes`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @param width - Number of bytes to read
 * @returns Non-negative integer value (`0` when `width === 0`)
 *
 * @example
 * ```ts
 * readPDFBigEndianUint(new Uint8Array([0x01, 0x02]), 0, 2) // 258
 * ```
 */
export function readPDFBigEndianUint(bytes: Uint8Array, offset: number, width: number): number {
	let value = 0
	for (let index = 0; index < width; index += 1) {
		value = value * 256 + (bytes[offset + index] ?? 0)
	}
	return value
}

/**
 * Matches a `Uint8Array` whose leading `%PDF-` header and trailing `startxref` marker form a PDF container.
 *
 * @param bytes - Candidate byte buffer
 * @returns `true` when `bytes` starts with `%PDF-[12].[0-9]` followed by CR or LF and ends with `startxref ... %%EOF`; `false` otherwise
 *
 * @example
 * ```ts
 * matchesPDF(new TextEncoder().encode('%PDF-1.7\nstartxref\n0\n%%EOF')) // true
 * matchesPDF(new TextEncoder().encode('not a pdf')) // false
 * ```
 */
export function matchesPDF(bytes: Uint8Array): boolean {
	if (!(bytes instanceof Uint8Array) || bytes.length < 16) return false
	if (
		bytes[0] !== 0x25 ||
		bytes[1] !== 0x50 ||
		bytes[2] !== 0x44 ||
		bytes[3] !== 0x46 ||
		bytes[4] !== 0x2d
	) {
		return false
	}
	const major = bytes[5]
	const minor = bytes[7]
	const eol = bytes[8]
	if (
		(major !== 0x31 && major !== 0x32) ||
		bytes[6] !== 0x2e ||
		minor === undefined ||
		minor < 0x30 ||
		minor > 0x39 ||
		(eol !== 0x0d && eol !== 0x0a)
	) {
		return false
	}
	const tailStart = Math.max(0, bytes.length - PDF_TAIL_SCAN_BYTES)
	return parsePDFStartXRef(bytes.subarray(tailStart)) !== undefined
}

/**
 * Applies a form XObject's `/Matrix` entry to the matrix current where the form is drawn.
 *
 * @remarks
 * A non-number member of the six-element array reads as `0`.
 *
 * @param ctm - Matrix current at the `Do` operator
 * @param matrix - Resolved `/Matrix` entry of the form dictionary
 * @returns `ctm` unchanged unless `matrix` is an array of six entries; otherwise `ctm` multiplied by the form matrix through {@link multiplyPDFMatrix}
 *
 * @example
 * ```ts
 * applyPDFFormMatrix([1, 0, 0, 1, 10, 0], [2, 0, 0, 2, 5, 7]) // [2, 0, 0, 2, 15, 7]
 * ```
 */
export function applyPDFFormMatrix(ctm: PDFMatrix, matrix: PDFObject): PDFMatrix {
	if (!Array.isArray(matrix) || matrix.length !== 6) return ctm
	const [a, b, c, d, e, f] = matrix.map((value) => (isFiniteNumber(value) ? value : 0))
	return multiplyPDFMatrix(ctm, [a ?? 1, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0])
}

/**
 * Multiplies two 6-element PDF 2D affine matrices as `left * right`.
 *
 * @param left - Matrix applied first
 * @param right - Matrix applied second
 * @returns Product matrix in `[a, b, c, d, e, f]` order
 *
 * @example
 * ```ts
 * multiplyPDFMatrix([2, 0, 0, 2, 0, 0], [1, 0, 0, 1, 5, 7]) // [2, 0, 0, 2, 5, 7]
 * ```
 */
export function multiplyPDFMatrix(left: PDFMatrix, right: PDFMatrix): PDFMatrix {
	return [
		left[0] * right[0] + left[2] * right[1],
		left[1] * right[0] + left[3] * right[1],
		left[0] * right[2] + left[2] * right[3],
		left[1] * right[2] + left[3] * right[3],
		left[0] * right[4] + left[2] * right[5] + left[4],
		left[1] * right[4] + left[3] * right[5] + left[5],
	]
}

/**
 * Transforms a 2D point by a 6-element PDF affine matrix.
 *
 * @param matrix - Affine matrix in `[a, b, c, d, e, f]` order
 * @param x - Point x coordinate
 * @param y - Point y coordinate
 * @returns Transformed point `[x', y']`
 *
 * @example
 * ```ts
 * transformPDFPoint([2, 0, 0, 3, 10, 20], 1, 1) // [12, 23]
 * ```
 */
export function transformPDFPoint(matrix: PDFMatrix, x: number, y: number): PDFPoint {
	return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
}

/**
 * Inverts a 6-element PDF affine matrix.
 *
 * @param matrix - Affine matrix in `[a, b, c, d, e, f]` order
 * @returns The inverse matrix, or `undefined` when the matrix is singular
 *
 * @example
 * ```ts
 * invertPDFMatrix([2, 0, 0, 4, 6, 8]) // [0.5, -0, -0, 0.25, -3, -2]
 * ```
 */
export function invertPDFMatrix(matrix: PDFMatrix): PDFMatrix | undefined {
	const [a, b, c, d, e, f] = matrix
	const det = a * d - b * c
	if (Math.abs(det) < 1e-12) return undefined
	const invDet = 1 / det
	return [
		d * invDet,
		-b * invDet,
		-c * invDet,
		a * invDet,
		(c * f - d * e) * invDet,
		(b * e - a * f) * invDet,
	]
}

/**
 * Computes the page-to-pixel transformation matrix for a crop box, a page rotation, and a target buffer size.
 *
 * @param cropBox - Visible page rectangle `[x0, y0, x1, y1]` in points
 * @param rotate - Page rotation in degrees (`0`, `90`, `180`, or `270`)
 * @param targetWidth - Target buffer width in pixels
 * @param targetHeight - Target buffer height in pixels
 * @param isotropic - If `true`, scales both axes by the smaller factor and centers the page; if `false`, stretches each axis to the target. Default: `false`
 * @returns Matrix mapping page space to pixel space with the origin at the top left
 *
 * @example
 * ```ts
 * computePDFPageTransform([0, 0, 100, 200], 0, 50, 100) // [0.5, 0, 0, -0.5, 0, 100]
 * ```
 */
export function computePDFPageTransform(
	cropBox: PDFBox,
	rotate: number,
	targetWidth: number,
	targetHeight: number,
	isotropic = false,
): PDFMatrix {
	const [cx0, cy0, cx1, cy1] = cropBox
	const rawW = cx1 - cx0
	const rawH = cy1 - cy0
	const pageW = rotate === 90 || rotate === 270 ? rawH : rawW
	const pageH = rotate === 90 || rotate === 270 ? rawW : rawH
	const sxRaw = targetWidth / pageW
	const syRaw = targetHeight / pageH
	const sx = isotropic ? Math.min(sxRaw, syRaw) : sxRaw
	const sy = isotropic ? Math.min(sxRaw, syRaw) : syRaw
	const tx = isotropic ? (targetWidth - pageW * sx) * 0.5 : 0
	const ty = isotropic ? (targetHeight - pageH * sy) * 0.5 : 0
	const scaleMat: PDFMatrix = [sx, 0, 0, sy, tx, ty]
	const rotMat: PDFMatrix =
		rotate === 90
			? [0, 1, 1, 0, -cy0, -cx0]
			: rotate === 180
				? [-1, 0, 0, 1, cx1, -cy0]
				: rotate === 270
					? [0, -1, -1, 0, cy1, cx1]
					: [1, 0, 0, -1, -cx0, cy1]
	return multiplyPDFMatrix(scaleMat, rotMat)
}

/**
 * Advances a page scan by one content token without changing the state it receives.
 *
 * @param state - State the scan holds before `token`
 * @param token - Next content token of the page
 * @returns The state after `token`: operands collected, matrices saved or restored, and images counted
 *
 * @example
 * ```ts
 * const tokens: readonly PDFContentToken[] = [{ category: 'name', value: 'Im0' }, { category: 'operator', value: 'Do' }]
 * tokens.reduce(advancePDFScan, PDF_SCAN_INITIAL).count // 1
 * ```
 */
export function advancePDFScan(state: PDFScanState, token: PDFContentToken): PDFScanState {
	if (token.category === 'number') {
		const numbers =
			state.numbers.length >= 6
				? [...state.numbers.slice(-5), token.value]
				: [...state.numbers, token.value]
		return { ...state, numbers }
	}
	if (token.category === 'name') return { ...state, last: token.value }
	if (token.category === 'image') {
		return {
			...state,
			count: state.count + 1,
			inline: { category: 'stream', dictionary: token.dictionary, raw: token.raw },
			drawn: state.ctm,
			numbers: [],
			last: undefined,
		}
	}
	const cleared: PDFScanState = { ...state, numbers: [], last: undefined }
	if (token.category !== 'operator') return cleared
	const op = token.value
	const renderMode = state.renderMode ?? 0
	if (op === 'q') {
		const modeStack = state.modeStack ?? []
		return {
			...cleared,
			stack: [...state.stack, state.ctm],
			modeStack: [...modeStack, renderMode],
		}
	}
	if (op === 'Q') {
		const modeStack = state.modeStack ?? []
		return {
			...cleared,
			ctm: state.stack.at(-1) ?? state.ctm,
			stack: state.stack.slice(0, -1),
			renderMode: modeStack.at(-1) ?? renderMode,
			modeStack: modeStack.slice(0, -1),
		}
	}
	if (op === 'cm' && state.numbers.length >= 6) {
		const tail = state.numbers.slice(-6)
		return {
			...cleared,
			ctm: multiplyPDFMatrix(state.ctm, [
				tail[0] ?? 1,
				tail[1] ?? 0,
				tail[2] ?? 0,
				tail[3] ?? 1,
				tail[4] ?? 0,
				tail[5] ?? 0,
			]),
		}
	}
	if (op === 'Tr' && state.numbers.length >= 1) {
		return { ...cleared, renderMode: Math.floor(state.numbers.at(-1) ?? 0) }
	}
	if (op === 'W' || op === 'W*') return { ...cleared, clipped: true }
	if (op === 'gs' && state.last !== undefined) {
		return { ...cleared, extGStates: [...(state.extGStates ?? []), state.last] }
	}
	if (PDF_PAINT_OPERATORS.includes(op)) return { ...cleared, blocked: true }
	if ((op === 'Tj' || op === 'TJ' || op === "'" || op === '"') && renderMode !== 3) {
		return { ...cleared, blocked: true }
	}
	if (op === 'Do' && state.last !== undefined) {
		return { ...cleared, count: state.count + 1, name: state.last, drawn: state.ctm }
	}
	return cleared
}

/**
 * Reads up to 16 most-significant-bit-first bits from a byte buffer, zero-padding past its end.
 *
 * @param bytes - Byte buffer
 * @param bitPosition - Bit offset of the first bit to read
 * @param bitCount - Number of bits to read (`0..16`)
 * @returns Unsigned integer holding the bits, first bit most significant
 *
 * @example
 * ```ts
 * readPDFBigEndianBits(new Uint8Array([0b10110101]), 0, 3) // 5
 * ```
 */
export function readPDFBigEndianBits(
	bytes: Uint8Array,
	bitPosition: number,
	bitCount: number,
): number {
	const byteIdx = Math.floor(bitPosition / 8)
	const shift = bitPosition % 8
	const raw =
		((bytes[byteIdx] ?? 0) << 16) | ((bytes[byteIdx + 1] ?? 0) << 8) | (bytes[byteIdx + 2] ?? 0)
	return (raw >>> (24 - shift - bitCount)) & ((1 << bitCount) - 1)
}

/**
 * Computes the CFF Type 2 subroutine bias for a subroutine index of `count` entries.
 *
 * @param count - Number of subroutines in the index
 * @returns Bias to add to a subroutine operand: `107`, `1131`, or `32768`
 *
 * @example
 * ```ts
 * computePDFCFFSubroutineBias(1239) // 107
 * computePDFCFFSubroutineBias(1240) // 1131
 * ```
 */
export function computePDFCFFSubroutineBias(count: number): number {
	return count < 1240 ? 107 : count < 33_900 ? 1131 : 32_768
}

/**
 * Finds the dash pattern slot and the length left in it where a dash `phase` begins.
 *
 * @param pattern - Alternating on and off lengths
 * @param dashPhase - Distance into the pattern at which the line starts; wrapped once into one cycle
 * @returns The slot index and the length left in that slot; the first slot when the pattern has no length
 *
 * @example
 * ```ts
 * resolvePDFDashStart([3, 2], 4) // { index: 1, left: 1 }
 * ```
 */
export function resolvePDFDashStart(pattern: readonly number[], dashPhase: number): PDFDashStart {
	const total = pattern.reduce((sum, value) => sum + Math.max(0, value), 0)
	const fallback: PDFDashStart = { index: 0, left: Math.max(1e-4, pattern[0] ?? 1) }
	if (!(total > 0)) return fallback
	const phase = ((dashPhase % total) + total) % total
	let consumed = 0
	for (let index = 0; index < pattern.length; index += 1) {
		const length = Math.max(0, pattern[index] ?? 0)
		const into = phase - consumed
		if (into < length) return { index, left: length - into }
		consumed += length
	}
	return fallback
}

/**
 * Maps a 2-byte CID through a font's `/CIDToGIDMap` to a glyph id, or keeps the CID when the font has none.
 *
 * @param font - Resolved composite font
 * @param code - Character identifier
 * @returns Glyph id
 *
 * @example
 * ```ts
 * resolvePDFCIDGlyphId({ ...font, cidToGID: Uint8Array.of(0, 0, 0, 7) }, 1) // 7
 * ```
 */
export function resolvePDFCIDGlyphId(font: PDFResolvedFont, code: number): number {
	return font.cidToGID !== undefined
		? ((font.cidToGID[code * 2] ?? 0) << 8) | (font.cidToGID[code * 2 + 1] ?? 0)
		: code
}

/**
 * Decrypts PostScript Type 1 `eexec` or charstring cipher bytes with the standard 52845/22719 key schedule.
 *
 * @param bytes - Encrypted bytes
 * @param initialKey - Starting key: `55665` for `eexec`, `4330` for a charstring
 * @param skipBytes - Number of leading random plaintext bytes to drop
 * @returns Plaintext without its first `skipBytes` bytes
 *
 * @example
 * ```ts
 * decryptPDFType1Cipher(new Uint8Array(4), 55_665, 4).length // 0
 * ```
 */
export function decryptPDFType1Cipher(
	bytes: Uint8Array,
	initialKey: number,
	skipBytes: number,
): Uint8Array<ArrayBuffer> {
	if (bytes.length <= skipBytes) return new Uint8Array(0)
	const out = new Uint8Array(bytes.length - skipBytes)
	let key = initialKey
	for (let index = 0; index < bytes.length; index += 1) {
		const cipher = bytes[index] ?? 0
		const plain = cipher ^ (key >>> 8)
		key = ((cipher + key) * 52845 + 22719) & 0xffff
		if (index >= skipBytes) out[index - skipBytes] = plain
	}
	return out
}

/**
 * Reverses PNG scanline filtering (`Predictor` `10` through `15`) on decoded stream bytes.
 *
 * @param bytes - Filtered bytes: one filter-type byte then one row of samples, repeated per row
 * @param parameters - Predictor geometry from `/DecodeParms`; each of `colors`, `bitsPerComponent`, and `columns` defaults to the PDF default
 * @returns The unfiltered rows without their filter-type bytes
 * @throws {@link PDFError} With `FORMAT` on invalid geometry or an unknown row filter type
 *
 * @example
 * ```ts
 * applyPDFPNGPredictor(Uint8Array.of(0, 7, 9), { columns: 2 }) // Uint8Array [7, 9]
 * ```
 */
export function applyPDFPNGPredictor(
	bytes: Uint8Array,
	parameters?: PDFDecodePolicy,
): Uint8Array<ArrayBuffer> {
	const colors = parameters?.colors ?? 1
	const bpc = parameters?.bitsPerComponent ?? 8
	const columns = parameters?.columns ?? 1
	if (
		!isPDFPositiveInteger(colors) ||
		!isPDFPositiveInteger(bpc) ||
		!isPDFPositiveInteger(columns)
	) {
		throw new PDFError('Invalid PNG predictor /DecodeParms geometry.', { code: 'FORMAT' })
	}
	const bpp = Math.max(1, Math.ceil((colors * bpc) / 8))
	const rowBytes = Math.ceil((colors * bpc * columns) / 8)
	const rows = Math.floor(bytes.length / (1 + rowBytes))
	try {
		return unfilterPNG(bytes, 0, rows, rowBytes, bpp)
	} catch (error) {
		if (isImageError(error)) {
			throw new PDFError(error.message, {
				code: 'FORMAT',
				...(error.context !== undefined ? { context: error.context } : {}),
				cause: error,
			})
		}
		throw error
	}
}

/**
 * Reverses TIFF Predictor 2 horizontal differencing on decoded stream bytes.
 *
 * @param bytes - Differenced rows
 * @param parameters - Predictor geometry from `/DecodeParms`; each of `colors`, `bitsPerComponent`, and `columns` defaults to the PDF default
 * @returns A copy of `bytes` with every sample summed with the sample one pixel to its left
 * @throws {@link PDFError} With `FORMAT` on invalid geometry or `UNSUPPORTED` on a `bitsPerComponent` other than `1`, `2`, `4`, `8`, or `16`
 *
 * @example
 * ```ts
 * applyPDFTIFFPredictor(Uint8Array.of(1, 1, 1), { columns: 3 }) // Uint8Array [1, 2, 3]
 * ```
 */
export function applyPDFTIFFPredictor(
	bytes: Uint8Array,
	parameters?: PDFDecodePolicy,
): Uint8Array<ArrayBuffer> {
	const colors = parameters?.colors ?? 1
	const bpc = parameters?.bitsPerComponent ?? 8
	const columns = parameters?.columns ?? 1
	if (!isPDFPositiveInteger(colors) || !isPDFPositiveInteger(columns)) {
		throw new PDFError('Invalid TIFF predictor /DecodeParms geometry.', { code: 'FORMAT' })
	}
	if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8 && bpc !== 16) {
		throw new PDFError(`Unsupported TIFF predictor BitsPerComponent ${String(bpc)}.`, {
			code: 'UNSUPPORTED',
			context: { bpc },
		})
	}
	const samplesPerRow = colors * columns
	const rowBytes = Math.ceil((samplesPerRow * bpc) / 8)
	const rows = Math.floor(bytes.length / rowBytes)
	const out = new Uint8Array(bytes)
	if (bpc === 8) {
		for (let y = 0; y < rows; y += 1) {
			const rowStart = y * rowBytes
			for (let x = colors; x < rowBytes; x += 1) {
				out[rowStart + x] = ((out[rowStart + x] ?? 0) + (out[rowStart + x - colors] ?? 0)) & 0xff
			}
		}
		return out
	}
	if (bpc === 16) {
		for (let y = 0; y < rows; y += 1) {
			const rowStart = y * rowBytes
			for (let s = colors; s < samplesPerRow; s += 1) {
				const curOff = rowStart + s * 2
				const prevOff = rowStart + (s - colors) * 2
				const curVal = ((out[curOff] ?? 0) << 8) | (out[curOff + 1] ?? 0)
				const prevVal = ((out[prevOff] ?? 0) << 8) | (out[prevOff + 1] ?? 0)
				const sum = (curVal + prevVal) & 0xffff
				out[curOff] = sum >>> 8
				out[curOff + 1] = sum & 0xff
			}
		}
		return out
	}
	const mask = (1 << bpc) - 1
	const perByte = 8 / bpc
	for (let y = 0; y < rows; y += 1) {
		const rowStart = y * rowBytes
		const samples = new Uint8Array(samplesPerRow)
		for (let s = 0; s < samplesPerRow; s += 1) {
			const byteIdx = rowStart + Math.floor(s / perByte)
			const shift = (perByte - 1 - (s % perByte)) * bpc
			const raw = ((out[byteIdx] ?? 0) >>> shift) & mask
			const prev = s >= colors ? (samples[s - colors] ?? 0) : 0
			samples[s] = (raw + prev) & mask
		}
		for (let b = 0; b < rowBytes; b += 1) {
			let packed = 0
			for (let slot = 0; slot < perByte; slot += 1) {
				packed |= (samples[b * perByte + slot] ?? 0) << ((perByte - 1 - slot) * bpc)
			}
			out[rowStart + b] = packed
		}
	}
	return out
}

/**
 * Checks that a page box has positive extent and stays within `maxExtent`.
 *
 * @param box - Page rectangle `[x0, y0, x1, y1]`
 * @param maxExtent - Largest width or height allowed, in points
 * @returns The same box when it passes
 * @throws {@link PDFError} With `FORMAT` on a non-positive width or height, or `LIMIT` past `maxExtent`
 *
 * @example
 * ```ts
 * checkPDFBox([0, 0, 612, 792], 14_400) // [0, 0, 612, 792]
 * ```
 */
export function checkPDFBox(box: PDFBox, maxExtent: number): PDFBox {
	const width = box[2] - box[0]
	const height = box[3] - box[1]
	if (!(width > 0 && height > 0)) {
		throw new PDFError(`Invalid non-positive PDF page box dimensions ${width}x${height}.`, {
			code: 'FORMAT',
			context: { box },
		})
	}
	if (width > maxExtent || height > maxExtent) {
		throw new PDFError(`PDF page box extent ${width}x${height} exceeds limit of ${maxExtent} pt.`, {
			code: 'LIMIT',
			context: { width, height, maxExtent },
		})
	}
	return box
}

/**
 * Intersects a `/CropBox` with a `/MediaBox`.
 *
 * @param mediaBox - Page media rectangle `[x0, y0, x1, y1]`
 * @param cropBox - Page crop rectangle `[x0, y0, x1, y1]`
 * @returns The rectangle both boxes cover
 * @throws {@link PDFError} With `FORMAT` when the boxes do not overlap
 *
 * @example
 * ```ts
 * intersectPDFBox([0, 0, 100, 100], [10, 20, 200, 80]) // [10, 20, 100, 80]
 * ```
 */
export function intersectPDFBox(mediaBox: PDFBox, cropBox: PDFBox): PDFBox {
	const clipped: PDFBox = [
		Math.max(mediaBox[0], cropBox[0]),
		Math.max(mediaBox[1], cropBox[1]),
		Math.min(mediaBox[2], cropBox[2]),
		Math.min(mediaBox[3], cropBox[3]),
	]
	if (clipped[2] - clipped[0] <= 0 || clipped[3] - clipped[1] <= 0) {
		throw new PDFError('PDF /CropBox intersection with /MediaBox is empty.', {
			code: 'FORMAT',
			context: { mediaBox, cropBox },
		})
	}
	return clipped
}

/**
 * Normalizes a PDF `/Rotate` value to `0`, `90`, `180`, or `270`.
 *
 * @param value - Resolved `/Rotate` object, or `undefined` when the page sets none
 * @param fallback - Rotation to use when `value` is `undefined`
 * @returns The rotation wrapped into `0..359`, or `fallback` when `value` is `undefined`
 * @throws {@link PDFError} With `FORMAT` when `value` is not an integer multiple of `90`
 *
 * @example
 * ```ts
 * normalizePDFRotate(-90, 0) // 270
 * ```
 */
export function normalizePDFRotate(value: PDFObject | undefined, fallback: number): number {
	if (value === undefined) return fallback
	if (!isFiniteNumber(value) || !Number.isInteger(value) || value % 90 !== 0) {
		throw new PDFError(`Invalid PDF /Rotate value ${String(value)}.`, {
			code: 'FORMAT',
			context: { rotate: value },
		})
	}
	return ((value % 360) + 360) % 360
}

/**
 * Reads the last `count` content stream operands as numbers.
 *
 * @param operands - Operand tokens collected before an operator
 * @param count - Number of trailing operands to read
 * @returns The numbers in stream order, or `undefined` when fewer than `count` operands exist or any of them is not a number
 *
 * @example
 * ```ts
 * readPDFNumberSlice([{ category: 'number', value: 1 }, { category: 'number', value: 2 }], 2) // [1, 2]
 * ```
 */
export function readPDFNumberSlice(
	operands: readonly PDFContentToken[],
	count: number,
): readonly number[] | undefined {
	if (operands.length < count) return undefined
	const nums = operands
		.slice(operands.length - count)
		.flatMap((item) => (item.category === 'number' ? [item.value] : []))
	return nums.length === count ? nums : undefined
}

/**
 * Finds the final content stream operand's number.
 *
 * @param operands - Operand tokens collected before an operator
 * @returns The last operand's value, or `undefined` when there is none or it is not a number
 *
 * @example
 * ```ts
 * findPDFLastNumber([{ category: 'number', value: 4 }]) // 4
 * ```
 */
export function findPDFLastNumber(operands: readonly PDFContentToken[]): number | undefined {
	const last = operands[operands.length - 1]
	return last?.category === 'number' ? last.value : undefined
}

/**
 * Splits content stream tokens into operator and inline image steps with their operands.
 *
 * @param tokens - Tokens in stream order
 * @returns One step per operator or inline image; operands after the last step are dropped, and an inline image discards the operands before it
 *
 * @example
 * ```ts
 * groupPDFContentTokens([{ category: 'number', value: 1 }, { category: 'operator', value: 'g' }]).length // 1
 * ```
 */
export function groupPDFContentTokens(
	tokens: readonly PDFContentToken[],
): readonly PDFContentStep[] {
	const steps: PDFContentStep[] = []
	let start = 0
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index]
		if (token?.category === 'operator') {
			steps.push({ token, operands: tokens.slice(start, index) })
			start = index + 1
		} else if (token?.category === 'image') {
			steps.push({ token, operands: [] })
			start = index + 1
		}
	}
	return steps
}

/**
 * Measures the bounds `[x0, y0, x1, y1]` of contours.
 *
 * @param contours - Polylines in pixel space
 * @returns The smallest box holding every point, or `undefined` when the contours hold no point
 *
 * @example
 * ```ts
 * measurePDFContours([[[1, 2], [5, 4]]]) // [1, 2, 5, 4]
 * ```
 */
export function measurePDFContours(contours: readonly PDFContour[]): PDFBox | undefined {
	let minX = Number.POSITIVE_INFINITY
	let minY = Number.POSITIVE_INFINITY
	let maxX = Number.NEGATIVE_INFINITY
	let maxY = Number.NEGATIVE_INFINITY
	for (let c = 0; c < contours.length; c += 1) {
		const poly = contours[c]
		if (poly === undefined) continue
		for (let p = 0; p < poly.length; p += 1) {
			const pt = poly[p]
			if (pt === undefined) continue
			if (pt[0] < minX) minX = pt[0]
			if (pt[0] > maxX) maxX = pt[0]
			if (pt[1] < minY) minY = pt[1]
			if (pt[1] > maxY) maxY = pt[1]
		}
	}
	if (minX > maxX || minY > maxY) return undefined
	return [minX, minY, maxX, maxY]
}

/**
 * Builds a regular polygon that approximates a circle.
 *
 * @param cx - Center x
 * @param cy - Center y
 * @param radius - Circle radius
 * @param sides - Number of polygon vertices
 * @returns The vertices in increasing angle order, starting at angle `0`
 *
 * @example
 * ```ts
 * buildPDFCircleContour(0, 0, 1, 4).length // 4
 * ```
 */
export function buildPDFCircleContour(
	cx: number,
	cy: number,
	radius: number,
	sides: number,
): PDFContour {
	return Array.from({ length: sides }, (_, idx): PDFPoint => {
		const theta = (idx / sides) * Math.PI * 2
		return [cx + Math.cos(theta) * radius, cy + Math.sin(theta) * radius]
	})
}

/**
 * Splits polylines by a PDF dash pattern `[on, off, ...]` and `dashPhase`.
 *
 * @param contours - Polylines in pixel space
 * @param dashArray - Alternating on and off lengths; an odd count repeats to an even one
 * @param dashPhase - Distance into the pattern at which each polyline starts
 * @param closed - If `true`, each polyline joins its last point back to its first; if `false`, it stays open
 * @returns One open polyline per dash, or every input polyline unchanged when the pattern has no length
 *
 * @example
 * ```ts
 * dashPDFContours([[[0, 0], [10, 0]]], [4, 2], 0, false).length // 2
 * ```
 */
export function dashPDFContours(
	contours: readonly PDFContour[],
	dashArray: readonly number[],
	dashPhase: number,
	closed: boolean | readonly boolean[],
): readonly PDFDashedContour[] {
	const pattern = dashArray.length % 2 === 1 ? [...dashArray, ...dashArray] : dashArray
	const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
	if (cycle <= 1e-4) {
		return contours.map((points, index) => ({
			points,
			closed: typeof closed === 'boolean' ? closed : (closed[index] ?? false),
		}))
	}
	const startDash = resolvePDFDashStart(pattern, dashPhase)
	const result: PDFDashedContour[] = []
	for (let contourIdx = 0; contourIdx < contours.length; contourIdx += 1) {
		const points = contours[contourIdx]
		if (points === undefined || points.length < 2) continue
		const isClosed = typeof closed === 'boolean' ? closed : (closed[contourIdx] ?? false)
		const first = points[0]
		// Appends only drawn points; `from` marks where the dash in progress begins.
		const trail: PDFPoint[] = first !== undefined && startDash.index % 2 === 0 ? [first] : []
		let state = { index: startDash.index, left: startDash.left, from: 0 }
		const segCount = isClosed ? points.length : points.length - 1
		for (let i = 0; i < segCount; i += 1) {
			const a = points[i]
			const b = points[(i + 1) % points.length]
			if (a === undefined || b === undefined) continue
			const segLen = Math.hypot(b[0] - a[0], b[1] - a[1])
			if (segLen < 1e-5) continue
			let pos = 0
			let steps = 0
			for (let at = pos; at < segLen - 1e-5 && steps < 10_000; at = pos) {
				const drawing = state.index % 2 === 0
				const stepLen = Math.min(state.left, segLen - at)
				const nextPos = at + stepLen
				const t = nextPos / segLen
				steps += 1
				if (drawing) {
					if (trail.length === state.from) {
						const t0 = at / segLen
						trail.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0])
					}
					trail.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
				}
				pos = nextPos
				const left = state.left - stepLen
				if (left > 1e-5) {
					state = { ...state, left }
					continue
				}
				if (drawing && trail.length - state.from >= 2) {
					result.push({ points: trail.slice(state.from), closed: false })
				}
				const index = (state.index + 1) % pattern.length
				state = { index, left: Math.max(1e-4, pattern[index] ?? 1), from: trail.length }
			}
		}
		if (state.index % 2 === 0 && trail.length - state.from >= 2) {
			result.push({ points: trail.slice(state.from), closed: false })
		}
	}
	return result
}

/**
 * Adds the fractional coverage of one sub-scanline over filled contours into a coverage row.
 *
 * @param contours - Polylines in pixel space; a polyline of fewer than three points is skipped
 * @param scanY - Vertical position of the sub-scanline
 * @param weight - Share of a pixel row this sub-scanline stands for
 * @param evenOdd - If `true`, fills by the even-odd rule; if `false`, by the nonzero winding rule
 * @param width - Row width in pixels; coverage outside `0..width` is dropped
 * @param coverage - Per-pixel coverage row that each covered span adds into
 * @param scratch - Optional reusable interleaved `[x, dir, ...]` buffer to avoid per-scanline allocation
 *
 * @example
 * ```ts
 * const row = new Float32Array(4)
 * accumulatePDFScanlineCoverage([[[0, 0], [2, 0], [2, 2], [0, 2]]], 1, 1, false, 4, row)
 * row[0] // 1
 * ```
 */
export function accumulatePDFScanlineCoverage(
	contours: readonly PDFContour[],
	scanY: number,
	weight: number,
	evenOdd: boolean,
	width: number,
	coverage: Float32Array,
	scratch?: Float64Array,
): void {
	let buf = scratch ?? new Float64Array(64)
	let count = 0
	for (let polyIdx = 0; polyIdx < contours.length; polyIdx += 1) {
		const poly = contours[polyIdx]
		if (poly === undefined || poly.length < 3) continue
		const len = poly.length
		for (let i = 0; i < len; i += 1) {
			const p1 = poly[i]
			const p2 = poly[i + 1 < len ? i + 1 : 0]
			if (p1 === undefined || p2 === undefined) continue
			const y1 = p1[1]
			const y2 = p2[1]
			if ((y1 <= scanY && y2 > scanY) || (y2 <= scanY && y1 > scanY)) {
				const slot = count * 2
				if (slot + 2 > buf.length) {
					const grown = new Float64Array(Math.max(buf.length * 2, slot + 2))
					grown.set(buf)
					buf = grown
				}
				buf[slot] = p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1)
				buf[slot + 1] = y2 > y1 ? 1 : -1
				count += 1
			}
		}
	}
	if (count < 2) return
	for (let i = 1; i < count; i += 1) {
		const keyX = buf[i * 2] ?? 0
		const keyDir = buf[i * 2 + 1] ?? 0
		let pos = i
		for (let j = i - 1; j >= 0; j -= 1) {
			const prevX = buf[j * 2] ?? 0
			if (prevX <= keyX) break
			buf[(j + 1) * 2] = prevX
			buf[(j + 1) * 2 + 1] = buf[j * 2 + 1] ?? 0
			pos = j
		}
		buf[pos * 2] = keyX
		buf[pos * 2 + 1] = keyDir
	}
	const step = evenOdd ? 2 : 1
	let winding = 0
	for (let i = 0; i + 1 < count; i += step) {
		winding += buf[i * 2 + 1] ?? 0
		if (!evenOdd && winding === 0) continue
		const x0 = Math.max(0, buf[i * 2] ?? 0)
		const x1 = Math.min(width, buf[(i + 1) * 2] ?? 0)
		if (x1 <= x0) continue
		const px0 = Math.floor(x0)
		const px1 = Math.floor(Math.max(x0, x1 - 1e-6))
		if (px0 === px1) {
			if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (x1 - x0) * weight
			continue
		}
		if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (px0 + 1 - x0) * weight
		for (let px = px0 + 1; px < px1; px += 1) {
			if (px >= 0 && px < width) coverage[px] = (coverage[px] ?? 0) + weight
		}
		if (px1 >= 0 && px1 < width) coverage[px1] = (coverage[px1] ?? 0) + (x1 - px1) * weight
	}
}

/**
 * Reads delta-encoded TrueType `glyf` X or Y coordinates into normalized 1-em units.
 *
 * @param sfnt - Font program bytes
 * @param dv - View over `sfnt`
 * @param flags - Per-point outline flags
 * @param startPos - Byte offset of the first coordinate
 * @param shortMask - Flag bit that marks a one-byte delta (`2` for X, `4` for Y)
 * @param sameMask - Flag bit that marks a positive short delta or a repeated value (`16` for X, `32` for Y)
 * @param invEm - Reciprocal of the font's units per em
 * @returns The coordinates and the byte offset after the last one read
 *
 * @example
 * ```ts
 * const sfnt = Uint8Array.of(5)
 * readPDFTrueTypeCoordinates(sfnt, new DataView(sfnt.buffer), [2 | 16], 0, 2, 16, 0.5)[0][0] // 2.5
 * ```
 */
export function readPDFTrueTypeCoordinates(
	sfnt: Uint8Array,
	dv: DataView,
	flags: readonly number[],
	startPos: number,
	shortMask: number,
	sameMask: number,
	invEm: number,
): readonly [coords: Float64Array, nextOffset: number] {
	const numPts = flags.length
	const coords = new Float64Array(numPts)
	let pos = startPos
	let acc = 0
	for (let i = 0; i < numPts && pos <= sfnt.length; i += 1) {
		const fl = flags[i] ?? 0
		if ((fl & shortMask) !== 0) {
			const delta = sfnt[pos] ?? 0
			pos += 1
			acc += (fl & sameMask) !== 0 ? delta : -delta
		} else if ((fl & sameMask) === 0 && pos + 2 <= sfnt.length) {
			acc += dv.getInt16(pos, false)
			pos += 2
		}
		coords[i] = acc * invEm
	}
	return [coords, pos]
}

/**
 * Converts a raw PDF color tuple in `0..1` under a color space to 8-bit `[r, g, b]`.
 *
 * @param space - Color space the components belong to
 * @param values - Component values; a missing component reads as `0`
 * @returns RGB channels in `0..255`
 *
 * @example
 * ```ts
 * colorToPDFRGB({ category: 'gray' }, [0.5]) // [128, 128, 128]
 * ```
 */
export function colorToPDFRGB(
	space: PDFColorSpace,
	values: readonly number[],
): readonly [number, number, number] {
	const rawTint: unknown = INTRINSICS.describe(space, Symbol.for('@orkestrel/pdf.colorTint'))?.value
	if (isRecord(rawTint) && isRecord(rawTint.alternate) && isFunction(rawTint.evaluate)) {
		const rawAlt: unknown = rawTint.evaluate(values)
		if (isArray(rawAlt)) {
			const altValues = rawAlt.map((entry) => (isFiniteNumber(entry) ? entry : 0))
			const altCategory = rawTint.alternate.category
			if (altCategory === 'gray') return colorToPDFRGB({ category: 'gray' }, altValues)
			if (altCategory === 'cmyk') return colorToPDFRGB({ category: 'cmyk' }, altValues)
			return colorToPDFRGB({ category: 'rgb' }, altValues)
		}
	}
	if (space.category === 'gray') {
		const v = Math.max(0, Math.min(255, Math.round((values[0] ?? 0) * 255)))
		return [v, v, v]
	}
	if (space.category === 'cmyk') {
		const c = values[0] ?? 0
		const m = values[1] ?? 0
		const y = values[2] ?? 0
		const k = values[3] ?? 0
		return [
			Math.max(0, Math.min(255, Math.round(255 * (1 - c) * (1 - k)))),
			Math.max(0, Math.min(255, Math.round(255 * (1 - m) * (1 - k)))),
			Math.max(0, Math.min(255, Math.round(255 * (1 - y) * (1 - k)))),
		]
	}
	if (space.category === 'indexed') {
		const idx = Math.max(0, Math.min(space.hival, Math.round(values[0] ?? 0)))
		const baseTint: unknown = INTRINSICS.describe(
			space.base,
			Symbol.for('@orkestrel/pdf.colorTint'),
		)?.value
		const compCount =
			isRecord(baseTint) && isNonNegativeInteger(baseTint.inputs) && baseTint.inputs > 0
				? baseTint.inputs
				: space.base.category === 'gray'
					? 1
					: space.base.category === 'cmyk'
						? 4
						: 3
		const baseOffset = idx * compCount
		const baseValues: number[] = []
		for (let c = 0; c < compCount; c += 1) {
			baseValues.push((space.lookup[baseOffset + c] ?? 0) / 255)
		}
		return colorToPDFRGB(space.base, baseValues)
	}
	return [
		Math.max(0, Math.min(255, Math.round((values[0] ?? 0) * 255))),
		Math.max(0, Math.min(255, Math.round((values[1] ?? 0) * 255))),
		Math.max(0, Math.min(255, Math.round((values[2] ?? 0) * 255))),
	]
}

/**
 * Builds a clip region with its pixel bounds and, for an axis-aligned rectangle, its exact rectangle.
 *
 * @param contours - Clip contours in pixel coordinates
 * @param rule - Fill rule the clip path applies
 * @returns The region, or `undefined` when the contours are empty
 *
 * @example
 * ```ts
 * buildPDFClipRegion([[[0, 0], [10, 0], [10, 5], [0, 5]]], 'nonzero')?.rectangle // [0, 0, 10, 5]
 * ```
 */
export function buildPDFClipRegion(
	contours: readonly PDFContour[],
	rule: PDFFillRule,
): PDFClipRegion | undefined {
	const bounds = measurePDFContours(contours)
	if (bounds === undefined) return undefined
	const first = contours[0]
	const isAxisRect =
		contours.length === 1 &&
		first !== undefined &&
		first.length === 4 &&
		((Math.abs((first[0]?.[0] ?? 0) - (first[1]?.[0] ?? 0)) < 1e-4 &&
			Math.abs((first[2]?.[0] ?? 0) - (first[3]?.[0] ?? 0)) < 1e-4 &&
			Math.abs((first[1]?.[1] ?? 0) - (first[2]?.[1] ?? 0)) < 1e-4 &&
			Math.abs((first[3]?.[1] ?? 0) - (first[0]?.[1] ?? 0)) < 1e-4) ||
			(Math.abs((first[0]?.[1] ?? 0) - (first[1]?.[1] ?? 0)) < 1e-4 &&
				Math.abs((first[2]?.[1] ?? 0) - (first[3]?.[1] ?? 0)) < 1e-4 &&
				Math.abs((first[1]?.[0] ?? 0) - (first[2]?.[0] ?? 0)) < 1e-4 &&
				Math.abs((first[3]?.[0] ?? 0) - (first[0]?.[0] ?? 0)) < 1e-4))
	return { contours, rule, bounds, ...(isAxisRect ? { rectangle: bounds } : {}) }
}

/**
 * Decodes raw image samples under a color space into RGB24 with an optional alpha channel.
 *
 * @param rawSamples - Filter-decoded sample bytes, one row per `ceil(width * components * bpc / 8)` bytes
 * @param width - Image width in pixels
 * @param height - Image height in pixels
 * @param space - Color space of the samples
 * @param bpc - Bits per component: 1, 2, 4, 8, or 16
 * @param decode - Optional `/Decode` array mapping sample ranges
 * @param isMask - If `true`, treats the samples as a stencil mask painted with `maskFillRgb`; if `false`, as color samples
 * @param maskFillRgb - Fill color of a stencil mask
 * @param maskColorRange - Optional color-key `/Mask` ranges whose matching pixels become transparent
 * @param smask - Optional soft mask scaled onto the alpha channel
 * @returns The decoded image
 *
 * @example
 * ```ts
 * buildPDFDecodedImage(Uint8Array.of(255), 1, 1, { category: 'gray' }, 8).rgb // Uint8Array [255, 255, 255]
 * ```
 */
export function buildPDFDecodedImage(
	rawSamples: Uint8Array,
	width: number,
	height: number,
	space: PDFColorSpace,
	bpc: number,
	decode?: readonly number[],
	isMask = false,
	maskFillRgb: readonly [number, number, number] = [0, 0, 0],
	maskColorRange?: readonly number[],
	smask?: PDFImageMask,
): PDFDecodedImage {
	const rawTint: unknown = isMask
		? undefined
		: INTRINSICS.describe(space, Symbol.for('@orkestrel/pdf.colorTint'))?.value
	const tint =
		isRecord(rawTint) &&
		isNonNegativeInteger(rawTint.inputs) &&
		rawTint.inputs > 0 &&
		isRecord(rawTint.alternate) &&
		isFunction(rawTint.evaluate)
			? {
					inputs: rawTint.inputs,
					altCategory: rawTint.alternate.category,
					evaluate: rawTint.evaluate,
				}
			: undefined
	const rawBaseTint: unknown =
		!isMask && space.category === 'indexed'
			? INTRINSICS.describe(space.base, Symbol.for('@orkestrel/pdf.colorTint'))?.value
			: undefined
	const baseTint =
		isRecord(rawBaseTint) &&
		isNonNegativeInteger(rawBaseTint.inputs) &&
		rawBaseTint.inputs > 0 &&
		isRecord(rawBaseTint.alternate) &&
		isFunction(rawBaseTint.evaluate)
			? {
					inputs: rawBaseTint.inputs,
					altCategory: rawBaseTint.alternate.category,
					evaluate: rawBaseTint.evaluate,
				}
			: undefined
	const compCount = isMask
		? 1
		: tint !== undefined
			? tint.inputs
			: space.category === 'gray' || space.category === 'indexed'
				? 1
				: space.category === 'cmyk'
					? 4
					: 3
	const pixelCount = width * height
	const rgb = new Uint8Array(pixelCount * 3)
	const needsAlpha = isMask || maskColorRange !== undefined || smask !== undefined
	if (
		!needsAlpha &&
		tint === undefined &&
		bpc === 8 &&
		decode === undefined &&
		(space.category === 'rgb' || space.category === 'gray')
	) {
		if (space.category === 'rgb') {
			const limit = Math.min(rawSamples.length, pixelCount * 3)
			rgb.set(rawSamples.subarray(0, limit))
		} else {
			for (let idx = 0; idx < pixelCount; idx += 1) {
				const v = rawSamples[idx] ?? 0
				const dst = idx * 3
				rgb[dst] = v
				rgb[dst + 1] = v
				rgb[dst + 2] = v
			}
		}
		return { width, height, rgb }
	}
	const alpha = needsAlpha ? new Uint8Array(pixelCount).fill(255) : undefined
	const rowBits = width * compCount * bpc
	const rowBytes = Math.ceil(rowBits / 8)
	const maxSampleVal = bpc === 16 ? 65_535 : (1 << bpc) - 1
	const sampleMask = (1 << bpc) - 1
	const perByte = bpc < 8 ? 8 / bpc : 1
	const defaultMax = space.category === 'indexed' ? (1 << bpc) - 1 : 1
	const dMin0 = decode?.[0] ?? 0
	const dScale0 = ((decode?.[1] ?? defaultMax) - dMin0) / maxSampleVal
	const dMin1 = decode?.[2] ?? 0
	const dScale1 = ((decode?.[3] ?? defaultMax) - dMin1) / maxSampleVal
	const dMin2 = decode?.[4] ?? 0
	const dScale2 = ((decode?.[5] ?? defaultMax) - dMin2) / maxSampleVal
	const dMin3 = decode?.[6] ?? 0
	const dScale3 = ((decode?.[7] ?? defaultMax) - dMin3) / maxSampleVal
	const matte = smask?.matte
	const hasMatte = matte !== undefined && matte.length >= compCount && smask?.binary !== true
	const m0 = matte?.[0] ?? 0
	const m1 = matte?.[1] ?? 0
	const m2 = matte?.[2] ?? 0
	const m3 = matte?.[3] ?? 0
	const mkLo0 = maskColorRange?.[0] ?? 0
	const mkHi0 = maskColorRange?.[1] ?? -1
	const mkLo1 = maskColorRange?.[2] ?? 0
	const mkHi1 = maskColorRange?.[3] ?? -1
	const mkLo2 = maskColorRange?.[4] ?? 0
	const mkHi2 = maskColorRange?.[5] ?? -1
	const mkLo3 = maskColorRange?.[6] ?? 0
	const mkHi3 = maskColorRange?.[7] ?? -1

	for (let y = 0; y < height; y += 1) {
		const rowStart = y * rowBytes
		const sy =
			smask !== undefined ? Math.min(smask.height - 1, Math.floor((y * smask.height) / height)) : 0
		const smaskRow = smask !== undefined ? sy * smask.width : 0
		for (let x = 0; x < width; x += 1) {
			const pixIdx = y * width + x
			const sampleBase = x * compCount
			const raw0 =
				bpc === 8
					? (rawSamples[rowStart + sampleBase] ?? 0)
					: bpc === 16
						? ((rawSamples[rowStart + sampleBase * 2] ?? 0) << 8) |
							(rawSamples[rowStart + sampleBase * 2 + 1] ?? 0)
						: ((rawSamples[rowStart + Math.floor(sampleBase / perByte)] ?? 0) >>>
								((perByte - 1 - (sampleBase % perByte)) * bpc)) &
							sampleMask
			const raw1 =
				compCount < 2
					? 0
					: bpc === 8
						? (rawSamples[rowStart + sampleBase + 1] ?? 0)
						: bpc === 16
							? ((rawSamples[rowStart + (sampleBase + 1) * 2] ?? 0) << 8) |
								(rawSamples[rowStart + (sampleBase + 1) * 2 + 1] ?? 0)
							: ((rawSamples[rowStart + Math.floor((sampleBase + 1) / perByte)] ?? 0) >>>
									((perByte - 1 - ((sampleBase + 1) % perByte)) * bpc)) &
								sampleMask
			const raw2 =
				compCount < 3
					? 0
					: bpc === 8
						? (rawSamples[rowStart + sampleBase + 2] ?? 0)
						: bpc === 16
							? ((rawSamples[rowStart + (sampleBase + 2) * 2] ?? 0) << 8) |
								(rawSamples[rowStart + (sampleBase + 2) * 2 + 1] ?? 0)
							: ((rawSamples[rowStart + Math.floor((sampleBase + 2) / perByte)] ?? 0) >>>
									((perByte - 1 - ((sampleBase + 2) % perByte)) * bpc)) &
								sampleMask
			const raw3 =
				compCount < 4
					? 0
					: bpc === 8
						? (rawSamples[rowStart + sampleBase + 3] ?? 0)
						: bpc === 16
							? ((rawSamples[rowStart + (sampleBase + 3) * 2] ?? 0) << 8) |
								(rawSamples[rowStart + (sampleBase + 3) * 2 + 1] ?? 0)
							: ((rawSamples[rowStart + Math.floor((sampleBase + 3) / perByte)] ?? 0) >>>
									((perByte - 1 - ((sampleBase + 3) % perByte)) * bpc)) &
								sampleMask

			const smaskVal =
				smask !== undefined
					? (smask.samples[
							smaskRow + Math.min(smask.width - 1, Math.floor((x * smask.width) / width))
						] ?? 255)
					: 255
			const smaskEff =
				smask !== undefined && smask.binary === true ? (smaskVal < 0.5 ? 255 : 0) : smaskVal
			const invMatteAlpha = hasMatte && smaskEff > 0 ? 255 / smaskEff : 0
			const n0Raw = dMin0 + raw0 * dScale0
			const n1Raw = dMin1 + raw1 * dScale1
			const n2Raw = dMin2 + raw2 * dScale2
			const n3Raw = dMin3 + raw3 * dScale3
			const n0 =
				invMatteAlpha > 0 ? Math.max(0, Math.min(1, m0 + (n0Raw - m0) * invMatteAlpha)) : n0Raw
			const n1 =
				invMatteAlpha > 0 ? Math.max(0, Math.min(1, m1 + (n1Raw - m1) * invMatteAlpha)) : n1Raw
			const n2 =
				invMatteAlpha > 0 ? Math.max(0, Math.min(1, m2 + (n2Raw - m2) * invMatteAlpha)) : n2Raw
			const n3 =
				invMatteAlpha > 0 ? Math.max(0, Math.min(1, m3 + (n3Raw - m3) * invMatteAlpha)) : n3Raw

			const dst = pixIdx * 3
			if (isMask) {
				const painted = n0 < 0.5
				rgb[dst] = maskFillRgb[0]
				rgb[dst + 1] = maskFillRgb[1]
				rgb[dst + 2] = maskFillRgb[2]
				if (alpha !== undefined) {
					const baseA = painted ? 255 : 0
					alpha[pixIdx] = smask !== undefined ? Math.round((baseA * smaskEff) / 255) : baseA
				}
			} else {
				if (tint !== undefined) {
					const tintInputs: number[] = []
					const tintRaw: number[] = []
					for (let c = 0; c < compCount; c += 1) {
						const rawC =
							bpc === 8
								? (rawSamples[rowStart + sampleBase + c] ?? 0)
								: bpc === 16
									? ((rawSamples[rowStart + (sampleBase + c) * 2] ?? 0) << 8) |
										(rawSamples[rowStart + (sampleBase + c) * 2 + 1] ?? 0)
									: ((rawSamples[rowStart + Math.floor((sampleBase + c) / perByte)] ?? 0) >>>
											((perByte - 1 - ((sampleBase + c) % perByte)) * bpc)) &
										sampleMask
						tintRaw.push(rawC)
						const dMinC = decode?.[c * 2] ?? 0
						const dScaleC = ((decode?.[c * 2 + 1] ?? defaultMax) - dMinC) / maxSampleVal
						const nRawC = dMinC + rawC * dScaleC
						const matteC = matte?.[c] ?? 0
						tintInputs.push(
							invMatteAlpha > 0
								? Math.max(0, Math.min(1, matteC + (nRawC - matteC) * invMatteAlpha))
								: nRawC,
						)
					}
					const rawAlt: unknown = tint.evaluate(tintInputs)
					const alt0 = isArray(rawAlt) && isFiniteNumber(rawAlt[0]) ? rawAlt[0] : 0
					const alt1 = isArray(rawAlt) && isFiniteNumber(rawAlt[1]) ? rawAlt[1] : 0
					const alt2 = isArray(rawAlt) && isFiniteNumber(rawAlt[2]) ? rawAlt[2] : 0
					const alt3 = isArray(rawAlt) && isFiniteNumber(rawAlt[3]) ? rawAlt[3] : 0
					if (tint.altCategory === 'gray') {
						const v = Math.max(0, Math.min(255, Math.round(alt0 * 255)))
						rgb[dst] = v
						rgb[dst + 1] = v
						rgb[dst + 2] = v
					} else if (tint.altCategory === 'cmyk') {
						const invAltK = 1 - alt3
						rgb[dst] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt0) * invAltK)))
						rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt1) * invAltK)))
						rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt2) * invAltK)))
					} else {
						rgb[dst] = Math.max(0, Math.min(255, Math.round(alt0 * 255)))
						rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(alt1 * 255)))
						rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(alt2 * 255)))
					}
					if (alpha !== undefined) {
						const keyed =
							maskColorRange !== undefined &&
							tintRaw.every(
								(rawVal, idx) =>
									rawVal >= (maskColorRange[idx * 2] ?? 0) &&
									rawVal <= (maskColorRange[idx * 2 + 1] ?? -1),
							)
						const baseA = keyed ? 0 : 255
						alpha[pixIdx] = smask !== undefined ? Math.round((baseA * smaskEff) / 255) : baseA
					}
					continue
				}
				if (space.category === 'gray') {
					const v = Math.max(0, Math.min(255, Math.round(n0 * 255)))
					rgb[dst] = v
					rgb[dst + 1] = v
					rgb[dst + 2] = v
				} else if (space.category === 'rgb') {
					rgb[dst] = Math.max(0, Math.min(255, Math.round(n0 * 255)))
					rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(n1 * 255)))
					rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(n2 * 255)))
				} else if (space.category === 'cmyk') {
					const invK = 1 - n3
					rgb[dst] = Math.max(0, Math.min(255, Math.round(255 * (1 - n0) * invK)))
					rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(255 * (1 - n1) * invK)))
					rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(255 * (1 - n2) * invK)))
				} else {
					const idx = Math.max(0, Math.min(space.hival, Math.round(n0)))
					if (baseTint !== undefined) {
						const bo = idx * baseTint.inputs
						const baseInputs: number[] = []
						for (let c = 0; c < baseTint.inputs; c += 1) {
							baseInputs.push((space.lookup[bo + c] ?? 0) / 255)
						}
						const rawAlt: unknown = baseTint.evaluate(baseInputs)
						const alt0 = isArray(rawAlt) && isFiniteNumber(rawAlt[0]) ? rawAlt[0] : 0
						const alt1 = isArray(rawAlt) && isFiniteNumber(rawAlt[1]) ? rawAlt[1] : 0
						const alt2 = isArray(rawAlt) && isFiniteNumber(rawAlt[2]) ? rawAlt[2] : 0
						const alt3 = isArray(rawAlt) && isFiniteNumber(rawAlt[3]) ? rawAlt[3] : 0
						if (baseTint.altCategory === 'gray') {
							const v = Math.max(0, Math.min(255, Math.round(alt0 * 255)))
							rgb[dst] = v
							rgb[dst + 1] = v
							rgb[dst + 2] = v
						} else if (baseTint.altCategory === 'cmyk') {
							const invAltK = 1 - alt3
							rgb[dst] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt0) * invAltK)))
							rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt1) * invAltK)))
							rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(255 * (1 - alt2) * invAltK)))
						} else {
							rgb[dst] = Math.max(0, Math.min(255, Math.round(alt0 * 255)))
							rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(alt1 * 255)))
							rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(alt2 * 255)))
						}
					} else {
						const baseSpace = space.base
						if (baseSpace.category === 'gray') {
							const v = space.lookup[idx] ?? 0
							rgb[dst] = v
							rgb[dst + 1] = v
							rgb[dst + 2] = v
						} else if (baseSpace.category === 'cmyk') {
							const bo = idx * 4
							const bc = (space.lookup[bo] ?? 0) / 255
							const bm = (space.lookup[bo + 1] ?? 0) / 255
							const by = (space.lookup[bo + 2] ?? 0) / 255
							const bk = 1 - (space.lookup[bo + 3] ?? 0) / 255
							rgb[dst] = Math.max(0, Math.min(255, Math.round(255 * (1 - bc) * bk)))
							rgb[dst + 1] = Math.max(0, Math.min(255, Math.round(255 * (1 - bm) * bk)))
							rgb[dst + 2] = Math.max(0, Math.min(255, Math.round(255 * (1 - by) * bk)))
						} else {
							const bo = idx * 3
							rgb[dst] = space.lookup[bo] ?? 0
							rgb[dst + 1] = space.lookup[bo + 1] ?? 0
							rgb[dst + 2] = space.lookup[bo + 2] ?? 0
						}
					}
				}
				if (alpha !== undefined) {
					const keyed =
						maskColorRange !== undefined &&
						raw0 >= mkLo0 &&
						raw0 <= mkHi0 &&
						(compCount < 2 || (raw1 >= mkLo1 && raw1 <= mkHi1)) &&
						(compCount < 3 || (raw2 >= mkLo2 && raw2 <= mkHi2)) &&
						(compCount < 4 || (raw3 >= mkLo3 && raw3 <= mkHi3))
					const baseA = keyed ? 0 : 255
					alpha[pixIdx] = smask !== undefined ? Math.round((baseA * smaskEff) / 255) : baseA
				}
			}
		}
	}
	return {
		width,
		height,
		rgb,
		...(alpha !== undefined ? { alpha } : {}),
	}
}

/**
 * Expands open or closed polylines into filled polygon contours covering their stroke with caps, joins, and dashes.
 *
 * @param contours - Polylines in pixel coordinates
 * @param lineWidth - Stroke width in pixels
 * @param lineCap - Cap style: `0` butt, `1` round, `2` square
 * @param lineJoin - Join style: `0` miter, `1` round, `2` bevel
 * @param miterLimit - Miter length ratio past which a miter join falls back to a bevel
 * @param dashArray - Dash lengths in pixels; empty for a solid stroke
 * @param dashPhase - Distance into the dash pattern where the stroke starts
 * @param closed - If `true`, joins each polyline end to its start; if `false`, leaves its ends open; or per-contour flags
 * @returns Filled contours covering the stroke
 *
 * @example
 * ```ts
 * strokePDFContours([[[0, 0], [10, 0]]], 2, 0, 0, 10, [], 0, false).length // 1
 * ```
 */
export function strokePDFContours(
	contours: readonly PDFContour[],
	lineWidth: number,
	lineCap: number,
	lineJoin: number,
	miterLimit: number,
	dashArray: readonly number[],
	dashPhase: number,
	closed: boolean | readonly boolean[],
): readonly PDFContour[] {
	const halfW = Math.max(0.35, lineWidth * 0.5)
	const out: PDFContour[] = []
	const dashedContours =
		dashArray.length > 0 && dashArray.some((d) => d > 0)
			? dashPDFContours(contours, dashArray, dashPhase, closed)
			: contours.map((points, index) => ({
					points,
					closed: typeof closed === 'boolean' ? closed : (closed[index] ?? false),
				}))

	for (const { points: poly, closed: isClosed } of dashedContours) {
		if (poly.length < 2) continue
		const segCount = isClosed ? poly.length : poly.length - 1
		for (let i = 0; i < segCount; i += 1) {
			const p0 = poly[i]
			const p1 = poly[(i + 1) % poly.length]
			if (p0 === undefined || p1 === undefined) continue
			const dx = p1[0] - p0[0]
			const dy = p1[1] - p0[1]
			const len = Math.hypot(dx, dy)
			if (len < 1e-4) continue
			const ux = dx / len
			const uy = dy / len
			const nx = -uy * halfW
			const ny = ux * halfW
			const extendStart = !isClosed && i === 0 && lineCap === 2 ? halfW : 0
			const extendEnd = !isClosed && i === segCount - 1 && lineCap === 2 ? halfW : 0
			const sx = p0[0] - ux * extendStart
			const sy = p0[1] - uy * extendStart
			const ex = p1[0] + ux * extendEnd
			const ey = p1[1] + uy * extendEnd
			out.push([
				[sx - nx, sy - ny],
				[ex - nx, ey - ny],
				[ex + nx, ey + ny],
				[sx + nx, sy + ny],
			])
			if (!isClosed && lineCap === 1) {
				if (i === 0) out.push(buildPDFCircleContour(p0[0], p0[1], halfW, 8))
				if (i === segCount - 1) out.push(buildPDFCircleContour(p1[0], p1[1], halfW, 8))
			}
			// Corner join between segment i and next segment
			const hasNext = isClosed || i + 1 < segCount
			if (hasNext && lineWidth > 0.75) {
				const p2 = poly[(i + 2) % poly.length]
				if (p2 !== undefined) {
					const dx2 = p2[0] - p1[0]
					const dy2 = p2[1] - p1[1]
					const len2 = Math.hypot(dx2, dy2)
					if (len2 >= 1e-4) {
						const ux2 = dx2 / len2
						const uy2 = dy2 / len2
						const nx2 = -uy2 * halfW
						const ny2 = ux2 * halfW
						const cross = ux * uy2 - uy * ux2
						if (Math.abs(cross) > 1e-3) {
							if (lineJoin === 1) {
								out.push(buildPDFCircleContour(p1[0], p1[1], halfW, 8))
							} else {
								const sign = cross > 0 ? -1 : 1
								const ax = p1[0] + sign * nx
								const ay = p1[1] + sign * ny
								const bx = p1[0] + sign * nx2
								const by = p1[1] + sign * ny2
								const dot = ux * ux2 + uy * uy2
								const sinHalf = Math.sqrt(Math.max(0, (1 + dot) * 0.5))
								if (lineJoin === 0 && sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
									const mx = ax + bx - p1[0]
									const my = ay + by - p1[1]
									const denom = (ax - p1[0]) * (mx - p1[0]) + (ay - p1[1]) * (my - p1[1])
									const t = denom > 1e-6 * halfW * halfW ? (halfW * halfW) / denom : 0
									const tipX = p1[0] + (mx - p1[0]) * t
									const tipY = p1[1] + (my - p1[1]) * t
									if (
										t > 0 &&
										Math.hypot(tipX - p1[0], tipY - p1[1]) <= miterLimit * halfW + 1e-3
									) {
										out.push([p1, [ax, ay], [tipX, tipY], [bx, by]])
									} else {
										out.push([p1, [ax, ay], [bx, by]])
									}
								} else {
									out.push([p1, [ax, ay], [bx, by]])
								}
							}
						}
					}
				}
			}
		}
	}
	return out
}

/**
 * Rasterizes filled polygon contours into an RGB24 strip with 4x sub-scanline analytic coverage antialiasing.
 *
 * @param contours - Polygons in pixel coordinates
 * @param rgb - Fill color
 * @param alpha - Fill opacity in `0..1`
 * @param evenOdd - If `true`, fills by the even-odd rule; if `false`, by the nonzero rule
 * @param clips - Clip regions intersected with the fill
 * @param width - Strip width in pixels
 * @param y0 - Raster row of the strip top
 * @param rows - Strip height in rows
 * @param strip - RGB24 buffer the fill composites into
 * @param coverage - Scratch coverage buffer of `width` entries
 * @param clipCoverage - Scratch clip coverage buffer of `width` entries
 *
 * @example
 * ```ts
 * const strip = new Uint8Array(4 * 2 * 3).fill(255)
 * rasterizePDFContoursIntoStrip([[[0, 0], [4, 0], [4, 2], [0, 2]]], [255, 0, 0], 1, false, [], 4, 0, 2, strip, new Float32Array(4), new Float32Array(4))
 * strip.slice(0, 3) // Uint8Array [255, 0, 0]
 * ```
 */
export function rasterizePDFContoursIntoStrip(
	contours: readonly PDFContour[],
	rgb: readonly [number, number, number],
	alpha: number,
	evenOdd: boolean,
	clips: readonly PDFClipRegion[],
	width: number,
	y0: number,
	rows: number,
	strip: Uint8Array,
	coverage: Float32Array,
	clipCoverage: Float32Array,
): void {
	if (contours.length === 0 || alpha <= 0) return
	const clipBounds = clips.reduce(
		(acc, clip) => ({
			minX: Math.max(acc.minX, clip.bounds[0]),
			minY: Math.max(acc.minY, clip.bounds[1]),
			maxX: Math.min(acc.maxX, clip.bounds[2]),
			maxY: Math.min(acc.maxY, clip.bounds[3]),
		}),
		{ minX: 0, minY: y0, maxX: width, maxY: y0 + rows },
	)
	const startY = Math.max(0, Math.floor(clipBounds.minY) - y0)
	const endY = Math.min(rows - 1, Math.ceil(clipBounds.maxY) - 1 - y0)
	const startX = Math.max(0, Math.floor(clipBounds.minX))
	const endX = Math.min(width - 1, Math.ceil(clipBounds.maxX) - 1)
	if (startY > endY || startX > endX) return

	const polyClips = clips.filter((clip) => clip.rectangle === undefined)
	const rectClips = clips.flatMap((clip) => (clip.rectangle === undefined ? [] : [clip.rectangle]))
	const firstRect = rectClips[0]
	const rectClip =
		firstRect === undefined
			? undefined
			: rectClips.reduce<PDFBox>(
					(acc, rect) => [
						Math.max(acc[0], rect[0]),
						Math.max(acc[1], rect[1]),
						Math.min(acc[2], rect[2]),
						Math.min(acc[3], rect[3]),
					],
					firstRect,
				)
	if (rectClip !== undefined && (rectClip[2] <= rectClip[0] || rectClip[3] <= rectClip[1])) return
	const [r, g, b] = rgb
	const scanScratch = new Float64Array(256)

	for (let row = startY; row <= endY; row += 1) {
		const py = y0 + row
		const rowClipFactor =
			rectClip === undefined
				? 1
				: Math.max(0, Math.min(py + 1, rectClip[3]) - Math.max(py, rectClip[1]))
		if (rowClipFactor <= 0) continue
		coverage.fill(0, startX, endX + 1)
		for (let sub = 0; sub < 4; sub += 1) {
			accumulatePDFScanlineCoverage(
				contours,
				py + (sub + 0.5) * 0.25,
				0.25,
				evenOdd,
				width,
				coverage,
				scanScratch,
			)
		}
		if (polyClips.length > 0) {
			for (const clip of polyClips) {
				clipCoverage.fill(0, startX, endX + 1)
				for (let sub = 0; sub < 4; sub += 1) {
					accumulatePDFScanlineCoverage(
						clip.contours,
						py + (sub + 0.5) * 0.25,
						0.25,
						clip.rule === 'evenodd',
						width,
						clipCoverage,
						scanScratch,
					)
				}
				for (let px = startX; px <= endX; px += 1) {
					coverage[px] = (coverage[px] ?? 0) * Math.min(1, clipCoverage[px] ?? 0)
				}
			}
		}
		const rowOffset = row * width * 3
		for (let px = startX; px <= endX; px += 1) {
			const rawCov = coverage[px] ?? 0
			if (rawCov <= 0) continue
			const pxClipFactor =
				rectClip === undefined
					? rowClipFactor
					: px >= rectClip[0] && px + 1 <= rectClip[2]
						? rowClipFactor
						: rowClipFactor * Math.max(0, Math.min(px + 1, rectClip[2]) - Math.max(px, rectClip[0]))
			const effAlpha = Math.min(1, rawCov) * pxClipFactor * alpha
			if (effAlpha <= 0) continue
			const dstIdx = rowOffset + px * 3
			if (effAlpha >= 0.999) {
				strip[dstIdx] = r
				strip[dstIdx + 1] = g
				strip[dstIdx + 2] = b
			} else {
				const inv = 1 - effAlpha
				strip[dstIdx] = Math.round((strip[dstIdx] ?? 255) * inv + r * effAlpha)
				strip[dstIdx + 1] = Math.round((strip[dstIdx + 1] ?? 255) * inv + g * effAlpha)
				strip[dstIdx + 2] = Math.round((strip[dstIdx + 2] ?? 255) * inv + b * effAlpha)
			}
		}
	}
}

/**
 * Composites an image into an RGB24 strip through its affine pixel matrix and clip regions.
 *
 * @param matrix - Matrix mapping the unit square onto the image placement in pixels
 * @param image - Decoded image samples
 * @param alpha - Opacity in `0..1`
 * @param clips - Clip regions intersected with the image
 * @param width - Strip width in pixels
 * @param y0 - Raster row of the strip top
 * @param rows - Strip height in rows
 * @param strip - RGB24 buffer the image composites into
 * @param clipCoverage - Optional reusable per-row polygon clip coverage buffer of `width` entries
 *
 * @example
 * ```ts
 * const strip = new Uint8Array(2 * 2 * 3).fill(255)
 * const image = { width: 1, height: 1, rgb: Uint8Array.of(255, 0, 0) }
 * compositePDFImageIntoStrip([2, 0, 0, 2, 0, 0], image, 1, [], 2, 0, 2, strip)
 * strip.slice(0, 3) // Uint8Array [255, 0, 0]
 * ```
 */
export function compositePDFImageIntoStrip(
	matrix: PDFMatrix,
	image: PDFDecodedImage,
	alpha: number,
	clips: readonly PDFClipRegion[],
	width: number,
	y0: number,
	rows: number,
	strip: Uint8Array,
	clipCoverage?: Float32Array,
): void {
	const inv = invertPDFMatrix(matrix)
	if (inv === undefined || image.width <= 0 || image.height <= 0 || alpha <= 0) return
	const corners = [
		transformPDFPoint(matrix, 0, 0),
		transformPDFPoint(matrix, 1, 0),
		transformPDFPoint(matrix, 1, 1),
		transformPDFPoint(matrix, 0, 1),
	]
	const minX = Math.min(...corners.map((c) => c[0]))
	const maxX = Math.max(...corners.map((c) => c[0]))
	const minY = Math.min(...corners.map((c) => c[1]))
	const maxY = Math.max(...corners.map((c) => c[1]))
	const clipBounds = clips.reduce(
		(acc, clip) => ({
			minX: Math.max(acc.minX, clip.bounds[0]),
			minY: Math.max(acc.minY, clip.bounds[1]),
			maxX: Math.min(acc.maxX, clip.bounds[2]),
			maxY: Math.min(acc.maxY, clip.bounds[3]),
		}),
		{ minX, minY, maxX, maxY },
	)
	const startY = Math.max(0, Math.floor(clipBounds.minY) - y0)
	const endY = Math.min(rows - 1, Math.ceil(clipBounds.maxY) - 1 - y0)
	const startX = Math.max(0, Math.floor(clipBounds.minX))
	const endX = Math.min(width - 1, Math.ceil(clipBounds.maxX) - 1)
	if (startY > endY || startX > endX) return

	const polyClips = clips.filter((clip) => clip.rectangle === undefined)
	const rectClips = clips.flatMap((clip) => (clip.rectangle === undefined ? [] : [clip.rectangle]))
	const firstRect = rectClips[0]
	const rectClip =
		firstRect === undefined
			? undefined
			: rectClips.reduce<PDFBox>(
					(acc, rect) => [
						Math.max(acc[0], rect[0]),
						Math.max(acc[1], rect[1]),
						Math.min(acc[2], rect[2]),
						Math.min(acc[3], rect[3]),
					],
					firstRect,
				)
	if (rectClip !== undefined && (rectClip[2] <= rectClip[0] || rectClip[3] <= rectClip[1])) return
	const rowClip = polyClips.length > 0 ? (clipCoverage ?? new Float32Array(width)) : undefined
	const multiClipScratch = polyClips.length > 1 ? new Float32Array(width) : undefined
	const scanScratch = polyClips.length > 0 ? new Float64Array(256) : undefined

	const [ia, ib, ic, id, ie, if_] = inv
	const imgW = image.width
	const imgH = image.height
	const imgRgb = image.rgb
	const imgAlphaBuf = image.alpha
	const rx = 0.5 * (Math.abs(ia) + Math.abs(ic)) * imgW
	const ry = 0.5 * (Math.abs(ib) + Math.abs(id)) * imgH
	const useBox = Math.max(rx, ry) > 0.501

	for (let row = startY; row <= endY; row += 1) {
		const pyInt = y0 + row
		const rowRectCov =
			rectClip === undefined
				? 1
				: Math.max(0, Math.min(pyInt + 1, rectClip[3]) - Math.max(pyInt, rectClip[1]))
		if (rowRectCov <= 0) continue
		if (rowClip !== undefined) {
			const firstPoly = polyClips[0]
			if (firstPoly !== undefined) {
				rowClip.fill(0, startX, endX + 1)
				for (let sub = 0; sub < 4; sub += 1) {
					accumulatePDFScanlineCoverage(
						firstPoly.contours,
						pyInt + (sub + 0.5) * 0.25,
						0.25,
						firstPoly.rule === 'evenodd',
						width,
						rowClip,
						scanScratch,
					)
				}
			}
			if (multiClipScratch !== undefined) {
				for (let clipIdx = 1; clipIdx < polyClips.length; clipIdx += 1) {
					const clip = polyClips[clipIdx]
					if (clip === undefined) continue
					multiClipScratch.fill(0, startX, endX + 1)
					for (let sub = 0; sub < 4; sub += 1) {
						accumulatePDFScanlineCoverage(
							clip.contours,
							pyInt + (sub + 0.5) * 0.25,
							0.25,
							clip.rule === 'evenodd',
							width,
							multiClipScratch,
							scanScratch,
						)
					}
					for (let px = startX; px <= endX; px += 1) {
						rowClip[px] = (rowClip[px] ?? 0) * Math.min(1, multiClipScratch[px] ?? 0)
					}
				}
			}
		}
		const py = pyInt + 0.5
		const rowBaseU = ic * py + ie + ia * 0.5
		const rowBaseV = id * py + if_ + ib * 0.5
		const rowOffset = row * width * 3
		for (let px = startX; px <= endX; px += 1) {
			const polyCov = rowClip !== undefined ? Math.min(1, rowClip[px] ?? 0) : 1
			if (polyCov <= 0) continue
			const pxRectCov =
				rectClip === undefined
					? rowRectCov
					: px >= rectClip[0] && px + 1 <= rectClip[2]
						? rowRectCov
						: rowRectCov * Math.max(0, Math.min(px + 1, rectClip[2]) - Math.max(px, rectClip[0]))
			const clipAlpha = polyCov * pxRectCov
			if (clipAlpha <= 0) continue
			const u = rowBaseU + ia * px
			const v = rowBaseV + ib * px
			if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
			const dstIdx = rowOffset + px * 3
			if (!useBox) {
				const ix = Math.min(imgW - 1, Math.floor(u * imgW))
				const iy = Math.min(imgH - 1, Math.floor((1 - v) * imgH))
				const srcIdx = iy * imgW + ix
				const imgAlpha = imgAlphaBuf !== undefined ? (imgAlphaBuf[srcIdx] ?? 255) / 255 : 1
				const effAlpha = imgAlpha * alpha * clipAlpha
				if (effAlpha <= 0) continue
				const sr = imgRgb[srcIdx * 3] ?? 0
				const sg = imgRgb[srcIdx * 3 + 1] ?? 0
				const sb = imgRgb[srcIdx * 3 + 2] ?? 0
				if (effAlpha >= 0.999) {
					strip[dstIdx] = sr
					strip[dstIdx + 1] = sg
					strip[dstIdx + 2] = sb
				} else {
					const invA = 1 - effAlpha
					strip[dstIdx] = Math.round((strip[dstIdx] ?? 255) * invA + sr * effAlpha)
					strip[dstIdx + 1] = Math.round((strip[dstIdx + 1] ?? 255) * invA + sg * effAlpha)
					strip[dstIdx + 2] = Math.round((strip[dstIdx + 2] ?? 255) * invA + sb * effAlpha)
				}
			} else {
				const tx = u * imgW
				const ty = (1 - v) * imgH
				const bx0 = Math.max(0, Math.floor(tx - rx))
				const bx1 = Math.max(bx0, Math.min(imgW - 1, Math.floor(tx + rx - 1e-9)))
				const by0 = Math.max(0, Math.floor(ty - ry))
				const by1 = Math.max(by0, Math.min(imgH - 1, Math.floor(ty + ry - 1e-9)))
				const spanX = bx1 - bx0 + 1
				const spanY = by1 - by0 + 1
				const tapsX = Math.min(16, spanX)
				const tapsY = Math.min(16, spanY)
				const stepX = spanX > 16 ? spanX / 16 : 1
				const stepY = spanY > 16 ? spanY / 16 : 1
				let rSum = 0
				let gSum = 0
				let bSum = 0
				let aSum = 0
				for (let ky = 0; ky < tapsY; ky += 1) {
					const sy = stepY === 1 ? by0 + ky : Math.min(by1, Math.floor(by0 + (ky + 0.5) * stepY))
					const rowSrc = sy * imgW
					for (let kx = 0; kx < tapsX; kx += 1) {
						const sx = stepX === 1 ? bx0 + kx : Math.min(bx1, Math.floor(bx0 + (kx + 0.5) * stepX))
						const srcIdx = rowSrc + sx
						const a = imgAlphaBuf !== undefined ? (imgAlphaBuf[srcIdx] ?? 255) : 255
						if (a > 0) {
							const off = srcIdx * 3
							rSum += (imgRgb[off] ?? 0) * a
							gSum += (imgRgb[off + 1] ?? 0) * a
							bSum += (imgRgb[off + 2] ?? 0) * a
							aSum += a
						}
					}
				}
				const totalCount = tapsX * tapsY
				const effAlpha = (aSum / (totalCount * 255)) * alpha * clipAlpha
				if (effAlpha <= 0 || aSum <= 0) continue
				const sr = Math.round(rSum / aSum)
				const sg = Math.round(gSum / aSum)
				const sb = Math.round(bSum / aSum)
				if (effAlpha >= 0.999) {
					strip[dstIdx] = sr
					strip[dstIdx + 1] = sg
					strip[dstIdx + 2] = sb
				} else {
					const invA = 1 - effAlpha
					strip[dstIdx] = Math.round((strip[dstIdx] ?? 255) * invA + sr * effAlpha)
					strip[dstIdx + 1] = Math.round((strip[dstIdx + 1] ?? 255) * invA + sg * effAlpha)
					strip[dstIdx + 2] = Math.round((strip[dstIdx + 2] ?? 255) * invA + sb * effAlpha)
				}
			}
		}
	}
}

/**
 * Scans `/ToUnicode` CMap text into hex-string, bracket, and keyword tokens in one linear pass.
 *
 * @param text - Latin-1 decoded CMap text
 * @param limit - Most tokens to return; default: three per CMap entry the cap permits
 * @returns Tokens in source order, with whitespace removed from each hex string
 * @throws {@link PDFError} With `LIMIT` when the text holds more tokens than `limit`
 *
 * @example
 * ```ts
 * scanPDFCMapTokens('<01> [ <0041> ]').map((token) => token.value) // ['01', '[', '0041', ']']
 * ```
 */
export function scanPDFCMapTokens(
	text: string,
	limit: number = PDF_CMAP_ENTRY_LIMIT * 3,
): readonly PDFCMapToken[] {
	const tokens: PDFCMapToken[] = []
	for (const [, hex, bracket, word] of text.matchAll(PDF_CMAP_TOKEN)) {
		if (tokens.length >= limit) {
			throw new PDFError(`A CMap holds more than ${limit} tokens.`, {
				code: 'LIMIT',
				context: { limit },
			})
		}
		if (hex !== undefined) tokens.push({ category: 'hex', value: hex.replace(/\s+/gu, '') })
		else if (bracket === '[' || bracket === ']')
			tokens.push({ category: 'bracket', value: bracket })
		else if (word !== undefined) tokens.push({ category: 'keyword', value: word })
	}
	return tokens
}

/**
 * Finds the index after the run of hex-string tokens that starts at an index.
 *
 * @param tokens - Tokens from {@link scanPDFCMapTokens}
 * @param from - Index of the first token to test
 * @returns `from` when the token there is not a hex string; otherwise the index after the last consecutive hex string
 *
 * @example
 * ```ts
 * findPDFCMapRunEnd(scanPDFCMapTokens('<41> <42> ]'), 0) // 2
 * ```
 */
export function findPDFCMapRunEnd(tokens: readonly PDFCMapToken[], from: number): number {
	let end = from
	for (let index = from; index < tokens.length && tokens[index]?.category === 'hex'; index += 1) {
		end = index + 1
	}
	return end
}

/**
 * Collects the code-to-glyph-name pairs a font encoding's `/Differences` array assigns.
 *
 * @remarks
 * A number sets the code of the next name, and each name takes the next code in turn. A name
 * whose code falls outside `0..255` is dropped, and an entry that is neither a number nor a name
 * is skipped without advancing the code. The first name takes code `0` when no number precedes it.
 *
 * @param differences - Resolved `/Differences` array
 * @returns The pairs in array order
 *
 * @example
 * ```ts
 * collectPDFDifferences([65, { category: 'name', value: 'Euro' }, { category: 'name', value: 'B' }]) // [[65, 'Euro'], [66, 'B']]
 * ```
 */
export function collectPDFDifferences(
	differences: readonly PDFObject[],
): ReadonlyArray<readonly [code: number, name: string]> {
	const starts = [
		-1,
		...differences.flatMap((entry, index) => (isFiniteNumber(entry) ? [index] : [])),
	]
	return starts.flatMap((start, position) => {
		const anchor = differences[start]
		const origin = isFiniteNumber(anchor) ? Math.floor(anchor) : 0
		return differences
			.slice(start + 1, starts[position + 1] ?? differences.length)
			.flatMap((entry) => (isPDFName(entry) ? [entry.value] : []))
			.flatMap((name, offset) => {
				const code = origin + offset
				return code >= 0 && code <= 255 ? [[code, name] as const] : []
			})
	})
}

/**
 * Decodes the Unicode text one character code of a font stands for.
 *
 * @remarks
 * Prefers the font's `/ToUnicode` map; a simple font then falls back to its encoding's
 * code-to-Unicode table. A composite font without a `/ToUnicode` entry for the code maps to nothing.
 *
 * @param font - Resolved font
 * @param code - Character code
 * @returns The text, or `undefined` when the code has no Unicode mapping
 *
 * @example
 * ```ts
 * decodePDFGlyph({ composite: false, widths: { missing: 500, codes: new Map() }, encoding: { names: new Map(), unicodes: new Map([[65, 65]]) } }, 65) // 'A'
 * ```
 */
export function decodePDFGlyph(font: PDFResolvedFont, code: number): string | undefined {
	const mapped = font.toUnicode?.get(code)
	if (mapped !== undefined) return mapped
	if (font.composite) return undefined
	const point = font.encoding.unicodes.get(code)
	return point === undefined ? undefined : String.fromCodePoint(point)
}

/**
 * Shows the strings and kerning adjustments of one text operator, placing glyphs and advancing the text matrix.
 *
 * @remarks
 * A string reads one byte per code, or two for a composite font, and places nothing when the
 * current font is not in `fonts`. A number moves the text matrix left by its value in 1/1000 em.
 *
 * @param state - Text state before the operator
 * @param items - String and number operands in showing order
 * @param fonts - Resolved fonts keyed by resource name
 * @returns The state with the advanced text matrix and the glyphs placed
 *
 * @example
 * ```ts
 * showPDFText(PDF_TEXT_INITIAL, [{ category: 'number', value: -1000 }], new Map()).matrix // [1, 0, 0, 1, 12, 0]
 * ```
 */
export function showPDFText(
	state: PDFTextState,
	items: readonly PDFContentToken[],
	fonts: ReadonlyMap<string, PDFResolvedFont>,
): PDFTextState {
	const { style } = state
	const font = fonts.get(style.font)
	const scale = style.scale / 100
	const units = items.flatMap<readonly [code: number | undefined, kern: number]>((item) =>
		item.category === 'number'
			? [[undefined, item.value] as const]
			: item.category === 'bytes' && font !== undefined
				? Array.from(
						{ length: Math.floor(item.value.length / (font.composite ? 2 : 1)) },
						(_, index) =>
							[
								font.composite
									? ((item.value[index * 2] ?? 0) << 8) | (item.value[index * 2 + 1] ?? 0)
									: (item.value[index] ?? 0),
								0,
							] as const,
					)
				: [],
	)
	const glyphs: PDFTextGlyph[] = []
	let matrix = state.matrix
	for (let index = 0; index < units.length; index += 1) {
		const unit = units[index]
		if (unit === undefined) continue
		const [code, kern] = unit
		if (code === undefined || font === undefined) {
			matrix = multiplyPDFMatrix(matrix, [1, 0, 0, 1, (-kern / 1000) * style.size * scale, 0])
			continue
		}
		const width =
			(font.widths.codes.get(code) ?? font.widths.standard?.get(code) ?? font.widths.missing) / 1000
		glyphs.push({
			code,
			matrix: multiplyPDFMatrix(matrix, [style.size * scale, 0, 0, style.size, 0, style.rise]),
			width,
		})
		const spacing = !font.composite && code === 32 ? style.word : 0
		matrix = multiplyPDFMatrix(matrix, [
			1,
			0,
			0,
			1,
			(width * style.size + style.character + spacing) * scale,
			0,
		])
	}
	return { ...state, matrix, glyphs }
}

/**
 * Advances a content stream's text state by one step without changing the state it receives.
 *
 * @remarks
 * Applies `q` and `Q` to the text style, `BT`, `Tm`, `Td`, `TD`, and `T*` to the text matrices,
 * `Tf`, `Tc`, `Tw`, `Tz`, `TL`, `Tr`, and `Ts` to the style, and shows `Tj`, `TJ`, `'`, and `"`
 * through {@link showPDFText}. Every step clears the glyphs the previous step placed.
 *
 * @param state - Text state before `step`
 * @param step - Next content step of the stream
 * @param fonts - Resolved fonts keyed by resource name
 * @returns The text state after `step`
 * @throws {@link PDFError} With `LIMIT` when `q` nests past {@link PDF_GRAPHICS_DEPTH_LIMIT}
 *
 * @example
 * ```ts
 * const step: PDFContentStep = { token: { category: 'operator', value: 'Td' }, operands: [{ category: 'number', value: 72 }, { category: 'number', value: 700 }] }
 * advancePDFText(PDF_TEXT_INITIAL, step, new Map()).matrix // [1, 0, 0, 1, 72, 700]
 * ```
 */
export function advancePDFText(
	state: PDFTextState,
	step: PDFContentStep,
	fonts: ReadonlyMap<string, PDFResolvedFont>,
): PDFTextState {
	const { token, operands } = step
	const cleared: PDFTextState = state.glyphs.length === 0 ? state : { ...state, glyphs: [] }
	if (token.category !== 'operator') return cleared
	const operator = token.value
	const { style } = state
	if (operator === 'q') {
		if (state.stack.length >= PDF_GRAPHICS_DEPTH_LIMIT) {
			throw new PDFError(
				`Graphics state nesting passed the limit of ${PDF_GRAPHICS_DEPTH_LIMIT} saved states.`,
				{ code: 'LIMIT', context: { limit: PDF_GRAPHICS_DEPTH_LIMIT } },
			)
		}
		return { ...cleared, stack: [...state.stack, style] }
	}
	if (operator === 'Q') {
		const restored = state.stack.at(-1)
		return restored === undefined
			? cleared
			: { ...cleared, style: restored, stack: state.stack.slice(0, -1) }
	}
	if (operator === 'BT') return { ...cleared, matrix: [1, 0, 0, 1, 0, 0], line: [1, 0, 0, 1, 0, 0] }
	if (operator === 'Tf' && operands.length >= 2) {
		const font = operands.at(-2)
		const size = operands.at(-1)
		return font?.category === 'name' && size?.category === 'number'
			? { ...cleared, style: { ...style, font: font.value, size: size.value } }
			: cleared
	}
	if (operator === 'Tm' && operands.length >= 6) {
		const numbers = readPDFNumberSlice(operands, 6)
		if (numbers === undefined) return cleared
		const matrix: PDFMatrix = [
			numbers[0] ?? 1,
			numbers[1] ?? 0,
			numbers[2] ?? 0,
			numbers[3] ?? 1,
			numbers[4] ?? 0,
			numbers[5] ?? 0,
		]
		return { ...cleared, matrix, line: matrix }
	}
	if ((operator === 'Td' || operator === 'TD') && operands.length >= 2) {
		const numbers = readPDFNumberSlice(operands, 2)
		if (numbers === undefined) return cleared
		const tx = numbers[0] ?? 0
		const ty = numbers[1] ?? 0
		const line = multiplyPDFMatrix(state.line, [1, 0, 0, 1, tx, ty])
		return {
			...cleared,
			style: operator === 'TD' ? { ...style, leading: -ty } : style,
			matrix: line,
			line,
		}
	}
	if (operator === 'T*') {
		const line = multiplyPDFMatrix(state.line, [1, 0, 0, 1, 0, -style.leading])
		return { ...cleared, matrix: line, line }
	}
	const value = operands.length >= 1 ? findPDFLastNumber(operands) : undefined
	if (operator === 'Tc' && value !== undefined) {
		return { ...cleared, style: { ...style, character: value } }
	}
	if (operator === 'Tw' && value !== undefined)
		return { ...cleared, style: { ...style, word: value } }
	if (operator === 'Tz' && value !== undefined)
		return { ...cleared, style: { ...style, scale: value } }
	if (operator === 'TL' && value !== undefined) {
		return { ...cleared, style: { ...style, leading: value } }
	}
	if (operator === 'Tr' && value !== undefined) {
		return { ...cleared, style: { ...style, mode: Math.floor(value) } }
	}
	if (operator === 'Ts' && value !== undefined)
		return { ...cleared, style: { ...style, rise: value } }
	if (operator === 'Tj' && operands.length >= 1) {
		const shown = operands.at(-1)
		return shown?.category === 'bytes' ? showPDFText(cleared, [shown], fonts) : cleared
	}
	if (operator === 'TJ' && operands.length >= 1) {
		const shown = operands.at(-1)
		return shown?.category === 'array' ? showPDFText(cleared, shown.value, fonts) : cleared
	}
	if (operator === "'" && operands.length >= 1) {
		const line = multiplyPDFMatrix(state.line, [1, 0, 0, 1, 0, -style.leading])
		const moved: PDFTextState = { ...cleared, matrix: line, line }
		const shown = operands.at(-1)
		return shown?.category === 'bytes' ? showPDFText(moved, [shown], fonts) : moved
	}
	if (operator === '"' && operands.length >= 3) {
		const word = operands.at(-3)
		const character = operands.at(-2)
		const shown = operands.at(-1)
		if (
			word?.category !== 'number' ||
			character?.category !== 'number' ||
			shown?.category !== 'bytes'
		) {
			return cleared
		}
		const line = multiplyPDFMatrix(state.line, [1, 0, 0, 1, 0, -style.leading])
		return showPDFText(
			{
				...cleared,
				style: { ...style, word: word.value, character: character.value },
				matrix: line,
				line,
			},
			[shown],
			fonts,
		)
	}
	return cleared
}

/**
 * Advances a page analysis by one content step without changing the state it receives.
 *
 * @remarks
 * Tracks the transformation matrix through `q`, `Q`, and `cm`, walks the text state through
 * {@link advancePDFText}, and records a mark for every glyph shown, image drawn, path painted,
 * and form XObject invoked. A glyph's box spans {@link PDF_TEXT_DESCENT} below the baseline to
 * {@link PDF_TEXT_ASCENT} above it across its advance width. A glyph is hidden only under text
 * rendering mode `3` (invisible); mode `7` adds the glyph to the clipping path and stays visible
 * to the reader.
 *
 * @param state - Analysis state before `step`; its `ctm` maps user space to the coordinates the marks take
 * @param step - Next content step of the stream
 * @param bundle - Resources the stream names
 * @returns The analysis state after `step`, holding that step's marks
 * @throws {@link PDFError} With `LIMIT` when `q` nests past {@link PDF_GRAPHICS_DEPTH_LIMIT}
 *
 * @example
 * ```ts
 * const bundle: PDFResourceBundle = { fonts: new Map(), xobjects: new Map(), states: new Map(), spaces: new Map() }
 * const state: PDFAnalysisState = { ctm: [1, 0, 0, 1, 0, 0], stack: [], text: PDF_TEXT_INITIAL, marks: [] }
 * advancePDFAnalysis(state, { token: { category: 'operator', value: 'f' }, operands: [] }, bundle).marks // [{ category: 'path' }]
 * ```
 */
export function advancePDFAnalysis(
	state: PDFAnalysisState,
	step: PDFContentStep,
	bundle: PDFResourceBundle,
): PDFAnalysisState {
	const text = advancePDFText(state.text, step, bundle.fonts)
	const { token, operands } = step
	const { ctm } = state
	if (token.category === 'image') {
		return { ...state, text, marks: [{ category: 'image', box: measurePDFUnitSquare(ctm) }] }
	}
	const operator = token.value
	if (operator === 'q') return { ...state, text, stack: [...state.stack, ctm], marks: [] }
	if (operator === 'Q') {
		return {
			...state,
			text,
			ctm: state.stack.at(-1) ?? ctm,
			stack: state.stack.slice(0, -1),
			marks: [],
		}
	}
	if (operator === 'cm' && operands.length >= 6) {
		const numbers = readPDFNumberSlice(operands, 6)
		return {
			...state,
			text,
			ctm:
				numbers === undefined
					? ctm
					: multiplyPDFMatrix(ctm, [
							numbers[0] ?? 1,
							numbers[1] ?? 0,
							numbers[2] ?? 0,
							numbers[3] ?? 1,
							numbers[4] ?? 0,
							numbers[5] ?? 0,
						]),
			marks: [],
		}
	}
	if (PDF_PAINT_OPERATORS.includes(operator))
		return { ...state, text, marks: [{ category: 'path' }] }
	if (operator === 'Do' && operands.length >= 1) {
		const name = operands.at(-1)
		const stream = name?.category === 'name' ? bundle.xobjects.get(name.value) : undefined
		const subtype = stream?.dictionary.get('Subtype')
		const marks: readonly PDFPageMark[] =
			stream === undefined || !isPDFName(subtype)
				? []
				: subtype.value === 'Image'
					? [{ category: 'image', box: measurePDFUnitSquare(ctm) }]
					: subtype.value === 'Form'
						? [{ category: 'form', stream, ctm, text }]
						: []
		return { ...state, text, marks }
	}
	const font = bundle.fonts.get(text.style.font)
	const hidden = text.style.mode === 3
	const charSpacing = text.style.character
	const fontSize = Math.abs(text.style.size)
	const marks: readonly PDFPageMark[] =
		font === undefined
			? []
			: text.glyphs.map((glyph) => {
					const matrix = multiplyPDFMatrix(ctm, glyph.matrix)
					const decoded = decodePDFGlyph(font, glyph.code)
					const tracking =
						charSpacing > 0 && fontSize > 1e-6
							? (charSpacing / fontSize) * Math.hypot(matrix[0], matrix[1])
							: 0
					const advX = matrix[0]
					const advY = matrix[1]
					const advLen = Math.hypot(advX, advY)
					const rotate: 90 | 180 | 270 | undefined =
						advLen < 1e-6
							? undefined
							: Math.abs(advY) >= 4 * Math.abs(advX)
								? advY > 0
									? 90
									: 270
								: advX < 0 && Math.abs(advX) >= 4 * Math.abs(advY)
									? 180
									: undefined
					return {
						category: 'glyph',
						run: {
							box: measurePDFContours([
								[
									transformPDFPoint(matrix, 0, -PDF_TEXT_DESCENT),
									transformPDFPoint(matrix, glyph.width, -PDF_TEXT_DESCENT),
									transformPDFPoint(matrix, glyph.width, PDF_TEXT_ASCENT),
									transformPDFPoint(matrix, 0, PDF_TEXT_ASCENT),
								],
							]) ?? [matrix[4], matrix[5], matrix[4], matrix[5]],
							text: decoded ?? '',
							size: Math.hypot(matrix[2], matrix[3]),
							hidden,
							...(tracking > 0 ? { tracking } : {}),
							...(rotate !== undefined ? { rotate } : {}),
						},
						mapped: decoded !== undefined,
					}
				})
	return { ...state, text, marks }
}

/**
 * Builds stroked contours for a printable ASCII code point from the Standard-14 stroke tables.
 *
 * @param codePoint - Unicode code point of the glyph
 * @param matrix - Matrix mapping the 1x1 em glyph box to pixels
 * @param advanceEm - Glyph advance width in em, which narrows or widens the strokes between `0.35` and `1.1`
 * @returns Filled contours of the stroked glyph; empty when the table holds no strokes for `codePoint`
 *
 * @example
 * ```ts
 * extractPDFStandardContours(65, [10, 0, 0, -10, 0, 10], 0.667).length > 0 // true
 * ```
 */
export function extractPDFStandardContours(
	codePoint: number,
	matrix: PDFMatrix,
	advanceEm: number,
): readonly PDFContour[] {
	const strokes = PDF_STANDARD_STROKES.get(codePoint)
	if (strokes === undefined) return []
	const widthFactor = Math.max(0.35, Math.min(1.1, advanceEm))
	const transformed = strokes.map((poly) =>
		poly.map(([gx, gy]) => transformPDFPoint(matrix, gx * widthFactor, gy)),
	)
	const strokePx = Math.max(0.75, Math.hypot(matrix[0], matrix[1]) * 0.085)
	return strokePDFContours(transformed, strokePx, 1, 1, 4, [], 0, false)
}

/**
 * Flattens a quadratic Bézier curve adaptively into the points after its start within a flatness tolerance.
 *
 * @remarks
 * Splits the curve at its midpoint until the curve midpoint lies within `tolerance` of the chord
 * midpoint, or `depth` reaches `6`.
 *
 * @param start - Curve start point
 * @param control - Control point
 * @param end - Curve end point
 * @param tolerance - Largest accepted distance between the curve and its chord
 * @param depth - Subdivision depth already reached. Default: `0`
 * @returns The points after `start`, ending at `end`
 *
 * @example
 * ```ts
 * flattenPDFQuadratic([0, 0], [5, 0], [10, 0], 0.1).at(-1) // [10, 0]
 * ```
 */
export function flattenPDFQuadratic(
	start: PDFPoint,
	control: PDFPoint,
	end: PDFPoint,
	tolerance: number,
	depth = 0,
): readonly PDFPoint[] {
	const chordX = (start[0] + end[0]) * 0.5
	const chordY = (start[1] + end[1]) * 0.5
	const midX = (start[0] + 2 * control[0] + end[0]) * 0.25
	const midY = (start[1] + 2 * control[1] + end[1]) * 0.25
	if (depth >= 6 || Math.hypot(midX - chordX, midY - chordY) <= tolerance) return [end]
	const mid: PDFPoint = [midX, midY]
	const left: PDFPoint = [(start[0] + control[0]) * 0.5, (start[1] + control[1]) * 0.5]
	const right: PDFPoint = [(control[0] + end[0]) * 0.5, (control[1] + end[1]) * 0.5]
	return [
		...flattenPDFQuadratic(start, left, mid, tolerance, depth + 1),
		...flattenPDFQuadratic(mid, right, end, tolerance, depth + 1),
	]
}

/**
 * Flattens a cubic Bézier curve adaptively into the points after its start within a flatness tolerance.
 *
 * @remarks
 * Splits the curve at its midpoint until both control points lie close enough to the chord for
 * `tolerance`, or `depth` reaches `6`.
 *
 * @param start - Curve start point
 * @param first - First control point
 * @param second - Second control point
 * @param end - Curve end point
 * @param tolerance - Largest accepted distance between the curve and its chord
 * @param depth - Subdivision depth already reached. Default: `0`
 * @returns The points after `start`, ending at `end`
 *
 * @example
 * ```ts
 * flattenPDFCubic([0, 0], [3, 0], [6, 0], [9, 0], 0.1).at(-1) // [9, 0]
 * ```
 */
export function flattenPDFCubic(
	start: PDFPoint,
	first: PDFPoint,
	second: PDFPoint,
	end: PDFPoint,
	tolerance: number,
	depth = 0,
): readonly PDFPoint[] {
	const dx = end[0] - start[0]
	const dy = end[1] - start[1]
	const d2 = Math.abs((first[0] - end[0]) * dy - (first[1] - end[1]) * dx)
	const d3 = Math.abs((second[0] - end[0]) * dy - (second[1] - end[1]) * dx)
	if (depth >= 6 || (d2 + d3) * (d2 + d3) <= tolerance * tolerance * (dx * dx + dy * dy + 1)) {
		return [end]
	}
	const p01x = (start[0] + first[0]) * 0.5
	const p01y = (start[1] + first[1]) * 0.5
	const p12x = (first[0] + second[0]) * 0.5
	const p12y = (first[1] + second[1]) * 0.5
	const p23x = (second[0] + end[0]) * 0.5
	const p23y = (second[1] + end[1]) * 0.5
	const p012x = (p01x + p12x) * 0.5
	const p012y = (p01y + p12y) * 0.5
	const p123x = (p12x + p23x) * 0.5
	const p123y = (p12y + p23y) * 0.5
	const mid: PDFPoint = [(p012x + p123x) * 0.5, (p012y + p123y) * 0.5]
	return [
		...flattenPDFCubic(start, [p01x, p01y], [p012x, p012y], mid, tolerance, depth + 1),
		...flattenPDFCubic(mid, [p123x, p123y], [p23x, p23y], end, tolerance, depth + 1),
	]
}

/**
 * Transforms and flattens an outline into pixel-space polyline contours.
 *
 * @remarks
 * A move starts a contour and a close ends one; a contour with fewer than three points is dropped.
 * Curves flatten through {@link flattenPDFQuadratic} and {@link flattenPDFCubic}, and a curve
 * after a close starts at the last point drawn before it.
 *
 * @param outline - Outline in font or path space
 * @param matrix - Matrix mapping outline space to pixels
 * @param tolerance - Largest accepted distance between a curve and its chord. Default: `0.15`
 * @returns The flattened contours in outline order
 *
 * @example
 * ```ts
 * flattenPDFOutline([{ command: 'M', x: 0, y: 0 }, { command: 'L', x: 4, y: 0 }, { command: 'L', x: 4, y: 4 }, { command: 'Z' }], [1, 0, 0, 1, 0, 0]).length // 1
 * ```
 */
export function flattenPDFOutline(
	outline: PDFOutline,
	matrix: PDFMatrix,
	tolerance = 0.15,
): readonly PDFContour[] {
	const ends = outline.map((segment) =>
		segment.command === 'Z' ? undefined : transformPDFPoint(matrix, segment.x, segment.y),
	)
	const drawn = ends.flatMap((end, index) => (end === undefined ? [] : [index]))
	const starts = new Map(
		drawn.map(
			(index, position) => [index, ends[drawn[position - 1] ?? -1] ?? ([0, 0] as const)] as const,
		),
	)
	const points = outline.map((segment, index): readonly PDFPoint[] => {
		const end = ends[index]
		const start = starts.get(index)
		if (end === undefined || start === undefined) return []
		if (segment.command === 'Q') {
			return flattenPDFQuadratic(
				start,
				transformPDFPoint(matrix, segment.x1, segment.y1),
				end,
				tolerance,
			)
		}
		if (segment.command === 'C') {
			return flattenPDFCubic(
				start,
				transformPDFPoint(matrix, segment.x1, segment.y1),
				transformPDFPoint(matrix, segment.x2, segment.y2),
				end,
				tolerance,
			)
		}
		return [end]
	})
	const bounds = [
		0,
		...outline.flatMap((segment, index) =>
			segment.command === 'M' || outline[index - 1]?.command === 'Z' ? [index] : [],
		),
		outline.length,
	]
	return bounds
		.slice(0, -1)
		.map((from, position) => points.slice(from, bounds[position + 1]).flat())
		.filter((contour) => contour.length >= 3)
}

/**
 * Measures the bounding box of the unit square a matrix maps, the area an image draws into.
 *
 * @param matrix - Matrix current when the image draws
 * @returns The box `[x0, y0, x1, y1]` holding the four mapped corners
 *
 * @example
 * ```ts
 * measurePDFUnitSquare([2, 0, 0, -3, 10, 20]) // [10, 17, 12, 20]
 * ```
 */
export function measurePDFUnitSquare(matrix: PDFMatrix): PDFBox {
	const corners = [
		transformPDFPoint(matrix, 0, 0),
		transformPDFPoint(matrix, 1, 0),
		transformPDFPoint(matrix, 1, 1),
		transformPDFPoint(matrix, 0, 1),
	]
	const xs = corners.map((corner) => corner[0])
	const ys = corners.map((corner) => corner[1])
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/**
 * Finds the empty intervals between spans on one axis.
 *
 * @param spans - Intervals `[start, end]` in any order
 * @param minimum - Narrowest gap to report
 * @returns The gaps `[start, end]` in increasing order, each wider than `0` and at least `minimum` wide
 *
 * @example
 * ```ts
 * findPDFGaps([[0, 10], [30, 40], [12, 20]], 5) // [[20, 30]]
 * ```
 */
export function findPDFGaps(
	spans: ReadonlyArray<readonly [start: number, end: number]>,
	minimum: number,
): ReadonlyArray<readonly [start: number, end: number]> {
	const sorted = [...spans].sort((left, right) => left[0] - right[0])
	const gaps: Array<readonly [start: number, end: number]> = []
	let reach = sorted[0]?.[1] ?? 0
	for (let index = 1; index < sorted.length; index += 1) {
		const span = sorted[index]
		if (span === undefined) continue
		if (span[0] > reach && span[0] - reach >= minimum) gaps.push([reach, span[0]])
		reach = Math.max(reach, span[1])
	}
	return gaps
}

/**
 * Resolves text layout options against {@link PDF_DEFAULT_TEXT_LAYOUT}.
 *
 * @param options - Optional thresholds in em
 * @returns Every threshold, each given value in place of its default
 * @throws {@link PDFError} With `FORMAT` when a given threshold is not a finite number of at least `0`
 *
 * @example
 * ```ts
 * resolvePDFTextLayout({ gutter: 2 }).gutter // 2
 * ```
 */
export function resolvePDFTextLayout(
	options?: PDFTextLayoutOptions,
): Required<PDFTextLayoutOptions> {
	const layout = {
		word: options?.word ?? PDF_DEFAULT_TEXT_LAYOUT.word,
		line: options?.line ?? PDF_DEFAULT_TEXT_LAYOUT.line,
		gutter: options?.gutter ?? PDF_DEFAULT_TEXT_LAYOUT.gutter,
		block: options?.block ?? PDF_DEFAULT_TEXT_LAYOUT.block,
	}
	const invalid = Object.entries(layout).find(([, value]) => !isFiniteNumber(value) || value < 0)
	if (invalid !== undefined) {
		throw new PDFError(
			`A text layout needs ${invalid[0]} to be a finite number of at least 0; it received ${describePDFReceivedValue(invalid[1])}.`,
			{ code: 'FORMAT', context: { [invalid[0]]: invalid[1] } },
		)
	}
	return layout
}

/**
 * Cuts text runs into reading-order regions with a recursive geometric XY cut, partitioning by text orientation first.
 *
 * @remarks
 * A region whose runs leave a vertical gutter at least `gutter` em wide splits into columns, left
 * to right. A region without one splits top to bottom at one horizontal gap: the gap that leaves
 * the largest part holding a column gutter, so a full-width heading separates from the columns
 * under it; otherwise the widest gap, when it is at least `block` em tall. The em is the median
 * run size of the region, at least `1`.
 *
 * @param runs - Text runs in upright top-left page points
 * @param layout - Resolved layout thresholds
 * @returns The regions in reading order, each holding its runs
 *
 * @example
 * ```ts
 * const left: PDFTextRun = { box: [0, 0, 10, 10], text: 'A', size: 10, hidden: false }
 * const right: PDFTextRun = { box: [100, 0, 110, 10], text: 'B', size: 10, hidden: false }
 * cutPDFTextRuns([right, left], PDF_DEFAULT_TEXT_LAYOUT).length // 2
 * ```
 */
export function cutPDFTextRuns(
	runs: readonly PDFTextRun[],
	layout: Required<PDFTextLayoutOptions>,
): ReadonlyArray<readonly PDFTextRun[]> {
	if (runs.length < 2) return runs.length === 0 ? [] : [runs]
	const angles: ReadonlyArray<90 | 180 | 270 | undefined> = [undefined, 90, 180, 270]
	const present = angles.filter((angle) => runs.some((run) => run.rotate === angle))
	if (present.length > 1 || (present.length === 1 && present[0] !== undefined)) {
		return present.flatMap((angle) => {
			const subset = runs.filter((run) => run.rotate === angle)
			if (angle === undefined) return cutPDFTextRuns(subset, layout)
			const map = new Map<PDFTextRun, PDFTextRun>()
			const projected = subset.map((run) => {
				const turned: PDFTextRun = {
					box: turnPDFBox(run.box, angle),
					text: run.text,
					size: run.size,
					hidden: run.hidden,
					...(run.tracking !== undefined ? { tracking: run.tracking } : {}),
				}
				map.set(turned, run)
				return turned
			})
			return cutPDFTextRuns(projected, layout).map((region) =>
				region.map((run) => map.get(run) ?? run),
			)
		})
	}
	const sizes = runs.map((run) => run.size).sort((left, right) => left - right)
	const em = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1)
	const columns = findPDFGaps(
		runs.map((run) => [run.box[0], run.box[2]] as const),
		layout.gutter * em,
	)
	if (columns.length > 0) {
		const baselineRatio = PDF_TEXT_ASCENT / (PDF_TEXT_ASCENT + PDF_TEXT_DESCENT)
		const sorted = [...runs].sort((left, right) => {
			const leftBase = left.box[1] + (left.box[3] - left.box[1]) * baselineRatio
			const rightBase = right.box[1] + (right.box[3] - right.box[1]) * baselineRatio
			return leftBase - rightBase
		})
		const visualLines: Array<{
			runs: PDFTextRun[]
			y0: number
			y1: number
			baseline: number
			size: number
			cols: number
		}> = []
		for (const run of sorted) {
			const previous = visualLines.at(-1)
			const runH = Math.max(0, run.box[3] - run.box[1])
			const runBase = run.box[1] + runH * baselineRatio
			const prevH = previous === undefined ? 0 : Math.max(0, previous.y1 - previous.y0)
			const overlap =
				previous === undefined
					? 0
					: Math.min(previous.y1, run.box[3]) - Math.max(previous.y0, run.box[1])
			const shorter = Math.min(prevH, runH)
			const taller = Math.max(prevH, runH)
			const baselineAligned =
				previous !== undefined &&
				(taller <= 1.5 * shorter || Math.abs(runBase - previous.baseline) <= layout.line * shorter)
			const joins =
				previous !== undefined && overlap > 0 && overlap >= layout.line * shorter && baselineAligned
			if (previous === undefined || !joins) {
				visualLines.push({
					runs: [run],
					y0: run.box[1],
					y1: run.box[3],
					baseline: runBase,
					size: run.size,
					cols: 0,
				})
			} else {
				previous.runs.push(run)
				const adopt =
					(runH > prevH && runH <= 1.5 * prevH && run.size > previous.size) ||
					(runH < prevH && prevH > 1.5 * runH)
				if (adopt) {
					previous.y0 = run.box[1]
					previous.y1 = run.box[3]
					previous.baseline = runBase
					previous.size = run.size
				}
			}
		}
		for (const line of visualLines) {
			line.cols = new Set(
				line.runs.map((run) => columns.filter((gap) => gap[1] <= run.box[0]).length),
			).size
		}
		const firstMultiCol = visualLines.findIndex((line) => line.cols >= 2)
		const lastMultiCol = visualLines.findLastIndex((line) => line.cols >= 2)
		const multiColCount = visualLines.filter((line) => line.cols >= 2).length
		if (firstMultiCol > 0 && multiColCount >= 2) {
			const before = visualLines[firstMultiCol - 1]
			const at = visualLines[firstMultiCol]
			if (before !== undefined && at !== undefined && at.y0 - before.y1 >= layout.block * em) {
				const prefix = visualLines.slice(0, firstMultiCol).flatMap((line) => line.runs)
				const suffix = visualLines.slice(firstMultiCol).flatMap((line) => line.runs)
				return [...cutPDFTextRuns(prefix, layout), ...cutPDFTextRuns(suffix, layout)]
			}
		}
		if (lastMultiCol >= 0 && lastMultiCol < visualLines.length - 1 && multiColCount >= 2) {
			const at = visualLines[lastMultiCol]
			const after = visualLines[lastMultiCol + 1]
			if (at !== undefined && after !== undefined && after.y0 - at.y1 >= layout.block * em) {
				const head = visualLines.slice(0, lastMultiCol + 1).flatMap((line) => line.runs)
				const tail = visualLines.slice(lastMultiCol + 1).flatMap((line) => line.runs)
				return [...cutPDFTextRuns(head, layout), ...cutPDFTextRuns(tail, layout)]
			}
		}
		if (visualLines.length >= 2 && multiColCount >= 2) {
			const gaps = visualLines
				.slice(0, -1)
				.map((line, index) => (visualLines[index + 1]?.y0 ?? line.y1) - line.y1)
			const minGap = Math.min(...gaps)
			const maxGap = Math.max(...gaps)
			const firstGap = columns[0]
			const twoColProse =
				columns.length === 1 &&
				firstGap !== undefined &&
				visualLines.filter((line) => {
					if (line.cols < 2) return false
					const leftText = line.runs
						.filter((run) => run.box[0] < firstGap[1])
						.map((run) => run.text)
						.join(' ')
						.trim()
					const rightText = line.runs
						.filter((run) => run.box[0] >= firstGap[1])
						.map((run) => run.text)
						.join(' ')
						.trim()
					return (
						leftText.length > 0 &&
						rightText.length > 0 &&
						(/[.?!]$/.test(leftText) || leftText.includes(': ')) &&
						(/[.?!]$/.test(rightText) || rightText.includes(': '))
					)
				}).length *
					2 >=
					multiColCount
			const tightAlignedTable =
				multiColCount * 2 >= visualLines.length &&
				(columns.length >= 2
					? (maxGap <= 1.5 * em &&
							(minGap >= 0.55 * em || (minGap >= 0.45 * em && maxGap - minGap <= 0.6 * em))) ||
						(minGap >= 0.45 * em && maxGap <= 2.5 * em && maxGap - minGap <= 0.6 * em)
					: !twoColProse &&
						minGap >= 0.65 * em &&
						maxGap <= 2.5 * em &&
						maxGap - minGap <= 0.6 * em)
			if (tightAlignedTable) return [runs]
			if (!twoColProse && minGap >= layout.block * em) {
				return visualLines.map((line) => line.runs)
			}
		}
		return Array.from({ length: columns.length + 1 }, (_, index) =>
			runs.filter((run) => columns.filter((gap) => gap[1] <= run.box[0]).length === index),
		).flatMap((column) => cutPDFTextRuns(column, layout))
	}
	const cuts = findPDFGaps(
		runs.map((run) => [run.box[1], run.box[3]] as const),
		0,
	).map((gap) => {
		const parts = [
			runs.filter((run) => run.box[3] <= gap[0]),
			runs.filter((run) => run.box[1] >= gap[1]),
		]
		const reach = Math.max(
			...parts.map((part) =>
				part.length > 1 &&
				findPDFGaps(
					part.map((run) => [run.box[0], run.box[2]] as const),
					layout.gutter * em,
				).length > 0
					? part.length
					: 0,
			),
		)
		return { parts, reach, height: gap[1] - gap[0] }
	})
	const best = cuts.reduce<(typeof cuts)[number] | undefined>(
		(chosen, cut) =>
			chosen === undefined ||
			cut.reach > chosen.reach ||
			(cut.reach === chosen.reach && cut.height > chosen.height)
				? cut
				: chosen,
		undefined,
	)
	if (best === undefined || (best.reach === 0 && best.height < layout.block * em)) return [runs]
	return best.parts.flatMap((part) => cutPDFTextRuns(part, layout))
}

/**
 * Collects the runs of one region into lines, top to bottom, each joined left to right.
 *
 * @remarks
 * A run joins the line above it when their vertical overlap reaches `line` of the shorter
 * height, with raised footnote marks attached to host lines without separating them from small text.
 * Two runs on a line join with a space when the gap between them is wider than `word` em of the
 * larger size, and expand to multiple spaces across wide horizontal column gutters while aligning
 * multi-row column stops and leading indentation. Each line reads through {@link normalizePDFText}.
 *
 * @param runs - Runs of one region
 * @param layout - Resolved layout thresholds
 * @returns The lines in reading order
 *
 * @example
 * ```ts
 * const runs: readonly PDFTextRun[] = [
 * 	{ box: [20, 0, 30, 10], text: 'b', size: 10, hidden: false },
 * 	{ box: [0, 0, 10, 10], text: 'a', size: 10, hidden: false },
 * ]
 * collectPDFTextLines(runs, PDF_DEFAULT_TEXT_LAYOUT) // ['a b']
 * ```
 */
export function collectPDFTextLines(
	runs: readonly PDFTextRun[],
	layout: Required<PDFTextLayoutOptions>,
): readonly string[] {
	if (runs.length === 0 || !runs.some((run) => run.text.trim() !== '')) return []
	const angles = new Set(runs.map((run) => run.rotate))
	const uniformAngle = angles.size === 1 ? [...angles][0] : undefined
	const orientedRuns =
		uniformAngle === undefined
			? runs
			: runs.map((run) => ({ ...run, box: turnPDFBox(run.box, uniformAngle) }))
	const visibleSizes = orientedRuns
		.filter((run) => run.text.trim() !== '')
		.map((run) => run.size)
		.sort((left, right) => left - right)
	const regionEm = Math.max(1, visibleSizes[Math.floor(visibleSizes.length / 2)] ?? 1)
	const primaryRuns = orientedRuns.filter(
		(run) => run.text.trim() === '' || run.size >= 0.72 * regionEm,
	)
	const tinyRuns = orientedRuns.filter(
		(run) => run.text.trim() !== '' && run.size < 0.72 * regionEm,
	)
	const baselineRatio = PDF_TEXT_ASCENT / (PDF_TEXT_ASCENT + PDF_TEXT_DESCENT)
	const buckets: Array<{
		readonly runs: PDFTextRun[]
		y0: number
		y1: number
		baseline: number
		size: number
	}> = []
	const primaryInput = primaryRuns.some((run) => run.text.trim() !== '')
		? primaryRuns
		: orientedRuns
	const sortedPrimary = [...primaryInput].sort((left, right) => {
		const leftBase = left.box[1] + (left.box[3] - left.box[1]) * baselineRatio
		const rightBase = right.box[1] + (right.box[3] - right.box[1]) * baselineRatio
		return leftBase - rightBase
	})
	for (const run of sortedPrimary) {
		const previous = buckets.at(-1)
		const runH = Math.max(0, run.box[3] - run.box[1])
		const runBase = run.box[1] + runH * baselineRatio
		const prevH = previous === undefined ? 0 : Math.max(0, previous.y1 - previous.y0)
		const overlap =
			previous === undefined
				? 0
				: Math.min(previous.y1, run.box[3]) - Math.max(previous.y0, run.box[1])
		const shorter = Math.min(prevH, runH)
		const taller = Math.max(prevH, runH)
		const baselineAligned =
			previous !== undefined &&
			(taller <= 1.5 * shorter || Math.abs(runBase - previous.baseline) <= layout.line * shorter)
		const joins =
			previous !== undefined && overlap > 0 && overlap >= layout.line * shorter && baselineAligned
		if (previous === undefined || !joins) {
			buckets.push({
				runs: [run],
				y0: run.box[1],
				y1: run.box[3],
				baseline: runBase,
				size: run.size,
			})
		} else {
			previous.runs.push(run)
			const adopt =
				(runH > prevH && runH <= 1.5 * prevH && run.size > previous.size) ||
				(runH < prevH && prevH > 1.5 * runH)
			if (adopt) {
				previous.y0 = run.box[1]
				previous.y1 = run.box[3]
				previous.baseline = runBase
				previous.size = run.size
			}
		}
	}
	if (primaryRuns.some((run) => run.text.trim() !== '') && tinyRuns.length > 0) {
		const unattached: PDFTextRun[] = []
		for (const tiny of tinyRuns) {
			const cy = (tiny.box[1] + tiny.box[3]) * 0.5
			const best = buckets.reduce<
				| {
						readonly bucket: (typeof buckets)[number]
						readonly dist: number
				  }
				| undefined
			>((chosen, bucket) => {
				const vis = bucket.runs.filter((run) => run.text.trim() !== '')
				if (vis.length === 0 || bucket.size >= 2 * regionEm) return chosen
				const lineH = Math.max(1, bucket.y1 - bucket.y0)
				if (cy < bucket.y0 - 0.35 * lineH || cy > bucket.y1 + 0.15 * lineH) return chosen
				const lineX0 = vis.reduce((min, run) => Math.min(min, run.box[0]), Number.POSITIVE_INFINITY)
				const lineX1 = vis.reduce((max, run) => Math.max(max, run.box[2]), Number.NEGATIVE_INFINITY)
				if (tiny.box[2] < lineX0 - 2 * regionEm || tiny.box[0] > lineX1 + 2 * regionEm)
					return chosen
				const overlapsHoriz = vis.some(
					(host) =>
						Math.min(host.box[2], tiny.box[2]) - Math.max(host.box[0], tiny.box[0]) >
						0.25 * Math.max(1, tiny.box[2] - tiny.box[0]),
				)
				if (overlapsHoriz) return chosen
				const dist = Math.abs(cy - (bucket.y0 + bucket.y1) * 0.5)
				return chosen === undefined || dist < chosen.dist ? { bucket, dist } : chosen
			}, undefined)
			if (best !== undefined) best.bucket.runs.push(tiny)
			else unattached.push(tiny)
		}
		if (unattached.length > 0) {
			const sortedTiny = [...unattached].sort((left, right) => {
				const leftBase = left.box[1] + (left.box[3] - left.box[1]) * baselineRatio
				const rightBase = right.box[1] + (right.box[3] - right.box[1]) * baselineRatio
				return leftBase - rightBase
			})
			const tinyBuckets: typeof buckets = []
			for (const run of sortedTiny) {
				const previous = tinyBuckets.at(-1)
				const runH = Math.max(0, run.box[3] - run.box[1])
				const runBase = run.box[1] + runH * baselineRatio
				const prevH = previous === undefined ? 0 : Math.max(0, previous.y1 - previous.y0)
				const overlap =
					previous === undefined
						? 0
						: Math.min(previous.y1, run.box[3]) - Math.max(previous.y0, run.box[1])
				const shorter = Math.min(prevH, runH)
				const joins = previous !== undefined && overlap > 0 && overlap >= layout.line * shorter
				if (previous === undefined || !joins) {
					tinyBuckets.push({
						runs: [run],
						y0: run.box[1],
						y1: run.box[3],
						baseline: runBase,
						size: run.size,
					})
				} else {
					previous.runs.push(run)
				}
			}
			for (const tb of tinyBuckets) buckets.push(tb)
			buckets.sort((left, right) => left.baseline - right.baseline)
		}
	}
	const groupedLines = buckets
		.map((bucket) => [...bucket.runs].sort((left, right) => left.box[0] - right.box[0]))
		.filter((line) => line.some((run) => run.text.trim() !== ''))
	if (groupedLines.length === 0) return []
	const visibleRuns = groupedLines.flat().filter((run) => run.text.trim() !== '')
	const originX = visibleRuns.reduce(
		(min, run) => Math.min(min, run.box[0]),
		visibleRuns[0]?.box[0] ?? 0,
	)
	const colUnit = 0.5 * regionEm
	const gutters =
		groupedLines.length < 2
			? []
			: findPDFGaps(
					visibleRuns.map((run) => [run.box[0], run.box[2]] as const),
					0.3 * regionEm,
				).filter(([gapStart, gapEnd]) => {
					const bridges = groupedLines.filter((line) => {
						const lineVisible = line.filter((run) => run.text.trim() !== '')
						const leftEnd = lineVisible
							.filter((run) => run.box[2] <= gapStart)
							.reduce((max, run) => Math.max(max, run.box[2]), Number.NEGATIVE_INFINITY)
						const rightStart = lineVisible
							.filter((run) => run.box[0] >= gapEnd)
							.reduce((min, run) => Math.min(min, run.box[0]), Number.POSITIVE_INFINITY)
						return Number.isFinite(leftEnd) && Number.isFinite(rightStart)
					})
					if (bridges.length < 2) return false
					const maxGap = bridges.reduce((best, line) => {
						const lineVisible = line.filter((run) => run.text.trim() !== '')
						const leftEnd = lineVisible
							.filter((run) => run.box[2] <= gapStart)
							.reduce((max, run) => Math.max(max, run.box[2]), Number.NEGATIVE_INFINITY)
						const rightStart = lineVisible
							.filter((run) => run.box[0] >= gapEnd)
							.reduce((min, run) => Math.min(min, run.box[0]), Number.POSITIVE_INFINITY)
						return Math.max(best, rightStart - leftEnd)
					}, 0)
					return maxGap >= 0.8 * regionEm
				})
	if (gutters.length > 0) {
		const slotCount = gutters.length + 1
		const cellGrid = groupedLines.map((line) => {
			const slots = Array.from({ length: slotCount }, (): PDFTextRun[] => [])
			const spaces = line.filter((run) => run.text.trim() === '')
			for (const run of line) {
				if (run.text.trim() === '') continue
				const slot = gutters.filter(([, gapEnd]) => gapEnd <= run.box[0]).length
				slots[slot]?.push(run)
			}
			return slots.map((cellRuns) => {
				if (cellRuns.length === 0) return { text: '', x0: Number.POSITIVE_INFINITY, size: regionEm }
				const joined = cellRuns
					.map((run, index) => {
						if (index === 0) return run.text
						const before = cellRuns[index - 1]
						if (before === undefined) return run.text
						const threshold = layout.word * Math.max(run.size, before.size) + (before.tracking ?? 0)
						const hasSpaceBetween = spaces.some(
							(gapRun) => gapRun.box[0] >= before.box[2] - 0.5 && gapRun.box[2] <= run.box[0] + 0.5,
						)
						return hasSpaceBetween || run.box[0] - before.box[2] > threshold
							? ` ${run.text}`
							: run.text
					})
					.join('')
				return {
					text: normalizePDFText(joined),
					x0: cellRuns[0]?.box[0] ?? originX,
					size: Math.max(1, cellRuns[0]?.size ?? regionEm),
				}
			})
		})
		const colStops = Array.from({ length: slotCount }, () => ({
			minX: Number.POSITIVE_INFINITY,
			maxEnd: 0,
			start: 0,
		}))
		for (let slot = 0; slot < slotCount; slot += 1) {
			const minX = cellGrid.reduce((min, row) => {
				const cell = row[slot]
				return cell !== undefined && cell.text !== '' ? Math.min(min, cell.x0) : min
			}, Number.POSITIVE_INFINITY)
			const prevStop = colStops[slot - 1]
			const rawStart = Number.isFinite(minX)
				? Math.max(0, Math.round((minX - originX) / colUnit))
				: 0
			const start =
				slot === 0 ? 0 : Math.max(rawStart, (prevStop?.start ?? 0) + (prevStop?.maxEnd ?? 0) + 2)
			const maxEnd = cellGrid.reduce((max, row) => {
				const cell = row[slot]
				if (cell === undefined || cell.text === '') return max
				const indent =
					slot === 0 && cell.x0 - originX >= 0.5 * cell.size
						? Math.max(2, Math.round((cell.x0 - originX) / colUnit))
						: 0
				return Math.max(max, indent + cell.text.length)
			}, 0)
			const stop = colStops[slot]
			if (stop !== undefined) {
				stop.minX = minX
				stop.maxEnd = maxEnd
				stop.start = start
			}
		}
		return cellGrid
			.map((row) => {
				const state = { out: '', col: 0 }
				for (let slot = 0; slot < slotCount; slot += 1) {
					const cell = row[slot]
					if (cell === undefined || cell.text === '') continue
					const baseStart = colStops[slot]?.start ?? state.col
					const indent =
						slot === 0 && cell.x0 - originX >= 0.5 * cell.size
							? Math.max(2, Math.round((cell.x0 - originX) / colUnit))
							: 0
					const target = slot === 0 ? indent : Math.max(state.col + 2, baseStart)
					if (target > state.col) state.out += ' '.repeat(target - state.col)
					state.out += cell.text
					state.col = target + cell.text.length
				}
				return normalizePDFText(state.out)
			})
			.filter((line) => line !== '')
	}
	return groupedLines
		.map((line) => {
			const firstIdx = line.findIndex((run) => run.text.trim() !== '')
			const lastIdx = line.findLastIndex((run) => run.text.trim() !== '')
			if (firstIdx < 0 || lastIdx < 0) return ''
			const first = line[firstIdx]
			if (first === undefined) return ''
			const firstDx = first.box[0] - originX
			const leadingSpaces =
				firstDx >= 0.5 * Math.max(1, first.size) ? Math.max(2, Math.round(firstDx / colUnit)) : 0
			const state: {
				out: string
				col: number
				lastVisible: PDFTextRun | undefined
				pendingWhitespace: string
			} = {
				out: ' '.repeat(leadingSpaces),
				col: leadingSpaces,
				lastVisible: undefined,
				pendingWhitespace: '',
			}
			for (let index = firstIdx; index <= lastIdx; index += 1) {
				const run = line[index]
				if (run === undefined) continue
				if (run.text.trim() === '') {
					state.pendingWhitespace += run.text
					continue
				}
				if (state.lastVisible !== undefined) {
					const before = state.lastVisible
					const maxSize = Math.max(run.size, before.size)
					const tracking = before.tracking ?? 0
					const geomGap = run.box[0] - before.box[2]
					const wordThreshold = layout.word * maxSize + tracking
					const gutterThreshold =
						Math.max(layout.word, Math.min(layout.gutter, 1)) * maxSize + tracking
					const pendingSpaces =
						state.pendingWhitespace.length === 0
							? 0
							: normalizePDFText(`x${state.pendingWhitespace}x`).length - 2
					if (pendingSpaces >= 2 || geomGap > gutterThreshold) {
						const targetCol = Math.round((run.box[0] - originX) / colUnit)
						const spaces = Math.max(2, pendingSpaces, targetCol - state.col)
						state.out += ' '.repeat(spaces)
						state.col += spaces
					} else if (pendingSpaces >= 1 || geomGap > wordThreshold) {
						state.out += ' '
						state.col += 1
					}
				}
				state.out += run.text
				state.col += run.text.length
				state.lastVisible = run
				state.pendingWhitespace = ''
			}
			return normalizePDFText(state.out)
		})
		.filter((line) => line !== '')
}

/**
 * Normalizes extracted text: NFC composition, normalized line breaks, preserved indentation and multi-space gutters, and trailing whitespace trimmed.
 *
 * @param text - Raw extracted text
 * @returns The normalized text
 *
 * @example
 * ```ts
 * normalizePDFText('  Due \n Date:\t2026-12-19 ') // '  Due Date:  2026-12-19'
 * ```
 */
export function normalizePDFText(text: string): string {
	const nfc = text.normalize('NFC')
	if (nfc.trim() === '') return ''
	return nfc
		.replace(/[ \t]*[\r\n\v\f\u2028\u2029]+[ \t]*/gu, ' ')
		.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/gu, ' ')
		.replace(/\t/gu, '  ')
		.replace(/ +$/u, '')
}

/**
 * Collects text runs into blocks of lines in geometric reading order.
 *
 * @remarks
 * Drops runs holding only whitespace, cuts the rest into regions with {@link cutPDFTextRuns}, and
 * reads each region into lines with {@link collectPDFTextLines}. A full-width heading stays above
 * the columns under it, and each column reads to its end before the next begins.
 *
 * @param runs - Text runs in upright top-left page points
 * @param options - Optional thresholds in em resolved through {@link resolvePDFTextLayout}
 * @param edges - Optional straight horizontal and vertical rule edges used to detect ruled tables
 * @returns The blocks in reading order; a region with no line drops
 * @throws {@link PDFError} With `FORMAT` when a threshold is not a finite number of at least `0`
 *
 * @example
 * ```ts
 * const runs: readonly PDFTextRun[] = [
 * 	{ box: [300, 40, 340, 50], text: 'Right', size: 10, hidden: false },
 * 	{ box: [0, 40, 30, 50], text: 'Left', size: 10, hidden: false },
 * 	{ box: [0, 0, 340, 14], text: 'Heading', size: 14, hidden: false },
 * ]
 * collectPDFTextBlocks(runs).map((block) => block.lines[0]) // ['Heading', 'Left', 'Right']
 * ```
 */
export function collectPDFTextBlocks(
	runs: readonly PDFTextRun[],
	options?: PDFTextLayoutOptions,
	edges?: readonly PDFBox[],
): readonly PDFTextBlock[] {
	const layout = resolvePDFTextLayout(options)
	const visible = runs.filter((run) => run.text.trim() !== '')
	const spaces = runs.filter((run) => run.text.trim() === '' && run.text.length > 0)
	const angles: ReadonlyArray<90 | 180 | 270 | undefined> = [undefined, 90, 180, 270]
	const out: PDFTextBlock[] = []
	for (const angle of angles) {
		const groupVisible = visible.filter((run) => run.rotate === angle)
		if (groupVisible.length === 0) continue
		const groupSpaces = spaces.filter((run) => run.rotate === angle)
		const turnedVisible =
			angle === undefined
				? groupVisible
				: groupVisible.map((run) => ({
						box: turnPDFBox(run.box, angle),
						text: run.text,
						size: run.size,
						hidden: run.hidden,
						...(run.tracking !== undefined ? { tracking: run.tracking } : {}),
					}))
		const turnedSpaces =
			angle === undefined
				? groupSpaces
				: groupSpaces.map((run) => ({
						box: turnPDFBox(run.box, angle),
						text: run.text,
						size: run.size,
						hidden: run.hidden,
						...(run.tracking !== undefined ? { tracking: run.tracking } : {}),
					}))
		const turnedEdges =
			edges === undefined || edges.length === 0
				? []
				: angle === undefined
					? edges
					: edges.map((edge) => turnPDFBox(edge, angle))
		const allTurned =
			turnedSpaces.length === 0 ? turnedVisible : [...turnedVisible, ...turnedSpaces]
		const tableBlocks =
			turnedEdges.length === 0 ? [] : collectPDFTextTables(allTurned, turnedEdges, layout)
		const claimed = new Set<PDFTextRun>()
		const tableByPlaceholder = new Map<PDFTextRun, PDFTextBlock>()
		const sizes = turnedVisible.map((run) => run.size).sort((left, right) => left - right)
		const em = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1)
		const placeholders: PDFTextRun[] = []
		for (const table of tableBlocks) {
			for (const run of turnedVisible) {
				if (
					run.box[0] >= table.box[0] - 0.5 &&
					run.box[2] <= table.box[2] + 0.5 &&
					run.box[1] >= table.box[1] - 0.5 &&
					run.box[3] <= table.box[3] + 0.5
				) {
					claimed.add(run)
				}
			}
			const placeholder: PDFTextRun = {
				box: table.box,
				text: '\u0000',
				size: em,
				hidden: false,
			}
			placeholders.push(placeholder)
			tableByPlaceholder.set(placeholder, table)
		}
		const remainingVisible =
			claimed.size === 0 ? turnedVisible : turnedVisible.filter((run) => !claimed.has(run))
		const cutInput =
			placeholders.length === 0 ? remainingVisible : [...remainingVisible, ...placeholders]
		for (const region of cutPDFTextRuns(cutInput, layout)) {
			const tableHolders = region
				.filter((run) => tableByPlaceholder.has(run))
				.sort((left, right) => left.box[1] - right.box[1])
			const emittedItems: Array<
				| { readonly category: 'prose'; readonly runs: readonly PDFTextRun[] }
				| { readonly category: 'table'; readonly block: PDFTextBlock }
			> = []
			if (tableHolders.length === 0) {
				emittedItems.push({ category: 'prose', runs: region })
			} else {
				const proseState = { runs: region.filter((run) => !tableByPlaceholder.has(run)) }
				for (const holder of tableHolders) {
					const found = tableByPlaceholder.get(holder)
					if (found === undefined) continue
					if (proseState.runs.length > 0) {
						const bottom = found.box[3]
						const before = proseState.runs.filter((run) => (run.box[1] + run.box[3]) * 0.5 < bottom)
						proseState.runs = proseState.runs.filter(
							(run) => (run.box[1] + run.box[3]) * 0.5 >= bottom,
						)
						if (before.length > 0) {
							for (const slice of cutPDFTextRuns(before, layout)) {
								emittedItems.push({ category: 'prose', runs: slice })
							}
						}
					}
					emittedItems.push({ category: 'table', block: found })
				}
				if (proseState.runs.length > 0) {
					for (const slice of cutPDFTextRuns(proseState.runs, layout)) {
						emittedItems.push({ category: 'prose', runs: slice })
					}
				}
			}
			const inverseAngle: 90 | 180 | 270 | undefined =
				angle === undefined ? undefined : angle === 90 ? 270 : angle === 270 ? 90 : 180
			for (const item of emittedItems) {
				if (item.category === 'table') {
					const finalBox =
						inverseAngle === undefined ? item.block.box : turnPDFBox(item.block.box, inverseAngle)
					out.push({
						...item.block,
						box: finalBox,
						...(angle !== undefined ? { rotate: angle } : {}),
					})
					continue
				}
				if (item.runs.length === 0) continue
				const boxTurned = measurePDFContours(
					item.runs.map((run) => [
						[run.box[0], run.box[1]],
						[run.box[2], run.box[3]],
					]),
				)
				if (boxTurned === undefined) continue
				const regionSpaces =
					turnedSpaces.length === 0
						? []
						: turnedSpaces.filter((space) => {
								const cx = (space.box[0] + space.box[2]) * 0.5
								const cy = (space.box[1] + space.box[3]) * 0.5
								return (
									cx >= boxTurned[0] &&
									cx <= boxTurned[2] &&
									cy >= boxTurned[1] &&
									cy <= boxTurned[3]
								)
							})
				const combined = regionSpaces.length === 0 ? item.runs : [...item.runs, ...regionSpaces]
				const lines = collectPDFTextLines(combined, layout)
				if (lines.length === 0) continue
				const rows = extractPDFTextRows(combined, layout)
				const finalBox =
					inverseAngle === undefined ? boxTurned : turnPDFBox(boxTurned, inverseAngle)
				out.push({
					box: finalBox,
					lines,
					...(rows !== undefined ? { rows } : {}),
					...(angle !== undefined ? { rotate: angle } : {}),
				})
			}
		}
	}
	return out
}

/**
 * Renders a text page as plain text: lines joined by a line feed and blocks by a blank line.
 *
 * @param page - Extracted text page
 * @returns The normalized text, empty when the page holds no line
 *
 * @example
 * ```ts
 * renderPDFText({ index: 0, width: 612, height: 792, blocks: [{ box: [0, 0, 1, 1], lines: ['Invoice', ' Total  Due '] }], glyphs: 17, unmapped: 0 }) // 'Invoice\n Total  Due'
 * ```
 */
export function renderPDFText(page: PDFTextPage): string {
	return page.blocks
		.map((block) =>
			block.lines
				.map(normalizePDFText)
				.filter((line) => line !== '')
				.join('\n'),
		)
		.filter((block) => block !== '')
		.join('\n\n')
}

/**
 * Projects a bounding box into the upright reading frame for a clockwise quarter-turn text orientation.
 *
 * @param box - Bounding box `[x0, y0, x1, y1]` in page coordinates
 * @param rotate - Clockwise quarter turn (`90`, `180`, or `270`)
 * @returns The rotated bounding box in upright reading-frame coordinates
 *
 * @example
 * ```ts
 * turnPDFBox([10, 20, 30, 50], 90) // [20, -30, 50, -10]
 * ```
 */
export function turnPDFBox(box: PDFBox, rotate: 90 | 180 | 270): PDFBox {
	if (rotate === 90) return [box[1], -box[2], box[3], -box[0]]
	if (rotate === 180) return [-box[2], -box[3], -box[0], -box[1]]
	return [-box[3], box[0], -box[1], box[2]]
}

/**
 * Collects straight horizontal and vertical rule boxes painted by a path operator at `index` in `steps`.
 *
 * @param steps - Content steps of the stream
 * @param index - Index of the path-painting step in `steps`
 * @param ctm - Current transformation matrix at `index`
 * @returns Axis-aligned rule boxes in page coordinates
 *
 * @example
 * ```ts
 * collectPDFPathEdges([], 0, [1, 0, 0, 1, 0, 0]) // []
 * ```
 */
export function collectPDFPathEdges(
	steps: readonly PDFContentStep[],
	index: number,
	ctm: PDFMatrix,
): readonly PDFBox[] {
	const paintStep = steps[index]
	if (paintStep === undefined || paintStep.token.category !== 'operator') return []
	const paintOp = paintStep.token.value
	if (!PDF_PAINT_OPERATORS.includes(paintOp)) return []
	const isStroke = ['S', 's', 'B', 'B*', 'b', 'b*'].includes(paintOp)
	const isFill = ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*'].includes(paintOp)
	const isClose = ['s', 'b', 'b*'].includes(paintOp)
	const startScan = { start: 0 }
	for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
		const step = steps[cursor]
		if (step === undefined) continue
		if (step.token.category === 'image') {
			startScan.start = cursor + 1
			break
		}
		if (step.token.category !== 'operator') continue
		const op = step.token.value
		if (
			PDF_PAINT_OPERATORS.includes(op) ||
			op === 'n' ||
			op === 'Do' ||
			op === 'BT' ||
			op === 'ET'
		) {
			startScan.start = cursor + 1
			break
		}
	}
	const identityCtm: PDFMatrix = [1, 0, 0, 1, 0, 0]
	const deltaStack: PDFMatrix[] = []
	const deltaState: { ctm: PDFMatrix } = { ctm: identityCtm }
	for (let cursor = startScan.start; cursor < index; cursor += 1) {
		const step = steps[cursor]
		if (step === undefined || step.token.category !== 'operator') continue
		const op = step.token.value
		if (op === 'q') deltaStack.push(deltaState.ctm)
		else if (op === 'Q') deltaState.ctm = deltaStack.pop() ?? identityCtm
		else if (op === 'cm' && step.operands.length >= 6) {
			const nums = readPDFNumberSlice(step.operands, 6)
			if (nums !== undefined) {
				deltaState.ctm = multiplyPDFMatrix(deltaState.ctm, [
					nums[0] ?? 1,
					nums[1] ?? 0,
					nums[2] ?? 0,
					nums[3] ?? 1,
					nums[4] ?? 0,
					nums[5] ?? 0,
				])
			}
		}
	}
	const invDelta = invertPDFMatrix(deltaState.ctm)
	const entryCtm = invDelta === undefined ? ctm : multiplyPDFMatrix(ctm, invDelta)
	const stack: PDFMatrix[] = []
	const state: {
		ctm: PDFMatrix
		subpath: { start: PDFPoint; page: PDFPoint; corners: PDFPoint[] | undefined } | undefined
	} = { ctm: entryCtm, subpath: undefined }
	const strokePairs: Array<readonly [PDFPoint, PDFPoint]> = []
	const rectCandidates: Array<{ readonly corners: readonly PDFPoint[]; readonly fromRe: boolean }> =
		[]
	for (let cursor = startScan.start; cursor < index; cursor += 1) {
		const step = steps[cursor]
		if (step === undefined || step.token.category !== 'operator') continue
		const op = step.token.value
		const { operands } = step
		if (op === 'q') stack.push(state.ctm)
		else if (op === 'Q') state.ctm = stack.pop() ?? entryCtm
		else if (op === 'cm' && operands.length >= 6) {
			const nums = readPDFNumberSlice(operands, 6)
			if (nums !== undefined) {
				state.ctm = multiplyPDFMatrix(state.ctm, [
					nums[0] ?? 1,
					nums[1] ?? 0,
					nums[2] ?? 0,
					nums[3] ?? 1,
					nums[4] ?? 0,
					nums[5] ?? 0,
				])
			}
		} else if (op === 'm' && operands.length >= 2) {
			const nums = readPDFNumberSlice(operands, 2)
			if (nums === undefined) continue
			if (isFill && state.subpath?.corners !== undefined) {
				rectCandidates.push({ corners: state.subpath.corners, fromRe: false })
			}
			const pt = transformPDFPoint(state.ctm, nums[0] ?? 0, nums[1] ?? 0)
			state.subpath = { start: pt, page: pt, corners: [pt] }
		} else if (op === 'l' && operands.length >= 2 && state.subpath !== undefined) {
			const nums = readPDFNumberSlice(operands, 2)
			if (nums === undefined) continue
			const pt = transformPDFPoint(state.ctm, nums[0] ?? 0, nums[1] ?? 0)
			strokePairs.push([state.subpath.page, pt])
			state.subpath.page = pt
			if (state.subpath.corners !== undefined && state.subpath.corners.length < 5) {
				state.subpath.corners.push(pt)
			} else {
				state.subpath.corners = undefined
			}
		} else if (
			(op === 'c' || op === 'v' || op === 'y') &&
			operands.length >= 4 &&
			state.subpath !== undefined
		) {
			const nums = readPDFNumberSlice(operands, op === 'c' ? 6 : 4)
			if (nums === undefined) continue
			const pt = transformPDFPoint(state.ctm, nums.at(-2) ?? 0, nums.at(-1) ?? 0)
			state.subpath.page = pt
			state.subpath.corners = undefined
		} else if (op === 'h' && state.subpath !== undefined) {
			strokePairs.push([state.subpath.page, state.subpath.start])
			if (state.subpath.corners !== undefined) {
				rectCandidates.push({ corners: state.subpath.corners, fromRe: false })
			}
			state.subpath = { start: state.subpath.start, page: state.subpath.start, corners: undefined }
		} else if (op === 're' && operands.length >= 4) {
			const nums = readPDFNumberSlice(operands, 4)
			if (nums === undefined) continue
			if (isFill && state.subpath?.corners !== undefined) {
				rectCandidates.push({ corners: state.subpath.corners, fromRe: false })
			}
			const x = nums[0] ?? 0
			const y = nums[1] ?? 0
			const w = nums[2] ?? 0
			const h = nums[3] ?? 0
			const c0 = transformPDFPoint(state.ctm, x, y)
			const c1 = transformPDFPoint(state.ctm, x + w, y)
			const c2 = transformPDFPoint(state.ctm, x + w, y + h)
			const c3 = transformPDFPoint(state.ctm, x, y + h)
			rectCandidates.push({ corners: [c0, c1, c2, c3], fromRe: true })
			state.subpath = { start: c0, page: c0, corners: undefined }
		}
	}
	if (isClose && state.subpath !== undefined) {
		strokePairs.push([state.subpath.page, state.subpath.start])
		if (state.subpath.corners !== undefined) {
			rectCandidates.push({ corners: state.subpath.corners, fromRe: false })
		}
	} else if (isFill && state.subpath?.corners !== undefined) {
		rectCandidates.push({ corners: state.subpath.corners, fromRe: false })
	}
	const bars: PDFBox[] = []
	for (const candidate of rectCandidates) {
		const { corners, fromRe } = candidate
		const closedOk =
			corners.length === 4 ||
			(corners.length === 5 &&
				corners[0] !== undefined &&
				corners[4] !== undefined &&
				Math.abs(corners[0][0] - corners[4][0]) <= 0.5 &&
				Math.abs(corners[0][1] - corners[4][1]) <= 0.5)
		if (!closedOk) continue
		const ring = corners.slice(0, 4)
		const ortho = [0, 1, 2, 3].every((sideIdx) => {
			const a = ring[sideIdx]
			const b = ring[(sideIdx + 1) % 4]
			if (a === undefined || b === undefined) return false
			return Math.abs(b[0] - a[0]) <= 0.5 || Math.abs(b[1] - a[1]) <= 0.5
		})
		if (!ortho) continue
		const xs = ring.map((pt) => pt[0])
		const ys = ring.map((pt) => pt[1])
		const rect: PDFBox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
		const rw = rect[2] - rect[0]
		const rh = rect[3] - rect[1]
		if (isStroke && fromRe) {
			if (rh <= 2 && rw >= 4) {
				const cy = (rect[1] + rect[3]) * 0.5
				strokePairs.push([
					[rect[0], cy],
					[rect[2], cy],
				])
			} else if (rw <= 2 && rh >= 4) {
				const cx = (rect[0] + rect[2]) * 0.5
				strokePairs.push([
					[cx, rect[1]],
					[cx, rect[3]],
				])
			} else {
				const c0 = ring[0]
				const c1 = ring[1]
				const c2 = ring[2]
				const c3 = ring[3]
				if (c0 !== undefined && c1 !== undefined && c2 !== undefined && c3 !== undefined) {
					strokePairs.push([c0, c1], [c1, c2], [c2, c3], [c3, c0])
				}
			}
		}
		if (isFill && bars.length < PDF_PATH_EDGE_LIMIT) {
			if (rh <= 4 && rw >= 6 && rw / Math.max(rh, 0.1) >= 4) {
				const cy = (rect[1] + rect[3]) * 0.5
				bars.push([rect[0], cy, rect[2], cy])
			} else if (rw <= 4 && rh >= 6 && rh / Math.max(rw, 0.1) >= 4) {
				const cx = (rect[0] + rect[2]) * 0.5
				bars.push([cx, rect[1], cx, rect[3]])
			}
		}
	}
	if (!isStroke) return bars
	const strokes: PDFBox[] = []
	for (const [from, to] of strokePairs) {
		if (strokes.length >= PDF_PATH_EDGE_LIMIT) break
		const dx = Math.abs(to[0] - from[0])
		const dy = Math.abs(to[1] - from[1])
		if (dx < 4 && dy < 4) continue
		if (dy <= Math.max(0.5, 0.01 * dx) || dx <= Math.max(0.5, 0.01 * dy)) {
			strokes.push([
				Math.min(from[0], to[0]),
				Math.min(from[1], to[1]),
				Math.max(from[0], to[0]),
				Math.max(from[1], to[1]),
			])
		}
	}
	return strokes
}

/**
 * Reconstructs validated ruled table blocks from aligned runs and painted horizontal and vertical edges.
 *
 * @param runs - Upright visible and space text runs
 * @param edges - Straight horizontal and vertical edge boxes
 * @param layout - Resolved layout thresholds
 * @returns Reconstructed table blocks in reading order
 *
 * @example
 * ```ts
 * collectPDFTextTables([], [], PDF_DEFAULT_TEXT_LAYOUT) // []
 * ```
 */
export function collectPDFTextTables(
	runs: readonly PDFTextRun[],
	edges: readonly PDFBox[],
	layout: Required<PDFTextLayoutOptions>,
): readonly PDFTextBlock[] {
	const visibleRuns = runs.filter((run) => run.text.trim() !== '' && run.rotate === undefined)
	const spaces = runs.filter((run) => run.text.trim() === '' && run.rotate === undefined)
	if (edges.length < 3 || visibleRuns.length < 4) return []
	const hRaw: Array<{ readonly pos: number; readonly start: number; readonly end: number }> = []
	const vRaw: Array<{ readonly pos: number; readonly start: number; readonly end: number }> = []
	for (const box of edges) {
		const w = box[2] - box[0]
		const h = box[3] - box[1]
		if (h <= 4 && w >= 6 && w / Math.max(h, 0.1) >= 4) {
			hRaw.push({ pos: (box[1] + box[3]) * 0.5, start: box[0], end: box[2] })
		} else if (w <= 4 && h >= 6 && h / Math.max(w, 0.1) >= 4) {
			vRaw.push({ pos: (box[0] + box[2]) * 0.5, start: box[1], end: box[3] })
		}
	}
	const coalescedPair = [hRaw, vRaw].map((raw) => {
		if (raw.length === 0) return []
		const sorted = [...raw].sort((left, right) => left.pos - right.pos)
		const clusters: Array<{
			readonly anchor: number
			readonly items: Array<{ readonly pos: number; readonly start: number; readonly end: number }>
		}> = []
		for (const rule of sorted) {
			const last = clusters.at(-1)
			if (last === undefined || rule.pos - last.anchor > 1.5) {
				clusters.push({ anchor: rule.pos, items: [rule] })
			} else {
				last.items.push(rule)
			}
		}
		const merged: Array<{ readonly pos: number; readonly start: number; readonly end: number }> = []
		for (const cluster of clusters) {
			const spans = [...cluster.items].sort((left, right) => left.start - right.start)
			const firstSpan = spans[0]
			if (firstSpan === undefined) continue
			const firstLen = Math.max(0.1, firstSpan.end - firstSpan.start)
			const acc = {
				start: firstSpan.start,
				end: firstSpan.end,
				weightSum: firstSpan.pos * firstLen,
				totalLen: firstLen,
			}
			for (let i = 1; i < spans.length; i += 1) {
				const item = spans[i]
				if (item === undefined) continue
				const len = Math.max(0.1, item.end - item.start)
				if (item.start <= acc.end + 2.0) {
					acc.end = Math.max(acc.end, item.end)
					acc.weightSum += item.pos * len
					acc.totalLen += len
				} else {
					if (acc.end - acc.start >= 6) {
						merged.push({
							pos: acc.weightSum / acc.totalLen,
							start: acc.start,
							end: acc.end,
						})
					}
					acc.start = item.start
					acc.end = item.end
					acc.weightSum = item.pos * len
					acc.totalLen = len
				}
			}
			if (acc.end - acc.start >= 6) {
				merged.push({
					pos: acc.weightSum / acc.totalLen,
					start: acc.start,
					end: acc.end,
				})
			}
		}
		return merged
	})
	const hRules = coalescedPair[0] ?? []
	const vRules = coalescedPair[1] ?? []
	if (hRules.length < 2 || vRules.length < 1) return []
	const vByH = hRules.map((hr) =>
		vRules.flatMap((vr, vi) =>
			vr.pos >= hr.start - 2.5 &&
			vr.pos <= hr.end + 2.5 &&
			hr.pos >= vr.start - 2.5 &&
			hr.pos <= vr.end + 2.5
				? [vi]
				: [],
		),
	)
	const hByV: number[][] = vRules.map(() => [])
	for (let hi = 0; hi < vByH.length; hi += 1) {
		for (const vi of vByH[hi] ?? []) hByV[vi]?.push(hi)
	}
	const seenH = new Set<number>()
	const seenV = new Set<number>()
	const claimedGlobal = new Set<PDFTextRun>()
	const tables: PDFTextBlock[] = []
	for (let hi = 0; hi < hRules.length; hi += 1) {
		if (seenH.has(hi) || (vByH[hi]?.length ?? 0) === 0) continue
		const compHIdx: number[] = []
		const compVIdx: number[] = []
		const hQueue = [hi]
		seenH.add(hi)
		while (hQueue.length > 0) {
			const curH = hQueue.shift()
			if (curH === undefined) continue
			compHIdx.push(curH)
			for (const vi of vByH[curH] ?? []) {
				if (seenV.has(vi)) continue
				seenV.add(vi)
				compVIdx.push(vi)
				for (const nxtH of hByV[vi] ?? []) {
					if (!seenH.has(nxtH)) {
						seenH.add(nxtH)
						hQueue.push(nxtH)
					}
				}
			}
		}
		if (compHIdx.length < 2 || compVIdx.length < 1) continue
		const compH = compHIdx.flatMap((idx) => {
			const rule = hRules[idx]
			return rule !== undefined ? [rule] : []
		})
		const compV = compVIdx.flatMap((idx) => {
			const rule = vRules[idx]
			return rule !== undefined ? [rule] : []
		})
		const compMinX = Math.min(...compH.map((r) => r.start), ...compV.map((r) => r.pos))
		const compMaxX = Math.max(...compH.map((r) => r.end), ...compV.map((r) => r.pos))
		const compMinY = Math.min(...compV.map((r) => r.start), ...compH.map((r) => r.pos))
		const compMaxY = Math.max(...compV.map((r) => r.end), ...compH.map((r) => r.pos))
		const compW = compMaxX - compMinX
		const compHgt = compMaxY - compMinY
		if (compW < 24 || compHgt < 16) continue
		const boundsPair = [
			{ rules: compV, minSupport: Math.max(12, 0.25 * compHgt) },
			{ rules: compH, minSupport: Math.max(24, 0.25 * compW) },
		].map(({ rules, minSupport }) => {
			const sorted = [...rules].sort((left, right) => left.pos - right.pos)
			const groups: Array<{
				readonly anchor: number
				readonly items: Array<{
					readonly pos: number
					readonly start: number
					readonly end: number
				}>
			}> = []
			for (const rule of sorted) {
				const last = groups.at(-1)
				if (last === undefined || rule.pos - last.anchor > 2.0) {
					groups.push({ anchor: rule.pos, items: [rule] })
				} else {
					last.items.push(rule)
				}
			}
			const coords: number[] = []
			for (const group of groups) {
				const support = group.items.reduce((sum, item) => sum + (item.end - item.start), 0)
				if (support < minSupport) continue
				const weighted = group.items.reduce(
					(sum, item) => sum + item.pos * (item.end - item.start),
					0,
				)
				coords.push(weighted / Math.max(1, support))
			}
			return coords
		})
		const xBounds = boundsPair[0] ?? []
		const yBounds = boundsPair[1] ?? []
		if (xBounds.length > 0 && compMinX <= (xBounds[0] ?? compMinX) - 12) xBounds.unshift(compMinX)
		if (xBounds.length > 0 && compMaxX >= (xBounds.at(-1) ?? compMaxX) + 12) xBounds.push(compMaxX)
		if (yBounds.length > 0 && compMinY <= (yBounds[0] ?? compMinY) - 12) yBounds.unshift(compMinY)
		if (yBounds.length > 0 && compMaxY >= (yBounds.at(-1) ?? compMaxY) + 12) yBounds.push(compMaxY)
		const cols = xBounds.length - 1
		const rawRowsN = yBounds.length - 1
		if (cols < 2 || rawRowsN < 2 || cols * rawRowsN > PDF_TABLE_CELL_LIMIT) continue
		const tableX0 = xBounds[0] ?? compMinX
		const rawTableY0 = yBounds[0] ?? compMinY
		const tableX1 = xBounds[cols] ?? compMaxX
		const rawTableY1 = yBounds[rawRowsN] ?? compMaxY
		const boxRuns = visibleRuns.filter((run) => {
			if (claimedGlobal.has(run)) return false
			const cx = (run.box[0] + run.box[2]) * 0.5
			const cy = (run.box[1] + run.box[3]) * 0.5
			return cx >= tableX0 - 2 && cx <= tableX1 + 2 && cy >= rawTableY0 - 2 && cy <= rawTableY1 + 2
		})
		if (boxRuns.length < 4) continue
		const gridWallSpecs = [
			...yBounds.map((yb) => ({
				rules: compH,
				pos: yb,
				start: tableX0,
				end: tableX1,
				minRatio: 0.7,
			})),
			...Array.from({ length: rawRowsN * (cols - 1) }, (_, idx) => {
				const r = Math.floor(idx / (cols - 1))
				const c = idx % (cols - 1)
				return {
					rules: compV,
					pos: xBounds[c + 1] ?? 0,
					start: yBounds[r] ?? 0,
					end: yBounds[r + 1] ?? 0,
					minRatio: 0.5,
				}
			}),
		]
		const gridWallFlags = gridWallSpecs.map(({ rules, pos, start, end, minRatio }) => {
			const len = end - start
			if (len <= 0) return false
			const intervals = rules
				.filter((rule) => Math.abs(rule.pos - pos) <= 2.0)
				.flatMap((rule): ReadonlyArray<readonly [number, number]> => {
					const s = Math.max(start, rule.start)
					const e = Math.min(end, rule.end)
					return e > s ? [[s, e]] : []
				})
				.sort((left, right) => left[0] - right[0] || left[1] - right[1])
			if (intervals.length === 0) return false
			const covered = intervals.reduce(
				(acc, [s, e]) =>
					s <= acc.end + 1.5
						? { sum: acc.sum + Math.max(0, e - acc.end), end: Math.max(acc.end, e) }
						: { sum: acc.sum + (e - s), end: e },
				{ sum: 0, end: -Infinity },
			).sum
			return covered >= minRatio * len
		})
		const fullHCount = gridWallFlags.slice(0, yBounds.length).filter(Boolean).length
		if (fullHCount < 2) continue
		const bandMaskOffset = yBounds.length
		const bandWallMask = Array.from({ length: rawRowsN }, (_, r) =>
			gridWallFlags.slice(bandMaskOffset + r * (cols - 1), bandMaskOffset + (r + 1) * (cols - 1)),
		)
		const trim = { start: 0, end: rawRowsN }
		while (trim.end - trim.start >= 3 && !(bandWallMask[trim.start]?.some(Boolean) ?? true)) {
			trim.start += 1
		}
		while (trim.end - trim.start >= 3 && !(bandWallMask[trim.end - 1]?.some(Boolean) ?? true)) {
			trim.end -= 1
		}
		const trimmedY = yBounds.slice(trim.start, trim.end + 1)
		const trimmedMask = bandWallMask.slice(trim.start, trim.end)
		const trimmedRowsN = trimmedY.length - 1
		if (trimmedRowsN < 2 || cols * trimmedRowsN > PDF_TABLE_CELL_LIMIT) continue
		const sizes = boxRuns.map((run) => run.size).sort((left, right) => left - right)
		const em = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1)
		const effY: number[] = [trimmedY[0] ?? 0]
		const syntheticY = new Set<number>()
		for (let r = 0; r < trimmedRowsN; r += 1) {
			const y0 = trimmedY[r] ?? 0
			const y1 = trimmedY[r + 1] ?? y0
			const bandRuns = boxRuns.filter((run) => {
				const cy = (run.box[1] + run.box[3]) * 0.5
				return cy >= y0 - 1 && cy < y1 + 1
			})
			const allColsWalled = trimmedMask[r]?.every(Boolean) ?? false
			if (allColsWalled && bandRuns.length >= cols * 2 && y1 - y0 >= 3 * em) {
				const yGaps = findPDFGaps(
					bandRuns.map((run): readonly [number, number] => [run.box[1], run.box[3]]),
					0.55 * em,
				)
				if (yGaps.length >= 2) {
					const sortedGaps = yGaps.map((g) => g[1] - g[0]).sort((left, right) => left - right)
					const medGap = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0
					const cutThresh = medGap >= 0.8 * em ? 0.8 * em : Math.max(0.55 * em, 1.5 * medGap)
					const subY: number[] = []
					for (const gap of yGaps) {
						if (gap[1] - gap[0] >= cutThresh) subY.push((gap[0] + gap[1]) * 0.5)
					}
					if (subY.length > 0 && cols * (effY.length - 1 + subY.length) <= PDF_TABLE_CELL_LIMIT) {
						for (const sy of subY) {
							effY.push(sy)
							syntheticY.add(sy)
						}
					}
				}
			}
			effY.push(y1)
		}
		const rowsN = effY.length - 1
		if (rowsN < 2 || cols * rowsN > PDF_TABLE_CELL_LIMIT) continue
		const subTableY0 = effY[0] ?? rawTableY0
		const subTableY1 = effY[rowsN] ?? rawTableY1
		const claimedRuns = boxRuns.filter((run) => {
			const cy = (run.box[1] + run.box[3]) * 0.5
			return cy >= subTableY0 - 2 && cy <= subTableY1 + 2
		})
		const cellGrid: PDFTextRun[][][] = Array.from({ length: rowsN }, () =>
			Array.from({ length: cols }, () => []),
		)
		for (const run of claimedRuns) {
			const cx = (run.box[0] + run.box[2]) * 0.5
			const cy = (run.box[1] + run.box[3]) * 0.5
			const foundR = effY.findIndex((yb, idx) => idx > 0 && cy <= yb)
			const bestR = foundR >= 1 ? foundR - 1 : rowsN - 1
			const foundC = xBounds.findIndex((xb, idx) => idx > 0 && cx <= xb)
			const bestC = foundC >= 1 ? foundC - 1 : cols - 1
			cellGrid[bestR]?.[bestC]?.push(run)
		}
		const interiorVCount = cols - 1
		const rightWallCount = rowsN * (cols - 1)
		const cellWallFlags = [
			...Array.from({ length: interiorVCount }, (_, c) => ({
				rules: compV,
				pos: xBounds[c + 1] ?? 0,
				start: subTableY0,
				end: subTableY1,
			})),
			...Array.from({ length: rightWallCount }, (_, idx) => {
				const r = Math.floor(idx / (cols - 1))
				const c = idx % (cols - 1)
				return {
					rules: compV,
					pos: xBounds[c + 1] ?? 0,
					start: effY[r] ?? 0,
					end: effY[r + 1] ?? 0,
				}
			}),
			...Array.from({ length: (rowsN - 1) * cols }, (_, idx) => {
				const r = Math.floor(idx / cols)
				const c = idx % cols
				return {
					rules: compH,
					pos: effY[r + 1] ?? 0,
					start: xBounds[c] ?? 0,
					end: xBounds[c + 1] ?? 0,
				}
			}),
		].map(({ rules, pos, start, end }) => {
			const len = end - start
			if (len <= 0) return false
			const intervals = rules
				.filter((rule) => Math.abs(rule.pos - pos) <= 2.0)
				.flatMap((rule): ReadonlyArray<readonly [number, number]> => {
					const s = Math.max(start, rule.start)
					const e = Math.min(end, rule.end)
					return e > s ? [[s, e]] : []
				})
				.sort((left, right) => left[0] - right[0] || left[1] - right[1])
			if (intervals.length === 0) return false
			const covered = intervals.reduce(
				(acc, [s, e]) =>
					s <= acc.end + 1.5
						? { sum: acc.sum + Math.max(0, e - acc.end), end: Math.max(acc.end, e) }
						: { sum: acc.sum + (e - s), end: e },
				{ sum: 0, end: -Infinity },
			).sum
			return covered >= 0.5 * len
		})
		if (!cellWallFlags.slice(0, interiorVCount).every(Boolean)) continue
		const hasRight = Array.from({ length: rowsN }, (_, r) =>
			cellWallFlags.slice(interiorVCount + r * (cols - 1), interiorVCount + (r + 1) * (cols - 1)),
		)
		const hasBottom = Array.from({ length: rowsN - 1 }, (_, r) =>
			syntheticY.has(effY[r + 1] ?? 0)
				? Array.from({ length: cols }, () => true)
				: cellWallFlags.slice(
						interiorVCount + rightWallCount + r * cols,
						interiorVCount + rightWallCount + (r + 1) * cols,
					),
		)
		const cellOwner = Array.from({ length: rowsN }, () => Array.from({ length: cols }, () => -1))
		const logicalCells: Array<{
			readonly r0: number
			readonly r1: number
			readonly c0: number
			readonly c1: number
			readonly text: string
			readonly visualLines: readonly string[]
		}> = []
		for (let r = 0; r < rowsN; r += 1) {
			for (let c = 0; c < cols; c += 1) {
				if ((cellOwner[r]?.[c] ?? -1) >= 0) continue
				const queue: Array<readonly [number, number]> = [[r, c]]
				const ownerRow = cellOwner[r]
				if (ownerRow !== undefined) ownerRow[c] = logicalCells.length
				const span = { minR: r, maxR: r, minC: c, maxC: c }
				const runsInSpan: PDFTextRun[] = []
				while (queue.length > 0) {
					const coord = queue.shift()
					if (coord === undefined) continue
					const [cr, cc] = coord
					span.minR = Math.min(span.minR, cr)
					span.maxR = Math.max(span.maxR, cr)
					span.minC = Math.min(span.minC, cc)
					span.maxC = Math.max(span.maxC, cc)
					for (const run of cellGrid[cr]?.[cc] ?? []) runsInSpan.push(run)
					const neighbors: Array<readonly [number, number]> = []
					if (cc < cols - 1 && !(hasRight[cr]?.[cc] ?? true)) neighbors.push([cr, cc + 1])
					if (cc > 0 && !(hasRight[cr]?.[cc - 1] ?? true)) neighbors.push([cr, cc - 1])
					if (cr < rowsN - 1 && !(hasBottom[cr]?.[cc] ?? true)) neighbors.push([cr + 1, cc])
					if (cr > 0 && !(hasBottom[cr - 1]?.[cc] ?? true)) neighbors.push([cr - 1, cc])
					for (const [nr, nc] of neighbors) {
						if ((cellOwner[nr]?.[nc] ?? -1) >= 0) continue
						const nRow = cellOwner[nr]
						if (nRow !== undefined) nRow[nc] = logicalCells.length
						queue.push([nr, nc])
					}
				}
				const spanSpaces = spaces.filter((sp) => {
					const scx = (sp.box[0] + sp.box[2]) * 0.5
					const scy = (sp.box[1] + sp.box[3]) * 0.5
					return (
						scx >= (xBounds[span.minC] ?? tableX0) &&
						scx <= (xBounds[span.maxC + 1] ?? tableX1) &&
						scy >= (effY[span.minR] ?? subTableY0) &&
						scy <= (effY[span.maxR + 1] ?? subTableY1)
					)
				})
				const combined = spanSpaces.length === 0 ? runsInSpan : [...runsInSpan, ...spanSpaces]
				const lines = runsInSpan.length === 0 ? [] : collectPDFTextLines(combined, layout)
				logicalCells.push({
					r0: span.minR,
					r1: span.maxR,
					c0: span.minC,
					c1: span.maxC,
					text: lines.join('\n').trim(),
					visualLines: lines,
				})
			}
		}
		const denseRows: string[][] = Array.from({ length: rowsN }, () =>
			Array.from({ length: cols }, () => ''),
		)
		const plainTextRows: string[][] = Array.from({ length: rowsN }, () =>
			Array.from({ length: cols }, () => ''),
		)
		for (const [cellIdx, cell] of logicalCells.entries()) {
			if (cell.text === '') continue
			const plainFirst = cell.visualLines.map((line) => line.trim()).join(' ')
			const topOwnerRow = cellOwner[cell.r0] ?? []
			const firstTopCol = topOwnerRow.findIndex((owner) => owner === cellIdx)
			if (firstTopCol >= 0) {
				const topPlainRow = plainTextRows[cell.r0]
				if (topPlainRow !== undefined) topPlainRow[firstTopCol] = plainFirst
			}
			for (let rr = cell.r0; rr <= cell.r1; rr += 1) {
				const ownerRow = cellOwner[rr] ?? []
				const firstCol = ownerRow.findIndex((owner) => owner === cellIdx)
				const targetRow = denseRows[rr]
				if (firstCol >= 0 && targetRow !== undefined) targetRow[firstCol] = cell.text
			}
		}
		const row0Cells = logicalCells.filter((cell) => cell.r0 === 0)
		const hasSuperHeader =
			rowsN >= 3 &&
			row0Cells.some((cell) => {
				if (cell.c1 <= cell.c0 || cell.c1 - cell.c0 + 1 >= cols) return false
				const subCells = Array.from(
					new Set(
						Array.from(
							{ length: cell.c1 - cell.c0 + 1 },
							(_, off) => logicalCells[cellOwner[1]?.[cell.c0 + off] ?? -1],
						),
					),
				).filter(
					(sub): sub is (typeof logicalCells)[number] =>
						sub !== undefined &&
						sub !== cell &&
						sub.text !== '' &&
						/\p{L}/u.test(sub.text) &&
						!/^[$£€+-]?\d/u.test(sub.text.trim()),
				)
				if (subCells.length < 2) return false
				const hasRow0Span = row0Cells.some((other) => other.r1 >= 1)
				const hasSubFooterRule = hasBottom[1]?.every(Boolean) ?? false
				return hasRow0Span || hasSubFooterRule
			})
		if (hasSuperHeader) {
			denseRows[1] = Array.from({ length: cols }, (_, c) => {
				const topCell = logicalCells[cellOwner[0]?.[c] ?? -1]
				const subCell = logicalCells[cellOwner[1]?.[c] ?? -1]
				const topText = topCell?.c0 === c ? topCell.text : (topCell?.text ?? '')
				if (subCell === undefined || subCell === topCell || subCell.text === '') return topText
				if (topText === '') return subCell.text
				return `${topText}\n${subCell.text}`
			})
		}
		const bodyStart = hasSuperHeader ? 1 : 0
		const finalRows = denseRows.slice(bodyStart).filter((row) => row.some((cell) => cell !== ''))
		if (finalRows.length < 2) continue
		const multiCellRows = finalRows.filter((row) => row.filter((c) => c !== '').length >= 2).length
		if (multiCellRows < 2) continue
		const nonEmptyCells = finalRows.reduce(
			(sum, row) => sum + row.filter((cell) => cell !== '').length,
			0,
		)
		if (nonEmptyCells < 0.35 * finalRows.length * cols) continue
		const eachDividerUsed = Array.from({ length: cols - 1 }, (_, c) =>
			finalRows.some(
				(row) =>
					row.slice(0, c + 1).some((v) => v !== '') && row.slice(c + 1).some((v) => v !== ''),
			),
		).every(Boolean)
		if (!eachDividerUsed) continue
		for (const run of claimedRuns) claimedGlobal.add(run)
		const fallbackBox: PDFBox = [tableX0, subTableY0, tableX1, subTableY1]
		const tableBox =
			measurePDFContours(
				claimedRuns.map((run) => [
					[run.box[0], run.box[1]],
					[run.box[2], run.box[3]],
				]),
			) ?? fallbackBox
		const alignedCells = plainTextRows
			.map((plain) =>
				plain.map((text, colIdx) => ({
					text: normalizePDFText(text),
					x0: xBounds[colIdx] ?? tableX0,
				})),
			)
			.filter((row) => row.some((cell) => cell.text !== ''))
		const colUnit = 0.5 * em
		const colStops = Array.from({ length: cols }, () => ({
			minX: Number.POSITIVE_INFINITY,
			maxLen: 0,
			start: 0,
		}))
		for (let slot = 0; slot < cols; slot += 1) {
			const minX = alignedCells.reduce((min, row) => {
				const cell = row[slot]
				return cell !== undefined && cell.text !== '' ? Math.min(min, cell.x0) : min
			}, Number.POSITIVE_INFINITY)
			const prevStop = colStops[slot - 1]
			const rawStart = Number.isFinite(minX)
				? Math.max(0, Math.round((minX - tableX0) / colUnit))
				: 0
			const start =
				slot === 0 ? 0 : Math.max(rawStart, (prevStop?.start ?? 0) + (prevStop?.maxLen ?? 0) + 2)
			const maxLen = alignedCells.reduce((max, row) => {
				const cell = row[slot]
				return cell !== undefined && cell.text !== '' ? Math.max(max, cell.text.length) : max
			}, 0)
			const stop = colStops[slot]
			if (stop !== undefined) {
				stop.minX = minX
				stop.maxLen = maxLen
				stop.start = start
			}
		}
		const plainLines = alignedCells
			.map((row) => {
				const lineState = { out: '', col: 0 }
				for (let slot = 0; slot < cols; slot += 1) {
					const cell = row[slot]
					if (cell === undefined || cell.text === '') continue
					const baseStart = colStops[slot]?.start ?? lineState.col
					const target = slot === 0 ? 0 : Math.max(lineState.col + 2, baseStart)
					if (target > lineState.col) lineState.out += ' '.repeat(target - lineState.col)
					lineState.out += cell.text
					lineState.col = target + cell.text.length
				}
				return normalizePDFText(lineState.out)
			})
			.filter((line) => line !== '')
		tables.push({
			box: tableBox,
			lines:
				plainLines.length > 0 ? plainLines : finalRows.map((row) => row.filter(Boolean).join('  ')),
			rows: finalRows,
		})
	}
	return tables
}

/**
 * Extracts rectangular table rows from an aligned borderless text region when it passes structural guards.
 *
 * @param runs - Runs belonging to one aligned region
 * @param layout - Resolved layout thresholds
 * @returns Rectangular rows when the region qualifies as a borderless table; `undefined` otherwise
 *
 * @example
 * ```ts
 * extractPDFTextRows([], PDF_DEFAULT_TEXT_LAYOUT) // undefined
 * ```
 */
export function extractPDFTextRows(
	runs: readonly PDFTextRun[],
	layout: Required<PDFTextLayoutOptions>,
): ReadonlyArray<readonly string[]> | undefined {
	if (runs.length < 3 || !runs.some((run) => run.text.trim() !== '')) return undefined
	const angles = new Set(runs.map((run) => run.rotate))
	const uniformAngle = angles.size === 1 ? [...angles][0] : undefined
	const orientedRuns =
		uniformAngle === undefined
			? runs
			: runs.map((run) => ({ ...run, box: turnPDFBox(run.box, uniformAngle) }))
	const visibleRuns = orientedRuns.filter((run) => run.text.trim() !== '')
	if (visibleRuns.length < 3) return undefined
	const sizes = visibleRuns.map((run) => run.size).sort((left, right) => left - right)
	const regionEm = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1)
	const primaryRuns = visibleRuns.filter((run) => run.size >= 0.72 * regionEm)
	const tinyRuns = visibleRuns.filter((run) => run.size < 0.72 * regionEm)
	const primaryInput = primaryRuns.length > 0 ? primaryRuns : visibleRuns
	const baselineRatio = PDF_TEXT_ASCENT / (PDF_TEXT_ASCENT + PDF_TEXT_DESCENT)
	const sortedVisible = [...primaryInput].sort((left, right) => {
		const leftBase = left.box[1] + (left.box[3] - left.box[1]) * baselineRatio
		const rightBase = right.box[1] + (right.box[3] - right.box[1]) * baselineRatio
		return leftBase - rightBase
	})
	const buckets: Array<{
		readonly runs: PDFTextRun[]
		y0: number
		y1: number
		baseline: number
		size: number
	}> = []
	for (const run of sortedVisible) {
		const previous = buckets.at(-1)
		const runH = Math.max(0, run.box[3] - run.box[1])
		const runBase = run.box[1] + runH * baselineRatio
		const prevH = previous === undefined ? 0 : Math.max(0, previous.y1 - previous.y0)
		const overlap =
			previous === undefined
				? 0
				: Math.min(previous.y1, run.box[3]) - Math.max(previous.y0, run.box[1])
		const shorter = Math.min(prevH, runH)
		const taller = Math.max(prevH, runH)
		const baselineAligned =
			previous !== undefined &&
			(taller <= 1.5 * shorter || Math.abs(runBase - previous.baseline) <= layout.line * shorter)
		const joins =
			previous !== undefined && overlap > 0 && overlap >= layout.line * shorter && baselineAligned
		if (previous === undefined || !joins) {
			buckets.push({
				runs: [run],
				y0: run.box[1],
				y1: run.box[3],
				baseline: runBase,
				size: run.size,
			})
		} else {
			previous.runs.push(run)
			const adopt =
				(runH > prevH && runH <= 1.5 * prevH && run.size > previous.size) ||
				(runH < prevH && prevH > 1.5 * runH)
			if (adopt) {
				previous.y0 = run.box[1]
				previous.y1 = run.box[3]
				previous.baseline = runBase
				previous.size = run.size
			}
		}
	}
	if (primaryRuns.length > 0 && tinyRuns.length > 0) {
		const unattached: PDFTextRun[] = []
		for (const tiny of tinyRuns) {
			const cy = (tiny.box[1] + tiny.box[3]) * 0.5
			const best = buckets.reduce<
				| {
						readonly bucket: (typeof buckets)[number]
						readonly dist: number
				  }
				| undefined
			>((chosen, bucket) => {
				if (bucket.runs.length === 0 || bucket.size >= 2 * regionEm) return chosen
				const lineH = Math.max(1, bucket.y1 - bucket.y0)
				if (cy < bucket.y0 - 0.35 * lineH || cy > bucket.y1 + 0.15 * lineH) return chosen
				const lineX0 = bucket.runs.reduce(
					(min, run) => Math.min(min, run.box[0]),
					Number.POSITIVE_INFINITY,
				)
				const lineX1 = bucket.runs.reduce(
					(max, run) => Math.max(max, run.box[2]),
					Number.NEGATIVE_INFINITY,
				)
				if (tiny.box[2] < lineX0 - 2 * regionEm || tiny.box[0] > lineX1 + 2 * regionEm)
					return chosen
				const overlapsHoriz = bucket.runs.some(
					(host) =>
						Math.min(host.box[2], tiny.box[2]) - Math.max(host.box[0], tiny.box[0]) >
						0.25 * Math.max(1, tiny.box[2] - tiny.box[0]),
				)
				if (overlapsHoriz) return chosen
				const dist = Math.abs(cy - (bucket.y0 + bucket.y1) * 0.5)
				return chosen === undefined || dist < chosen.dist ? { bucket, dist } : chosen
			}, undefined)
			if (best !== undefined) best.bucket.runs.push(tiny)
			else unattached.push(tiny)
		}
		if (unattached.length > 0) {
			const sortedTiny = [...unattached].sort((left, right) => {
				const leftBase = left.box[1] + (left.box[3] - left.box[1]) * baselineRatio
				const rightBase = right.box[1] + (right.box[3] - right.box[1]) * baselineRatio
				return leftBase - rightBase
			})
			for (const run of sortedTiny) {
				const previous = buckets.at(-1)
				const runH = Math.max(0, run.box[3] - run.box[1])
				const runBase = run.box[1] + runH * baselineRatio
				const prevH = previous === undefined ? 0 : Math.max(0, previous.y1 - previous.y0)
				const overlap =
					previous === undefined
						? 0
						: Math.min(previous.y1, run.box[3]) - Math.max(previous.y0, run.box[1])
				const shorter = Math.min(prevH, runH)
				const joins =
					previous !== undefined &&
					overlap > 0 &&
					overlap >= layout.line * shorter &&
					previous.size < 0.72 * regionEm
				if (previous === undefined || !joins) {
					buckets.push({
						runs: [run],
						y0: run.box[1],
						y1: run.box[3],
						baseline: runBase,
						size: run.size,
					})
				} else {
					previous.runs.push(run)
					previous.y0 = Math.min(previous.y0, run.box[1])
					previous.y1 = Math.max(previous.y1, run.box[3])
				}
			}
		}
	}
	if (buckets.length < 3) return undefined
	const lineGroups = buckets.map((bucket) =>
		[...bucket.runs].sort((left, right) => left.box[0] - right.box[0]),
	)
	const spaceRuns = orientedRuns.filter((run) => run.text.trim() === '')
	const xGaps = findPDFGaps(
		visibleRuns.map((run): readonly [number, number] => [run.box[0], run.box[2]]),
		0.3 * regionEm,
	)
	const gutters = xGaps.filter(([gapStart, gapEnd]) => {
		const bridges = lineGroups.filter((line) => {
			const leftEnd = line
				.filter((run) => run.box[2] <= gapStart)
				.reduce((max, run) => Math.max(max, run.box[2]), Number.NEGATIVE_INFINITY)
			const rightStart = line
				.filter((run) => run.box[0] >= gapEnd)
				.reduce((min, run) => Math.min(min, run.box[0]), Number.POSITIVE_INFINITY)
			return Number.isFinite(leftEnd) && Number.isFinite(rightStart)
		})
		if (bridges.length < 2) return false
		const maxGap = bridges.reduce((best, line) => {
			const leftEnd = line
				.filter((run) => run.box[2] <= gapStart)
				.reduce((max, run) => Math.max(max, run.box[2]), Number.NEGATIVE_INFINITY)
			const rightStart = line
				.filter((run) => run.box[0] >= gapEnd)
				.reduce((min, run) => Math.min(min, run.box[0]), Number.POSITIVE_INFINITY)
			return Math.max(best, rightStart - leftEnd)
		}, 0)
		return maxGap >= 0.8 * regionEm
	})
	const slotCount = gutters.length + 1
	if (slotCount < 3) return undefined
	const grid = lineGroups
		.map((line) => {
			const slots = Array.from({ length: slotCount }, (): PDFTextRun[] => [])
			const lineTop = line.reduce((min, run) => Math.min(min, run.box[1]), Number.POSITIVE_INFINITY)
			const lineBottom = line.reduce(
				(max, run) => Math.max(max, run.box[3]),
				Number.NEGATIVE_INFINITY,
			)
			for (const run of line) {
				const slot = gutters.filter(([, gapEnd]) => gapEnd <= run.box[0]).length
				slots[slot]?.push(run)
			}
			return slots.map((cellRuns) => {
				if (cellRuns.length === 0) return ''
				const cellSpaces = spaceRuns.filter((sp) => {
					const cy = (sp.box[1] + sp.box[3]) * 0.5
					return cy >= lineTop && cy <= lineBottom
				})
				const joined = cellRuns
					.map((run, index) => {
						if (index === 0) return run.text
						const before = cellRuns[index - 1]
						if (before === undefined) return run.text
						const threshold = layout.word * Math.max(run.size, before.size) + (before.tracking ?? 0)
						const hasSpaceBetween = cellSpaces.some(
							(gapRun) => gapRun.box[0] >= before.box[2] - 0.5 && gapRun.box[2] <= run.box[0] + 0.5,
						)
						return hasSpaceBetween || run.box[0] - before.box[2] > threshold
							? ` ${run.text}`
							: run.text
					})
					.join('')
				return normalizePDFText(joined)
			})
		})
		.filter((row) => row.some((cell) => cell !== ''))
	if (grid.length < 3) return undefined
	const header = grid[0]
	if (header === undefined || !header.every((cell) => cell !== '')) return undefined
	const multiCellRows = grid.filter((row) => row.filter((c) => c !== '').length >= 2).length
	if (multiCellRows * 2 < grid.length) return undefined
	const nonEmpty = grid.reduce((sum, row) => sum + row.filter((c) => c !== '').length, 0)
	if (nonEmpty * 2 < grid.length * slotCount) return undefined
	const leaderPattern = /(?:\.\s*){4,}|_{4,}|-{5,}/u
	const leaderRows = grid.filter((row) => row.some((cell) => leaderPattern.test(cell))).length
	if (leaderRows >= 0.4 * grid.length) return undefined
	return grid
}

/**
 * Resolves soft hyphens (`\u00AD`) and optional ASCII line-wrap hyphens across visual lines.
 *
 * @param lines - Normalized visual lines in top-to-bottom order
 * @param dehyphenated - Join ASCII `-` line wraps before lowercase continuations when `true`. Default: `false`
 * @returns Lines with wrapped hyphenations joined
 *
 * @example
 * ```ts
 * joinPDFTextLines(['exam\u00AD', 'ple']) // ['example']
 * ```
 */
export function joinPDFTextLines(
	lines: readonly string[],
	dehyphenated = false,
): readonly string[] {
	const out: string[] = []
	for (const rawLine of lines) {
		const trimmedRight = rawLine.replace(/ +$/u, '')
		const prev = out.at(-1)
		if (prev !== undefined) {
			const prevTrimmed = prev.replace(/ +$/u, '')
			const nextStart = rawLine.trimStart()
			if (nextStart !== '' && prevTrimmed.endsWith('\u00AD') && /^[\p{L}\p{N}]/u.test(nextStart)) {
				out[out.length - 1] = `${prevTrimmed.slice(0, -1)}${trimmedRight.trimStart()}`
				continue
			}
			if (dehyphenated && /\p{L}{2}-$/u.test(prevTrimmed) && /^\p{Ll}/u.test(nextStart)) {
				out[out.length - 1] = `${prevTrimmed.slice(0, -1)}${trimmedRight.trimStart()}`
				continue
			}
		}
		out.push(trimmedRight)
	}
	return out.map((line) => line.replace(/\u00AD/gu, '-'))
}

/**
 * Escapes Markdown syntax delimiters and block prefixes in extracted prose while preserving list bullets.
 *
 * @param text - Normalized line text
 * @returns Escaped Markdown text
 *
 * @example
 * ```ts
 * escapePDFMarkdown('a | b') // 'a \\| b'
 * ```
 */
export function escapePDFMarkdown(text: string): string {
	const trimmed = text.trim()
	const thematicDash = /^[ \t]*-(?:[ \t]*-){2,}[ \t]*$/u.exec(text)
	const bullet = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)(.*)$/u.exec(text)
	const setext = /^(?:-+|=+)$/u.test(trimmed) ? /^([ \t]*)([-=])(.*)$/u.exec(text) : null
	const fence = /^([ \t]*)(~)(~~.*)$/u.exec(text)
	const headingOrQuote = /^([ \t]{0,3})([#>])(.*)$/u.exec(text)
	const dashLead = thematicDash !== null ? /^([ \t]*)(-)(.*)$/u.exec(text) : null
	const parts =
		setext !== null
			? { prefix: `${setext[1] ?? ''}\\${setext[2] ?? ''}`, body: setext[3] ?? '' }
			: dashLead !== null
				? { prefix: `${dashLead[1] ?? ''}\\${dashLead[2] ?? ''}`, body: dashLead[3] ?? '' }
				: bullet !== null
					? { prefix: bullet[1] ?? '', body: bullet[2] ?? '' }
					: fence !== null
						? { prefix: `${fence[1] ?? ''}\\${fence[2] ?? ''}`, body: fence[3] ?? '' }
						: headingOrQuote !== null
							? {
									prefix: `${headingOrQuote[1] ?? ''}\\${headingOrQuote[2] ?? ''}`,
									body: headingOrQuote[3] ?? '',
								}
							: { prefix: '', body: text }
	return `${parts.prefix}${parts.body.replace(/\\/gu, '\\\\').replace(/([|`*_[<\]])/gu, '\\$1')}`
}

/**
 * Renders a text page as GFM-compatible Markdown, emitting table blocks as pipe tables.
 *
 * @param page - Extracted text page
 * @param options - Optional Markdown rendering options
 * @returns The rendered Markdown text, empty when the page holds no non-empty block
 * @throws {@link PDFError} With `FORMAT` when `options` is invalid
 *
 * @example
 * ```ts
 * renderPDFMarkdown({ index: 0, width: 612, height: 792, blocks: [{ box: [0, 0, 1, 1], lines: ['Invoice'] }], glyphs: 7, unmapped: 0 }) // 'Invoice'
 * ```
 */
export function renderPDFMarkdown(page: PDFTextPage, options?: PDFMarkdownOptions): string {
	if (options !== undefined && !isRecord(options)) {
		throw new PDFError('PDF Markdown rendering options require a record when provided.', {
			code: 'FORMAT',
			context: { received: describePDFReceivedValue(options) },
		})
	}
	const rawDehyphenated: unknown = options === undefined ? undefined : options.dehyphenated
	if (rawDehyphenated !== undefined && !isBoolean(rawDehyphenated)) {
		throw new PDFError('PDF Markdown rendering options require a boolean dehyphenated setting.', {
			code: 'FORMAT',
			context: { received: describePDFReceivedValue(options) },
		})
	}
	const dehyphenated = rawDehyphenated === true
	return page.blocks
		.map((block) => {
			if (block.rows !== undefined && block.rows.length >= 2) {
				const formatted = block.rows
					.map((row) =>
						row.map((cell) => {
							const split = cell.split('\n').map(normalizePDFText)
							const joined = joinPDFTextLines(split, dehyphenated).filter((line) => line !== '')
							if (joined.length === 0) return ''
							const combined = joined.slice(1).reduce((acc, nextRaw) => {
								const next = nextRaw.trimStart()
								if (next === '') return acc
								if (/\S-$/u.test(acc) && /^[\p{L}\p{N}]/u.test(next)) return `${acc}${next}`
								return `${acc} ${next}`
							}, joined[0] ?? '')
							return escapePDFMarkdown(combined.replace(/\s+/gu, ' ').trim())
						}),
					)
					.filter((row) => row.some((cell) => cell !== ''))
				const header = formatted[0]
				if (header !== undefined && formatted.length >= 2) {
					const headerLine = `| ${header.join(' | ')} |`
					const delimLine = `| ${header.map(() => '---').join(' | ')} |`
					const bodyLines = formatted.slice(1).map((row) => `| ${row.join(' | ')} |`)
					return [headerLine, delimLine, ...bodyLines].join('\n')
				}
			}
			const normalized = block.lines.map(normalizePDFText)
			const joined = joinPDFTextLines(normalized, dehyphenated).filter((line) => line !== '')
			return joined
				.map((line, index) => {
					const bounded = index === 0 ? line.replace(/^ {4,}/u, '   ') : line
					return escapePDFMarkdown(bounded)
				})
				.join('\n')
		})
		.filter((block) => block !== '')
		.join('\n\n')
}

/**
 * Computes the fraction of a page the union of boxes covers, each box clipped to the page.
 *
 * @param boxes - Boxes `[x0, y0, x1, y1]` in page coordinates
 * @param width - Page width
 * @param height - Page height
 * @returns The covered fraction in `0..1`; `0` for a page with no area
 *
 * @example
 * ```ts
 * computePDFCoverage([[0, 0, 50, 100], [25, 0, 75, 100]], 100, 100) // 0.75
 * ```
 */
export function computePDFCoverage(
	boxes: readonly PDFBox[],
	width: number,
	height: number,
): number {
	if (!(width > 0 && height > 0)) return 0
	const clipped = boxes.flatMap((box) => {
		const x0 = Math.max(0, Math.min(width, box[0]))
		const y0 = Math.max(0, Math.min(height, box[1]))
		const x1 = Math.max(0, Math.min(width, box[2]))
		const y1 = Math.max(0, Math.min(height, box[3]))
		return x1 > x0 && y1 > y0 ? [[x0, y0, x1, y1] as const] : []
	})
	const edges = [...new Set(clipped.flatMap((box) => [box[0], box[2]]))].sort(
		(left, right) => left - right,
	)
	const area = edges.slice(1).reduce((sum, right, index) => {
		const left = edges[index] ?? right
		const spans = clipped
			.filter((box) => box[0] <= left && box[2] >= right)
			.map((box) => [box[1], box[3]] as const)
		if (spans.length === 0) return sum
		const top = Math.min(...spans.map((span) => span[0]))
		const bottom = Math.max(...spans.map((span) => span[1]))
		const open = findPDFGaps(spans, 0).reduce((total, gap) => total + gap[1] - gap[0], 0)
		return sum + (right - left) * (bottom - top - open)
	}, 0)
	return Math.min(1, area / (width * height))
}

/**
 * Computes a page's text runs and profile from the marks its analysis recorded.
 *
 * @param marks - Marks in page coordinates, from {@link advancePDFAnalysis}
 * @param width - Upright page width
 * @param height - Upright page height
 * @returns The mapped text runs in mark order and the page profile
 *
 * @example
 * ```ts
 * computePDFPageAnalysis([{ category: 'image', box: [0, 0, 612, 792] }], 612, 792).profile.coverage // 1
 * ```
 */
export function computePDFPageAnalysis(
	marks: readonly PDFPageMark[],
	width: number,
	height: number,
): PDFPageAnalysis {
	const glyphs = marks.flatMap((mark) => {
		if (mark.category !== 'glyph') return []
		const [x0, y0, x1, y1] = mark.run.box
		const inX = x1 > x0 ? x1 > 0 && x0 < width : x0 >= 0 && x0 <= width
		const inY = y1 > y0 ? y1 > 0 && y0 < height : y0 >= 0 && y0 <= height
		return inX && inY ? [mark] : []
	})
	const images = marks.flatMap((mark) => (mark.category === 'image' ? [mark.box] : []))
	const edges: PDFBox[] = []
	for (const mark of marks) {
		if (mark.category !== 'path' || mark.edges === undefined) continue
		for (const edge of mark.edges) {
			if (edges.length >= PDF_PAGE_EDGE_LIMIT) break
			if (edge[2] < 0 || edge[0] > width || edge[3] < 0 || edge[1] > height) continue
			const x0 = Math.max(0, Math.min(width, edge[0]))
			const y0 = Math.max(0, Math.min(height, edge[1]))
			const x1 = Math.max(0, Math.min(width, edge[2]))
			const y1 = Math.max(0, Math.min(height, edge[3]))
			const w = x1 - x0
			const h = y1 - y0
			if ((h <= 4 && w >= 4) || (w <= 4 && h >= 4)) edges.push([x0, y0, x1, y1])
		}
		if (edges.length >= PDF_PAGE_EDGE_LIMIT) break
	}
	return {
		runs: glyphs.filter((glyph) => glyph.mapped).map((glyph) => glyph.run),
		...(edges.length > 0 ? { edges } : {}),
		profile: {
			glyphs: glyphs.length,
			unmapped: glyphs.filter((glyph) => !glyph.mapped).length,
			hidden: glyphs.filter((glyph) => glyph.run.hidden).length,
			images: images.length,
			paths: marks.filter((mark) => mark.category === 'path').length,
			coverage: computePDFCoverage(images, width, height),
		},
	}
}

/**
 * Infers what a page carries from its profile.
 *
 * @remarks
 * Visible glyphs exclude the invisible ones, so a scan under an invisible OCR text layer stays
 * `'scanned'`. A page with at least `glyphs` visible glyphs is `'digital'`, or `'mixed'` when its
 * image coverage reaches `coverage`. A page with fewer is `'scanned'` when its coverage reaches
 * `coverage`, `'mixed'` when it paints at least `paths` paths, and `'blank'` otherwise.
 *
 * @param profile - Page profile
 * @param threshold - Category threshold. Default: {@link PDF_DEFAULT_PAGE_THRESHOLD}
 * @returns The page category
 *
 * @example
 * ```ts
 * inferPDFPageCategory({ glyphs: 120, unmapped: 0, hidden: 120, images: 1, paths: 0, coverage: 1 }) // 'scanned'
 * ```
 */
export function inferPDFPageCategory(
	profile: PDFPageProfile,
	threshold: PDFPageThreshold = PDF_DEFAULT_PAGE_THRESHOLD,
): PDFPageCategory {
	const scan = profile.coverage >= threshold.coverage
	if (profile.glyphs - profile.hidden >= threshold.glyphs) return scan ? 'mixed' : 'digital'
	if (scan) return 'scanned'
	return profile.paths >= threshold.paths ? 'mixed' : 'blank'
}

/**
 * Compacts a byte array so that it owns its whole backing `ArrayBuffer`, copying only when it must.
 *
 * @remarks
 * Returns `bytes` itself when it already spans its whole `ArrayBuffer` from offset `0`, and a copy
 * otherwise, so a view into a larger buffer or a `SharedArrayBuffer` never leaves with a job result.
 *
 * @param bytes - Byte array to compact
 * @returns The same byte array, or a copy that owns its buffer
 *
 * @example
 * ```ts
 * const bytes = new Uint8Array(8)
 * compactPDFBytes(bytes) === bytes // true
 * compactPDFBytes(bytes.subarray(2)).buffer.byteLength // 6
 * ```
 */
export function compactPDFBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	if (
		isPDFByteArray(bytes) &&
		bytes.byteOffset === 0 &&
		bytes.byteLength === bytes.buffer.byteLength
	) {
		return bytes
	}
	return bytes.slice()
}

/**
 * Collects the distinct `ArrayBuffer`s a job outcome's byte arrays own whole, the buffers a reply can transfer.
 *
 * @remarks
 * Reads a `render` result's `pixels`, a `png` result's `png`, and a `scan` result's image `pixels`
 * and `jpeg`. A byte array that views part of its buffer contributes nothing, so a transfer never
 * detaches bytes the array does not show.
 *
 * @param outcome - Job result or refusal
 * @returns The transferable buffers, each listed once
 *
 * @example
 * ```ts
 * const png = new Uint8Array(4)
 * collectPDFJobBuffers({ operation: 'png', index: 0, width: 1, height: 1, png }) // [png.buffer]
 * collectPDFJobBuffers({ operation: 'count', count: 1, version: '1.4' }) // []
 * ```
 */
export function collectPDFJobBuffers(outcome: PDFJobOutcome): readonly ArrayBuffer[] {
	const views: readonly Uint8Array[] =
		'code' in outcome
			? []
			: outcome.operation === 'render'
				? [outcome.pixels]
				: outcome.operation === 'png'
					? [outcome.png]
					: outcome.operation === 'scan' && outcome.image !== undefined
						? outcome.image.format === 'jpeg'
							? 'pixels' in outcome.image && isPDFByteArray(outcome.image.pixels)
								? [outcome.image.pixels, outcome.image.jpeg]
								: [outcome.image.jpeg]
							: [outcome.image.pixels]
						: []
	return [
		...new Set(
			views.flatMap((view) =>
				isPDFByteArray(view) && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
					? [view.buffer]
					: [],
			),
		),
	]
}

/**
 * Reads a single PDF delimiter or regular token starting at `offset`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @returns Tuple `[token, nextOffset]`, or `undefined` when at end of buffer
 *
 * @example
 * ```ts
 * readPDFToken(new TextEncoder().encode('obj 1'), 0) // ['obj', 3]
 * ```
 */
export function readPDFToken(
	bytes: Uint8Array,
	offset: number,
): readonly [token: string, nextOffset: number] | undefined {
	const start = advancePDFTrivia(bytes, offset)
	if (start >= bytes.length) return undefined
	const first = bytes[start] ?? 0
	if (first === 60 && bytes[start + 1] === 60) return ['<<', start + 2]
	if (first === 62 && bytes[start + 1] === 62) return ['>>', start + 2]
	if (
		first === 40 ||
		first === 41 ||
		first === 60 ||
		first === 62 ||
		first === 91 ||
		first === 93 ||
		first === 123 ||
		first === 125 ||
		first === 47 ||
		first === 37
	) {
		return [String.fromCharCode(first), start + 1]
	}
	let end = start
	for (let step = start; step < bytes.length; step += 1) {
		const b = bytes[step] ?? 0
		if (
			b === 0 ||
			b === 9 ||
			b === 10 ||
			b === 12 ||
			b === 13 ||
			b === 32 ||
			b === 40 ||
			b === 41 ||
			b === 60 ||
			b === 62 ||
			b === 91 ||
			b === 93 ||
			b === 123 ||
			b === 125 ||
			b === 47 ||
			b === 37
		) {
			break
		}
		end = step + 1
	}
	return [readPDFWord(bytes, start, end), end]
}

/**
 * Decodes an ASCII or Latin-1 word slice `[start, end)` from `bytes` without per-token allocations for short operators.
 *
 * @param bytes - Source byte buffer
 * @param start - Inclusive starting byte offset
 * @param end - Exclusive ending byte offset
 * @returns Decoded token string
 *
 * @example
 * ```ts
 * readPDFWord(new TextEncoder().encode('stream'), 0, 6) // 'stream'
 * ```
 */
export function readPDFWord(bytes: Uint8Array, start: number, end: number): string {
	switch (end - start) {
		case 1:
			return String.fromCharCode(bytes[start] ?? 0)
		case 2:
			return String.fromCharCode(bytes[start] ?? 0, bytes[start + 1] ?? 0)
		case 3:
			return String.fromCharCode(bytes[start] ?? 0, bytes[start + 1] ?? 0, bytes[start + 2] ?? 0)
		case 4:
			return String.fromCharCode(
				bytes[start] ?? 0,
				bytes[start + 1] ?? 0,
				bytes[start + 2] ?? 0,
				bytes[start + 3] ?? 0,
			)
		case 5:
			return String.fromCharCode(
				bytes[start] ?? 0,
				bytes[start + 1] ?? 0,
				bytes[start + 2] ?? 0,
				bytes[start + 3] ?? 0,
				bytes[start + 4] ?? 0,
			)
		case 6:
			return String.fromCharCode(
				bytes[start] ?? 0,
				bytes[start + 1] ?? 0,
				bytes[start + 2] ?? 0,
				bytes[start + 3] ?? 0,
				bytes[start + 4] ?? 0,
				bytes[start + 5] ?? 0,
			)
		case 7:
			return String.fromCharCode(
				bytes[start] ?? 0,
				bytes[start + 1] ?? 0,
				bytes[start + 2] ?? 0,
				bytes[start + 3] ?? 0,
				bytes[start + 4] ?? 0,
				bytes[start + 5] ?? 0,
				bytes[start + 6] ?? 0,
			)
		case 8:
			return String.fromCharCode(
				bytes[start] ?? 0,
				bytes[start + 1] ?? 0,
				bytes[start + 2] ?? 0,
				bytes[start + 3] ?? 0,
				bytes[start + 4] ?? 0,
				bytes[start + 5] ?? 0,
				bytes[start + 6] ?? 0,
				bytes[start + 7] ?? 0,
			)
		default:
			return decodeLatin1(bytes.subarray(start, end))
	}
}

/**
 * Reads a PDF `/Name` token starting at its leading `/` byte.
 *
 * @param bytes - Source byte buffer
 * @param offset - Byte offset of the `/` delimiter
 * @returns Tuple `[nameObject, nextOffset]`
 * @throws {@link PDFError} When a `#XX` hex escape in the name is malformed
 *
 * @example
 * ```ts
 * readPDFName(new TextEncoder().encode('/A#20B '), 0) // [{ category: 'name', value: 'A B' }, 6]
 * ```
 */
export function readPDFName(
	bytes: Uint8Array,
	offset: number,
): readonly [value: PDFObject, nextOffset: number] {
	const rawBytes: number[] = []
	let end = offset + 1
	let skip = 0
	for (let step = offset + 1; step < bytes.length; step += 1) {
		if (skip > 0) {
			skip -= 1
			continue
		}
		const b = bytes[step] ?? 0
		if (
			b === 0 ||
			b === 9 ||
			b === 10 ||
			b === 12 ||
			b === 13 ||
			b === 32 ||
			b === 40 ||
			b === 41 ||
			b === 60 ||
			b === 62 ||
			b === 91 ||
			b === 93 ||
			b === 123 ||
			b === 125 ||
			b === 47 ||
			b === 37
		) {
			break
		}
		if (b === 35) {
			const hi = parsePDFHexDigit(bytes[step + 1] ?? -1)
			const lo = parsePDFHexDigit(bytes[step + 2] ?? -1)
			if (hi === undefined || lo === undefined) {
				throw new PDFError(`Malformed hex escape in PDF name at offset ${step}.`, {
					code: 'FORMAT',
					context: { offset: step },
				})
			}
			rawBytes.push((hi << 4) | lo)
			skip = 2
			end = step + 3
		} else {
			rawBytes.push(b)
			end = step + 1
		}
	}
	const raw = new Uint8Array(rawBytes)
	const value = decodeUTF8(raw) ?? decodeLatin1(raw)
	return [{ category: 'name', value }, end]
}

/**
 * Reads a PDF hex string `<...>` starting at its opening `<` byte.
 *
 * @param bytes - Source byte buffer
 * @param offset - Byte offset of the opening `<`
 * @returns Tuple `[hexBytes, nextOffset]`, or `undefined` when truncated before closing `>`
 * @throws {@link PDFError} When a non-whitespace byte inside `<...>` is not a hex digit
 *
 * @example
 * ```ts
 * readPDFHexString(new TextEncoder().encode('<4142>'), 0)?.[0] // Uint8Array [65, 66]
 * ```
 */
export function readPDFHexString(
	bytes: Uint8Array,
	offset: number,
): readonly [value: Uint8Array<ArrayBuffer>, nextOffset: number] | undefined {
	const nibbles: number[] = []
	let closed = false
	let end = offset + 1
	for (let step = offset + 1; step < bytes.length; step += 1) {
		const b = bytes[step] ?? 0
		if (b === 62) {
			closed = true
			end = step + 1
			break
		}
		if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) {
			continue
		}
		const nibble = parsePDFHexDigit(b)
		if (nibble === undefined) {
			throw new PDFError(`Invalid hex digit byte ${b} in PDF hex string at offset ${step}.`, {
				code: 'FORMAT',
				context: { offset: step, byte: b },
			})
		}
		nibbles.push(nibble)
	}
	if (!closed) return undefined
	const byteCount = Math.ceil(nibbles.length / 2)
	const out = new Uint8Array(byteCount)
	for (let index = 0; index < byteCount; index += 1) {
		const hi = nibbles[index * 2] ?? 0
		const lo = nibbles[index * 2 + 1] ?? 0
		out[index] = (hi << 4) | lo
	}
	return [out, end]
}

/**
 * Reads a single PDF value starting at `offset`, returning `undefined` on buffer truncation.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset. Default: `0`
 * @param maxDepth - Maximum nested array and dictionary depth. Default: {@link PDF_DEFAULT_LIMIT_POLICY}`.depth.objects`
 * @param depth - Current recursion depth. Default: `0`
 * @returns Tuple `[value, nextOffset]`, or `undefined` when the value runs past `bytes.length`
 * @throws {@link PDFError} With `LIMIT` when nesting exceeds `maxDepth`, or `FORMAT` on invalid syntax
 *
 * @example
 * ```ts
 * readPDFValue(new TextEncoder().encode('[1 2 3]'))?.[0] // [1, 2, 3]
 * ```
 */
export function readPDFValue(
	bytes: Uint8Array,
	offset = 0,
	maxDepth = PDF_DEFAULT_LIMIT_POLICY.depth.objects,
	depth = 0,
): readonly [value: PDFObject, nextOffset: number] | undefined {
	if (depth > maxDepth) {
		throw new PDFError(`PDF object nesting depth exceeded ${maxDepth}.`, {
			code: 'LIMIT',
			context: { depth, maxDepth },
		})
	}
	const start = advancePDFTrivia(bytes, offset)
	if (start >= bytes.length) return undefined
	const first = bytes[start] ?? 0
	if (first === 47) return readPDFName(bytes, start)
	if (first === 40) return parsePDFLiteralString(bytes, start)
	if (first === 60 && bytes[start + 1] === 60) {
		const entries = new Map<string, PDFObject>()
		let cursor = start + 2
		let closed = false
		for (let index = cursor; index < bytes.length; index = cursor) {
			const next = advancePDFTrivia(bytes, index)
			if (next >= bytes.length) break
			if (bytes[next] === 62 && bytes[next + 1] === 62) {
				cursor = next + 2
				closed = true
				break
			}
			const parsedKey = readPDFValue(bytes, next, maxDepth, depth + 1)
			if (parsedKey === undefined) break
			const [keyObj, afterKey] = parsedKey
			if (!isPDFName(keyObj)) {
				throw new PDFError(`Expected PDF name key in dictionary at offset ${next}.`, {
					code: 'FORMAT',
					context: { offset: next },
				})
			}
			const parsedVal = readPDFValue(bytes, afterKey, maxDepth, depth + 1)
			if (parsedVal === undefined) break
			entries.set(keyObj.value, parsedVal[0])
			cursor = parsedVal[1]
		}
		return closed ? [entries, cursor] : undefined
	}
	if (first === 60) return readPDFHexString(bytes, start)
	if (first === 91) {
		const items: PDFObject[] = []
		let cursor = start + 1
		let closed = false
		for (let index = cursor; index < bytes.length; index = cursor) {
			const next = advancePDFTrivia(bytes, index)
			if (next >= bytes.length) break
			if (bytes[next] === 93) {
				cursor = next + 1
				closed = true
				break
			}
			const parsedItem = readPDFValue(bytes, next, maxDepth, depth + 1)
			if (parsedItem === undefined) break
			items.push(parsedItem[0])
			cursor = parsedItem[1]
		}
		return closed ? [items, cursor] : undefined
	}
	const parsedToken = readPDFToken(bytes, start)
	if (parsedToken === undefined) return undefined
	const [token, afterToken] = parsedToken
	if (token === 'null') return [null, afterToken]
	if (token === 'true') return [true, afterToken]
	if (token === 'false') return [false, afterToken]
	if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(token)) {
		const num = Number(token)
		if (isNonNegativeInteger(num) && isSafeInteger(num)) {
			const genToken = readPDFToken(bytes, afterToken)
			if (genToken !== undefined && /^\d+$/u.test(genToken[0])) {
				const generation = Number(genToken[0])
				const rToken = readPDFToken(bytes, genToken[1])
				if (rToken !== undefined && rToken[0] === 'R' && isSafeInteger(generation)) {
					const reference: PDFReference = { category: 'reference', id: num, generation }
					return [reference, rToken[1]]
				}
			}
		}
		return [num, afterToken]
	}
	throw new PDFError(`Unexpected PDF token "${token}" at offset ${start}.`, {
		code: 'FORMAT',
		context: { offset: start, token },
	})
}

/**
 * Reads an indirect PDF object `<id> <gen> obj <value>` that starts at `offset`.
 *
 * @param bytes - Source byte buffer holding the object
 * @param offset - Byte offset of the object number
 * @param maxDepth - Maximum nested array and dictionary depth. Default: {@link PDF_DEFAULT_LIMIT_POLICY}`.depth.objects`
 * @returns The parsed object, or `undefined` when the buffer ends before the object does
 * @throws {@link PDFError} With `FORMAT` on a malformed header, `endobj`, or `stream` keyword
 *
 * @example
 * ```ts
 * readPDFIndirectObject(new TextEncoder().encode('4 0 obj 42 endobj'))?.value // 42
 * ```
 */
export function readPDFIndirectObject(
	bytes: Uint8Array,
	offset = 0,
	maxDepth = PDF_DEFAULT_LIMIT_POLICY.depth.objects,
): PDFIndirectObjectResult | undefined {
	const idTok = readPDFToken(bytes, offset)
	if (idTok === undefined) return undefined
	const genTok = readPDFToken(bytes, idTok[1])
	if (genTok === undefined) return undefined
	const objTok = readPDFToken(bytes, genTok[1])
	if (objTok === undefined) return undefined
	if (!/^\d+$/u.test(idTok[0]) || !/^\d+$/u.test(genTok[0]) || objTok[0] !== 'obj') {
		throw new PDFError(`Invalid indirect object header at offset ${offset}.`, {
			code: 'FORMAT',
			context: { offset },
		})
	}
	const id = Number(idTok[0])
	const generation = Number(genTok[0])
	const parsed = readPDFValue(bytes, objTok[1], maxDepth, 0)
	if (parsed === undefined) return undefined
	const [value, afterValue] = parsed
	if (isPDFDictionary(value)) {
		const keywordStart = advancePDFTrivia(bytes, afterValue)
		if (keywordStart >= bytes.length) return undefined
		if (decodeLatin1(bytes.subarray(keywordStart, keywordStart + 6)) === 'stream') {
			const afterKeyword = keywordStart + 6
			if (afterKeyword >= bytes.length) return undefined
			const b0 = bytes[afterKeyword]
			const b1 = bytes[afterKeyword + 1]
			const eolLen = b0 === 13 && b1 === 10 ? 2 : b0 === 10 || b0 === 13 ? 1 : 0
			if (eolLen === 0) {
				if (b0 === 13 && afterKeyword + 1 >= bytes.length) return undefined
				throw new PDFError(`Stream keyword missing line break at offset ${keywordStart}.`, {
					code: 'FORMAT',
					context: { offset: keywordStart },
				})
			}
			const streamOffset = afterKeyword + eolLen
			return { id, generation, value, stream: streamOffset, next: streamOffset }
		}
	}
	const endTok = readPDFToken(bytes, afterValue)
	if (endTok === undefined) return undefined
	if (endTok[0] !== 'endobj') {
		throw new PDFError(`Expected "endobj" after object ${id} ${generation}.`, {
			code: 'FORMAT',
			context: { id, generation, token: endTok[0] },
		})
	}
	return { id, generation, value, next: endTok[1] }
}

/**
 * Reads a classic PDF `xref` cross-reference table and its trailing `trailer` dictionary.
 *
 * @param bytes - Source byte buffer starting at the `xref` keyword
 * @param maxDepth - Maximum nested array and dictionary depth. Default: {@link PDF_DEFAULT_LIMIT_POLICY}`.depth.objects`
 * @returns The entries and the trailer dictionary, or `undefined` when the buffer ends inside the table
 * @throws {@link PDFError} With `FORMAT` on a malformed subsection header, entry, or trailer
 *
 * @example
 * ```ts
 * const table = new TextEncoder().encode('xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>')
 * readPDFXRefTable(table)?.entries.size // 1
 * ```
 */
export function readPDFXRefTable(
	bytes: Uint8Array,
	maxDepth = PDF_DEFAULT_LIMIT_POLICY.depth.objects,
): PDFXRefSection | undefined {
	const header = readPDFToken(bytes, 0)
	if (header === undefined) return undefined
	if (header[0] !== 'xref') {
		throw new PDFError(`Expected "xref" table header, received "${header[0]}".`, {
			code: 'FORMAT',
			context: { token: header[0] },
		})
	}
	const entries = new Map<number, PDFXRefEntry>()
	let cursor = header[1]
	let foundTrailer = false
	for (let index = cursor; index < bytes.length; index = cursor) {
		const firstTok = readPDFToken(bytes, index)
		if (firstTok === undefined) break
		if (firstTok[0] === 'trailer') {
			cursor = firstTok[1]
			foundTrailer = true
			break
		}
		const countTok = readPDFToken(bytes, firstTok[1])
		if (countTok === undefined) break
		if (!/^\d+$/u.test(firstTok[0]) || !/^\d+$/u.test(countTok[0])) {
			throw new PDFError(`Malformed xref subsection header "${firstTok[0]} ${countTok[0]}".`, {
				code: 'FORMAT',
			})
		}
		const startId = Number(firstTok[0])
		const count = Number(countTok[0])
		if (!isSafeInteger(startId) || !isSafeInteger(count)) {
			throw new PDFError('XRef subsection range exceeds safe integer bounds.', { code: 'FORMAT' })
		}
		cursor = countTok[1]
		for (let idx = 0; idx < count; idx += 1) {
			const offTok = readPDFToken(bytes, cursor)
			const genTok = offTok === undefined ? undefined : readPDFToken(bytes, offTok[1])
			const flagTok = genTok === undefined ? undefined : readPDFToken(bytes, genTok[1])
			if (offTok === undefined || genTok === undefined || flagTok === undefined) {
				return undefined
			}
			if (!/^\d+$/u.test(offTok[0]) || !/^\d+$/u.test(genTok[0])) {
				throw new PDFError(`Invalid xref entry numbers "${offTok[0]} ${genTok[0]}".`, {
					code: 'FORMAT',
				})
			}
			const value = Number(offTok[0])
			const generation = Number(genTok[0])
			if (!isSafeInteger(value) || !isSafeInteger(generation)) {
				throw new PDFError('XRef entry offset or generation exceeds safe bounds.', {
					code: 'FORMAT',
				})
			}
			if (flagTok[0] !== 'n' && flagTok[0] !== 'f') {
				throw new PDFError(`Invalid xref entry flag "${flagTok[0]}".`, {
					code: 'FORMAT',
					context: { flag: flagTok[0] },
				})
			}
			const id = startId + idx
			if (!entries.has(id)) {
				if (entries.size >= 1_000_000) {
					throw new PDFError('XRef table entry count exceeds limit of 1000000.', {
						code: 'LIMIT',
						context: { entries: entries.size, limit: 1_000_000 },
					})
				}
				entries.set(
					id,
					flagTok[0] === 'n'
						? { category: 'inuse', offset: value, generation }
						: { category: 'free', next: value, generation },
				)
			}
			cursor = flagTok[1]
		}
	}
	if (!foundTrailer) return undefined
	const parsedTrailer = readPDFValue(bytes, cursor, maxDepth, 0)
	if (parsedTrailer === undefined) return undefined
	if (!isPDFDictionary(parsedTrailer[0])) {
		throw new PDFError('Classic xref trailer is not a PDF dictionary.', { code: 'FORMAT' })
	}
	return { entries, trailer: parsedTrailer[0] }
}

/**
 * Reads decoded PDF 1.5+ `/XRef` stream entries using the `/W`, `/Size`, and `/Index` entries of its dictionary.
 *
 * @param dictionary - The `/XRef` stream dictionary
 * @param decoded - The decoded stream bytes
 * @returns Cross-reference entries keyed by object number
 * @throws {@link PDFError} With `FORMAT` when `/W`, `/Size`, or `/Index` is invalid or the data is short
 *
 * @example
 * ```ts
 * const dictionary = new Map<string, PDFObject>([['W', [1, 1, 0]], ['Size', 1]])
 * readPDFXRefStreamEntries(dictionary, Uint8Array.of(1, 15)).get(0) // { category: 'inuse', offset: 15, generation: 0 }
 * ```
 */
export function readPDFXRefStreamEntries(
	dictionary: PDFDictionary,
	decoded: Uint8Array,
): ReadonlyMap<number, PDFXRefEntry> {
	const rawW = dictionary.get('W')
	if (!isArray(rawW) || rawW.length !== 3) {
		throw new PDFError('/XRef stream missing valid 3-element /W array.', { code: 'FORMAT' })
	}
	const [w0, w1, w2] = rawW
	if (
		!isNonNegativeInteger(w0) ||
		!isNonNegativeInteger(w1) ||
		!isNonNegativeInteger(w2) ||
		w0 > 6 ||
		w1 > 6 ||
		w2 > 6 ||
		w0 + w1 + w2 === 0
	) {
		throw new PDFError('/XRef stream /W widths are invalid.', { code: 'FORMAT' })
	}
	const sizeVal = dictionary.get('Size')
	if (!isNonNegativeInteger(sizeVal) || !isSafeInteger(sizeVal)) {
		throw new PDFError('/XRef stream missing valid /Size.', { code: 'FORMAT' })
	}
	const rawIndex = dictionary.get('Index')
	if (rawIndex !== undefined && (!isArray(rawIndex) || rawIndex.length % 2 !== 0)) {
		throw new PDFError('/XRef stream /Index must have an even number of entries.', {
			code: 'FORMAT',
		})
	}
	const indexArr: readonly number[] =
		rawIndex === undefined
			? [0, sizeVal]
			: rawIndex.map((entry) => {
					if (!isNonNegativeInteger(entry) || !isSafeInteger(entry)) {
						throw new PDFError('/XRef stream /Index contains invalid integer.', {
							code: 'FORMAT',
						})
					}
					return entry
				})
	const entryWidth = w0 + w1 + w2
	const entries = new Map<number, PDFXRefEntry>()
	let cursor = 0
	for (let pair = 0; pair < indexArr.length; pair += 2) {
		const firstId = indexArr[pair] ?? 0
		const count = indexArr[pair + 1] ?? 0
		if (cursor + count * entryWidth > decoded.length) {
			throw new PDFError('/XRef stream data shorter than declared /Index entries.', {
				code: 'FORMAT',
				context: { expected: cursor + count * entryWidth, actual: decoded.length },
			})
		}
		for (let offsetIdx = 0; offsetIdx < count; offsetIdx += 1) {
			const id = firstId + offsetIdx
			const entryType = w0 === 0 ? 1 : readPDFBigEndianUint(decoded, cursor, w0)
			const f1 = readPDFBigEndianUint(decoded, cursor + w0, w1)
			const f2 = readPDFBigEndianUint(decoded, cursor + w0 + w1, w2)
			cursor += entryWidth
			if (!entries.has(id)) {
				if (entryType === 0 || entryType === 1 || entryType === 2) {
					if (entries.size >= 1_000_000) {
						throw new PDFError('/XRef stream entry count exceeds limit of 1000000.', {
							code: 'LIMIT',
							context: { entries: entries.size, limit: 1_000_000 },
						})
					}
					if (entryType === 0) {
						entries.set(id, { category: 'free', next: f1, generation: f2 })
					} else if (entryType === 1) {
						entries.set(id, { category: 'inuse', offset: f1, generation: f2 })
					} else {
						entries.set(id, { category: 'compressed', stream: f1, index: f2 })
					}
				}
			}
		}
	}
	return entries
}

/**
 * Reads `/ObjStm` header object-number and offset pairs and slices each embedded object payload.
 *
 * @param bytes - Decoded object stream bytes
 * @param count - Declared number of embedded objects (`/N`)
 * @param first - Declared byte offset of the first object (`/First`)
 * @returns Embedded object payload slices keyed by object number
 * @throws {@link PDFError} With `FORMAT` when the header bounds, pairs, or offsets are invalid
 *
 * @example
 * ```ts
 * const bytes = new TextEncoder().encode('7 0 true')
 * readPDFObjectStreamSlices(bytes, 1, 4).has(7) // true
 * ```
 */
export function readPDFObjectStreamSlices(
	bytes: Uint8Array,
	count: number,
	first: number,
): ReadonlyMap<number, Uint8Array<ArrayBuffer>> {
	if (
		!isNonNegativeInteger(count) ||
		!isSafeInteger(count) ||
		!isNonNegativeInteger(first) ||
		!isSafeInteger(first) ||
		first > bytes.length
	) {
		throw new PDFError('/ObjStm /N or /First header bounds are invalid.', {
			code: 'FORMAT',
			context: { count, first, length: bytes.length },
		})
	}
	const pairs: Array<readonly [id: number, start: number]> = []
	let cursor = 0
	for (let index = 0; index < count; index += 1) {
		const idTok = readPDFToken(bytes, cursor)
		const offTok = idTok === undefined ? undefined : readPDFToken(bytes, idTok[1])
		if (idTok === undefined || offTok === undefined) {
			throw new PDFError('/ObjStm header ended before declared /N pairs.', {
				code: 'FORMAT',
				context: { index, count },
			})
		}
		if (!/^\d+$/u.test(idTok[0]) || !/^\d+$/u.test(offTok[0])) {
			throw new PDFError('/ObjStm header contains non-integer entry.', { code: 'FORMAT' })
		}
		const id = Number(idTok[0])
		const relOffset = Number(offTok[0])
		if (!isSafeInteger(id) || !isSafeInteger(relOffset)) {
			throw new PDFError('/ObjStm header entry exceeds safe bounds.', { code: 'FORMAT' })
		}
		if (first + relOffset > bytes.length) {
			throw new PDFError('/ObjStm entry offset runs past stream length.', {
				code: 'FORMAT',
				context: { id, relOffset, first, length: bytes.length },
			})
		}
		pairs.push([id, first + relOffset])
		cursor = offTok[1]
	}
	const owned: Uint8Array<ArrayBuffer> = isPDFByteArray(bytes) ? bytes : new Uint8Array(bytes)
	const slices = new Map<number, Uint8Array<ArrayBuffer>>()
	for (let index = 0; index < pairs.length; index += 1) {
		const entry = pairs[index]
		if (entry === undefined) continue
		const [id, start] = entry
		const end = index + 1 < pairs.length ? (pairs[index + 1]?.[1] ?? owned.length) : owned.length
		if (end < start) {
			throw new PDFError('/ObjStm offsets are not non-decreasing.', { code: 'FORMAT' })
		}
		slices.set(id, owned.subarray(start, end))
	}
	return slices
}

/**
 * Decodes hexadecimal digit bytes into the raw bytes they spell, skipping every non-digit byte.
 *
 * @param bytes - Bytes holding hex digits and optional whitespace or other separators
 * @returns Decoded bytes, two digits per byte, dropping a trailing odd digit
 *
 * @example
 * ```ts
 * decodePDFHexBytes(new TextEncoder().encode('41 42 4')) // Uint8Array [65, 66]
 * ```
 */
export function decodePDFHexBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const digits = Array.from(bytes, (byte) => parsePDFHexDigit(byte)).filter(
		(digit): digit is number => digit !== undefined,
	)
	return Uint8Array.from(
		{ length: Math.floor(digits.length / 2) },
		(_, index) => ((digits[index * 2] ?? 0) << 4) | (digits[index * 2 + 1] ?? 0),
	)
}

/**
 * Decodes a hex-encoded UTF-16BE string from a `/ToUnicode` CMap into a JavaScript string.
 *
 * @param hex - Hexadecimal digits of one or more UTF-16 code units
 * @returns The decoded string
 *
 * @example
 * ```ts
 * decodePDFToUnicodeHex('00480069') // 'Hi'
 * ```
 */
export function decodePDFToUnicodeHex(hex: string): string {
	const units = Array.from({ length: hex.length >> 2 }, (_, index) =>
		Number.parseInt(hex.slice(index * 4, index * 4 + 4), 16),
	)
	if (units.length === 0) return hex.length > 0 ? String.fromCharCode(Number.parseInt(hex, 16)) : ''
	// Each call spreads at most one chunk, so a long run of units cannot overflow the call stack.
	return Array.from({ length: Math.ceil(units.length / PDF_CHARACTER_CHUNK) }, (_, chunk) =>
		String.fromCharCode(
			...units.slice(chunk * PDF_CHARACTER_CHUNK, (chunk + 1) * PDF_CHARACTER_CHUNK),
		),
	).join('')
}

/**
 * Advances a `/ToUnicode` destination hex string by an offset applied to its final character.
 *
 * @remarks
 * A destination of two code units that form a surrogate pair advances as one code point; any other
 * destination, a ligature included, advances its final UTF-16 code unit.
 *
 * @param hex - Hexadecimal digits of the first destination
 * @param offset - Number of characters past the first destination
 * @returns The advanced destination, or `undefined` when the advance leaves the final code unit's or code point's range
 *
 * @example
 * ```ts
 * offsetPDFToUnicodeHex('0061', 2) // 'c'
 * offsetPDFToUnicodeHex('D83DDE00', 1)?.codePointAt(0)?.toString(16) // '1f601'
 * offsetPDFToUnicodeHex('00660069', 1) // 'fj'
 * offsetPDFToUnicodeHex('FFFF', 1) // undefined
 * ```
 */
export function offsetPDFToUnicodeHex(hex: string, offset: number): string | undefined {
	if (hex.length === 0) return undefined
	const count = hex.length >> 2
	const last = Number.parseInt(hex.slice(Math.max(0, count - 1) * 4, count * 4 || undefined), 16)
	const first = Number.parseInt(hex.slice(0, 4), 16)
	if (count === 2 && first >= 0xd800 && first <= 0xdbff && last >= 0xdc00 && last <= 0xdfff) {
		const scalar = 0x10000 + ((first - 0xd800) << 10) + (last - 0xdc00) + offset
		return scalar <= 0x10ffff ? String.fromCodePoint(scalar) : undefined
	}
	const unit = last + offset
	if (unit > 0xffff) return undefined
	return `${decodePDFToUnicodeHex(hex.slice(0, Math.max(0, count - 1) * 4))}${String.fromCharCode(unit)}`
}

/**
 * Reads a PDF `/ToUnicode` CMap stream into a map from character or CID codes to Unicode strings.
 *
 * @param bytes - Decoded CMap stream bytes
 * @returns Strings keyed by source code from the `bfchar` and `bfrange` blocks
 * @throws {@link PDFError} With `LIMIT` when the CMap maps more than {@link PDF_CMAP_ENTRY_LIMIT} codes
 *
 * @example
 * ```ts
 * const cmap = new TextEncoder().encode('beginbfchar\n<01> <0041>\nendbfchar')
 * readPDFToUnicodeCMap(cmap).get(1) // 'A'
 * ```
 */
export function readPDFToUnicodeCMap(bytes: Uint8Array): ReadonlyMap<number, string> {
	const tokens = scanPDFCMapTokens(decodeLatin1(bytes))
	const map = new Map<number, string>()
	let section: 'bfchar' | 'bfrange' | undefined = undefined
	let next = 0
	for (let at = 0; at < tokens.length; at = next) {
		const token = tokens[at]
		next = at + 1
		if (token?.category === 'keyword') {
			section =
				token.value === 'beginbfchar'
					? 'bfchar'
					: token.value === 'beginbfrange'
						? 'bfrange'
						: undefined
		} else if (token?.category === 'hex' && section === 'bfchar') {
			const target = tokens[at + 1]
			if (target?.category === 'hex' && token.value.length > 0) {
				map.set(Number.parseInt(token.value, 16), decodePDFToUnicodeHex(target.value))
				next = at + 2
			}
		} else if (token?.category === 'hex' && section === 'bfrange') {
			const stop = tokens[at + 1]
			const target = tokens[at + 2]
			const start = Number.parseInt(token.value, 16)
			const end = Number.parseInt(stop?.value ?? '', 16)
			if (stop?.category === 'hex' && target?.category === 'hex') {
				const span = Math.min(PDF_CMAP_SPAN_LIMIT - 1, end - start)
				for (let offset = 0; offset <= span; offset += 1) {
					const text = offsetPDFToUnicodeHex(target.value, offset)
					if (text === undefined) break
					map.set(start + offset, text)
				}
				next = at + 3
			} else if (
				stop?.category === 'hex' &&
				target?.category === 'bracket' &&
				target.value === '['
			) {
				const close = findPDFCMapRunEnd(tokens, at + 3)
				const count = Math.min(close - at - 3, end - start + 1, PDF_CMAP_SPAN_LIMIT)
				for (let offset = 0; offset < count; offset += 1) {
					const entry = tokens[at + 3 + offset]
					if (entry?.category === 'hex') map.set(start + offset, decodePDFToUnicodeHex(entry.value))
				}
				next = tokens[close]?.category === 'bracket' ? close + 1 : close
			}
		}
		if (map.size > PDF_CMAP_ENTRY_LIMIT) {
			throw new PDFError(`A CMap maps more than ${PDF_CMAP_ENTRY_LIMIT} codes.`, {
				code: 'LIMIT',
				context: { limit: PDF_CMAP_ENTRY_LIMIT },
			})
		}
	}
	return map
}

/**
 * Reads a CFF `INDEX` structure starting at `offset` into its item slices and the offset after it.
 *
 * @param bytes - CFF table bytes
 * @param offset - Byte offset of the `INDEX` count field
 * @returns Tuple `[items, nextOffset]`, or `undefined` when the structure is truncated or malformed
 *
 * @example
 * ```ts
 * readPDFCFFIndex(Uint8Array.of(0, 1, 1, 1, 3, 65, 66), 0)?.[0].length // 1
 * ```
 */
export function readPDFCFFIndex(
	bytes: Uint8Array,
	offset: number,
): readonly [items: ReadonlyArray<Uint8Array<ArrayBuffer>>, nextOffset: number] | undefined {
	if (offset + 2 > bytes.length) return undefined
	const count = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
	if (count === 0) return [[], offset + 2]
	if (offset + 3 > bytes.length) return undefined
	const offSize = bytes[offset + 2] ?? 0
	if (offSize < 1 || offSize > 4) return undefined
	const tableStart = offset + 3
	const dataStart = tableStart + (count + 1) * offSize - 1
	if (tableStart + (count + 1) * offSize > bytes.length) return undefined
	const offsets: number[] = []
	for (let index = 0; index <= count; index += 1) {
		offsets.push(readPDFBigEndianUint(bytes, tableStart + index * offSize, offSize))
	}
	const items: Array<Uint8Array<ArrayBuffer>> = []
	for (let index = 0; index < count; index += 1) {
		const start = dataStart + (offsets[index] ?? 1)
		const end = dataStart + (offsets[index + 1] ?? 1)
		if (end < start || end > bytes.length) return undefined
		items.push(new Uint8Array(bytes.subarray(start, end)))
	}
	const lastOff = offsets[count] ?? 1
	return [items, dataStart + lastOff]
}

/**
 * Reads a CFF DICT binary-coded real number whose `0x1e` marker byte sits at `offset`.
 *
 * @param bytes - CFF DICT bytes
 * @param offset - Byte offset of the `0x1e` marker
 * @returns Tuple `[value, nextOffset]`; the value is `0` when the digits do not spell a number
 *
 * @example
 * ```ts
 * readPDFCFFReal(Uint8Array.of(0x1e, 0x0a, 0x20, 0x5f), 0) // [0.205, 4]
 * ```
 */
export function readPDFCFFReal(
	bytes: Uint8Array,
	offset: number,
): readonly [value: number, nextOffset: number] {
	const nibbles = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-', '']
	const chars: string[] = []
	let end = offset + 1
	for (let index = offset + 1; index < Math.min(bytes.length, offset + 65); index += 1) {
		const byte = bytes[index] ?? 0xff
		end = index + 1
		const high = byte >>> 4
		const low = byte & 0x0f
		if (high === 0x0f) break
		chars.push(nibbles[high] ?? '')
		if (low === 0x0f) break
		chars.push(nibbles[low] ?? '')
	}
	return [Number(chars.join('')) || 0, end]
}

/**
 * Reads a CFF DICT byte slice into operator-keyed numeric operand arrays.
 *
 * @param bytes - CFF DICT bytes
 * @returns Operands keyed by operator, with two-byte `12 x` operators keyed as `(12 << 8) | x`
 *
 * @example
 * ```ts
 * readPDFCFFDictionary(Uint8Array.of(139, 17)).get(17) // [0]
 * ```
 */
export function readPDFCFFDictionary(bytes: Uint8Array): ReadonlyMap<number, readonly number[]> {
	const dictionary = new Map<number, readonly number[]>()
	let operands: readonly number[] = []
	let cursor = 0
	for (let at = 0; at < bytes.length; at = cursor) {
		const b0 = bytes[at] ?? 0
		if (b0 <= 21) {
			const wide = b0 === 12 && at + 1 < bytes.length
			dictionary.set(wide ? (12 << 8) | (bytes[at + 1] ?? 0) : b0, operands)
			operands = []
			cursor = at + (wide ? 2 : 1)
		} else if (b0 === 28 && at + 2 < bytes.length) {
			const raw = ((bytes[at + 1] ?? 0) << 8) | (bytes[at + 2] ?? 0)
			operands = [...operands, raw >= 0x8000 ? raw - 0x10000 : raw]
			cursor = at + 3
		} else if (b0 === 29 && at + 4 < bytes.length) {
			const raw =
				((bytes[at + 1] ?? 0) << 24) |
				((bytes[at + 2] ?? 0) << 16) |
				((bytes[at + 3] ?? 0) << 8) |
				(bytes[at + 4] ?? 0)
			operands = [...operands, raw | 0]
			cursor = at + 5
		} else if (b0 === 30) {
			const [value, next] = readPDFCFFReal(bytes, at)
			operands = [...operands, value]
			cursor = next
		} else if (b0 >= 32 && b0 <= 246) {
			operands = [...operands, b0 - 139]
			cursor = at + 1
		} else if (b0 >= 247 && b0 <= 250 && at + 1 < bytes.length) {
			operands = [...operands, (b0 - 247) * 256 + (bytes[at + 1] ?? 0) + 108]
			cursor = at + 2
		} else if (b0 >= 251 && b0 <= 254 && at + 1 < bytes.length) {
			operands = [...operands, -(b0 - 251) * 256 - (bytes[at + 1] ?? 0) - 108]
			cursor = at + 2
		} else {
			cursor = at + 1
		}
	}
	return dictionary
}

/**
 * Reads a content stream array literal `[...]` that starts at its opening `[` byte into an array token.
 *
 * @param bytes - Content stream bytes
 * @param offset - Byte offset of the opening `[`
 * @param depth - Number of arrays already open around this one. Default: `0`
 * @returns Tuple `[token, nextOffset]`, or `undefined` when the array is truncated before its `]` or nests more than 16 arrays deep
 * @throws {@link PDFError} With `FORMAT` on a malformed name or hex string inside the array
 *
 * @example
 * ```ts
 * readPDFContentArray(new TextEncoder().encode('[(A) -20 (B)]'), 0)?.[0].category // 'array'
 * ```
 */
export function readPDFContentArray(
	bytes: Uint8Array,
	offset: number,
	depth = 0,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	if (depth > 16) return undefined
	const items: PDFContentToken[] = []
	let cursor = offset + 1
	let closed = false
	for (let index = cursor; index < bytes.length; index = cursor) {
		const next = advancePDFTrivia(bytes, index)
		if (next >= bytes.length) break
		const ch = bytes[next] ?? 0
		if (ch === 93) {
			cursor = next + 1
			closed = true
			break
		}
		if (ch === 40) {
			const str = parsePDFLiteralString(bytes, next)
			if (str === undefined) break
			items.push({ category: 'bytes', value: str[0] })
			cursor = str[1]
		} else if (ch === 60 && bytes[next + 1] !== 60) {
			const hex = readPDFHexString(bytes, next)
			if (hex === undefined) break
			items.push({ category: 'bytes', value: hex[0] })
			cursor = hex[1]
		} else if (ch === 47) {
			const name = readPDFName(bytes, next)
			if (isPDFName(name[0])) items.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else if (ch === 91) {
			const nested = readPDFContentArray(bytes, next, depth + 1)
			if (nested === undefined) break
			items.push(nested[0])
			cursor = nested[1]
		} else {
			const tok = readPDFToken(bytes, next)
			if (tok === undefined) break
			if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(tok[0])) {
				items.push({ category: 'number', value: Number(tok[0]) })
			} else {
				items.push({ category: 'operator', value: tok[0] })
			}
			cursor = tok[1]
		}
	}
	return closed ? [{ category: 'array', value: items }, cursor] : undefined
}

/**
 * Reads an inline image `BI ... ID <data> EI` block that starts right after the `BI` operator.
 *
 * @param bytes - Content stream bytes
 * @param offset - Byte offset right after `BI`
 * @returns Tuple `[imageToken, nextOffset]` with abbreviated keys and names expanded, or `undefined` when no `ID` keyword follows
 * @throws {@link PDFError} With `FORMAT` on a malformed inline image dictionary value
 *
 * @example
 * ```ts
 * const bytes = new TextEncoder().encode(' /W 1 /H 1 ID \u0000 EI')
 * readPDFInlineImage(bytes, 0)?.[0].category // 'image'
 * ```
 */
export function readPDFInlineImage(
	bytes: Uint8Array,
	offset: number,
): readonly [token: PDFContentToken, nextOffset: number] | undefined {
	const rawDict = new Map<string, PDFObject>()
	let cursor = offset
	let sawId = false
	for (let index = offset; index < bytes.length && rawDict.size < 64; index = cursor) {
		const next = advancePDFTrivia(bytes, index)
		if (next >= bytes.length) break
		if (
			bytes[next] === 73 &&
			bytes[next + 1] === 68 &&
			(next + 2 >= bytes.length ||
				bytes[next + 2] === 0 ||
				bytes[next + 2] === 9 ||
				bytes[next + 2] === 10 ||
				bytes[next + 2] === 12 ||
				bytes[next + 2] === 13 ||
				bytes[next + 2] === 32)
		) {
			cursor = next + 2
			sawId = true
			break
		}
		const parsedKey = readPDFValue(bytes, next, 8, 0)
		if (parsedKey === undefined || !isPDFName(parsedKey[0])) break
		const parsedVal = readPDFValue(bytes, parsedKey[1], 8, 0)
		if (parsedVal === undefined) break
		rawDict.set(parsedKey[0].value, parsedVal[0])
		cursor = parsedVal[1]
	}
	if (!sawId) return undefined
	const dataStart = cursor < bytes.length ? cursor + 1 : cursor
	const keyMap: Readonly<Record<string, string>> = {
		BPC: 'BitsPerComponent',
		CS: 'ColorSpace',
		D: 'Decode',
		DP: 'DecodeParms',
		F: 'Filter',
		H: 'Height',
		IM: 'ImageMask',
		I: 'Interpolate',
		W: 'Width',
	}
	const valMap: Readonly<Record<string, string>> = {
		G: 'DeviceGray',
		RGB: 'DeviceRGB',
		CMYK: 'DeviceCMYK',
		I: 'Indexed',
		AHx: 'ASCIIHexDecode',
		A85: 'ASCII85Decode',
		LZW: 'LZWDecode',
		Fl: 'FlateDecode',
		DCT: 'DCTDecode',
	}
	const normalized = new Map<string, PDFObject>()
	for (const [key, value] of rawDict) {
		const mappedKey = keyMap[key] ?? key
		const mappedVal: PDFObject = isPDFName(value)
			? { category: 'name', value: valMap[value.value] ?? value.value }
			: Array.isArray(value)
				? value.map((entry) =>
						isPDFName(entry)
							? { category: 'name', value: valMap[entry.value] ?? entry.value }
							: entry,
					)
				: value
		normalized.set(mappedKey, mappedVal)
	}
	let end = bytes.length
	let afterEnd = bytes.length
	for (let pos = dataStart; pos + 2 <= bytes.length; pos += 1) {
		const prev = pos > dataStart ? (bytes[pos - 1] ?? 0) : 32
		const prevIsWs =
			prev === 0 || prev === 9 || prev === 10 || prev === 12 || prev === 13 || prev === 32
		if (prevIsWs && bytes[pos] === 69 && bytes[pos + 1] === 73) {
			const next = pos + 2 < bytes.length ? (bytes[pos + 2] ?? 32) : 32
			const nextIsDelimOrWs =
				next === 0 ||
				next === 9 ||
				next === 10 ||
				next === 12 ||
				next === 13 ||
				next === 32 ||
				next === 47 ||
				next === 60 ||
				next === 91 ||
				next === 40
			if (nextIsDelimOrWs) {
				end = pos > dataStart ? pos - 1 : pos
				afterEnd = pos + 2
				break
			}
		}
	}
	const raw = new Uint8Array(bytes.subarray(dataStart, end))
	return [{ category: 'image', dictionary: normalized, raw }, afterEnd]
}

/**
 * Reads a PDF content stream buffer into a sequence of content tokens, inline images included.
 *
 * @param bytes - Decoded content stream bytes
 * @returns Tokens in stream order; reading stops at the first truncated string, array, or dictionary
 * @throws {@link PDFError} With `FORMAT` on a malformed name, hex string, or dictionary
 *
 * @example
 * ```ts
 * readPDFContentTokens(new TextEncoder().encode('1 0 0 rg')).map((token) => token.category) // ['number', 'number', 'number', 'operator']
 * ```
 */
export function readPDFContentTokens(bytes: Uint8Array): readonly PDFContentToken[] {
	const tokens: PDFContentToken[] = []
	let cursor = 0
	for (let index = cursor; index < bytes.length; index = cursor) {
		const start = advancePDFTrivia(bytes, index)
		if (start >= bytes.length) break
		const b = bytes[start] ?? 0
		if (b === 40) {
			const str = parsePDFLiteralString(bytes, start)
			if (str === undefined) break
			tokens.push({ category: 'bytes', value: str[0] })
			cursor = str[1]
		} else if (b === 60 && bytes[start + 1] === 60) {
			const dictionary = readPDFValue(bytes, start, 16, 0)
			if (dictionary === undefined) break
			if (isPDFDictionary(dictionary[0])) {
				tokens.push({ category: 'dictionary', value: dictionary[0] })
			}
			cursor = dictionary[1]
		} else if (b === 60) {
			const hex = readPDFHexString(bytes, start)
			if (hex === undefined) break
			tokens.push({ category: 'bytes', value: hex[0] })
			cursor = hex[1]
		} else if (b === 91) {
			const arr = readPDFContentArray(bytes, start)
			if (arr === undefined) break
			tokens.push(arr[0])
			cursor = arr[1]
		} else if (b === 47) {
			const name = readPDFName(bytes, start)
			if (isPDFName(name[0])) tokens.push({ category: 'name', value: name[0].value })
			cursor = name[1]
		} else if (b === 62 && bytes[start + 1] === 62) {
			tokens.push({ category: 'operator', value: '>>' })
			cursor = start + 2
		} else if (b === 41 || b === 62 || b === 93 || b === 123 || b === 125) {
			tokens.push({ category: 'operator', value: String.fromCharCode(b) })
			cursor = start + 1
		} else {
			let end = start
			for (let step = start; step < bytes.length; step += 1) {
				const ch = bytes[step] ?? 0
				if (
					ch === 0 ||
					ch === 9 ||
					ch === 10 ||
					ch === 12 ||
					ch === 13 ||
					ch === 32 ||
					ch === 40 ||
					ch === 41 ||
					ch === 60 ||
					ch === 62 ||
					ch === 91 ||
					ch === 93 ||
					ch === 123 ||
					ch === 125 ||
					ch === 47 ||
					ch === 37
				) {
					break
				}
				end = step + 1
			}
			const len = end - start
			if (len === 2 && b === 66 && bytes[start + 1] === 73) {
				const inline = readPDFInlineImage(bytes, end)
				if (inline !== undefined) {
					tokens.push(inline[0])
					cursor = inline[1]
					continue
				}
			}
			const neg = b === 45
			const numStart = neg || b === 43 ? start + 1 : start
			let isNumeric = numStart < end
			let seenDot = false
			let digits = 0
			let mantissa = 0
			let fracDigits = 0
			for (let step = numStart; step < end; step += 1) {
				const ch = bytes[step] ?? 0
				if (ch >= 48 && ch <= 57) {
					digits += 1
					if (digits <= 15) mantissa = mantissa * 10 + (ch - 48)
					if (seenDot) fracDigits += 1
				} else if (ch === 46 && !seenDot) {
					seenDot = true
				} else {
					isNumeric = false
					break
				}
			}
			if (isNumeric && digits > 0) {
				const value =
					digits <= 15
						? fracDigits === 0
							? neg
								? -mantissa
								: mantissa
							: (neg ? -mantissa : mantissa) / 10 ** fracDigits
						: Number(decodeLatin1(bytes.subarray(start, end)))
				tokens.push({ category: 'number', value })
			} else {
				tokens.push({ category: 'operator', value: readPDFWord(bytes, start, end) })
			}
			cursor = end
		}
	}
	return tokens
}

/**
 * Resolves a CFF string identifier into its name from the standard strings plus the font's own strings.
 *
 * @param sid - CFF string identifier
 * @param strings - Custom strings from the font's String INDEX
 * @returns The string, or `'.notdef'` when `sid` names none
 *
 * @example
 * ```ts
 * resolvePDFCFFString(1, []) // 'space'
 * ```
 */
export function resolvePDFCFFString(sid: number, strings: readonly string[]): string {
	if (sid < PDF_CFF_STANDARD_STRINGS.length) return PDF_CFF_STANDARD_STRINGS[sid] ?? '.notdef'
	return strings[sid - PDF_CFF_STANDARD_STRINGS.length] ?? '.notdef'
}

/**
 * Reads a stream `/DecodeParms` entry into predictor and LZW parameters.
 *
 * @param value - Resolved `/DecodeParms` object, or `undefined` or `null` when the entry is absent
 * @returns The numeric `Predictor`, `Colors`, `BitsPerComponent`, `Columns`, and `EarlyChange` entries that are present, or `undefined` when `value` is absent or `null`
 * @throws {@link PDFError} With `FORMAT` when `value` is neither a dictionary nor `null`
 *
 * @example
 * ```ts
 * readPDFDecodePolicy(new Map([['Predictor', 12], ['Columns', 4]])) // { predictor: 12, columns: 4 }
 * ```
 */
export function readPDFDecodePolicy(value: PDFObject | undefined): PDFDecodePolicy | undefined {
	if (value === undefined || value === null) return undefined
	if (!isPDFDictionary(value)) {
		throw new PDFError('Stream /DecodeParms entry must be a dictionary or null.', {
			code: 'FORMAT',
		})
	}
	const predictor = value.get('Predictor')
	const colors = value.get('Colors')
	const bitsPerComponent = value.get('BitsPerComponent')
	const columns = value.get('Columns')
	const earlyChange = value.get('EarlyChange')
	return {
		...(isFiniteNumber(predictor) ? { predictor } : {}),
		...(isFiniteNumber(colors) ? { colors } : {}),
		...(isFiniteNumber(bitsPerComponent) ? { bitsPerComponent } : {}),
		...(isFiniteNumber(columns) ? { columns } : {}),
		...(isFiniteNumber(earlyChange) ? { earlyChange } : {}),
	}
}

/**
 * Resolves a PDF `/ColorSpace` entry into a {@link PDFColorSpace}.
 *
 * @param value - Resolved `/ColorSpace` name or array
 * @param decode - Decodes an indexed lookup stream; an indexed space without it gets an empty lookup
 * @returns The resolved space, with `rgb` for an unknown or absent value
 *
 * @example
 * ```ts
 * resolvePDFColorSpace({ category: 'name', value: 'DeviceCMYK' }) // { category: 'cmyk' }
 * ```
 */
export function resolvePDFColorSpace(
	value: PDFObject | undefined,
	decode?: PDFStreamDecodeFunction,
): PDFColorSpace {
	if (isPDFName(value)) {
		if (value.value === 'DeviceGray' || value.value === 'CalGray' || value.value === 'G') {
			return { category: 'gray' }
		}
		if (value.value === 'DeviceCMYK' || value.value === 'CMYK') {
			return { category: 'cmyk' }
		}
		return { category: 'rgb' }
	}
	if (isArray(value) && value.length > 0 && isPDFName(value[0])) {
		const head = value[0].value
		if (head === 'CalGray') return { category: 'gray' }
		if (head === 'CalRGB') return { category: 'rgb' }
		if (head === 'ICCBased') {
			const profile = value[1]
			if (isPDFStream(profile)) {
				const n = profile.dictionary.get('N')
				if (n === 1) return { category: 'gray' }
				if (n === 4) return { category: 'cmyk' }
				const alt = profile.dictionary.get('Alternate')
				if (alt !== undefined) return resolvePDFColorSpace(alt, decode)
			}
			return { category: 'rgb' }
		}
		if (head === 'Indexed' || head === 'I') {
			const base = resolvePDFColorSpace(value[1], decode)
			const hival = isFiniteNumber(value[2])
				? Math.max(0, Math.min(255, Math.floor(value[2])))
				: 255
			const rawLookup = value[3]
			const lookup =
				rawLookup instanceof Uint8Array
					? new Uint8Array(rawLookup)
					: isPDFStream(rawLookup) && decode !== undefined
						? decode(rawLookup)
						: new Uint8Array(0)
			return { category: 'indexed', base, hival, lookup }
		}
		if (head === 'Separation' || head === 'DeviceN') {
			const alternate = resolvePDFColorSpace(value[2], decode)
			const rawTint = value[3]
			if (rawTint === undefined || rawTint === null) return alternate
			const fnDict = isPDFStream(rawTint)
				? rawTint.dictionary
				: isPDFDictionary(rawTint)
					? rawTint
					: undefined
			if (fnDict === undefined) return alternate
			const inputsCount =
				head === 'Separation' ? 1 : isArray(value[1]) && value[1].length > 0 ? value[1].length : 1
			const outputsCount =
				alternate.category === 'gray'
					? 1
					: alternate.category === 'cmyk'
						? 4
						: alternate.category === 'rgb'
							? 3
							: alternate.base.category === 'gray'
								? 1
								: alternate.base.category === 'cmyk'
									? 4
									: 3
			const rawDomain = fnDict.get('Domain')
			const domain = isArray(rawDomain)
				? rawDomain.filter((entry): entry is number => isFiniteNumber(entry))
				: []
			const rawRange = fnDict.get('Range')
			const range = isArray(rawRange)
				? rawRange.filter((entry): entry is number => isFiniteNumber(entry))
				: undefined
			const defaultOutputs: number[] = []
			for (let j = 0; j < outputsCount; j += 1) {
				if (range !== undefined && range.length >= (j + 1) * 2) {
					const r0 = range[j * 2] ?? 0
					const r1 = range[j * 2 + 1] ?? 1
					const rMin = Math.min(r0, r1)
					const rMax = Math.max(r0, r1)
					defaultOutputs.push(Math.max(rMin, Math.min(rMax, 0)))
				} else {
					defaultOutputs.push(0)
				}
			}
			const fnType = fnDict.get('FunctionType')
			const cleanAlternate: PDFColorSpace =
				alternate.category === 'gray'
					? { category: 'gray' }
					: alternate.category === 'cmyk'
						? { category: 'cmyk' }
						: alternate.category === 'rgb'
							? { category: 'rgb' }
							: {
									category: 'indexed',
									base: alternate.base,
									hival: alternate.hival,
									lookup: alternate.lookup,
								}
			if (fnType === 2) {
				const exponent = fnDict.get('N')
				if (isFiniteNumber(exponent)) {
					const rawC0 = fnDict.get('C0')
					const c0 = isArray(rawC0)
						? rawC0.filter((entry): entry is number => isFiniteNumber(entry))
						: [0]
					const rawC1 = fnDict.get('C1')
					const c1 = isArray(rawC1)
						? rawC1.filter((entry): entry is number => isFiniteNumber(entry))
						: [1]
					const d0 = domain[0] ?? 0
					const d1 = domain[1] ?? 1
					const dMin = Math.min(d0, d1)
					const dMax = Math.max(d0, d1)
					INTRINSICS.define(cleanAlternate, Symbol.for('@orkestrel/pdf.colorTint'), {
						value: {
							inputs: inputsCount,
							alternate,
							evaluate: (values: readonly number[]): readonly number[] => {
								const x = Math.max(dMin, Math.min(dMax, values[0] ?? 0))
								const tPow = exponent === 1 ? x : Math.pow(x, exponent)
								if (!Number.isFinite(tPow)) return defaultOutputs
								const out: number[] = []
								for (let j = 0; j < outputsCount; j += 1) {
									const v0 = c0[j] ?? 0
									const v1 = c1[j] ?? 1
									const rawVal = v0 + tPow * (v1 - v0)
									if (range !== undefined && range.length >= (j + 1) * 2) {
										const r0 = range[j * 2] ?? 0
										const r1 = range[j * 2 + 1] ?? 1
										out.push(Math.max(Math.min(r0, r1), Math.min(Math.max(r0, r1), rawVal)))
									} else {
										out.push(rawVal)
									}
								}
								return out
							},
						},
					})
					return cleanAlternate
				}
			} else if (fnType === 0 && isPDFStream(rawTint)) {
				const sampleBytes = decode !== undefined ? decode(rawTint) : new Uint8Array(rawTint.raw)
				const rawSize = fnDict.get('Size')
				const size = isArray(rawSize)
					? rawSize.filter((entry): entry is number => isNonNegativeInteger(entry) && entry >= 1)
					: []
				const bps = fnDict.get('BitsPerSample')
				const validBps =
					bps === 1 ||
					bps === 2 ||
					bps === 4 ||
					bps === 8 ||
					bps === 12 ||
					bps === 16 ||
					bps === 24 ||
					bps === 32
						? bps
						: 0
				const totalSamples = size.length > 0 ? size.reduce((acc, dim) => acc * dim, 1) : 0
				if (
					size.length >= 1 &&
					validBps > 0 &&
					totalSamples > 0 &&
					totalSamples <= 4_194_304 &&
					Math.ceil((totalSamples * outputsCount * validBps) / 8) <= sampleBytes.length
				) {
					const rawEncode = fnDict.get('Encode')
					const encode = isArray(rawEncode)
						? rawEncode.filter((entry): entry is number => isFiniteNumber(entry))
						: undefined
					const rawDecode = fnDict.get('Decode')
					const decodeBounds = isArray(rawDecode)
						? rawDecode.filter((entry): entry is number => isFiniteNumber(entry))
						: range
					const dims = Math.min(inputsCount, size.length)
					const maxSample = 2 ** validBps - 1
					INTRINSICS.define(cleanAlternate, Symbol.for('@orkestrel/pdf.colorTint'), {
						value: {
							inputs: inputsCount,
							alternate,
							evaluate: (values: readonly number[]): readonly number[] => {
								const loCoords: number[] = []
								const hiCoords: number[] = []
								const fracs: number[] = []
								for (let i = 0; i < dims; i += 1) {
									const d0 = domain[i * 2] ?? 0
									const d1 = domain[i * 2 + 1] ?? 1
									const x = Math.max(Math.min(d0, d1), Math.min(Math.max(d0, d1), values[i] ?? 0))
									const dimSize = size[i] ?? 1
									const maxIdx = dimSize - 1
									const e0 =
										encode !== undefined && encode.length >= (i + 1) * 2 ? (encode[i * 2] ?? 0) : 0
									const e1 =
										encode !== undefined && encode.length >= (i + 1) * 2
											? (encode[i * 2 + 1] ?? maxIdx)
											: maxIdx
									const dSpan = d1 - d0
									const eVal = dSpan === 0 ? e0 : e0 + ((x - d0) * (e1 - e0)) / dSpan
									const ec = Math.max(0, Math.min(maxIdx, eVal))
									const lo = Math.floor(ec)
									const hi = Math.min(maxIdx, lo + 1)
									loCoords.push(lo)
									hiCoords.push(hi)
									fracs.push(ec - lo)
								}
								const accum = new Float64Array(outputsCount)
								if (dims <= 8) {
									const corners = 1 << dims
									for (let corner = 0; corner < corners; corner += 1) {
										let weight = 1
										let sampleIdx = 0
										let stride = 1
										for (let i = 0; i < dims; i += 1) {
											const useHi = ((corner >>> i) & 1) !== 0
											const frac = fracs[i] ?? 0
											weight *= useHi ? frac : 1 - frac
											const coord = useHi ? (hiCoords[i] ?? 0) : (loCoords[i] ?? 0)
											sampleIdx += coord * stride
											stride *= size[i] ?? 1
										}
										if (weight === 0) continue
										for (let j = 0; j < outputsCount; j += 1) {
											const compIdx = sampleIdx * outputsCount + j
											if (validBps === 8) {
												accum[j] = (accum[j] ?? 0) + weight * ((sampleBytes[compIdx] ?? 0) / 255)
											} else {
												const bitStart = compIdx * validBps
												let sampleVal = 0
												for (let bitOffset = 0; bitOffset < validBps; bitOffset += 1) {
													const bitIndex = bitStart + bitOffset
													const byte = sampleBytes[bitIndex >>> 3] ?? 0
													const bit = (byte >>> (7 - (bitIndex & 7))) & 1
													sampleVal = sampleVal * 2 + bit
												}
												accum[j] = (accum[j] ?? 0) + weight * (sampleVal / maxSample)
											}
										}
									}
								} else {
									let sampleIdx = 0
									let stride = 1
									for (let i = 0; i < dims; i += 1) {
										const frac = fracs[i] ?? 0
										const coord = frac >= 0.5 ? (hiCoords[i] ?? 0) : (loCoords[i] ?? 0)
										sampleIdx += coord * stride
										stride *= size[i] ?? 1
									}
									for (let j = 0; j < outputsCount; j += 1) {
										const compIdx = sampleIdx * outputsCount + j
										if (validBps === 8) {
											accum[j] = (sampleBytes[compIdx] ?? 0) / 255
										} else {
											const bitStart = compIdx * validBps
											let sampleVal = 0
											for (let bitOffset = 0; bitOffset < validBps; bitOffset += 1) {
												const bitIndex = bitStart + bitOffset
												const byte = sampleBytes[bitIndex >>> 3] ?? 0
												const bit = (byte >>> (7 - (bitIndex & 7))) & 1
												sampleVal = sampleVal * 2 + bit
											}
											accum[j] = sampleVal / maxSample
										}
									}
								}
								const out: number[] = []
								for (let j = 0; j < outputsCount; j += 1) {
									const norm = accum[j] ?? 0
									const decoded =
										decodeBounds !== undefined && decodeBounds.length >= (j + 1) * 2
											? (decodeBounds[j * 2] ?? 0) +
												norm * ((decodeBounds[j * 2 + 1] ?? 1) - (decodeBounds[j * 2] ?? 0))
											: norm
									if (range !== undefined && range.length >= (j + 1) * 2) {
										const r0 = range[j * 2] ?? 0
										const r1 = range[j * 2 + 1] ?? 1
										out.push(Math.max(Math.min(r0, r1), Math.min(Math.max(r0, r1), decoded)))
									} else {
										out.push(decoded)
									}
								}
								return out
							},
						},
					})
					return cleanAlternate
				}
			} else if (fnType === 4 && isPDFStream(rawTint)) {
				const codeBytes = decode !== undefined ? decode(rawTint) : new Uint8Array(rawTint.raw)
				const text = decodeLatin1(codeBytes)
				const frames: Array<Array<string | number | boolean | readonly unknown[]>> = []
				const opsSlot = Symbol.for('@orkestrel/pdf:psSupportedOps')
				const cachedOps: unknown = Reflect.get(resolvePDFColorSpace, opsSlot)
				const supportedOps =
					cachedOps instanceof Set
						? cachedOps
						: new Set([
								'abs',
								'add',
								'atan',
								'ceiling',
								'cos',
								'cvi',
								'cvr',
								'div',
								'exp',
								'floor',
								'idiv',
								'ln',
								'log',
								'mod',
								'mul',
								'neg',
								'round',
								'sin',
								'sqrt',
								'sub',
								'truncate',
								'and',
								'bitshift',
								'eq',
								'ge',
								'gt',
								'le',
								'lt',
								'ne',
								'not',
								'or',
								'xor',
								'if',
								'ifelse',
								'copy',
								'dup',
								'exch',
								'index',
								'pop',
								'roll',
							])
				if (!(cachedOps instanceof Set)) Reflect.set(resolvePDFColorSpace, opsSlot, supportedOps)
				let pos = 0
				let parseFailed = false
				let rootProgram: readonly unknown[] | undefined = undefined
				for (let at = 0; at < text.length; at = pos) {
					const ch = text.charCodeAt(at)
					if (ch === 0 || ch === 9 || ch === 10 || ch === 12 || ch === 13 || ch === 32) {
						pos = at + 1
						continue
					}
					if (ch === 37) {
						const nl = text.indexOf('\n', at + 1)
						const cr = text.indexOf('\r', at + 1)
						pos =
							nl >= 0 && cr >= 0
								? Math.min(nl, cr) + 1
								: nl >= 0
									? nl + 1
									: cr >= 0
										? cr + 1
										: text.length
						continue
					}
					if (rootProgram !== undefined) {
						parseFailed = true
						break
					}
					if (ch === 123) {
						if (frames.length >= 64) {
							parseFailed = true
							break
						}
						frames.push([])
						pos = at + 1
						continue
					}
					if (ch === 125) {
						const finished = frames.pop()
						if (finished === undefined) {
							parseFailed = true
							break
						}
						if (frames.length === 0) {
							rootProgram = finished
						} else {
							frames[frames.length - 1]?.push(finished)
						}
						pos = at + 1
						continue
					}
					if (frames.length === 0) {
						parseFailed = true
						break
					}
					let end = at + 1
					for (let k = at + 1; k < text.length; k += 1) {
						const code = text.charCodeAt(k)
						if (
							code === 0 ||
							code === 9 ||
							code === 10 ||
							code === 12 ||
							code === 13 ||
							code === 32 ||
							code === 37 ||
							code === 123 ||
							code === 125
						) {
							break
						}
						end = k + 1
					}
					pos = end
					const word = text.slice(at, end)
					const target = frames[frames.length - 1]
					if (word === 'true') {
						target?.push(true)
					} else if (word === 'false') {
						target?.push(false)
					} else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(word)) {
						const num = Number(word)
						if (!Number.isFinite(num)) {
							parseFailed = true
							break
						}
						target?.push(num)
					} else if (supportedOps.has(word)) {
						target?.push(word)
					} else {
						parseFailed = true
						break
					}
				}
				if (!parseFailed && frames.length === 0 && rootProgram !== undefined) {
					const program = rootProgram
					INTRINSICS.define(cleanAlternate, Symbol.for('@orkestrel/pdf.colorTint'), {
						value: {
							inputs: inputsCount,
							alternate,
							evaluate: (values: readonly number[]): readonly number[] => {
								const stack: Array<number | boolean | readonly unknown[]> = []
								for (let i = 0; i < inputsCount; i += 1) {
									const d0 = domain[i * 2] ?? 0
									const d1 = domain[i * 2 + 1] ?? 1
									stack.push(Math.max(Math.min(d0, d1), Math.min(Math.max(d0, d1), values[i] ?? 0)))
								}
								const callStack: Array<readonly [readonly unknown[], number]> = [[program, 0]]
								let execFailed = false
								for (let iter = 0; iter < 4096 && callStack.length > 0; iter += 1) {
									const frame = callStack.pop()
									if (frame === undefined) break
									const [code, pc] = frame
									if (pc >= code.length) continue
									if (pc + 1 < code.length) callStack.push([code, pc + 1])
									const tok = code[pc]
									if (typeof tok === 'number' || typeof tok === 'boolean' || isArray(tok)) {
										if (stack.length >= 256) {
											execFailed = true
											break
										}
										stack.push(tok)
										continue
									}
									if (typeof tok !== 'string') {
										execFailed = true
										break
									}
									if (tok === 'dup') {
										const top = stack[stack.length - 1]
										if (top === undefined || stack.length >= 256) {
											execFailed = true
											break
										}
										stack.push(top)
									} else if (tok === 'pop') {
										if (stack.pop() === undefined) {
											execFailed = true
											break
										}
									} else if (tok === 'exch') {
										const b = stack.pop()
										const a = stack.pop()
										if (a === undefined || b === undefined) {
											execFailed = true
											break
										}
										stack.push(b, a)
									} else if (tok === 'copy') {
										const n = stack.pop()
										if (
											typeof n !== 'number' ||
											!Number.isInteger(n) ||
											n < 0 ||
											n > stack.length ||
											stack.length + n > 256
										) {
											execFailed = true
											break
										}
										const base = stack.length - n
										for (let k = 0; k < n; k += 1) {
											const item = stack[base + k]
											if (item !== undefined) stack.push(item)
										}
									} else if (tok === 'index') {
										const n = stack.pop()
										if (
											typeof n !== 'number' ||
											!Number.isInteger(n) ||
											n < 0 ||
											n >= stack.length ||
											stack.length >= 256
										) {
											execFailed = true
											break
										}
										const item = stack[stack.length - 1 - n]
										if (item === undefined) {
											execFailed = true
											break
										}
										stack.push(item)
									} else if (tok === 'roll') {
										const j = stack.pop()
										const n = stack.pop()
										if (
											typeof n !== 'number' ||
											typeof j !== 'number' ||
											!Number.isInteger(n) ||
											!Number.isInteger(j) ||
											n < 0 ||
											n > stack.length
										) {
											execFailed = true
											break
										}
										if (n > 1) {
											const shift = ((j % n) + n) % n
											const base = stack.length - n
											const slice = stack.slice(base)
											for (let k = 0; k < n; k += 1) {
												const item = slice[(k - shift + n) % n]
												if (item !== undefined) stack[base + k] = item
											}
										}
									} else if (tok === 'if') {
										const proc = stack.pop()
										const cond = stack.pop()
										if (!isArray(proc) || typeof cond !== 'boolean') {
											execFailed = true
											break
										}
										if (cond) {
											if (callStack.length >= 64) {
												execFailed = true
												break
											}
											callStack.push([proc, 0])
										}
									} else if (tok === 'ifelse') {
										const procFalse = stack.pop()
										const procTrue = stack.pop()
										const cond = stack.pop()
										if (!isArray(procFalse) || !isArray(procTrue) || typeof cond !== 'boolean') {
											execFailed = true
											break
										}
										if (callStack.length >= 64) {
											execFailed = true
											break
										}
										callStack.push([cond ? procTrue : procFalse, 0])
									} else if (
										tok === 'abs' ||
										tok === 'ceiling' ||
										tok === 'cos' ||
										tok === 'cvi' ||
										tok === 'cvr' ||
										tok === 'floor' ||
										tok === 'ln' ||
										tok === 'log' ||
										tok === 'neg' ||
										tok === 'round' ||
										tok === 'sin' ||
										tok === 'sqrt' ||
										tok === 'truncate'
									) {
										const a = stack.pop()
										if (typeof a !== 'number') {
											execFailed = true
											break
										}
										const res =
											tok === 'abs'
												? Math.abs(a)
												: tok === 'ceiling'
													? Math.ceil(a)
													: tok === 'cos'
														? Math.cos((a * Math.PI) / 180)
														: tok === 'cvi' || tok === 'truncate'
															? Math.trunc(a)
															: tok === 'cvr'
																? a
																: tok === 'floor'
																	? Math.floor(a)
																	: tok === 'ln'
																		? a > 0
																			? Math.log(a)
																			: Number.NaN
																		: tok === 'log'
																			? a > 0
																				? Math.log10(a)
																				: Number.NaN
																			: tok === 'neg'
																				? -a
																				: tok === 'round'
																					? Math.floor(a + 0.5)
																					: tok === 'sin'
																						? Math.sin((a * Math.PI) / 180)
																						: a >= 0
																							? Math.sqrt(a)
																							: Number.NaN
										if (!Number.isFinite(res)) {
											execFailed = true
											break
										}
										stack.push(res)
									} else if (tok === 'not') {
										const a = stack.pop()
										if (typeof a === 'boolean') {
											stack.push(!a)
										} else if (typeof a === 'number' && Number.isInteger(a)) {
											stack.push(~(a | 0))
										} else {
											execFailed = true
											break
										}
									} else {
										const b = stack.pop()
										const a = stack.pop()
										if (a === undefined || b === undefined) {
											execFailed = true
											break
										}
										if (tok === 'and' || tok === 'or' || tok === 'xor') {
											if (typeof a === 'boolean' && typeof b === 'boolean') {
												stack.push(tok === 'and' ? a && b : tok === 'or' ? a || b : a !== b)
											} else if (
												typeof a === 'number' &&
												typeof b === 'number' &&
												Number.isInteger(a) &&
												Number.isInteger(b)
											) {
												stack.push(
													tok === 'and'
														? (a | 0) & (b | 0)
														: tok === 'or'
															? a | 0 | (b | 0)
															: (a | 0) ^ (b | 0),
												)
											} else {
												execFailed = true
												break
											}
										} else if (tok === 'eq' || tok === 'ne') {
											if (
												(typeof a === 'number' && typeof b === 'number') ||
												(typeof a === 'boolean' && typeof b === 'boolean')
											) {
												stack.push(tok === 'eq' ? a === b : a !== b)
											} else {
												execFailed = true
												break
											}
										} else if (typeof a !== 'number' || typeof b !== 'number') {
											execFailed = true
											break
										} else if (tok === 'gt' || tok === 'ge' || tok === 'lt' || tok === 'le') {
											stack.push(
												tok === 'gt'
													? a > b
													: tok === 'ge'
														? a >= b
														: tok === 'lt'
															? a < b
															: a <= b,
											)
										} else if (tok === 'bitshift') {
											if (!Number.isInteger(a) || !Number.isInteger(b)) {
												execFailed = true
												break
											}
											stack.push(
												Math.abs(b) >= 32
													? 0
													: b >= 0
														? ((a >>> 0) << b) | 0
														: ((a >>> 0) >>> -b) | 0,
											)
										} else {
											const res =
												tok === 'add'
													? a + b
													: tok === 'sub'
														? a - b
														: tok === 'mul'
															? a * b
															: tok === 'div'
																? b === 0
																	? Number.NaN
																	: a / b
																: tok === 'idiv'
																	? Math.trunc(b) === 0
																		? Number.NaN
																		: Math.trunc(Math.trunc(a) / Math.trunc(b))
																	: tok === 'mod'
																		? Math.trunc(b) === 0
																			? Number.NaN
																			: Math.trunc(a) % Math.trunc(b)
																		: tok === 'exp'
																			? Math.pow(a, b)
																			: a === 0 && b === 0
																				? Number.NaN
																				: ((Math.atan2(a, b) * 180) / Math.PI + 360) % 360
											if (!Number.isFinite(res)) {
												execFailed = true
												break
											}
											stack.push(res)
										}
									}
								}
								if (execFailed || callStack.length > 0 || stack.length < outputsCount) {
									return defaultOutputs
								}
								const out: number[] = []
								const base = stack.length - outputsCount
								for (let j = 0; j < outputsCount; j += 1) {
									const rawVal = stack[base + j]
									if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
										return defaultOutputs
									}
									if (range !== undefined && range.length >= (j + 1) * 2) {
										const r0 = range[j * 2] ?? 0
										const r1 = range[j * 2 + 1] ?? 1
										out.push(Math.max(Math.min(r0, r1), Math.min(Math.max(r0, r1), rawVal)))
									} else {
										out.push(rawVal)
									}
								}
								return out
							},
						},
					})
					return cleanAlternate
				}
			}
			INTRINSICS.define(cleanAlternate, Symbol.for('@orkestrel/pdf.colorTint'), {
				value: {
					inputs: inputsCount,
					alternate,
					evaluate: (): readonly number[] => defaultOutputs,
				},
			})
			return cleanAlternate
		}
	}
	return { category: 'rgb' }
}

/**
 * Extracts a Compact Font Format (CFF) table's charstrings, subroutines, charset, and encoding.
 *
 * @param cff - Bytes of a bare CFF table
 * @returns The extracted font, or `undefined` when a required structure is missing or truncated
 *
 * @example
 * ```ts
 * extractPDFCFFFont(new Uint8Array(0)) // undefined
 * ```
 */
export function extractPDFCFFFont(cff: Uint8Array): PDFCFFFont | undefined {
	if (cff.length < 4) return undefined
	const hdrSize = cff[2] ?? 4
	const nameIdx = readPDFCFFIndex(cff, hdrSize)
	if (nameIdx === undefined) return undefined
	const topIdx = readPDFCFFIndex(cff, nameIdx[1])
	if (topIdx === undefined || topIdx[0].length === 0) return undefined
	const strIdx = readPDFCFFIndex(cff, topIdx[1])
	if (strIdx === undefined) return undefined
	const gsubrIdx = readPDFCFFIndex(cff, strIdx[1])
	if (gsubrIdx === undefined) return undefined
	const customStrings = strIdx[0].map((slice) => decodeLatin1(slice))
	const topDict = readPDFCFFDictionary(topIdx[0][0] ?? new Uint8Array(0))
	const charStringsOff = topDict.get(17)?.[0]
	if (charStringsOff === undefined || charStringsOff <= 0) return undefined
	const charIdx = readPDFCFFIndex(cff, charStringsOff)
	if (charIdx === undefined) return undefined
	const charStrings = charIdx[0]
	const glyphCount = charStrings.length
	const matrixVals = topDict.get((12 << 8) | 7)
	const fontMatrix: PDFMatrix =
		matrixVals !== undefined && matrixVals.length >= 6
			? [
					matrixVals[0] ?? 0.001,
					matrixVals[1] ?? 0,
					matrixVals[2] ?? 0,
					matrixVals[3] ?? 0.001,
					matrixVals[4] ?? 0,
					matrixVals[5] ?? 0,
				]
			: [0.001, 0, 0, 0.001, 0, 0]

	const privEntry = topDict.get(18)
	const privSize = privEntry?.[0] ?? 0
	const privOff = privEntry?.[1] ?? 0
	const privDict =
		privSize > 0 && privOff > 0 && privOff + privSize <= cff.length
			? readPDFCFFDictionary(cff.subarray(privOff, privOff + privSize))
			: new Map<number, readonly number[]>()
	const subrRel = privDict.get(19)?.[0] ?? 0
	const localSubrs =
		subrRel > 0 && privOff + subrRel < cff.length
			? (readPDFCFFIndex(cff, privOff + subrRel)?.[0] ?? [])
			: []

	// Read the charset for name -> GID
	const nameToGid = new Map<string, number>([['.notdef', 0]])
	const charsetOff = topDict.get(15)?.[0] ?? 0
	if (charsetOff > 2 && charsetOff < cff.length) {
		const fmt = cff[charsetOff] ?? 0
		if (fmt === 0) {
			for (
				let gid = 1;
				gid < glyphCount && charsetOff + 1 + (gid - 1) * 2 + 2 <= cff.length;
				gid += 1
			) {
				const sid =
					((cff[charsetOff + 1 + (gid - 1) * 2] ?? 0) << 8) |
					(cff[charsetOff + 2 + (gid - 1) * 2] ?? 0)
				nameToGid.set(resolvePDFCFFString(sid, customStrings), gid)
			}
		} else if (fmt === 1 || fmt === 2) {
			const entrySize = fmt === 1 ? 3 : 4
			let pos = charsetOff + 1
			let gid = 1
			for (
				let step = 0;
				step < glyphCount && gid < glyphCount && pos + entrySize <= cff.length;
				step += 1
			) {
				const firstSid = ((cff[pos] ?? 0) << 8) | (cff[pos + 1] ?? 0)
				const nLeft =
					fmt === 1 ? (cff[pos + 2] ?? 0) : ((cff[pos + 2] ?? 0) << 8) | (cff[pos + 3] ?? 0)
				pos += entrySize
				for (let k = 0; k <= nLeft && gid < glyphCount; k += 1) {
					nameToGid.set(resolvePDFCFFString(firstSid + k, customStrings), gid)
					gid += 1
				}
			}
		}
	}

	// Read the CFF internal encoding
	const codeToGid = new Map<number, number>()
	const encOff = topDict.get(16)?.[0] ?? 0
	if (encOff > 1 && encOff < cff.length) {
		const fmt = (cff[encOff] ?? 0) & 0x7f
		if (fmt === 0) {
			const nCodes = cff[encOff + 1] ?? 0
			for (let i = 0; i < nCodes && encOff + 2 + i < cff.length; i += 1) {
				codeToGid.set(cff[encOff + 2 + i] ?? 0, i + 1)
			}
		} else if (fmt === 1) {
			const nRanges = cff[encOff + 1] ?? 0
			let gid = 1
			for (let r = 0; r < nRanges && encOff + 2 + r * 2 + 2 <= cff.length; r += 1) {
				const first = cff[encOff + 2 + r * 2] ?? 0
				const nLeft = cff[encOff + 3 + r * 2] ?? 0
				for (let k = 0; k <= nLeft; k += 1) {
					codeToGid.set(first + k, gid)
					gid += 1
				}
			}
		}
	}

	// CID-keyed FDArray & FDSelect
	const privates: Array<{ readonly subroutines: ReadonlyArray<Uint8Array<ArrayBuffer>> }> = []
	const fdArrayOff = topDict.get((12 << 8) | 36)?.[0]
	if (fdArrayOff !== undefined && fdArrayOff > 0) {
		const fdIdx = readPDFCFFIndex(cff, fdArrayOff)
		if (fdIdx !== undefined) {
			for (const fdBytes of fdIdx[0]) {
				const fdDict = readPDFCFFDictionary(fdBytes)
				const fPriv = fdDict.get(18)
				const fSize = fPriv?.[0] ?? 0
				const fOff = fPriv?.[1] ?? 0
				const fpDict =
					fSize > 0 && fOff > 0 && fOff + fSize <= cff.length
						? readPDFCFFDictionary(cff.subarray(fOff, fOff + fSize))
						: new Map<number, readonly number[]>()
				const fSubrRel = fpDict.get(19)?.[0] ?? 0
				privates.push({
					subroutines:
						fSubrRel > 0 && fOff + fSubrRel < cff.length
							? (readPDFCFFIndex(cff, fOff + fSubrRel)?.[0] ?? [])
							: [],
				})
			}
		}
	}
	const fdSelectMap = new Map<number, number>()
	const fdSelectOff = topDict.get((12 << 8) | 37)?.[0]
	if (fdSelectOff !== undefined && fdSelectOff > 0 && fdSelectOff < cff.length) {
		const fmt = cff[fdSelectOff] ?? 0
		if (fmt === 0) {
			for (let gid = 0; gid < glyphCount && fdSelectOff + 1 + gid < cff.length; gid += 1) {
				fdSelectMap.set(gid, cff[fdSelectOff + 1 + gid] ?? 0)
			}
		} else if (fmt === 3 && fdSelectOff + 3 <= cff.length) {
			const nRanges = ((cff[fdSelectOff + 1] ?? 0) << 8) | (cff[fdSelectOff + 2] ?? 0)
			for (let r = 0; r < nRanges && fdSelectOff + 3 + r * 3 + 5 <= cff.length; r += 1) {
				const base = fdSelectOff + 3 + r * 3
				const firstGid = ((cff[base] ?? 0) << 8) | (cff[base + 1] ?? 0)
				const fd = cff[base + 2] ?? 0
				const nextGid = ((cff[base + 3] ?? 0) << 8) | (cff[base + 4] ?? 0)
				for (let gid = firstGid; gid < nextGid; gid += 1) {
					fdSelectMap.set(gid, fd)
				}
			}
		}
	}

	return {
		cff: new Uint8Array(cff),
		charStrings,
		subroutines: { global: gsubrIdx[0], local: localSubrs },
		fontMatrix,
		gids: { name: nameToGid, code: codeToGid },
		privates,
		...(fdSelectMap.size > 0 ? { fdSelect: fdSelectMap } : {}),
	}
}

/**
 * Extracts an embedded Type 1 `/FontFile` (PFB or PFA) program's charstrings, subroutines, and encoding.
 *
 * @param bytes - Bytes of a PFB or PFA font program
 * @returns The extracted font, or `undefined` when the program is too short or holds no `eexec` section
 *
 * @example
 * ```ts
 * extractPDFType1Font(new Uint8Array(0)) // undefined
 * ```
 */
export function extractPDFType1Font(bytes: Uint8Array): PDFType1Font | undefined {
	if (bytes.length < 16) return undefined
	const parts: Uint8Array[] = []
	if (bytes[0] === 0x80) {
		let pos = 0
		for (let at = pos; at + 2 <= bytes.length; at = pos) {
			if (bytes[at] !== 0x80) break
			const segType = bytes[at + 1] ?? 0
			if (segType === 3) break
			if (pos + 6 > bytes.length) break
			const len =
				(bytes[pos + 2] ?? 0) |
				((bytes[pos + 3] ?? 0) << 8) |
				((bytes[pos + 4] ?? 0) << 16) |
				((bytes[pos + 5] ?? 0) << 24)
			const start = pos + 6
			const end = Math.min(bytes.length, start + Math.max(0, len))
			parts.push(bytes.subarray(start, end))
			pos = end
		}
	} else {
		parts.push(bytes)
	}
	const totalLen = parts.reduce((sum, part) => sum + part.length, 0)
	const flat = new Uint8Array(totalLen)
	let writePos = 0
	for (let i = 0; i < parts.length; i += 1) {
		const part = parts[i]
		if (part === undefined) continue
		flat.set(part, writePos)
		writePos += part.length
	}
	const headText = decodeLatin1(flat.subarray(0, Math.min(flat.length, 65_536)))
	const fmMatch =
		/\/FontMatrix\s*\[\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s*\]/u.exec(
			headText,
		)
	const fontMatrix: PDFMatrix =
		fmMatch !== null
			? [
					Number(fmMatch[1]),
					Number(fmMatch[2]),
					Number(fmMatch[3]),
					Number(fmMatch[4]),
					Number(fmMatch[5]),
					Number(fmMatch[6]),
				]
			: [0.001, 0, 0, 0.001, 0, 0]
	const encoding = new Map<number, string>()
	for (const match of headText.matchAll(/dup\s+(\d+)\s+\/([^\s/[\]{}()<>%]+)\s+put/gu)) {
		const code = Number(match[1])
		const name = match[2]
		if (name !== undefined && code >= 0 && code <= 255) encoding.set(code, name)
	}
	const eexecIdx = headText.indexOf('eexec')
	if (eexecIdx === -1) return undefined
	const afterEexec = eexecIdx + 5
	const eexecStart =
		flat[afterEexec] === 13 && flat[afterEexec + 1] === 10
			? afterEexec + 2
			: flat[afterEexec] === 10 || flat[afterEexec] === 13 || flat[afterEexec] === 32
				? afterEexec + 1
				: afterEexec
	const encryptedSlice = flat.subarray(eexecStart)
	const isHex = /^[0-9A-Fa-f\s]{16,}/u.test(decodeLatin1(encryptedSlice.subarray(0, 32)))
	const cipherBytes = isHex ? decodePDFHexBytes(encryptedSlice) : encryptedSlice
	const plain = decryptPDFType1Cipher(cipherBytes, 55_665, 4)
	const plainText = decodeLatin1(plain)
	const lenIVMatch = /\/lenIV\s+(\d+)/u.exec(plainText)
	const lenIV = lenIVMatch !== null ? Number(lenIVMatch[1]) : 4
	const subroutines: Array<Uint8Array<ArrayBuffer> | undefined> = []
	const subrsMatch =
		/\/Subrs\s+(\d+)\s+array([\s\S]*?)ND|\/Subrs\s+(\d+)\s+array([\s\S]*?)\|-/u.exec(plainText)
	if (subrsMatch !== null) {
		for (const m of plainText.matchAll(/dup\s+(\d+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
			const idx = Number(m[1])
			const len = Number(m[2])
			const start = (m.index ?? 0) + m[0].length
			if (start + len <= plain.length) {
				subroutines[idx] = decryptPDFType1Cipher(plain.subarray(start, start + len), 4330, lenIV)
			}
		}
	}
	const charStrings = new Map<string, Uint8Array<ArrayBuffer>>()
	const csStart = plainText.indexOf('/CharStrings')
	if (csStart !== -1) {
		const csTail = plainText.slice(csStart)
		for (const m of csTail.matchAll(/\/([^\s/[\]{}()<>%]+)\s+(\d+)\s+(?:RD|-\|)\s/gu)) {
			const glyphName = m[1]
			const len = Number(m[2])
			const start = csStart + (m.index ?? 0) + m[0].length
			if (glyphName !== undefined && start + len <= plain.length) {
				charStrings.set(
					glyphName,
					decryptPDFType1Cipher(plain.subarray(start, start + len), 4330, lenIV),
				)
			}
		}
	}
	return { lenIV, fontMatrix, subroutines, charStrings, encoding }
}

/**
 * Extracts a TrueType or OpenType SFNT font's table offsets and `cmap` glyph mappings.
 *
 * @param sfnt - Bytes of an SFNT container
 * @returns The extracted font, or `undefined` when the table directory is truncated
 *
 * @example
 * ```ts
 * extractPDFTrueTypeFont(new Uint8Array(0)) // undefined
 * ```
 */
export function extractPDFTrueTypeFont(sfnt: Uint8Array): PDFTrueTypeFont | undefined {
	if (sfnt.length < 12) return undefined
	const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
	const numTables = dv.getUint16(4, false)
	if (12 + numTables * 16 > sfnt.length) return undefined
	const tables = new Map<string, readonly [offset: number, length: number]>()
	for (let i = 0; i < numTables; i += 1) {
		const rec = 12 + i * 16
		const tag = decodeLatin1(sfnt.subarray(rec, rec + 4))
		const off = dv.getUint32(rec + 8, false)
		const len = dv.getUint32(rec + 12, false)
		if (off + len <= sfnt.length) tables.set(tag, [off, len])
	}
	const head = tables.get('head')
	const unitsPerEm =
		head !== undefined && head[0] + 52 <= sfnt.length
			? dv.getUint16(head[0] + 18, false) || 1000
			: 1000
	const indexToLocFormat =
		head !== undefined && head[0] + 52 <= sfnt.length ? dv.getInt16(head[0] + 50, false) : 0
	const maxp = tables.get('maxp')
	const count =
		maxp !== undefined && maxp[0] + 6 <= sfnt.length ? dv.getUint16(maxp[0] + 4, false) : 0

	const unicodeToGid = new Map<number, number>()
	const codeToGid = new Map<number, number>()
	const cmap = tables.get('cmap')
	if (cmap !== undefined && cmap[0] + 4 <= sfnt.length) {
		const cmapOff = cmap[0]
		const numSub = dv.getUint16(cmapOff + 2, false)
		for (let i = 0; i < numSub && cmapOff + 4 + (i + 1) * 8 <= sfnt.length; i += 1) {
			const rec = cmapOff + 4 + i * 8
			const platformId = dv.getUint16(rec, false)
			const encodingId = dv.getUint16(rec + 2, false)
			const subOff = cmapOff + dv.getUint32(rec + 4, false)
			if (subOff + 6 > sfnt.length) continue
			const fmt = dv.getUint16(subOff, false)
			const isUnicode =
				platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10))
			const target = isUnicode ? unicodeToGid : codeToGid
			if (fmt === 0 && subOff + 262 <= sfnt.length) {
				for (let c = 0; c < 256; c += 1) {
					const gid = sfnt[subOff + 6 + c] ?? 0
					if (gid !== 0 && !target.has(c)) target.set(c, gid)
				}
			} else if (fmt === 4 && subOff + 14 <= sfnt.length) {
				const segCount = dv.getUint16(subOff + 6, false) >>> 1
				const endCodesOff = subOff + 14
				const startCodesOff = endCodesOff + segCount * 2 + 2
				const deltasOff = startCodesOff + segCount * 2
				const rangeOffsOff = deltasOff + segCount * 2
				if (rangeOffsOff + segCount * 2 <= sfnt.length) {
					for (let s = 0; s < segCount; s += 1) {
						const startCode = dv.getUint16(startCodesOff + s * 2, false)
						const endCode = dv.getUint16(endCodesOff + s * 2, false)
						const idDelta = dv.getInt16(deltasOff + s * 2, false)
						const rangeOff = dv.getUint16(rangeOffsOff + s * 2, false)
						if (startCode === 0xffff && endCode === 0xffff) break
						for (let c = startCode; c <= endCode; c += 1) {
							const ptr = rangeOffsOff + s * 2 + rangeOff + (c - startCode) * 2
							const rawGlyph =
								rangeOff !== 0 && ptr + 2 <= sfnt.length ? dv.getUint16(ptr, false) : 0
							const gid =
								rangeOff === 0
									? (c + idDelta) & 0xffff
									: rawGlyph === 0
										? 0
										: (rawGlyph + idDelta) & 0xffff
							if (gid !== 0 && !target.has(c)) target.set(c, gid)
						}
					}
				}
			} else if (fmt === 6 && subOff + 10 <= sfnt.length) {
				const firstCode = dv.getUint16(subOff + 6, false)
				const entryCount = dv.getUint16(subOff + 8, false)
				for (let k = 0; k < entryCount && subOff + 10 + k * 2 + 2 <= sfnt.length; k += 1) {
					const gid = dv.getUint16(subOff + 10 + k * 2, false)
					if (gid !== 0 && !target.has(firstCode + k)) target.set(firstCode + k, gid)
				}
			} else if (fmt === 12 && subOff + 16 <= sfnt.length) {
				const numGroups = dv.getUint32(subOff + 12, false)
				for (let g = 0; g < numGroups && subOff + 16 + (g + 1) * 12 <= sfnt.length; g += 1) {
					const base = subOff + 16 + g * 12
					const startChar = dv.getUint32(base, false)
					const endChar = dv.getUint32(base + 4, false)
					const startGid = dv.getUint32(base + 8, false)
					const span = Math.min(65_536, endChar - startChar)
					for (let k = 0; k <= span; k += 1) {
						if (!target.has(startChar + k)) target.set(startChar + k, startGid + k)
					}
				}
			}
		}
	}
	const cffTable = tables.get('CFF ')
	const cff =
		cffTable !== undefined
			? extractPDFCFFFont(sfnt.subarray(cffTable[0], cffTable[0] + cffTable[1]))
			: undefined

	return {
		sfnt: new Uint8Array(sfnt),
		unitsPerEm,
		indexToLocFormat,
		offsets: { glyf: tables.get('glyf')?.[0] ?? 0, loca: tables.get('loca')?.[0] ?? 0 },
		count,
		gids: { unicode: unicodeToGid, code: codeToGid },
		...(cff !== undefined ? { cff } : {}),
	}
}

/**
 * Extracts a composite font `/W` array into widths keyed by CID.
 *
 * @remarks
 * Reads both forms the array mixes: `c [w1 w2 ...]` gives consecutive CIDs from `c` their widths,
 * and `cFirst cLast w` gives every CID in the range one width, capped at 65 536 CIDs per range.
 *
 * @param value - Resolved `/W` array (mirrors PDF `/W`)
 * @returns Widths in 1/1000 em keyed by CID; empty when `value` is not an array
 *
 * @example
 * ```ts
 * extractPDFCIDWidths([1, [500, 600], 10, 12, 250]).get(2) // 600
 * ```
 */
export function extractPDFCIDWidths(value: PDFObject): ReadonlyMap<number, number> {
	if (!isArray(value)) return new Map()
	// A run of numbers ends at the next array or other non-number entry, or at the end of `/W`.
	const stops = [
		...value.flatMap((item, index) => (isFiniteNumber(item) ? [] : [index])),
		value.length,
	]
	return new Map(
		stops.flatMap((stop, position) => {
			const run = value.slice((stops[position - 1] ?? -1) + 1, stop).filter(isFiniteNumber)
			const ranges = Array.from({ length: Math.floor(run.length / 3) }, (_slot, index) => {
				const [first = 0, last = 0, width = 0] = run.slice(index * 3, index * 3 + 3)
				const count = Math.max(0, Math.floor(Math.min(first + 65_535, last) - first) + 1)
				return Array.from({ length: count }, (_cid, offset) => [first + offset, width] as const)
			}).flat()
			const next = value[stop]
			const start = run.length % 3 === 0 ? undefined : run.at(-1)
			const listed =
				isArray(next) && start !== undefined
					? next.flatMap((width, offset) =>
							isFiniteNumber(width) ? [[start + offset, width] as const] : [],
						)
					: []
			return [...ranges, ...listed]
		}),
	)
}

/**
 * Reads an object through a document, resolving an indirect reference.
 *
 * @param document - Document that resolves indirect references
 * @param value - Direct object, indirect reference, or `undefined`
 * @param signal - Optional abort signal cancelling the read
 * @returns The resolved object, or `null` for `undefined`, `null`, or a free entry
 *
 * @example
 * ```ts
 * await readPDFObject(document, { category: 'reference', id: 5, generation: 0 }) // the stream object 5 holds
 * ```
 */
export async function readPDFObject(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<PDFObject> {
	if (value === undefined || value === null) return null
	return isPDFReference(value) ? document.resolve(value, signal) : value
}

/**
 * Resolves a simple font's `/Encoding` into code-to-glyph-name and code-to-Unicode tables.
 *
 * @remarks
 * Starts from the named base encoding (`MacRomanEncoding`, `StandardEncoding`, or
 * `WinAnsiEncoding`), from `fallback` when the font names none, or from `WinAnsiEncoding` when
 * neither exists, which includes an `/Encoding` dictionary without `/BaseEncoding`. A
 * `/Differences` array then replaces the entries it names: a name with no Unicode mapping under
 * {@link parsePDFGlyphName} removes the code's mapping, and a name whose code falls outside
 * `0..255` is dropped.
 *
 * @param encoding - Resolved `/Encoding` name or dictionary, or `undefined`
 * @param fallback - Built-in code-to-glyph-name encoding of the embedded font program
 * @returns The code-to-name and code-to-Unicode tables
 *
 * @example
 * ```ts
 * const differences = new Map([['Differences', [65, { category: 'name', value: 'uni20AC' }]]])
 * resolvePDFFontEncoding(differences).unicodes.get(65) // 0x20AC
 * ```
 */
export function resolvePDFFontEncoding(
	encoding: PDFObject | undefined,
	fallback?: ReadonlyMap<number, string>,
): PDFFontEncoding {
	const baseEncoding = isPDFDictionary(encoding) ? encoding.get('BaseEncoding') : undefined
	const baseName = isPDFName(encoding)
		? encoding.value
		: isPDFName(baseEncoding)
			? baseEncoding.value
			: undefined
	const names: ReadonlyArray<readonly [code: number, name: string]> =
		baseName === 'StandardEncoding'
			? PDF_STANDARD_ENCODING_NAMES
			: baseName === 'MacRomanEncoding' || baseName === 'WinAnsiEncoding'
				? []
				: [...(fallback ?? [])]
	const table =
		baseName === 'MacRomanEncoding'
			? PDF_MACROMAN_UNICODE
			: baseName === 'WinAnsiEncoding' || (baseName === undefined && fallback === undefined)
				? PDF_WINANSI_UNICODE
				: []
	const differences = isPDFDictionary(encoding) ? encoding.get('Differences') : undefined
	const changes = isArray(differences) ? collectPDFDifferences(differences) : []
	const unicode: ReadonlyArray<readonly [code: number, point: number | undefined]> = [
		...table.flatMap((point, code) => (code < 256 ? [[code, point] as const] : [])),
		...names.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
		...changes.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
	]
	return {
		names: new Map([...names, ...changes]),
		unicodes: new Map(
			[...new Map(unicode)].flatMap(([code, point]) =>
				point === undefined ? [] : [[code, point] as const],
			),
		),
	}
}

/**
 * Reads the first embedded `/FontFile2`, `/FontFile3`, or `/FontFile` program a font descriptor names.
 *
 * @param document - Document that resolves and decodes the font file streams
 * @param descriptor - Resolved `/FontDescriptor` dictionary
 * @param load - Builds a font program from decoded font file bytes, throwing a `PDFError` with `UNSUPPORTED` for a format it cannot read
 * @param signal - Optional abort signal cancelling the reads
 * @returns The first program `load` accepts, or `undefined` when none does
 *
 * @example
 * ```ts
 * const program = await readPDFFontProgram(document, descriptor, (bytes) => new PDFFontProgram(bytes))
 * ```
 */
export async function readPDFFontProgram(
	document: PDFDocumentInterface,
	descriptor: PDFDictionary,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFFontProgramInterface | undefined> {
	for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
		const file = await readPDFObject(document, descriptor.get(key), signal)
		if (!isPDFStream(file)) continue
		const bytes = document.decode(file)
		try {
			return load(bytes)
		} catch (error) {
			if (!isPDFError(error) || error.code !== 'UNSUPPORTED') throw error
		}
	}
	return undefined
}

/**
 * Reads a font dictionary into its widths, encoding, `/ToUnicode` map, and embedded program.
 *
 * @remarks
 * A `/Type0` font reads its first descendant's `/DW`, `/W`, `/CIDToGIDMap`, and descriptor; any
 * other font reads `/FirstChar`, `/Widths`, `/Encoding` through {@link resolvePDFFontEncoding},
 * and the descriptor's `/MissingWidth`, with the Helvetica widths as the Standard-14 fallback.
 *
 * @param document - Document that resolves and decodes the font's objects
 * @param dictionary - Resolved font dictionary
 * @param load - Builds a font program from decoded font file bytes, as {@link readPDFFontProgram} calls it
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resolved font
 *
 * @example
 * ```ts
 * const font = await readPDFFont(document, dictionary, (bytes) => new PDFFontProgram(bytes))
 * font.composite // false
 * ```
 */
export async function readPDFFont(
	document: PDFDocumentInterface,
	dictionary: PDFDictionary,
	load: ((bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface) | undefined,
	signal?: AbortSignal,
): Promise<PDFResolvedFont> {
	const subtype = dictionary.get('Subtype')
	const toUnicodeObject = await readPDFObject(document, dictionary.get('ToUnicode'), signal)
	const toUnicode = isPDFStream(toUnicodeObject)
		? readPDFToUnicodeCMap(document.decode(toUnicodeObject))
		: undefined
	const mapping = toUnicode === undefined ? {} : { toUnicode }
	if (isPDFName(subtype) && subtype.value === 'Type0') {
		const descendants = await readPDFObject(document, dictionary.get('DescendantFonts'), signal)
		const descendant = isArray(descendants)
			? await readPDFObject(document, descendants[0], signal)
			: null
		if (!isPDFDictionary(descendant)) {
			return {
				composite: true,
				widths: { missing: 1000, codes: new Map() },
				...mapping,
				encoding: { names: new Map(), unicodes: new Map() },
			}
		}
		const missing = descendant.get('DW')
		const codes = extractPDFCIDWidths(await readPDFObject(document, descendant.get('W'), signal))
		const map =
			load !== undefined
				? await readPDFObject(document, descendant.get('CIDToGIDMap'), signal)
				: null
		const descriptor =
			load !== undefined
				? await readPDFObject(document, descendant.get('FontDescriptor'), signal)
				: null
		const program =
			load !== undefined && isPDFDictionary(descriptor)
				? await readPDFFontProgram(document, descriptor, load, signal)
				: undefined
		return {
			composite: true,
			widths: { missing: isFiniteNumber(missing) ? missing : 1000, codes },
			...mapping,
			encoding: { names: new Map(), unicodes: new Map() },
			...(isPDFStream(map) ? { cidToGID: document.decode(map) } : {}),
			...(program === undefined ? {} : { program }),
		}
	}
	const firstChar = dictionary.get('FirstChar')
	const first = isFiniteNumber(firstChar) ? firstChar : 0
	const widths = await readPDFObject(document, dictionary.get('Widths'), signal)
	const descriptor = await readPDFObject(document, dictionary.get('FontDescriptor'), signal)
	const program =
		load !== undefined && isPDFDictionary(descriptor)
			? await readPDFFontProgram(document, descriptor, load, signal)
			: undefined
	const encoding = await readPDFObject(document, dictionary.get('Encoding'), signal)
	const missingWidth = isPDFDictionary(descriptor) ? descriptor.get('MissingWidth') : undefined
	return {
		composite: false,
		widths: {
			missing: isFiniteNumber(missingWidth) ? missingWidth : 500,
			codes: new Map(
				isArray(widths)
					? widths.flatMap((width, index) =>
							isFiniteNumber(width) ? [[first + index, width] as const] : [],
						)
					: [],
			),
			standard: new Map(
				PDF_HELVETICA_WIDTHS.flatMap((width, code) => (code < 256 ? [[code, width] as const] : [])),
			),
		},
		...mapping,
		encoding: resolvePDFFontEncoding(encoding === null ? undefined : encoding, program?.encoding),
		...(program === undefined ? {} : { program }),
	}
}

/**
 * Reads a color space object, resolving the references an `/Indexed` or `/ICCBased` space holds.
 *
 * @param document - Document that resolves references and decodes lookup and profile streams
 * @param value - Color space name, array, or reference
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resolved space, with `rgb` for an unknown or absent value
 *
 * @example
 * ```ts
 * await readPDFColorSpace(document, { category: 'name', value: 'DeviceGray' }) // { category: 'gray' }
 * ```
 */
export async function readPDFColorSpace(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<PDFColorSpace> {
	const resolved = await readPDFObject(document, value, signal)
	if (isArray(resolved) && resolved.length > 0 && isPDFName(resolved[0])) {
		const head = resolved[0].value
		if (head === 'Indexed' || head === 'I') {
			const base = await readPDFColorSpace(document, resolved[1], signal)
			const hival = isFiniteNumber(resolved[2])
				? Math.max(0, Math.min(255, Math.floor(resolved[2])))
				: 255
			const lookup = await readPDFObject(document, resolved[3], signal)
			return {
				category: 'indexed',
				base,
				hival,
				lookup:
					lookup instanceof Uint8Array
						? new Uint8Array(lookup)
						: isPDFStream(lookup)
							? document.decode(lookup)
							: new Uint8Array(0),
			}
		}
		if (head === 'ICCBased') {
			const profile = await readPDFObject(document, resolved[1], signal)
			if (isPDFStream(profile)) {
				const channels = profile.dictionary.get('N')
				if (channels === 1) return { category: 'gray' }
				if (channels === 4) return { category: 'cmyk' }
				const alt = profile.dictionary.get('Alternate')
				if (alt !== undefined) return readPDFColorSpace(document, alt, signal)
				return { category: 'rgb' }
			}
		}
		if (head === 'Separation' || head === 'DeviceN') {
			const resolvedNames =
				head === 'DeviceN' ? await readPDFObject(document, resolved[1], signal) : resolved[1]
			const alternate = await readPDFColorSpace(document, resolved[2], signal)
			const rawTint = await readPDFObject(document, resolved[3], signal)
			if (rawTint === undefined || rawTint === null) return alternate
			const tintDict = isPDFStream(rawTint)
				? rawTint.dictionary
				: isPDFDictionary(rawTint)
					? rawTint
					: undefined
			const expandedPairs =
				tintDict === undefined
					? undefined
					: await Promise.all(
							(['Domain', 'Range', 'Size', 'C0', 'C1', 'Encode', 'Decode'] as const).map(
								async (key): Promise<readonly [string, PDFObject] | undefined> => {
									const entry = tintDict.get(key)
									return isPDFReference(entry)
										? [key, await readPDFObject(document, entry, signal)]
										: undefined
								},
							),
						)
			const expandedDict =
				tintDict === undefined
					? undefined
					: new Map<string, PDFObject>([
							...tintDict,
							...(expandedPairs ?? []).filter(
								(pair): pair is readonly [string, PDFObject] => pair !== undefined,
							),
						])
			const resolvedTint: PDFObject =
				expandedDict === undefined
					? rawTint
					: isPDFStream(rawTint)
						? { category: 'stream', dictionary: expandedDict, raw: rawTint.raw }
						: expandedDict
			const syntheticAlt: PDFObject =
				alternate.category === 'gray'
					? { category: 'name', value: 'DeviceGray' }
					: alternate.category === 'cmyk'
						? { category: 'name', value: 'DeviceCMYK' }
						: alternate.category === 'rgb'
							? { category: 'name', value: 'DeviceRGB' }
							: [
									{ category: 'name', value: 'Indexed' },
									{
										category: 'name',
										value:
											alternate.base.category === 'gray'
												? 'DeviceGray'
												: alternate.base.category === 'cmyk'
													? 'DeviceCMYK'
													: 'DeviceRGB',
									},
									alternate.hival,
									alternate.lookup,
								]
			return resolvePDFColorSpace(
				[resolved[0], resolvedNames ?? null, syntheticAlt, resolvedTint],
				(stream) => document.decode(stream),
			)
		}
	}
	return resolvePDFColorSpace(resolved, (stream) => document.decode(stream))
}

/**
 * Reads a resource sub-dictionary such as `/Font` or `/XObject` into its resolved entries.
 *
 * @param document - Document that resolves the sub-dictionary and each entry
 * @param value - Sub-dictionary or reference to one
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resource names with their resolved objects, in dictionary order; empty when `value` is no dictionary
 *
 * @example
 * ```ts
 * const fonts = await readPDFEntries(document, resources.get('Font'))
 * fonts[0]?.[0] // 'F1'
 * ```
 */
export async function readPDFEntries(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<ReadonlyArray<readonly [name: string, value: PDFObject]>> {
	const dictionary = await readPDFObject(document, value, signal)
	if (!isPDFDictionary(dictionary)) return []
	const entries: Array<readonly [name: string, value: PDFObject]> = []
	for (const [name, entry] of dictionary) {
		entries.push([name, await readPDFObject(document, entry, signal)])
	}
	return entries
}

/**
 * Reads the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names.
 *
 * @param document - Document that resolves and decodes the resources
 * @param resources - Resolved `/Resources` dictionary, or `undefined` for none
 * @param load - Builds a font program from decoded font file bytes, as {@link readPDFFontProgram} calls it
 * @param signal - Optional abort signal cancelling the reads
 * @returns The resource bundle; empty maps when `resources` is `undefined`
 *
 * @example
 * ```ts
 * const bundle = await readPDFResources(document, await page.resources(), (bytes) => new PDFFontProgram(bytes))
 * bundle.fonts.has('F1') // true
 * ```
 */
export async function readPDFResources(
	document: PDFDocumentInterface,
	resources: PDFDictionary | undefined,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFResourceBundle> {
	const fontEntries = await readPDFEntries(document, resources?.get('Font'), signal)
	const fonts: Array<readonly [name: string, font: PDFResolvedFont]> = []
	for (const [name, entry] of fontEntries) {
		if (isPDFDictionary(entry)) fonts.push([name, await readPDFFont(document, entry, load, signal)])
	}
	const xobjects = await readPDFEntries(document, resources?.get('XObject'), signal)
	const states = await readPDFEntries(document, resources?.get('ExtGState'), signal)
	const spaceEntries = await readPDFEntries(document, resources?.get('ColorSpace'), signal)
	const spaces: Array<readonly [name: string, space: PDFColorSpace]> = []
	for (const [name, entry] of spaceEntries) {
		spaces.push([name, await readPDFColorSpace(document, entry, signal)])
	}
	return {
		fonts: new Map(fonts),
		xobjects: new Map(
			xobjects.flatMap(([name, entry]) => (isPDFStream(entry) ? [[name, entry] as const] : [])),
		),
		states: new Map(
			states.flatMap(([name, entry]) => (isPDFDictionary(entry) ? [[name, entry] as const] : [])),
		),
		spaces: new Map(spaces),
	}
}

/**
 * Builds an async stream of `@orkestrel/image` RGB24 {@link Raster} strips from {@link PDFRasterStrip} windows.
 *
 * @param strips - Async iterable of rendered PDF raster strips
 * @returns Async generator yielding each strip as a `Raster` for streaming PNG encoding
 *
 * @example
 * ```ts
 * for await (const raster of buildPDFRasterStream(renderer.strips())) {
 *   raster.samples.length // width * height * 3
 * }
 * ```
 */
export async function* buildPDFRasterStream(
	strips: AsyncIterable<PDFRasterStrip>,
): AsyncGenerator<Raster<ArrayBuffer>, void, undefined> {
	for await (const strip of strips) {
		yield { width: strip.width, height: strip.height, samples: strip.pixels }
	}
}

/**
 * Adapts a rendered {@link PDFRasterResult} or {@link PDFRasterStrip} into an `@orkestrel/image` RGB24 {@link Raster} without copying pixel bytes.
 *
 * @param result - Rendered PDF page raster or strip window
 * @returns A `Raster<ArrayBuffer>` sharing `result.pixels` directly
 *
 * @example
 * ```ts
 * const raster = pdfRasterToRaster(await renderer.render())
 * ```
 */
export function pdfRasterToRaster(result: PDFRasterResult | PDFRasterStrip): Raster<ArrayBuffer> {
	return { width: result.width, height: result.height, samples: result.pixels }
}

/**
 * Computes a dual 32-bit FNV/Murmur fingerprint hex string for a byte buffer using bounded sampling past {@link PDF_WORKER_HASH_LIMIT}.
 *
 * @param bytes - Input byte buffer to fingerprint
 * @returns Colon-separated hexadecimal hash string
 *
 * @example
 * ```ts
 * typeof hashPDFBytes(new Uint8Array([1, 2, 3])) // 'string'
 * ```
 */
export function hashPDFBytes(bytes: Uint8Array): string {
	const hash = new Uint32Array([0x811c9dc5, 0x9e3779b9])
	const len = bytes.length
	if (len <= PDF_WORKER_HASH_LIMIT) {
		for (let i = 0; i < len; i += 1) {
			const b = bytes[i] ?? 0
			hash[0] = Math.imul((hash[0] ?? 0) ^ b, 0x01000193)
			hash[1] = Math.imul((hash[1] ?? 0) ^ (b + i), 0x85ebca6b)
		}
	} else {
		for (let i = 0; i < PDF_WORKER_HASH_WINDOW; i += 1) {
			const b = bytes[i] ?? 0
			hash[0] = Math.imul((hash[0] ?? 0) ^ b, 0x01000193)
			hash[1] = Math.imul((hash[1] ?? 0) ^ (b + i), 0x85ebca6b)
		}
		const midSpan = len - PDF_WORKER_HASH_WINDOW * 2
		const step = Math.max(1, Math.floor(midSpan / PDF_WORKER_HASH_STRIDES))
		for (let w = 0; w < PDF_WORKER_HASH_STRIDES; w += 1) {
			const base = PDF_WORKER_HASH_WINDOW + w * step
			for (
				let j = 0;
				j < PDF_WORKER_HASH_SAMPLE && base + j < len - PDF_WORKER_HASH_WINDOW;
				j += 1
			) {
				const b = bytes[base + j] ?? 0
				hash[0] = Math.imul((hash[0] ?? 0) ^ b, 0x01000193)
				hash[1] = Math.imul((hash[1] ?? 0) ^ (b + base + j), 0x85ebca6b)
			}
		}
		for (let i = len - PDF_WORKER_HASH_WINDOW; i < len; i += 1) {
			const b = bytes[i] ?? 0
			hash[0] = Math.imul((hash[0] ?? 0) ^ b, 0x01000193)
			hash[1] = Math.imul((hash[1] ?? 0) ^ (b + i), 0x85ebca6b)
		}
	}
	return `${(hash[0] ?? 0).toString(16)}:${(hash[1] ?? 0).toString(16)}`
}

/**
 * Checks whether two `Uint8Array` views hold identical length and byte values.
 *
 * @param left - First byte sequence
 * @param right - Second byte sequence
 * @returns True if both sequences contain the exact same bytes; false otherwise
 *
 * @example
 * ```ts
 * arePDFBytesEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 2)) // true
 * ```
 */
export function arePDFBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
	if (left === right) return true
	if (left.length !== right.length) return false
	for (let i = 0; i < left.length; i += 1) {
		if (left[i] !== right[i]) return false
	}
	return true
}

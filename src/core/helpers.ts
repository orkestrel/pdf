import type {
	PDFBox,
	PDFClipRegion,
	PDFCMapToken,
	PDFColorSpace,
	PDFContentStep,
	PDFContentToken,
	PDFContour,
	PDFDashStart,
	PDFDashedContour,
	PDFDecodedImage,
	PDFDecodeParms,
	PDFFillRule,
	PDFGrid,
	PDFGridOptions,
	PDFImageMask,
	PDFJPEGHuffmanTable,
	PDFLimits,
	PDFLimitsInput,
	PDFMatrix,
	PDFObject,
	PDFPoint,
	PDFRasterStrip,
	PDFResolvedFont,
	PDFResourceBundle,
	PDFScanState,
	PDFAnalysisState,
	PDFDict,
	PDFDocumentInterface,
	PDFFontEncoding,
	PDFFontProgramInterface,
	PDFPageAnalysis,
	PDFPageCategory,
	PDFPageMark,
	PDFPageProfile,
	PDFPageThresholds,
	PDFTextBlock,
	PDFTextGlyph,
	PDFTextLayoutOptions,
	PDFTextPage,
	PDFTextRun,
	PDFTextState,
} from './types.js'
import { decodeLatin1, decodeUTF8 } from '@orkestrel/codec'
import { isFiniteNumber, isRecord, isString } from '@orkestrel/contract'
import {
	PDF_CMAP_TOKEN,
	PDF_CRC32_TABLE,
	PDF_DEFAULT_GRID_ALIGN,
	PDF_DEFAULT_LIMITS,
	PDF_DEFAULT_STRIP_ROWS,
	PDF_GRID_PRESET_TOKENS,
	PDF_HELVETICA_WIDTHS,
	PDF_MACROMAN_UNICODE,
	PDF_MAX_CMAP_ENTRIES,
	PDF_MAX_GRAPHICS_DEPTH,
	PDF_PAGE_THRESHOLDS,
	PDF_PAINT_OPERATORS,
	PDF_PIECE_LIMIT,
	PDF_STANDARD_ENCODING_NAMES,
	PDF_TEXT_ASCENT,
	PDF_TEXT_DESCENT,
	PDF_TEXT_LAYOUT,
	PDF_WINANSI_UNICODE,
} from './constants.js'
import { PDFError, isPDFError } from './errors.js'
import {
	parsePDFCIDWidths,
	parsePDFColorSpace,
	parsePDFGlyphName,
	parsePDFToUnicodeCMap,
} from './parsers.js'
import {
	isPDFDict,
	isPDFName,
	isPDFNonNegativeInteger,
	isPDFPositiveInteger,
	isPDFPositiveNumber,
	isPDFRef,
	isPDFStream,
} from './validators.js'

/**
 * Quotes untrusted text as a JSON string truncated to 160 characters for safe diagnostic messages.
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
	const clipped = text.length > 160 ? `${text.slice(0, 157)}...` : text
	return JSON.stringify(clipped)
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
	if (!isPDFNonNegativeInteger(offset) || !isPDFNonNegativeInteger(length)) {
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
	if (isPDFNonNegativeInteger(size)) return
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
 * renderPDFRangeResponse(new Response(null, { status: 200 })) // 'status 200 and Content-Range "null"'
 * ```
 */
export function renderPDFRangeResponse(response: Response): string {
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
	try {
		return new Uint8Array(await response.arrayBuffer())
	} catch (error) {
		throw buildPDFSourceError(
			error,
			`The body of ${quotePDFFaultText(response.url)} could not be read.`,
			signal,
		)
	}
}

/**
 * Renders a received option value for a refusal message without serializing nested data.
 *
 * @param value - Value a caller supplied
 * @returns A quoted string, a primitive's text, or a short description of a composite value
 *
 * @example
 * ```ts
 * renderPDFReceivedValue('64') // '"64"'
 * renderPDFReceivedValue(Number.NaN) // 'NaN'
 * renderPDFReceivedValue([1]) // 'an array'
 * ```
 */
export function renderPDFReceivedValue(value: unknown): string {
	if (isString(value)) return quotePDFFaultText(value)
	if (value === null || typeof value !== 'object') {
		return typeof value === 'function' ? 'a function' : String(value)
	}
	return Array.isArray(value) ? 'an array' : 'an object'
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
			`The PDF limit ${path} must be a plain record of ${keys.join(', ')}; it received ${renderPDFReceivedValue(value)}.`,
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
 * resolvePDFLimit(undefined, 256, 'limits.hops', isPDFNonNegativeInteger, 'a non-negative integer') // 256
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
			`The PDF limit ${path} must be ${expected}; it received ${renderPDFReceivedValue(value)}.`,
			{ code: 'LIMIT', context: { path } },
		)
	}
	return value
}

/**
 * Merges limit overrides with {@link PDF_DEFAULT_LIMITS} after admitting the override record whole.
 *
 * @remarks
 * Refuses a value that is not a plain record, a key outside {@link PDFLimits}, and a cap of the wrong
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
export function resolvePDFLimits(limits?: PDFLimitsInput): PDFLimits {
	if (limits === undefined) return PDF_DEFAULT_LIMITS
	const defaults = PDF_DEFAULT_LIMITS
	checkPDFLimitGroup(limits, 'limits', Object.keys(defaults))
	const stream: unknown = limits.stream ?? {}
	const depth: unknown = limits.depth ?? {}
	checkPDFLimitGroup(stream, 'limits.stream', Object.keys(defaults.stream))
	checkPDFLimitGroup(depth, 'limits.depth', Object.keys(defaults.depth))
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
				isPDFNonNegativeInteger,
				'a non-negative integer',
			),
		}),
		hops: resolvePDFLimit(
			limits.hops,
			defaults.hops,
			'limits.hops',
			isPDFNonNegativeInteger,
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
			limits.extent,
			defaults.extent,
			'limits.extent',
			isPDFPositiveNumber,
			'a positive finite number',
		),
		objects: resolvePDFLimit(
			limits.objects,
			defaults.objects,
			'limits.objects',
			isPDFPositiveInteger,
			integer,
		),
		cache: resolvePDFLimit(
			limits.cache,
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
 * fitPDFGridSides(20, 25, 400, 0.8) // [18, 22]
 * ```
 */
export function fitPDFGridSides(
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
		? fitPDFGridSides(columns - 1, rows, budget, aspect, depth + 1)
		: fitPDFGridSides(columns, rows - 1, budget, aspect, depth + 1)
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
	if (!isFiniteNumber(widthPt) || widthPt <= 0 || !isFiniteNumber(heightPt) || heightPt <= 0) {
		throw new PDFError(`Invalid PDF page dimensions ${String(widthPt)}x${String(heightPt)}.`, {
			code: 'FORMAT',
			context: { widthPt, heightPt },
		})
	}
	const align = options?.align ?? PDF_DEFAULT_GRID_ALIGN
	if (!isPDFPositiveInteger(align)) {
		throw new PDFError(`Invalid grid align multiple ${String(align)}.`, {
			code: 'FORMAT',
			context: { align },
		})
	}
	if (options?.width !== undefined || options?.height !== undefined) {
		const rawW = options.width
		const rawH = options.height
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
	if (options?.dpi !== undefined) {
		if (!isFiniteNumber(options.dpi) || options.dpi <= 0) {
			throw new PDFError(`Invalid grid DPI ${String(options.dpi)}.`, { code: 'FORMAT' })
		}
		const width = snapPDFGridSide((widthPt * options.dpi) / 72, align)
		const height = snapPDFGridSide((heightPt * options.dpi) / 72, align)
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
	const budget = options?.tokens ?? PDF_GRID_PRESET_TOKENS[options?.preset ?? 'balanced']
	if (!isPDFPositiveInteger(budget)) {
		throw new PDFError(
			`Invalid grid tokens ${renderPDFReceivedValue(budget)}; expected a positive integer.`,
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
	const [cols, rows] = fitPDFGridSides(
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
	if (options?.align === undefined) {
		if (options?.width !== undefined && options?.height !== undefined) {
			if (
				!isFiniteNumber(options.width) ||
				options.width <= 0 ||
				!isFiniteNumber(options.height) ||
				options.height <= 0
			) {
				throw new PDFError('Render width and height must be positive finite numbers.', {
					code: 'FORMAT',
				})
			}
			return {
				width: Math.max(1, Math.round(options.width)),
				height: Math.max(1, Math.round(options.height)),
			}
		}
		if (options?.dpi !== undefined) {
			if (!isFiniteNumber(options.dpi) || options.dpi <= 0) {
				throw new PDFError(`Invalid render DPI ${String(options.dpi)}.`, { code: 'FORMAT' })
			}
			return {
				width: Math.max(1, Math.round((widthPt * options.dpi) / 72)),
				height: Math.max(1, Math.round((heightPt * options.dpi) / 72)),
			}
		}
	}
	const grid = computePDFGrid(widthPt, heightPt, options)
	return { width: grid.width, height: grid.height }
}

/**
 * Computes the IEEE 802.3 CRC-32 checksum over `bytes`.
 *
 * @param bytes - Input byte buffer
 * @param seed - Optional initial CRC state (default `0`)
 * @returns Unsigned 32-bit CRC checksum
 *
 * @example
 * ```ts
 * computePDFCRC32(new TextEncoder().encode('IEND')) // 0xAE426082
 * ```
 */
export function computePDFCRC32(bytes: Uint8Array, seed = 0): number {
	let crc = (seed ^ 0xffffffff) >>> 0
	for (let index = 0; index < bytes.length; index += 1) {
		crc = (PDF_CRC32_TABLE[(crc ^ (bytes[index] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8)
	}
	return (crc ^ 0xffffffff) >>> 0
}

/**
 * Builds one length-prefixed, CRC-32-authenticated PNG chunk.
 *
 * @param chunkType - Four-character ASCII chunk tag such as `'IHDR'` or `'IDAT'`
 * @param payload - Chunk data bytes
 * @returns Complete PNG chunk byte array
 *
 * @example
 * ```ts
 * buildPDFPNGChunk('IEND', new Uint8Array(0)).length // 12
 * ```
 */
export function buildPDFPNGChunk(chunkType: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(12 + payload.length)
	const view = new DataView(out.buffer)
	view.setUint32(0, payload.length, false)
	for (let index = 0; index < 4; index += 1) {
		out[4 + index] = chunkType.charCodeAt(index)
	}
	out.set(payload, 8)
	view.setUint32(8 + payload.length, computePDFCRC32(out.subarray(4, 8 + payload.length)), false)
	return out
}

/**
 * Encodes RGB24 pixel data or streamed RGB24 strips into a valid color-type-2 PNG byte buffer.
 *
 * @param width - Image width in pixels
 * @param height - Image height in pixels
 * @param pixels - Flat RGB24 pixel buffer (`width * height * 3`) or iterable of {@link PDFRasterStrip} windows
 * @param signal - Optional abort signal cancelling encoding
 * @returns Complete PNG byte buffer
 * @throws {@link PDFError} With `FORMAT` on invalid dimensions/buffer length, or `ABORT` when cancelled
 *
 * @example
 * ```ts
 * const png = await encodePDFPNG(1, 1, new Uint8Array([255, 0, 0]))
 * png.slice(0, 4) // Uint8Array [137, 80, 78, 71]
 * ```
 */
export async function encodePDFPNG(
	width: number,
	height: number,
	pixels: Uint8Array | Iterable<PDFRasterStrip> | AsyncIterable<PDFRasterStrip>,
	signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
	checkPDFSignal(signal, 'Encoding PNG')
	if (!isPDFPositiveInteger(width) || !isPDFPositiveInteger(height)) {
		throw new PDFError(`Invalid PNG dimensions ${String(width)}x${String(height)}.`, {
			code: 'FORMAT',
			context: { width, height },
		})
	}
	const stride = width * 3
	if (pixels instanceof Uint8Array && pixels.length !== stride * height) {
		throw new PDFError(
			`PNG RGB24 input length ${pixels.length} does not match ${width}x${height}x3 (${stride * height}).`,
			{ code: 'FORMAT', context: { length: pixels.length, expected: stride * height } },
		)
	}
	const ihdr = new Uint8Array(13)
	const ihdrView = new DataView(ihdr.buffer)
	ihdrView.setUint32(0, width, false)
	ihdrView.setUint32(4, height, false)
	ihdr[8] = 8
	ihdr[9] = 2

	const compressed = new CompressionStream('deflate')
	const writer = compressed.writable.getWriter()
	const readTask = new Response(compressed.readable).arrayBuffer()

	if (pixels instanceof Uint8Array) {
		const stripRows = PDF_DEFAULT_STRIP_ROWS
		for (let y = 0; y < height; y += stripRows) {
			checkPDFSignal(signal, 'Encoding PNG')
			const rows = Math.min(stripRows, height - y)
			const raw = new Uint8Array(rows * (1 + stride))
			for (let r = 0; r < rows; r += 1) {
				raw[r * (1 + stride)] = 0
				raw.set(pixels.subarray((y + r) * stride, (y + r + 1) * stride), r * (1 + stride) + 1)
			}
			await writer.write(raw)
		}
	} else {
		for await (const strip of pixels) {
			checkPDFSignal(signal, 'Encoding PNG')
			if (strip.width !== width || strip.pixels.length !== strip.height * stride) {
				throw new PDFError('PNG strip dimensions do not match target image width.', {
					code: 'FORMAT',
				})
			}
			const raw = new Uint8Array(strip.height * (1 + stride))
			for (let r = 0; r < strip.height; r += 1) {
				raw[r * (1 + stride)] = 0
				raw.set(strip.pixels.subarray(r * stride, (r + 1) * stride), r * (1 + stride) + 1)
			}
			await writer.write(raw)
		}
	}
	await writer.close()
	const idatPayload = new Uint8Array(await readTask)
	const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
	const ihdrChunk = buildPDFPNGChunk('IHDR', ihdr)
	const idatChunk = buildPDFPNGChunk('IDAT', idatPayload)
	const iendChunk = buildPDFPNGChunk('IEND', new Uint8Array(0))
	const total = sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
	const out = new Uint8Array(total)
	out.set(sig, 0)
	out.set(ihdrChunk, sig.length)
	out.set(idatChunk, sig.length + ihdrChunk.length)
	out.set(iendChunk, sig.length + ihdrChunk.length + idatChunk.length)
	return out
}

/**
 * Parses PDF whitespace and `%` comment runs starting at `offset`.
 *
 * @param bytes - Source byte buffer
 * @param offset - Starting byte offset
 * @returns Byte offset of the first non-whitespace, non-comment byte
 *
 * @example
 * ```ts
 * skipPDFTrivia(new TextEncoder().encode('  % c\n42'), 0) // 6
 * ```
 */
export function skipPDFTrivia(bytes: Uint8Array, offset: number): number {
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
 * Parses a PDF `/Name` token starting at its leading `/` byte.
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
 * Parses an unsigned big-endian integer of `width` bytes (`0 <= width <= 6`) from `bytes`.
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
 * Parses a single hexadecimal digit byte into its 0..15 nibble value.
 *
 * @param byte - ASCII byte code
 * @returns Nibble value `0..15`, or `undefined` when not a hexadecimal digit
 *
 * @example
 * ```ts
 * parsePDFHexDigit(65) // 10
 * parsePDFHexDigit(71) // undefined
 * ```
 */
export function parsePDFHexDigit(byte: number): number | undefined {
	if (byte >= 48 && byte <= 57) return byte - 48
	if (byte >= 65 && byte <= 70) return byte - 55
	if (byte >= 97 && byte <= 102) return byte - 87
	return undefined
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
	if (token.category === 'number') return { ...state, numbers: [...state.numbers, token.value] }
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
	if (token.value === 'q') return { ...cleared, stack: [...state.stack, state.ctm] }
	if (token.value === 'Q') {
		return { ...cleared, ctm: state.stack.at(-1) ?? state.ctm, stack: state.stack.slice(0, -1) }
	}
	if (token.value === 'cm' && state.numbers.length >= 6) {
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
	if (token.value === 'Do' && state.last !== undefined) {
		return { ...cleared, count: state.count + 1, name: state.last, drawn: state.ctm }
	}
	return cleared
}

/**
 * Reads up to 24 least-significant-bit-first bits from a deflate stream, zero-padding past its end.
 *
 * @param bytes - Deflate byte buffer
 * @param position - Bit offset of the first bit to read
 * @param count - Number of bits to read (`0..24`)
 * @returns Unsigned integer holding the bits, first bit least significant
 *
 * @example
 * ```ts
 * peekPDFInflateBits(new Uint8Array([0b10110101]), 0, 3) // 5
 * ```
 */
export function peekPDFInflateBits(bytes: Uint8Array, position: number, count: number): number {
	const index = Math.floor(position / 8)
	const word =
		((bytes[index] ?? 0) |
			((bytes[index + 1] ?? 0) << 8) |
			((bytes[index + 2] ?? 0) << 16) |
			((bytes[index + 3] ?? 0) << 24)) >>>
		0
	return (word >>> (position % 8)) & ((1 << count) - 1)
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
 * computePDFCFFSubrBias(1239) // 107
 * computePDFCFFSubrBias(1240) // 1131
 * ```
 */
export function computePDFCFFSubrBias(count: number): number {
	return count < 1240 ? 107 : count < 33_900 ? 1131 : 32_768
}

/**
 * Builds a JPEG canonical Huffman lookup table from per-length code counts and symbol values.
 *
 * @param counts - Number of codes of each bit length `1..16`
 * @param values - Symbols in code order
 * @returns The table with its 8-bit fast lookup, code list, and per-length decode bounds
 *
 * @example
 * ```ts
 * const table = buildPDFJPEGHuffmanTable(Uint8Array.of(0, 1), Uint8Array.of(7))
 * table.fast[0b00] // 114
 * ```
 */
export function buildPDFJPEGHuffmanTable(
	counts: Uint8Array,
	values: Uint8Array,
): PDFJPEGHuffmanTable {
	const fast = new Int32Array(256)
	fast.fill(-1)
	const maxCode = new Int32Array(17)
	maxCode.fill(-1)
	const valOffset = new Int32Array(17)
	const codes: number[] = []
	let code = 0
	let valIdx = 0
	for (let bits = 1; bits <= 16; bits += 1) {
		const cnt = counts[bits - 1] ?? 0
		valOffset[bits] = valIdx - code
		if (cnt > 0) {
			maxCode[bits] = code + cnt - 1
			for (let k = 0; k < cnt; k += 1) {
				const sym = values[valIdx + k] ?? 0
				codes.push(code + k)
				if (bits <= 8) {
					const pad = 8 - bits
					const base = (code + k) << pad
					const span = 1 << pad
					for (let s = 0; s < span; s += 1) {
						fast[base | s] = (sym << 4) | bits
					}
				}
			}
			code += cnt
			valIdx += cnt
		}
		code <<= 1
	}
	return {
		fast,
		codes,
		values: new Uint8Array(values),
		maxCode,
		valOffset,
	}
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
 * resolvePDFDashStart([3, 2], 4) // { index: 1, remaining: 1 }
 * ```
 */
export function resolvePDFDashStart(pattern: readonly number[], dashPhase: number): PDFDashStart {
	const total = pattern.reduce((sum, value) => sum + Math.max(0, value), 0)
	const fallback: PDFDashStart = { index: 0, remaining: Math.max(1e-4, pattern[0] ?? 1) }
	if (!(total > 0)) return fallback
	const phase = ((dashPhase % total) + total) % total
	let consumed = 0
	for (let index = 0; index < pattern.length; index += 1) {
		const length = Math.max(0, pattern[index] ?? 0)
		const left = phase - consumed
		if (left < length) return { index, remaining: length - left }
		consumed += length
	}
	return fallback
}

/**
 * Extends a JPEG coefficient magnitude of `bits` bits into its signed value.
 *
 * @param value - Unsigned magnitude read from the scan
 * @param bits - Number of bits the magnitude holds (`0..15`)
 * @returns The signed coefficient: `value` when its top bit is set, otherwise `value - (2^bits - 1)`
 *
 * @example
 * ```ts
 * extendPDFJPEGValue(0b01, 2) // -2
 * extendPDFJPEGValue(0b10, 2) // 2
 * ```
 */
export function extendPDFJPEGValue(value: number, bits: number): number {
	if (bits === 0) return 0
	const threshold = 1 << (bits - 1)
	return value < threshold ? value + (-1 << bits) + 1 : value
}

/**
 * Builds an RFC 1951 canonical Huffman lookup table from symbol bit lengths.
 *
 * @param lengths - Bit length of each symbol, `0` for an unused symbol
 * @returns Table indexed by the next bits of the stream, each entry `(symbol << 4) | bitLength`
 * @throws {@link PDFError} With `FORMAT` when more codes claim a bit length than it can hold
 *
 * @example
 * ```ts
 * buildPDFInflateTable([1, 1])[0] // 1 (symbol 0, one bit)
 * ```
 */
export function buildPDFInflateTable(lengths: ArrayLike<number>): Int32Array {
	const sizes = Array.from(lengths)
	const counts = Array.from({ length: 16 }, (_, bits) =>
		bits === 0 ? 0 : sizes.filter((size) => size === bits).length,
	)
	const firsts = new Int32Array(16)
	for (let bits = 2; bits < 16; bits += 1) {
		firsts[bits] = ((firsts[bits - 1] ?? 0) + (counts[bits - 1] ?? 0)) << 1
	}
	const crowded = counts.findIndex(
		(count, bits) => count > 0 && (firsts[bits] ?? 0) + count > 1 << bits,
	)
	if (crowded !== -1) {
		throw new PDFError(
			`Deflate Huffman table oversubscribed at bit length ${crowded} (${counts[crowded] ?? 0} codes).`,
			{ code: 'FORMAT', context: { length: crowded, count: counts[crowded] ?? 0 } },
		)
	}
	const order = sizes
		.flatMap((size, symbol) => (size > 0 ? [symbol] : []))
		.sort((left, right) => (sizes[left] ?? 0) - (sizes[right] ?? 0))
	const table = new Int32Array(1 << Math.max(1, ...sizes))
	for (let rank = 0; rank < order.length; rank += 1) {
		const symbol = order[rank] ?? 0
		const bits = sizes[symbol] ?? 0
		const code =
			(firsts[bits] ?? 0) + rank - counts.slice(0, bits).reduce((sum, count) => sum + count, 0)
		const pairs = ((code & 0xaaaa) >>> 1) | ((code & 0x5555) << 1)
		const nibbles = ((pairs & 0xcccc) >>> 2) | ((pairs & 0x3333) << 2)
		const octets = ((nibbles & 0xf0f0) >>> 4) | ((nibbles & 0x0f0f) << 4)
		const reversed = (((octets & 0xff00) >>> 8) | ((octets & 0x00ff) << 8)) >>> (16 - bits)
		for (let slot = reversed; slot < table.length; slot += 1 << bits) {
			table[slot] = (symbol << 4) | bits
		}
	}
	return table
}

/**
 * Grows an inflate output buffer so `need` more bytes fit after `length`, without exceeding `limit`.
 *
 * @param output - Current output buffer
 * @param length - Number of bytes written into `output`
 * @param need - Number of bytes about to be written
 * @param limit - Largest buffer size allowed
 * @returns `output` itself when it already fits, otherwise a larger copy holding the written bytes
 *
 * @example
 * ```ts
 * growPDFInflateOutput(new Uint8Array(4), 4, 1, 1024).length // 64
 * ```
 */
export function growPDFInflateOutput(
	output: Uint8Array<ArrayBuffer>,
	length: number,
	need: number,
	limit: number,
): Uint8Array<ArrayBuffer> {
	if (length + need <= output.length) return output
	const target = Math.min(limit, Math.max(output.length * 2, length + need, 64))
	const grown = new Uint8Array(target)
	grown.set(output.subarray(0, length))
	return grown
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
 * resolvePDFCIDGlyphId({ ...font, cidToGid: Uint8Array.of(0, 0, 0, 7) }, 1) // 7
 * ```
 */
export function resolvePDFCIDGlyphId(font: PDFResolvedFont, code: number): number {
	return font.cidToGid !== undefined
		? ((font.cidToGid[code * 2] ?? 0) << 8) | (font.cidToGid[code * 2 + 1] ?? 0)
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
 * @param parms - Predictor geometry from `/DecodeParms`; each of `colors`, `bitsPerComponent`, and `columns` defaults to the PDF default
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
	parms?: PDFDecodeParms,
): Uint8Array<ArrayBuffer> {
	const colors = parms?.colors ?? 1
	const bpc = parms?.bitsPerComponent ?? 8
	const columns = parms?.columns ?? 1
	if (
		!isPDFPositiveInteger(colors) ||
		!isPDFPositiveInteger(bpc) ||
		!isPDFPositiveInteger(columns)
	) {
		throw new PDFError('Invalid PNG predictor /DecodeParms geometry.', { code: 'FORMAT' })
	}
	const bpp = Math.max(1, Math.ceil((colors * bpc) / 8))
	const rowBytes = Math.ceil((colors * bpc * columns) / 8)
	const stride = 1 + rowBytes
	const rows = Math.floor(bytes.length / stride)
	const out = new Uint8Array(rows * rowBytes)
	for (let y = 0; y < rows; y += 1) {
		const filterType = bytes[y * stride] ?? 0
		if (filterType > 4) {
			throw new PDFError(`Invalid PNG row predictor type ${filterType} at row ${y}.`, {
				code: 'FORMAT',
				context: { filterType, row: y },
			})
		}
		const src = y * stride + 1
		const dst = y * rowBytes
		for (let x = 0; x < rowBytes; x += 1) {
			const raw = bytes[src + x] ?? 0
			const a = x >= bpp ? (out[dst + x - bpp] ?? 0) : 0
			const b = y > 0 ? (out[dst - rowBytes + x] ?? 0) : 0
			const c = y > 0 && x >= bpp ? (out[dst - rowBytes + x - bpp] ?? 0) : 0
			if (filterType === 0) {
				out[dst + x] = raw
			} else if (filterType === 1) {
				out[dst + x] = (raw + a) & 0xff
			} else if (filterType === 2) {
				out[dst + x] = (raw + b) & 0xff
			} else if (filterType === 3) {
				out[dst + x] = (raw + ((a + b) >> 1)) & 0xff
			} else {
				const p = a + b - c
				const pa = Math.abs(p - a)
				const pb = Math.abs(p - b)
				const pc = Math.abs(p - c)
				const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
				out[dst + x] = (raw + pr) & 0xff
			}
		}
	}
	return out
}

/**
 * Reverses TIFF Predictor 2 horizontal differencing on decoded stream bytes.
 *
 * @param bytes - Differenced rows
 * @param parms - Predictor geometry from `/DecodeParms`; each of `colors`, `bitsPerComponent`, and `columns` defaults to the PDF default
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
	parms?: PDFDecodeParms,
): Uint8Array<ArrayBuffer> {
	const colors = parms?.colors ?? 1
	const bpc = parms?.bitsPerComponent ?? 8
	const columns = parms?.columns ?? 1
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
 * validatePDFBox([0, 0, 612, 792], 14_400) // [0, 0, 612, 792]
 * ```
 */
export function validatePDFBox(box: PDFBox, maxExtent: number): PDFBox {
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
 * popPDFNumbers([{ category: 'number', value: 1 }, { category: 'number', value: 2 }], 2) // [1, 2]
 * ```
 */
export function popPDFNumbers(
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
 * Reads the final content stream operand as a number.
 *
 * @param operands - Operand tokens collected before an operator
 * @returns The last operand's value, or `undefined` when there is none or it is not a number
 *
 * @example
 * ```ts
 * readPDFLastNumber([{ category: 'number', value: 4 }]) // 4
 * ```
 */
export function readPDFLastNumber(operands: readonly PDFContentToken[]): number | undefined {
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
	closed: boolean,
): readonly PDFDashedContour[] {
	const pattern = dashArray.length % 2 === 1 ? [...dashArray, ...dashArray] : dashArray
	const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
	if (cycle <= 1e-4) return contours.map((poly) => ({ poly, closed }))
	const startDash = resolvePDFDashStart(pattern, dashPhase)
	const result: PDFDashedContour[] = []
	for (const poly of contours) {
		if (poly.length < 2) continue
		const first = poly[0]
		// Appends only drawn points; `from` marks where the dash in progress begins.
		const trail: PDFPoint[] = first !== undefined && startDash.index % 2 === 0 ? [first] : []
		let state = { index: startDash.index, remaining: startDash.remaining, from: 0 }
		const segCount = closed ? poly.length : poly.length - 1
		for (let i = 0; i < segCount; i += 1) {
			const a = poly[i]
			const b = poly[(i + 1) % poly.length]
			if (a === undefined || b === undefined) continue
			const segLen = Math.hypot(b[0] - a[0], b[1] - a[1])
			if (segLen < 1e-5) continue
			let pos = 0
			let steps = 0
			for (let at = pos; at < segLen - 1e-5 && steps < 10_000; at = pos) {
				const drawing = state.index % 2 === 0
				const stepLen = Math.min(state.remaining, segLen - at)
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
				const remaining = state.remaining - stepLen
				if (remaining > 1e-5) {
					state = { ...state, remaining }
					continue
				}
				if (drawing && trail.length - state.from >= 2) {
					result.push({ poly: trail.slice(state.from), closed: false })
				}
				const index = (state.index + 1) % pattern.length
				state = { index, remaining: Math.max(1e-4, pattern[index] ?? 1), from: trail.length }
			}
		}
		if (state.index % 2 === 0 && trail.length - state.from >= 2) {
			result.push({ poly: trail.slice(state.from), closed: false })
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
): void {
	const crossings: Array<readonly [x: number, dir: number]> = []
	for (const poly of contours) {
		if (poly.length < 3) continue
		for (let i = 0; i < poly.length; i += 1) {
			const p1 = poly[i]
			const p2 = poly[(i + 1) % poly.length]
			if (p1 === undefined || p2 === undefined) continue
			const y1 = p1[1]
			const y2 = p2[1]
			if ((y1 <= scanY && y2 > scanY) || (y2 <= scanY && y1 > scanY)) {
				crossings.push([p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1), y2 > y1 ? 1 : -1])
			}
		}
	}
	if (crossings.length < 2) return
	crossings.sort((a, b) => a[0] - b[0])
	const spans: Array<readonly [x0: number, x1: number]> = []
	let winding = 0
	for (let i = 0; i + 1 < crossings.length; i += evenOdd ? 2 : 1) {
		winding += crossings[i]?.[1] ?? 0
		if (!evenOdd && winding === 0) continue
		spans.push([crossings[i]?.[0] ?? 0, crossings[i + 1]?.[0] ?? 0])
	}
	for (const span of spans) {
		const x0 = Math.max(0, span[0])
		const x1 = Math.min(width, span[1])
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
 * readPDFTrueTypeCoords(sfnt, new DataView(sfnt.buffer), [2 | 16], 0, 2, 16, 0.5)[0][0] // 2.5
 * ```
 */
export function readPDFTrueTypeCoords(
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
 * Runs an 8x8 JPEG inverse discrete cosine transform over quantized DCT coefficients.
 *
 * @param coeffs - 64 quantized coefficients in row-major order
 * @param quant - 64 quantization table entries in the same order
 * @returns 64 level-shifted samples clamped to `0..255` in row-major order
 *
 * @example
 * ```ts
 * computePDFJPEGIDCTBlock(new Int16Array(64), new Int32Array(64).fill(1))[0] // 128
 * ```
 */
export function computePDFJPEGIDCTBlock(
	coeffs: Int16Array,
	quant: Int32Array,
): Uint8Array<ArrayBuffer> {
	const tmp = new Float64Array(64)
	const block = new Uint8Array(64)
	for (let x = 0; x < 8; x += 1) {
		const s0 = (coeffs[x] ?? 0) * (quant[x] ?? 1)
		const s1 = (coeffs[8 + x] ?? 0) * (quant[8 + x] ?? 1)
		const s2 = (coeffs[16 + x] ?? 0) * (quant[16 + x] ?? 1)
		const s3 = (coeffs[24 + x] ?? 0) * (quant[24 + x] ?? 1)
		const s4 = (coeffs[32 + x] ?? 0) * (quant[32 + x] ?? 1)
		const s5 = (coeffs[40 + x] ?? 0) * (quant[40 + x] ?? 1)
		const s6 = (coeffs[48 + x] ?? 0) * (quant[48 + x] ?? 1)
		const s7 = (coeffs[56 + x] ?? 0) * (quant[56 + x] ?? 1)
		if (s1 === 0 && s2 === 0 && s3 === 0 && s4 === 0 && s5 === 0 && s6 === 0 && s7 === 0) {
			const dc = s0 * 0.3535533905932738
			for (let y = 0; y < 8; y += 1) tmp[y * 8 + x] = dc
			continue
		}
		for (let y = 0; y < 8; y += 1) {
			const angleBase = ((2 * y + 1) * Math.PI) / 16
			tmp[y * 8 + x] =
				s0 * 0.3535533905932738 +
				0.5 *
					(s1 * Math.cos(angleBase) +
						s2 * Math.cos(2 * angleBase) +
						s3 * Math.cos(3 * angleBase) +
						s4 * Math.cos(4 * angleBase) +
						s5 * Math.cos(5 * angleBase) +
						s6 * Math.cos(6 * angleBase) +
						s7 * Math.cos(7 * angleBase))
		}
	}
	for (let y = 0; y < 8; y += 1) {
		const rowOff = y * 8
		const t0 = tmp[rowOff] ?? 0
		const t1 = tmp[rowOff + 1] ?? 0
		const t2 = tmp[rowOff + 2] ?? 0
		const t3 = tmp[rowOff + 3] ?? 0
		const t4 = tmp[rowOff + 4] ?? 0
		const t5 = tmp[rowOff + 5] ?? 0
		const t6 = tmp[rowOff + 6] ?? 0
		const t7 = tmp[rowOff + 7] ?? 0
		for (let x = 0; x < 8; x += 1) {
			const angleBase = ((2 * x + 1) * Math.PI) / 16
			const val =
				t0 * 0.3535533905932738 +
				0.5 *
					(t1 * Math.cos(angleBase) +
						t2 * Math.cos(2 * angleBase) +
						t3 * Math.cos(3 * angleBase) +
						t4 * Math.cos(4 * angleBase) +
						t5 * Math.cos(5 * angleBase) +
						t6 * Math.cos(6 * angleBase) +
						t7 * Math.cos(7 * angleBase))
			block[rowOff + x] = Math.max(0, Math.min(255, Math.round(val + 128)))
		}
	}
	return block
}

/**
 * Picks the near and far chroma plane rows an output row blends for upsampling.
 *
 * @param y - Output row
 * @param scaleY - Chroma plane height divided by luma plane height
 * @param planeH - Chroma plane height in rows
 * @returns The nearest row and the neighboring row to blend with; both equal when no blend applies
 *
 * @example
 * ```ts
 * computePDFChromaRowPair(3, 0.5, 8) // [1, 2]
 * ```
 */
export function computePDFChromaRowPair(
	y: number,
	scaleY: number,
	planeH: number,
): readonly [nearRow: number, farRow: number] {
	if (scaleY >= 1) {
		const row = Math.min(planeH - 1, Math.floor(y))
		return [row, row]
	}
	if (scaleY === 0.5) {
		const near = Math.min(planeH - 1, y >> 1)
		const far = y === 0 ? 0 : y % 2 === 0 ? Math.max(0, near - 1) : Math.min(planeH - 1, near + 1)
		return [near, far]
	}
	const row = Math.min(planeH - 1, Math.floor(y * scaleY))
	return [row, row]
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
 * convertPDFColorToRGB({ category: 'gray' }, [0.5]) // [128, 128, 128]
 * ```
 */
export function convertPDFColorToRGB(
	space: PDFColorSpace,
	values: readonly number[],
): readonly [number, number, number] {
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
		const compCount = space.base.category === 'gray' ? 1 : space.base.category === 'cmyk' ? 4 : 3
		const baseOffset = idx * compCount
		const baseValues: number[] = []
		for (let c = 0; c < compCount; c += 1) {
			baseValues.push((space.lookup[baseOffset + c] ?? 0) / 255)
		}
		return convertPDFColorToRGB(space.base, baseValues)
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
 * buildPDFClipRegion([[[0, 0], [10, 0], [10, 5], [0, 5]]], 'nonzero')?.rect // [0, 0, 10, 5]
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
	return { contours, rule, bounds, ...(isAxisRect ? { rect: bounds } : {}) }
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
	const compCount = isMask
		? 1
		: space.category === 'gray' || space.category === 'indexed'
			? 1
			: space.category === 'cmyk'
				? 4
				: 3
	const pixelCount = width * height
	const rgb = new Uint8Array(pixelCount * 3)
	const needsAlpha = isMask || maskColorRange !== undefined || smask !== undefined
	const alpha = needsAlpha ? new Uint8Array(pixelCount).fill(255) : undefined
	const rowBits = width * compCount * bpc
	const rowBytes = Math.ceil(rowBits / 8)
	const maxSampleVal = bpc === 16 ? 65_535 : (1 << bpc) - 1
	const sampleMask = (1 << bpc) - 1
	const perByte = bpc < 8 ? 8 / bpc : 1

	for (let y = 0; y < height; y += 1) {
		const rowStart = y * rowBytes
		for (let x = 0; x < width; x += 1) {
			const pixIdx = y * width + x
			const rawComps: number[] = []
			const normComps: number[] = []
			for (let c = 0; c < compCount; c += 1) {
				const sampleIdx = x * compCount + c
				const rawVal =
					bpc === 8
						? (rawSamples[rowStart + sampleIdx] ?? 0)
						: bpc === 16
							? ((rawSamples[rowStart + sampleIdx * 2] ?? 0) << 8) |
								(rawSamples[rowStart + sampleIdx * 2 + 1] ?? 0)
							: ((rawSamples[rowStart + Math.floor(sampleIdx / perByte)] ?? 0) >>>
									((perByte - 1 - (sampleIdx % perByte)) * bpc)) &
								sampleMask
				rawComps.push(rawVal)
				const dMin = decode?.[c * 2] ?? 0
				const dMax = decode?.[c * 2 + 1] ?? (space.category === 'indexed' ? (1 << bpc) - 1 : 1)
				const mapped =
					space.category === 'indexed'
						? dMin + (rawVal / maxSampleVal) * (dMax - dMin)
						: dMin + (rawVal / maxSampleVal) * (dMax - dMin)
				normComps.push(mapped)
			}
			if (isMask) {
				const painted = (normComps[0] ?? 0) < 0.5
				rgb[pixIdx * 3] = maskFillRgb[0]
				rgb[pixIdx * 3 + 1] = maskFillRgb[1]
				rgb[pixIdx * 3 + 2] = maskFillRgb[2]
				if (alpha !== undefined) alpha[pixIdx] = painted ? 255 : 0
			} else {
				const [r, g, b] = convertPDFColorToRGB(space, normComps)
				rgb[pixIdx * 3] = r
				rgb[pixIdx * 3 + 1] = g
				rgb[pixIdx * 3 + 2] = b
				if (alpha !== undefined && maskColorRange !== undefined) {
					const masked = rawComps.every((val, idx) => {
						const lo = maskColorRange[idx * 2] ?? 0
						const hi = maskColorRange[idx * 2 + 1] ?? -1
						return val >= lo && val <= hi
					})
					if (masked) alpha[pixIdx] = 0
				}
			}
		}
	}
	if (alpha !== undefined && smask !== undefined) {
		for (let y = 0; y < height; y += 1) {
			const sy = Math.min(smask.height - 1, Math.floor((y * smask.height) / height))
			for (let x = 0; x < width; x += 1) {
				const sx = Math.min(smask.width - 1, Math.floor((x * smask.width) / width))
				const maskVal = smask.samples[sy * smask.width + sx] ?? 255
				const effAlpha = smask.binaryMask === true ? (maskVal > 0 ? 255 : 0) : maskVal
				const idx = y * width + x
				alpha[idx] = Math.round(((alpha[idx] ?? 255) * effAlpha) / 255)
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
 * @param closed - If `true`, joins each polyline end to its start; if `false`, leaves its ends open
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
	closed: boolean,
): readonly PDFContour[] {
	const halfW = Math.max(0.35, lineWidth * 0.5)
	const out: PDFContour[] = []
	const dashedContours =
		dashArray.length > 0 && dashArray.some((d) => d > 0)
			? dashPDFContours(contours, dashArray, dashPhase, closed)
			: contours.map((poly) => ({ poly, closed }))

	for (const { poly, closed: isClosed } of dashedContours) {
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
								const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5))
								if (lineJoin === 0 && sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
									const mx = ax + bx - p1[0]
									const my = ay + by - p1[1]
									const denom = (ax - p1[0]) * (mx - p1[0]) + (ay - p1[1]) * (my - p1[1])
									const t = denom !== 0 ? (halfW * halfW) / denom : 1
									out.push([
										p1,
										[ax, ay],
										[p1[0] + (mx - p1[0]) * t, p1[1] + (my - p1[1]) * t],
										[bx, by],
									])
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

	const hasPolyClips = clips.some((clip) => clip.rect === undefined)
	const singleRect = clips.length === 1 && clips[0]?.rect !== undefined ? clips[0].rect : undefined
	const polyClips = hasPolyClips ? clips.filter((clip) => clip.rect === undefined) : []
	const rectClips =
		singleRect === undefined && clips.length > 0
			? clips.filter((clip) => clip.rect !== undefined)
			: []
	const [r, g, b] = rgb

	for (let row = startY; row <= endY; row += 1) {
		const py = y0 + row
		coverage.fill(0, startX, endX + 1)
		for (let sub = 0; sub < 4; sub += 1) {
			accumulatePDFScanlineCoverage(
				contours,
				py + (sub + 0.5) * 0.25,
				0.25,
				evenOdd,
				width,
				coverage,
			)
		}
		if (hasPolyClips) {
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
					)
				}
				for (let px = startX; px <= endX; px += 1) {
					coverage[px] = (coverage[px] ?? 0) * Math.min(1, clipCoverage[px] ?? 0)
				}
			}
		}
		const rowClipFactor =
			singleRect !== undefined
				? Math.max(0, Math.min(py + 1, singleRect[3]) - Math.max(py, singleRect[1]))
				: rectClips.length === 0
					? 1
					: rectClips.reduce((acc, clip) => {
							const rect = clip.rect
							if (rect === undefined) return acc
							return acc * Math.max(0, Math.min(py + 1, rect[3]) - Math.max(py, rect[1]))
						}, 1)
		if (rowClipFactor <= 0) continue
		const rowOffset = row * width * 3
		for (let px = startX; px <= endX; px += 1) {
			const rawCov = coverage[px] ?? 0
			if (rawCov <= 0) continue
			const pxClipFactor =
				singleRect !== undefined
					? px >= singleRect[0] && px + 1 <= singleRect[2]
						? rowClipFactor
						: rowClipFactor *
							Math.max(0, Math.min(px + 1, singleRect[2]) - Math.max(px, singleRect[0]))
					: rectClips.length === 0
						? rowClipFactor
						: rectClips.reduce((acc, clip) => {
								const rect = clip.rect
								if (rect === undefined || (px >= rect[0] && px + 1 <= rect[2])) return acc
								return acc * Math.max(0, Math.min(px + 1, rect[2]) - Math.max(px, rect[0]))
							}, rowClipFactor)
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

	for (let row = startY; row <= endY; row += 1) {
		const py = y0 + row + 0.5
		const rowOffset = row * width * 3
		for (let px = startX; px <= endX; px += 1) {
			const [u, v] = transformPDFPoint(inv, px + 0.5, py)
			if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
			const ix = Math.min(image.width - 1, Math.floor(u * image.width))
			const iy = Math.min(image.height - 1, Math.floor((1 - v) * image.height))
			const srcIdx = iy * image.width + ix
			const imgAlpha = image.alpha !== undefined ? (image.alpha[srcIdx] ?? 255) / 255 : 1
			const effAlpha = imgAlpha * alpha
			if (effAlpha <= 0) continue
			const sr = image.rgb[srcIdx * 3] ?? 0
			const sg = image.rgb[srcIdx * 3 + 1] ?? 0
			const sb = image.rgb[srcIdx * 3 + 2] ?? 0
			const dstIdx = rowOffset + px * 3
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

/**
 * Reads LSB-first bits from a deflate stream, refusing a read past the stream end.
 *
 * @param bytes - Deflate stream bytes
 * @param position - Bit offset of the first bit
 * @param count - Number of bits to read
 * @returns The bits as an unsigned integer
 * @throws {@link PDFError} With `FORMAT` when the read passes the end of the stream
 *
 * @example
 * ```ts
 * readPDFInflateBits(Uint8Array.of(0b101), 0, 3) // 5
 * ```
 */
export function readPDFInflateBits(bytes: Uint8Array, position: number, count: number): number {
	if (position + count > bytes.length * 8) {
		throw new PDFError(
			`Deflate stream truncated at bit ${position} reading ${count} bits of ${bytes.length * 8}.`,
			{ code: 'FORMAT', context: { position, count, length: bytes.length } },
		)
	}
	return peekPDFInflateBits(bytes, position, count)
}

/**
 * Reads the next Huffman table entry `(symbol << 4) | bitLength` at a bit offset.
 *
 * @param bytes - Deflate stream bytes
 * @param position - Bit offset of the code
 * @param table - Lookup table indexed by the next `log2(table.length)` bits
 * @returns The table entry for the code at `position`
 * @throws {@link PDFError} With `FORMAT` when the code is undefined or runs past the end of the stream
 *
 * @example
 * ```ts
 * readPDFInflateSymbol(Uint8Array.of(0), 0, Int32Array.of((7 << 4) | 1, (9 << 4) | 1)) // 113
 * ```
 */
export function readPDFInflateSymbol(
	bytes: Uint8Array,
	position: number,
	table: Int32Array,
): number {
	const entry = table[peekPDFInflateBits(bytes, position, 31 - Math.clz32(table.length))] ?? 0
	if ((entry & 15) === 0) {
		throw new PDFError(`Deflate stream holds undefined Huffman code at bit ${position}.`, {
			code: 'FORMAT',
			context: { position },
		})
	}
	if (position + (entry & 15) > bytes.length * 8) {
		throw new PDFError(`Deflate stream truncated inside Huffman code at bit ${position}.`, {
			code: 'FORMAT',
			context: { position, length: bytes.length },
		})
	}
	return entry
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
	limit: number = PDF_MAX_CMAP_ENTRIES * 3,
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
 * Reads an object through a document, resolving an indirect reference.
 *
 * @param document - Document that resolves indirect references
 * @param value - Direct object, indirect reference, or `undefined`
 * @param signal - Optional abort signal cancelling the read
 * @returns The resolved object, or `null` for `undefined`, `null`, or a free entry
 *
 * @example
 * ```ts
 * await readPDFObject(document, { category: 'ref', id: 5, generation: 0 }) // the stream object 5 holds
 * ```
 */
export async function readPDFObject(
	document: PDFDocumentInterface,
	value: PDFObject | undefined,
	signal?: AbortSignal,
): Promise<PDFObject> {
	if (value === undefined || value === null) return null
	return isPDFRef(value) ? document.resolve(value, signal) : value
}

/**
 * Resolves a simple font's `/Encoding` into code-to-glyph-name and code-to-Unicode tables.
 *
 * @remarks
 * Starts from the named base encoding (`MacRomanEncoding`, `StandardEncoding`, or
 * `WinAnsiEncoding`), from `fallback` when the font names none, or from `WinAnsiEncoding` when
 * neither exists. A `/Differences` array then replaces the entries it names: a name with no
 * Unicode mapping under {@link parsePDFGlyphName} removes the code's mapping, and a name whose
 * code falls outside `0..255` is dropped.
 *
 * @param encoding - Resolved `/Encoding` name or dictionary, or `undefined`
 * @param fallback - Built-in code-to-glyph-name encoding of the embedded font program
 * @returns The code-to-name and code-to-Unicode tables
 *
 * @example
 * ```ts
 * const differences = new Map([['Differences', [65, { category: 'name', value: 'uni20AC' }]]])
 * resolvePDFFontEncoding(differences).codeToUnicode.get(65) // 0x20AC
 * ```
 */
export function resolvePDFFontEncoding(
	encoding: PDFObject | undefined,
	fallback?: ReadonlyMap<number, string>,
): PDFFontEncoding {
	const baseEncoding = isPDFDict(encoding) ? encoding.get('BaseEncoding') : undefined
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
				: encoding === undefined && fallback === undefined
					? []
					: [...(fallback ?? [])]
	const table =
		baseName === 'MacRomanEncoding'
			? PDF_MACROMAN_UNICODE
			: baseName === 'WinAnsiEncoding' ||
				  (baseName !== 'StandardEncoding' && encoding === undefined && fallback === undefined)
				? PDF_WINANSI_UNICODE
				: []
	const differences = isPDFDict(encoding) ? encoding.get('Differences') : undefined
	const changes: Array<readonly [code: number, name: string]> = []
	if (Array.isArray(differences)) {
		differences.reduce<number>((code, entry) => {
			if (isFiniteNumber(entry)) return Math.floor(entry)
			if (!isPDFName(entry)) return code
			if (code >= 0 && code <= 255) changes.push([code, entry.value])
			return code + 1
		}, 0)
	}
	const unicode: ReadonlyArray<readonly [code: number, point: number | undefined]> = [
		...table.flatMap((point, code) => (code < 256 ? [[code, point] as const] : [])),
		...names.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
		...changes.map(([code, name]) => [code, parsePDFGlyphName(name)] as const),
	]
	return {
		codeToName: new Map([...names, ...changes]),
		codeToUnicode: new Map(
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
	descriptor: PDFDict,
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
 * Reads a font dictionary into its metrics, encoding, `/ToUnicode` map, and embedded program.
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
	dictionary: PDFDict,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFResolvedFont> {
	const subtype = dictionary.get('Subtype')
	const baseFontObject = dictionary.get('BaseFont')
	const baseFont = isPDFName(baseFontObject) ? baseFontObject.value : 'Helvetica'
	const toUnicodeObject = await readPDFObject(document, dictionary.get('ToUnicode'), signal)
	const toUnicode = isPDFStream(toUnicodeObject)
		? parsePDFToUnicodeCMap(document.decode(toUnicodeObject))
		: undefined
	const mapping = toUnicode === undefined ? {} : { toUnicode }
	if (isPDFName(subtype) && subtype.value === 'Type0') {
		const descendants = await readPDFObject(document, dictionary.get('DescendantFonts'), signal)
		const descendant = Array.isArray(descendants)
			? await readPDFObject(document, descendants[0], signal)
			: null
		if (!isPDFDict(descendant)) {
			return {
				composite: true,
				baseFont,
				defaultWidth: 1000,
				widths: new Map(),
				...mapping,
				codeToName: new Map(),
				codeToUnicode: new Map(),
			}
		}
		const defaultWidth = descendant.get('DW')
		const widths = parsePDFCIDWidths(await readPDFObject(document, descendant.get('W'), signal))
		const map = await readPDFObject(document, descendant.get('CIDToGIDMap'), signal)
		const descriptor = await readPDFObject(document, descendant.get('FontDescriptor'), signal)
		const program = isPDFDict(descriptor)
			? await readPDFFontProgram(document, descriptor, load, signal)
			: undefined
		return {
			composite: true,
			baseFont,
			defaultWidth: isFiniteNumber(defaultWidth) ? defaultWidth : 1000,
			widths,
			...mapping,
			codeToName: new Map(),
			codeToUnicode: new Map(),
			...(isPDFStream(map) ? { cidToGid: document.decode(map) } : {}),
			...(program === undefined ? {} : { program }),
		}
	}
	const firstChar = dictionary.get('FirstChar')
	const first = isFiniteNumber(firstChar) ? firstChar : 0
	const widths = await readPDFObject(document, dictionary.get('Widths'), signal)
	const descriptor = await readPDFObject(document, dictionary.get('FontDescriptor'), signal)
	const program = isPDFDict(descriptor)
		? await readPDFFontProgram(document, descriptor, load, signal)
		: undefined
	const encoding = await readPDFObject(document, dictionary.get('Encoding'), signal)
	const missingWidth = isPDFDict(descriptor) ? descriptor.get('MissingWidth') : undefined
	return {
		composite: false,
		baseFont,
		defaultWidth: isFiniteNumber(missingWidth) ? missingWidth : 500,
		widths: new Map(
			Array.isArray(widths)
				? widths.flatMap((width, index) =>
						isFiniteNumber(width) ? [[first + index, width] as const] : [],
					)
				: [],
		),
		...mapping,
		...resolvePDFFontEncoding(encoding === null ? undefined : encoding, program?.encoding),
		...(program === undefined ? {} : { program }),
		standardWidths: new Map(
			PDF_HELVETICA_WIDTHS.flatMap((width, code) => (code < 256 ? [[code, width] as const] : [])),
		),
	}
}

/**
 * Reads a color space object, resolving the references an `/Indexed` or `/ICCBased` space holds.
 *
 * @param document - Document that resolves references and decodes lookup and profile streams
 * @param value - Color space name, array, or reference
 * @param signal - Optional abort signal cancelling the reads
 * @returns The parsed space, with `rgb` for an unknown or absent value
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
	if (Array.isArray(resolved) && resolved.length > 0 && isPDFName(resolved[0])) {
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
				return channels === 1
					? { category: 'gray' }
					: channels === 4
						? { category: 'cmyk' }
						: { category: 'rgb' }
			}
		}
	}
	return parsePDFColorSpace(resolved, (stream) => document.decode(stream))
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
	if (!isPDFDict(dictionary)) return []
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
	resources: PDFDict | undefined,
	load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface,
	signal?: AbortSignal,
): Promise<PDFResourceBundle> {
	const fontEntries = await readPDFEntries(document, resources?.get('Font'), signal)
	const fonts: Array<readonly [name: string, font: PDFResolvedFont]> = []
	for (const [name, entry] of fontEntries) {
		if (isPDFDict(entry)) fonts.push([name, await readPDFFont(document, entry, load, signal)])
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
		extGStates: new Map(
			states.flatMap(([name, entry]) => (isPDFDict(entry) ? [[name, entry] as const] : [])),
		),
		colorSpaces: new Map(spaces),
	}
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
 * decodePDFGlyph({ composite: false, baseFont: 'Helvetica', defaultWidth: 500, widths: new Map(), codeToName: new Map(), codeToUnicode: new Map([[65, 65]]) }, 65) // 'A'
 * ```
 */
export function decodePDFGlyph(font: PDFResolvedFont, code: number): string | undefined {
	const mapped = font.toUnicode?.get(code)
	if (mapped !== undefined) return mapped
	if (font.composite) return undefined
	const point = font.codeToUnicode.get(code)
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
			(font.widths.get(code) ?? font.standardWidths?.get(code) ?? font.defaultWidth) / 1000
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
 * @throws {@link PDFError} With `LIMIT` when `q` nests past {@link PDF_MAX_GRAPHICS_DEPTH}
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
		if (state.stack.length >= PDF_MAX_GRAPHICS_DEPTH) {
			throw new PDFError(
				`Graphics state nesting passed the limit of ${PDF_MAX_GRAPHICS_DEPTH} saved states.`,
				{ code: 'LIMIT', context: { limit: PDF_MAX_GRAPHICS_DEPTH } },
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
		const numbers = popPDFNumbers(operands, 6)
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
		const numbers = popPDFNumbers(operands, 2)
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
	const value = operands.length >= 1 ? readPDFLastNumber(operands) : undefined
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
 * {@link PDF_TEXT_ASCENT} above it across its advance width.
 *
 * @param state - Analysis state before `step`; its `ctm` maps user space to the coordinates the marks take
 * @param step - Next content step of the stream
 * @param bundle - Resources the stream names
 * @returns The analysis state after `step`, holding that step's marks
 * @throws {@link PDFError} With `LIMIT` when `q` nests past {@link PDF_MAX_GRAPHICS_DEPTH}
 *
 * @example
 * ```ts
 * const bundle: PDFResourceBundle = { fonts: new Map(), xobjects: new Map(), extGStates: new Map(), colorSpaces: new Map() }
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
		const numbers = popPDFNumbers(operands, 6)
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
	const hidden = text.style.mode === 3 || text.style.mode === 7
	const marks: readonly PDFPageMark[] =
		font === undefined
			? []
			: text.glyphs.map((glyph) => {
					const matrix = multiplyPDFMatrix(ctm, glyph.matrix)
					const decoded = decodePDFGlyph(font, glyph.code)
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
						},
						mapped: decoded !== undefined,
					}
				})
	return { ...state, text, marks }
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
 * Resolves text layout options against {@link PDF_TEXT_LAYOUT}.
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
		word: options?.word ?? PDF_TEXT_LAYOUT.word,
		line: options?.line ?? PDF_TEXT_LAYOUT.line,
		gutter: options?.gutter ?? PDF_TEXT_LAYOUT.gutter,
		block: options?.block ?? PDF_TEXT_LAYOUT.block,
	}
	const invalid = Object.entries(layout).find(([, value]) => !isFiniteNumber(value) || value < 0)
	if (invalid !== undefined) {
		throw new PDFError(
			`A text layout needs ${invalid[0]} to be a finite number of at least 0; it received ${renderPDFReceivedValue(invalid[1])}.`,
			{ code: 'FORMAT', context: { [invalid[0]]: invalid[1] } },
		)
	}
	return layout
}

/**
 * Cuts text runs into reading-order regions with a recursive geometric XY cut.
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
 * cutPDFTextRuns([right, left], PDF_TEXT_LAYOUT).length // 2
 * ```
 */
export function cutPDFTextRuns(
	runs: readonly PDFTextRun[],
	layout: Required<PDFTextLayoutOptions>,
): ReadonlyArray<readonly PDFTextRun[]> {
	if (runs.length < 2) return runs.length === 0 ? [] : [runs]
	const sizes = runs.map((run) => run.size).sort((left, right) => left - right)
	const em = Math.max(1, sizes[Math.floor(sizes.length / 2)] ?? 1)
	const columns = findPDFGaps(
		runs.map((run) => [run.box[0], run.box[2]] as const),
		layout.gutter * em,
	)
	if (columns.length > 0) {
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
 * height. Two runs on a line join with a space when the gap between them is wider than `word` em
 * of the larger size. Each line reads through {@link normalizePDFText}, and an empty line drops.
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
 * collectPDFTextLines(runs, PDF_TEXT_LAYOUT) // ['a b']
 * ```
 */
export function collectPDFTextLines(
	runs: readonly PDFTextRun[],
	layout: Required<PDFTextLayoutOptions>,
): readonly string[] {
	const sorted = [...runs].sort((left, right) => left.box[1] - right.box[1])
	const records: Array<{ readonly run: PDFTextRun; readonly line: number; readonly box: PDFBox }> =
		[]
	for (const run of sorted) {
		const previous = records.at(-1)
		const overlap =
			previous === undefined
				? 0
				: Math.min(previous.box[3], run.box[3]) - Math.max(previous.box[1], run.box[1])
		const shorter =
			previous === undefined
				? 0
				: Math.min(previous.box[3] - previous.box[1], run.box[3] - run.box[1])
		const joins = previous !== undefined && overlap > 0 && overlap >= layout.line * shorter
		records.push({
			run,
			line: previous === undefined ? 0 : joins ? previous.line : previous.line + 1,
			box:
				previous !== undefined && joins
					? [
							Math.min(previous.box[0], run.box[0]),
							Math.min(previous.box[1], run.box[1]),
							Math.max(previous.box[2], run.box[2]),
							Math.max(previous.box[3], run.box[3]),
						]
					: run.box,
		})
	}
	const count = (records.at(-1)?.line ?? -1) + 1
	return Array.from({ length: count }, (_, line) =>
		records
			.filter((record) => record.line === line)
			.map((record) => record.run)
			.sort((left, right) => left.box[0] - right.box[0]),
	)
		.map((line) =>
			normalizePDFText(
				line
					.map((run, index) => {
						const before = line[index - 1]
						return before !== undefined &&
							run.box[0] - before.box[2] > layout.word * Math.max(run.size, before.size)
							? ` ${run.text}`
							: run.text
					})
					.join(''),
			),
		)
		.filter((line) => line !== '')
}

/**
 * Normalizes extracted text: NFC composition, whitespace runs collapsed to one space, and the ends trimmed.
 *
 * @param text - Raw extracted text
 * @returns The normalized text
 *
 * @example
 * ```ts
 * normalizePDFText('  Due \n Date:\t2026-12-19 ') // 'Due Date: 2026-12-19'
 * ```
 */
export function normalizePDFText(text: string): string {
	return text.normalize('NFC').replace(/\s+/gu, ' ').trim()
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
): readonly PDFTextBlock[] {
	const layout = resolvePDFTextLayout(options)
	return cutPDFTextRuns(
		runs.filter((run) => run.text.trim() !== ''),
		layout,
	).flatMap((region) => {
		const lines = collectPDFTextLines(region, layout)
		const box = measurePDFContours(
			region.map((run) => [
				[run.box[0], run.box[1]],
				[run.box[2], run.box[3]],
			]),
		)
		return lines.length === 0 || box === undefined ? [] : [{ box, lines }]
	})
}

/**
 * Renders a text page as plain text: lines joined by a line feed and blocks by a blank line.
 *
 * @param page - Extracted text page
 * @returns The normalized text, empty when the page holds no line
 *
 * @example
 * ```ts
 * renderPDFText({ index: 0, width: 612, height: 792, blocks: [{ box: [0, 0, 1, 1], lines: ['Invoice', ' Total  Due '] }], glyphs: 17, unmapped: 0 }) // 'Invoice\nTotal Due'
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
		const top = Math.min(...spans.map((span) => span[0]))
		const bottom = Math.max(...spans.map((span) => span[1]))
		const open = findPDFGaps(spans, 0).reduce((total, gap) => total + gap[1] - gap[0], 0)
		return spans.length === 0 ? sum : sum + (right - left) * (bottom - top - open)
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
	const glyphs = marks.flatMap((mark) => (mark.category === 'glyph' ? [mark] : []))
	const images = marks.flatMap((mark) => (mark.category === 'image' ? [mark.box] : []))
	return {
		runs: glyphs.filter((glyph) => glyph.mapped).map((glyph) => glyph.run),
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
 * @param thresholds - Category thresholds. Default: {@link PDF_PAGE_THRESHOLDS}
 * @returns The page category
 *
 * @example
 * ```ts
 * inferPDFPageCategory({ glyphs: 120, unmapped: 0, hidden: 120, images: 1, paths: 0, coverage: 1 }) // 'scanned'
 * ```
 */
export function inferPDFPageCategory(
	profile: PDFPageProfile,
	thresholds: PDFPageThresholds = PDF_PAGE_THRESHOLDS,
): PDFPageCategory {
	const scan = profile.coverage >= thresholds.coverage
	if (profile.glyphs - profile.hidden >= thresholds.glyphs) return scan ? 'mixed' : 'digital'
	if (scan) return 'scanned'
	return profile.paths >= thresholds.paths ? 'mixed' : 'blank'
}

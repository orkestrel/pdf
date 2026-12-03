import type {
	PDFBox,
	PDFContentToken,
	PDFDashStart,
	PDFGrid,
	PDFGridOptions,
	PDFJPEGHuffmanTable,
	PDFLimits,
	PDFLimitsInput,
	PDFMatrix,
	PDFObject,
	PDFPoint,
	PDFRasterStrip,
	PDFResolvedFont,
	PDFScanState,
} from './types.js'
import { decodeLatin1, decodeUTF8 } from '@orkestrel/codec'
import { isFiniteNumber, isRecord, isString } from '@orkestrel/contract'
import {
	PDF_CRC32_TABLE,
	PDF_DEFAULT_GRID_ALIGN,
	PDF_DEFAULT_LIMITS,
	PDF_DEFAULT_STRIP_ROWS,
	PDF_GRID_PRESET_TOKENS,
	PDF_PIECE_LIMIT,
} from './constants.js'
import { PDFError, isPDFError } from './errors.js'
import { isPDFNonNegativeInteger, isPDFPositiveInteger, isPDFPositiveNumber } from './validators.js'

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
				const sym = values[valIdx] ?? 0
				codes.push(code)
				if (bits <= 8) {
					const pad = 8 - bits
					const base = code << pad
					const span = 1 << pad
					for (let s = 0; s < span; s += 1) {
						fast[base | s] = (sym << 4) | bits
					}
				}
				code += 1
				valIdx += 1
			}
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
 * @param dashPhase - Distance into the pattern at which the line starts
 * @param index - Slot to examine next. Default: `0`
 * @param remaining - Phase distance not yet consumed by earlier slots. Default: the phase wrapped into one cycle
 * @returns The slot index and the length left in that slot
 *
 * @example
 * ```ts
 * resolvePDFDashStart([3, 2], 4) // { index: 1, remaining: 1 }
 * ```
 */
export function resolvePDFDashStart(
	pattern: readonly number[],
	dashPhase: number,
	index = 0,
	remaining?: number,
): PDFDashStart {
	const cycle = pattern.reduce((sum, value) => sum + Math.max(0, value), 0)
	const left = remaining ?? ((dashPhase % cycle) + cycle) % cycle
	if (index >= pattern.length) return { index: 0, remaining: Math.max(1e-4, pattern[0] ?? 1) }
	const length = Math.max(0, pattern[index] ?? 0)
	if (left < length) return { index, remaining: length - left }
	return resolvePDFDashStart(pattern, dashPhase, index + 1, left - length)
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

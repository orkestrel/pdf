import type {
	PDFGrid,
	PDFGridOptions,
	PDFLimits,
	PDFLimitsInput,
	PDFObject,
	PDFRasterStrip,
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
import { parsePDFHexDigit } from './parsers.js'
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
 * Computes Qwen3.5 `align`-aligned pixel dimensions and vision token counts for a PDF page size.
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
	let cols = Math.max(1, Math.round(idealCols))
	let rows = Math.max(1, Math.round(idealRows))
	for (let step = 0; step < 1024; step += 1) {
		if (cols * rows <= budget || (cols === 1 && rows === 1)) break
		const errDropCol = cols > 1 ? Math.abs((cols - 1) / rows - aspect) : Number.POSITIVE_INFINITY
		const errDropRow = rows > 1 ? Math.abs(cols / (rows - 1) - aspect) : Number.POSITIVE_INFINITY
		if (errDropCol < errDropRow) {
			cols -= 1
		} else {
			rows -= 1
		}
	}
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

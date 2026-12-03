import type {
	OpenPDFOptions,
	PDFBox,
	PDFDecodeParms,
	PDFDict,
	PDFDocumentInterface,
	PDFIndirectObjectParse,
	PDFInflateOptions,
	PDFLimits,
	PDFObject,
	PDFSourceInput,
	PDFSourceInterface,
	PDFStream,
	PDFXRefEntry,
} from './types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	DEFAULT_PDF_LIMITS,
	PDF_CODE_ORDER,
	PDF_DEFAULT_MAX_EXPANSION_RATIO,
	PDF_DEFAULT_MAX_STREAM_BYTES,
	PDF_DEFAULT_RATIO_FLOOR,
	PDF_DISTANCE_CODES,
	PDF_FIXED_DISTANCE_LENGTHS,
	PDF_FIXED_LITERAL_LENGTHS,
	PDF_HEADER_SCAN_BYTES,
	PDF_LENGTH_CODES,
	PDF_PIECE_LIMIT,
	PDF_TAIL_INITIAL_BYTES,
	PDF_TAIL_SCAN_BYTES,
	PDF_WINDOW_BYTES,
	PDF_XREF_WINDOW_BYTES,
} from './constants.js'
import { PDFDocument } from './documents/PDFDocument.js'
import { isPDFError, PDFError } from './errors.js'
import {
	parseDecodeParms,
	parseObjStmSlices,
	parsePDFHeader,
	parsePDFIndirectObject,
	parsePDFValue,
	parseStartXRef,
	parseXRefStreamEntries,
	parseXRefTable,
} from './parsers.js'
import { PDFMemorySource } from './sources/PDFMemorySource.js'
import { PDFMeteredSource } from './sources/PDFMeteredSource.js'
import {
	isPDFNonNegativeInteger,
	isPDFDict,
	isPDFName,
	isPDFRef,
	isPDFStream,
	isPDFPositiveInteger,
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
 * Merges optional limit overrides with {@link DEFAULT_PDF_LIMITS} and validates every cap.
 *
 * @param limits - Optional partial safety limit overrides
 * @returns Validated complete {@link PDFLimits} record
 * @throws {@link PDFError} With `LIMIT` when any configured cap is invalid or non-positive
 *
 * @example
 * ```ts
 * resolvePDFLimits({ maxBoxExtent: 10_000 }).maxBoxExtent // 10000
 * ```
 */
export function resolvePDFLimits(limits?: Partial<PDFLimits>): PDFLimits {
	const resolved: PDFLimits = {
		maxStreamBytes: limits?.maxStreamBytes ?? DEFAULT_PDF_LIMITS.maxStreamBytes,
		maxExpansionRatio: limits?.maxExpansionRatio ?? DEFAULT_PDF_LIMITS.maxExpansionRatio,
		maxPrevHops: limits?.maxPrevHops ?? DEFAULT_PDF_LIMITS.maxPrevHops,
		maxPagesDepth: limits?.maxPagesDepth ?? DEFAULT_PDF_LIMITS.maxPagesDepth,
		maxObjectDepth: limits?.maxObjectDepth ?? DEFAULT_PDF_LIMITS.maxObjectDepth,
		maxBoxExtent: limits?.maxBoxExtent ?? DEFAULT_PDF_LIMITS.maxBoxExtent,
		maxObjectsPerPage: limits?.maxObjectsPerPage ?? DEFAULT_PDF_LIMITS.maxObjectsPerPage,
		maxCacheEntries: limits?.maxCacheEntries ?? DEFAULT_PDF_LIMITS.maxCacheEntries,
	}
	if (
		!isPDFPositiveInteger(resolved.maxStreamBytes) ||
		!isFiniteNumber(resolved.maxExpansionRatio) ||
		resolved.maxExpansionRatio <= 0 ||
		!isPDFNonNegativeInteger(resolved.maxPrevHops) ||
		!isPDFPositiveInteger(resolved.maxPagesDepth) ||
		!isPDFPositiveInteger(resolved.maxObjectDepth) ||
		!isFiniteNumber(resolved.maxBoxExtent) ||
		resolved.maxBoxExtent <= 0 ||
		!isPDFPositiveInteger(resolved.maxObjectsPerPage) ||
		!isPDFPositiveInteger(resolved.maxCacheEntries)
	) {
		throw new PDFError('Invalid PDF safety limit configuration.', {
			code: 'LIMIT',
			context: { limits: resolved },
		})
	}
	return resolved
}

/**
 * Computes the effective decompressed byte ceiling from `maxBytes`, `maxRatio`, and `ratioFloor`.
 *
 * @param compressedLength - Compressed input length in bytes
 * @param options - Optional inflate cap settings
 * @returns Effective byte cap (`min(maxBytes, max(ratioFloor, compressedLength * maxRatio))`)
 *
 * @example
 * ```ts
 * computeStreamLimit(100, { maxBytes: 10_000, maxRatio: 10, ratioFloor: 0 }) // 1000
 * ```
 */
export function computeStreamLimit(compressedLength: number, options?: PDFInflateOptions): number {
	const maxBytes = options?.maxBytes ?? PDF_DEFAULT_MAX_STREAM_BYTES
	const maxRatio = options?.maxRatio ?? PDF_DEFAULT_MAX_EXPANSION_RATIO
	const ratioFloor = options?.ratioFloor ?? PDF_DEFAULT_RATIO_FLOOR
	if (
		!isPDFNonNegativeInteger(maxBytes) ||
		!isFiniteNumber(maxRatio) ||
		maxRatio <= 0 ||
		!isPDFNonNegativeInteger(ratioFloor)
	) {
		throw new PDFError('Invalid stream decompression limit configuration.', {
			code: 'LIMIT',
			context: { maxBytes, maxRatio, ratioFloor },
		})
	}
	const ratioCap = Math.max(ratioFloor, Math.floor(compressedLength * maxRatio))
	return Math.min(maxBytes, ratioCap)
}

/**
 * Reads up to 24 LSB-first bits from a deflate stream, zero-padding past the end.
 *
 * @param bytes - Deflate byte buffer
 * @param position - Bit offset from the start of `bytes`
 * @param count - Number of bits to read (at most 24)
 * @returns Unsigned integer value
 *
 * @example
 * ```ts
 * peekPDFInflateBits(Uint8Array.of(0b1011_0100), 2, 3) // 5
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
 * Reads `count` LSB-first bits from a deflate stream, refusing reads past the stream end.
 *
 * @param bytes - Deflate byte buffer
 * @param position - Bit offset from the start of `bytes`
 * @param count - Number of bits to read
 * @returns Unsigned integer value
 * @throws {@link PDFError} With `FORMAT` when reading past `bytes.length * 8`
 *
 * @example
 * ```ts
 * readPDFInflateBits(Uint8Array.of(0b1011_0100), 6, 2) // 2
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
 * Builds an RFC 1951 canonical Huffman lookup table from symbol bit lengths.
 *
 * @param lengths - Code bit lengths indexed by symbol (`0..15`)
 * @returns Packed `Int32Array` lookup table (`(symbol << 4) | bitLength`)
 * @throws {@link PDFError} With `FORMAT` when the code lengths oversubscribe the prefix tree
 *
 * @example
 * ```ts
 * buildPDFInflateTable([1, 2, 2]).length // 4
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
 * Decodes the next Huffman symbol entry `(symbol << 4) | bitLength` at bit offset `position`.
 *
 * @param bytes - Deflate byte buffer
 * @param position - Current bit offset
 * @param table - Lookup table from {@link buildPDFInflateTable}
 * @returns Packed `(symbol << 4) | bitLength` entry
 * @throws {@link PDFError} With `FORMAT` on undefined codes or bit-stream truncation
 *
 * @example
 * ```ts
 * readPDFInflateSymbol(Uint8Array.of(0b01), 0, buildPDFInflateTable([1, 2, 2])) // 18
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
 * Grows an inflate output buffer without exceeding `limit` bytes.
 *
 * @param output - Current output buffer
 * @param length - Number of valid bytes written so far
 * @param need - Additional bytes required
 * @param limit - Hard byte cap
 * @returns Buffer with room for `length + need` bytes
 *
 * @example
 * ```ts
 * growPDFInflateOutput(new Uint8Array(4), 4, 2, 64).length // 8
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
 * Inflates one uncompressed RFC 1951 stored deflate block while enforcing `limit` before allocation.
 *
 * @param bytes - Deflate stream
 * @param position - Bit offset right after the 3-bit block header
 * @param history - Previously inflated bytes
 * @param limit - Hard decompressed byte cap
 * @returns Tuple `[nextBitPosition, updatedOutput]`
 * @throws {@link PDFError} With `LIMIT` if block exceeds `limit`, or `FORMAT` if corrupted/truncated
 *
 * @example
 * ```ts
 * inflatePDFStored(Uint8Array.of(1, 2, 0, 0xfd, 0xff, 7, 9), 3, new Uint8Array(0), 64)[1] // Uint8Array [7, 9]
 * ```
 */
export function inflatePDFStored(
	bytes: Uint8Array,
	position: number,
	history: Uint8Array<ArrayBuffer>,
	limit: number,
): readonly [position: number, output: Uint8Array<ArrayBuffer>] {
	const start = Math.ceil(position / 8)
	const size = readPDFInflateBits(bytes, start * 8, 16)
	const check = readPDFInflateBits(bytes, start * 8 + 16, 16)
	if (check !== (size ^ 0xffff)) {
		throw new PDFError(`Deflate stored block length ${size} and complement ${check} mismatch.`, {
			code: 'FORMAT',
			context: { size, check },
		})
	}
	if (history.length + size > limit) {
		throw new PDFError(
			`Decompressed stream exceeded limit of ${limit} bytes in stored block (${history.length + size} bytes).`,
			{ code: 'LIMIT', context: { bytes: history.length + size, limit } },
		)
	}
	const end = start + 4 + size
	if (end > bytes.length) {
		throw new PDFError(
			`Deflate stored block of ${size} bytes runs past stream length ${bytes.length}.`,
			{ code: 'FORMAT', context: { size, length: bytes.length } },
		)
	}
	const output = new Uint8Array(history.length + size)
	output.set(history)
	output.set(bytes.subarray(start + 4, end), history.length)
	return [end * 8, output]
}

/**
 * Reads an RFC 1951 dynamic Huffman block's literal/length and distance tables.
 *
 * @param bytes - Deflate stream
 * @param position - Bit offset right after the 3-bit block header
 * @returns Tuple `[nextBitPosition, literalsTable, distancesTable]`
 * @throws {@link PDFError} With `FORMAT` on malformed code-length runs
 *
 * @example
 * ```ts
 * typeof readPDFInflateTables // 'function'
 * ```
 */
export function readPDFInflateTables(
	bytes: Uint8Array,
	position: number,
): readonly [position: number, literals: Int32Array, distances: Int32Array] {
	const literalCount = readPDFInflateBits(bytes, position, 5) + 257
	const distanceCount = readPDFInflateBits(bytes, position + 5, 5) + 1
	const codeCount = readPDFInflateBits(bytes, position + 10, 4) + 4
	const codes = buildPDFInflateTable(
		Array.from({ length: 19 }, (_, symbol) => {
			const rank = PDF_CODE_ORDER.findIndex((entry) => entry === symbol)
			return rank < codeCount ? readPDFInflateBits(bytes, position + 14 + rank * 3, 3) : 0
		}),
	)
	const total = literalCount + distanceCount
	const lengths = new Uint8Array(total)
	let cursor = position + 14 + codeCount * 3
	let filled = 0
	for (let step = 0; step < total; step += 1) {
		const entry = readPDFInflateSymbol(bytes, cursor, codes)
		const symbol = entry >>> 4
		cursor += entry & 15
		if (symbol < 16) {
			lengths[filled] = symbol
			filled += 1
		} else {
			const extra = symbol === 16 ? 2 : symbol === 17 ? 3 : 7
			const repeat = (symbol === 18 ? 11 : 3) + readPDFInflateBits(bytes, cursor, extra)
			cursor += extra
			if ((symbol === 16 && filled === 0) || filled + repeat > total) {
				throw new PDFError(`Deflate dynamic Huffman code lengths overflow at ${filled}/${total}.`, {
					code: 'FORMAT',
					context: { filled, repeat, total },
				})
			}
			const value = symbol === 16 ? (lengths[filled - 1] ?? 0) : 0
			for (let index = 0; index < repeat; index += 1) {
				lengths[filled + index] = value
			}
			filled += repeat
		}
		if (filled === total) {
			return [
				cursor,
				buildPDFInflateTable(lengths.subarray(0, literalCount)),
				buildPDFInflateTable(lengths.subarray(literalCount)),
			]
		}
	}
	throw new PDFError('Deflate dynamic Huffman code lengths ended prematurely.', {
		code: 'FORMAT',
		context: { filled, total },
	})
}

/**
 * Inflates one Huffman-coded deflate block, throwing `LIMIT` mid-stream before exceeding `limit`.
 *
 * @param bytes - Deflate stream
 * @param position - Bit offset of the block's first code
 * @param literals - Literal/length Huffman table
 * @param distances - Distance Huffman table
 * @param history - Previously inflated bytes
 * @param limit - Hard decompressed byte cap
 * @returns Tuple `[nextBitPosition, updatedOutput]`
 * @throws {@link PDFError} With `LIMIT` mid-stream when exceeding `limit`, or `FORMAT` on invalid codes
 *
 * @example
 * ```ts
 * typeof inflatePDFBlock // 'function'
 * ```
 */
export function inflatePDFBlock(
	bytes: Uint8Array,
	position: number,
	literals: Int32Array,
	distances: Int32Array,
	history: Uint8Array<ArrayBuffer>,
	limit: number,
): readonly [position: number, output: Uint8Array<ArrayBuffer>] {
	const initialSize = Math.min(
		limit,
		Math.max(history.length, Math.min(limit, Math.max(1024, history.length * 2))),
	)
	const initialOutput = new Uint8Array(initialSize)
	initialOutput.set(history)
	let cursor = position
	let output: Uint8Array<ArrayBuffer> = initialOutput
	let end = history.length
	const steps = bytes.length * 8 - position
	for (let step = 0; step <= steps; step += 1) {
		const entry = readPDFInflateSymbol(bytes, cursor, literals)
		const symbol = entry >>> 4
		cursor += entry & 15
		if (symbol === 256) return [cursor, output.slice(0, end)]
		if (symbol < 256) {
			if (end + 1 > limit) {
				throw new PDFError(`Decompressed stream exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { bytes: end + 1, limit },
				})
			}
			output = growPDFInflateOutput(output, end, 1, limit)
			output[end] = symbol
			end += 1
		} else {
			const [base, extra] = PDF_LENGTH_CODES[symbol - 257] ?? [0, -1]
			if (base === undefined || extra === undefined || extra < 0) {
				throw new PDFError(`Deflate stream holds invalid length symbol ${symbol}.`, {
					code: 'FORMAT',
					context: { symbol, position: cursor },
				})
			}
			const size = base + readPDFInflateBits(bytes, cursor, extra)
			cursor += extra
			const code = readPDFInflateSymbol(bytes, cursor, distances)
			cursor += code & 15
			const [start, more] = PDF_DISTANCE_CODES[code >>> 4] ?? [0, -1]
			if (start === undefined || more === undefined || more < 0) {
				throw new PDFError(`Deflate stream holds invalid distance symbol ${code >>> 4}.`, {
					code: 'FORMAT',
					context: { symbol: code >>> 4, position: cursor },
				})
			}
			const distance = start + readPDFInflateBits(bytes, cursor, more)
			cursor += more
			if (distance > end) {
				throw new PDFError(
					`Deflate back-reference distance ${distance} precedes start of ${end}-byte output.`,
					{ code: 'FORMAT', context: { distance, written: end } },
				)
			}
			if (end + size > limit) {
				throw new PDFError(
					`Decompressed stream exceeded limit of ${limit} bytes (${end + size} bytes).`,
					{ code: 'LIMIT', context: { bytes: end + size, limit } },
				)
			}
			output = growPDFInflateOutput(output, end, size, limit)
			for (let index = 0; index < size; index += 1) {
				output[end + index] = output[end + index - distance] ?? 0
			}
			end += size
		}
	}
	throw new PDFError('Deflate stream ended before end-of-block symbol.', {
		code: 'FORMAT',
		context: { position: cursor },
	})
}

/**
 * Inflates an RFC 1951 raw deflate stream while enforcing byte and expansion-ratio limits mid-stream.
 *
 * @param bytes - Raw deflate byte stream
 * @param options - Optional byte and expansion-ratio caps
 * @returns Decompressed bytes
 * @throws {@link PDFError} With `LIMIT` immediately on cap breach, or `FORMAT` on invalid streams
 *
 * @example
 * ```ts
 * inflatePDFRaw(Uint8Array.of(1, 2, 0, 0xfd, 0xff, 7, 9)) // Uint8Array [7, 9]
 * ```
 */
export function inflatePDFRaw(
	bytes: Uint8Array,
	options?: PDFInflateOptions,
): Uint8Array<ArrayBuffer> {
	const limit = computeStreamLimit(bytes.length, options)
	const fixedLiterals = buildPDFInflateTable(PDF_FIXED_LITERAL_LENGTHS)
	const fixedDistances = buildPDFInflateTable(PDF_FIXED_DISTANCE_LENGTHS)
	let position = 0
	let output: Uint8Array<ArrayBuffer> = new Uint8Array(0)
	for (let block = 0; block <= bytes.length * 8; block += 1) {
		const final = readPDFInflateBits(bytes, position, 1)
		const encoding = readPDFInflateBits(bytes, position + 1, 2)
		if (encoding === 3) {
			throw new PDFError(`Deflate stream holds reserved block type 3 at bit ${position}.`, {
				code: 'FORMAT',
				context: { position },
			})
		}
		if (encoding === 0) {
			const [after, inflated] = inflatePDFStored(bytes, position + 3, output, limit)
			position = after
			output = inflated
		} else if (encoding === 1) {
			const [after, inflated] = inflatePDFBlock(
				bytes,
				position + 3,
				fixedLiterals,
				fixedDistances,
				output,
				limit,
			)
			position = after
			output = inflated
		} else {
			const [start, literals, distances] = readPDFInflateTables(bytes, position + 3)
			const [after, inflated] = inflatePDFBlock(bytes, start, literals, distances, output, limit)
			position = after
			output = inflated
		}
		if (final === 1) return output
	}
	throw new PDFError('Deflate stream holds no final block.', {
		code: 'FORMAT',
		context: { length: bytes.length },
	})
}

/**
 * Inflates an RFC 1950 zlib stream while enforcing byte and expansion-ratio limits mid-stream.
 *
 * @param bytes - Zlib-wrapped deflate byte stream
 * @param options - Optional byte and expansion-ratio caps
 * @returns Decompressed bytes
 * @throws {@link PDFError} With `LIMIT` immediately on cap breach, or `FORMAT` on invalid headers or deflate data
 *
 * @example
 * ```ts
 * inflateZlib(Uint8Array.of(0x78, 0x01, 1, 2, 0, 0xfd, 0xff, 7, 9)) // Uint8Array [7, 9]
 * ```
 */
export function inflateZlib(
	bytes: Uint8Array,
	options?: PDFInflateOptions,
): Uint8Array<ArrayBuffer> {
	const method = bytes[0] ?? 0
	const flags = bytes[1] ?? 0
	if (
		bytes.length <= 2 ||
		(method * 256 + flags) % 31 !== 0 ||
		(flags & 32) !== 0 ||
		(method & 15) !== 8 ||
		method >>> 4 > 7
	) {
		throw new PDFError(
			`Invalid zlib stream header (${method}, ${flags}) over ${bytes.length} bytes.`,
			{ code: 'FORMAT', context: { method, flags, length: bytes.length } },
		)
	}
	const limit = computeStreamLimit(bytes.length, options)
	return inflatePDFRaw(bytes.subarray(2), {
		maxBytes: limit,
		maxRatio: Number.MAX_SAFE_INTEGER,
		ratioFloor: limit,
	})
}

/**
 * Decodes a PDF `ASCIIHexDecode` byte stream up to its `>` marker under configured limits.
 *
 * @param bytes - ASCII-hex encoded byte stream
 * @param options - Optional byte and expansion-ratio caps
 * @returns Decoded binary bytes
 * @throws {@link PDFError} With `FORMAT` on invalid characters, or `LIMIT` on cap breach
 *
 * @example
 * ```ts
 * decodeASCIIHex(new TextEncoder().encode('4869>')) // Uint8Array [72, 105]
 * ```
 */
export function decodeASCIIHex(
	bytes: Uint8Array,
	options?: PDFInflateOptions,
): Uint8Array<ArrayBuffer> {
	const limit = computeStreamLimit(bytes.length, options)
	const nibbles: number[] = []
	for (let index = 0; index < bytes.length; index += 1) {
		const b = bytes[index] ?? 0
		if (b === 62) break
		if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue
		const val =
			b >= 48 && b <= 57 ? b - 48 : b >= 65 && b <= 70 ? b - 55 : b >= 97 && b <= 102 ? b - 87 : -1
		if (val < 0) {
			throw new PDFError(`Invalid ASCIIHexDecode byte ${b} at offset ${index}.`, {
				code: 'FORMAT',
				context: { offset: index, byte: b },
			})
		}
		if (Math.ceil((nibbles.length + 1) / 2) > limit) {
			throw new PDFError(`ASCIIHexDecode output exceeded limit of ${limit} bytes.`, {
				code: 'LIMIT',
				context: { limit },
			})
		}
		nibbles.push(val)
	}
	const outLength = Math.ceil(nibbles.length / 2)
	const out = new Uint8Array(outLength)
	for (let index = 0; index < outLength; index += 1) {
		out[index] = ((nibbles[index * 2] ?? 0) << 4) | (nibbles[index * 2 + 1] ?? 0)
	}
	return out
}

/**
 * Decodes a PDF `ASCII85Decode` byte stream up to its `~>` marker under configured limits.
 *
 * @param bytes - ASCII85 encoded byte stream
 * @param options - Optional byte and expansion-ratio caps
 * @returns Decoded binary bytes
 * @throws {@link PDFError} With `FORMAT` on malformed digits/groups, or `LIMIT` on cap breach
 *
 * @example
 * ```ts
 * decodeASCII85(new TextEncoder().encode('87cURD]j~>')) // Uint8Array [72, 101, 108, 108, 111, 33] -> 'Hello!'
 * ```
 */
export function decodeASCII85(
	bytes: Uint8Array,
	options?: PDFInflateOptions,
): Uint8Array<ArrayBuffer> {
	const limit = computeStreamLimit(bytes.length, options)
	const out: number[] = []
	const group: number[] = []
	let sawTilde = false
	for (let index = 0; index < bytes.length; index += 1) {
		const b = bytes[index] ?? 0
		if (sawTilde) {
			if (b === 62) break
			throw new PDFError(`Unexpected byte ${b} after "~" in ASCII85Decode at offset ${index}.`, {
				code: 'FORMAT',
				context: { offset: index, byte: b },
			})
		}
		if (b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32) continue
		if (b === 126) {
			sawTilde = true
			continue
		}
		if (b === 122) {
			if (group.length !== 0) {
				throw new PDFError(`ASCII85Decode "z" shortcut inside partial tuple at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index },
				})
			}
			if (out.length + 4 > limit) {
				throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { limit },
				})
			}
			out.push(0, 0, 0, 0)
			continue
		}
		if (b < 33 || b > 117) {
			throw new PDFError(`Invalid ASCII85Decode byte ${b} at offset ${index}.`, {
				code: 'FORMAT',
				context: { offset: index, byte: b },
			})
		}
		group.push(b - 33)
		if (group.length === 5) {
			const value =
				((((group[0] ?? 0) * 85 + (group[1] ?? 0)) * 85 + (group[2] ?? 0)) * 85 + (group[3] ?? 0)) *
					85 +
				(group[4] ?? 0)
			if (value > 0xffffffff) {
				throw new PDFError(`ASCII85Decode 5-tuple overflow at offset ${index}.`, {
					code: 'FORMAT',
					context: { offset: index },
				})
			}
			if (out.length + 4 > limit) {
				throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
					code: 'LIMIT',
					context: { limit },
				})
			}
			out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
			group.length = 0
		}
	}
	if (group.length === 1) {
		throw new PDFError('ASCII85Decode stream ended with a single dangling digit.', {
			code: 'FORMAT',
		})
	}
	if (group.length > 1) {
		const emit = group.length - 1
		if (out.length + emit > limit) {
			throw new PDFError(`ASCII85Decode output exceeded limit of ${limit} bytes.`, {
				code: 'LIMIT',
				context: { limit },
			})
		}
		const padded = [group[0] ?? 84, group[1] ?? 84, group[2] ?? 84, group[3] ?? 84, 84]
		const value =
			((((padded[0] ?? 84) * 85 + (padded[1] ?? 84)) * 85 + (padded[2] ?? 84)) * 85 +
				(padded[3] ?? 84)) *
				85 +
			84
		if (value > 0xffffffff) {
			throw new PDFError('ASCII85Decode final tuple overflow.', { code: 'FORMAT' })
		}
		if (emit >= 1) out.push((value >>> 24) & 0xff)
		if (emit >= 2) out.push((value >>> 16) & 0xff)
		if (emit >= 3) out.push((value >>> 8) & 0xff)
	}
	return new Uint8Array(out)
}

/**
 * Reads `bitCount` MSB-first bits from `bytes` starting at bit offset `bitPosition`.
 *
 * @param bytes - Source byte buffer
 * @param bitPosition - Bit offset from start of `bytes`
 * @param bitCount - Number of bits to read (`1..16`)
 * @returns Unsigned integer value
 *
 * @example
 * ```ts
 * readBigEndianBits(new Uint8Array([0b1000_0000, 0b0000_0001]), 0, 9) // 256
 * ```
 */
export function readBigEndianBits(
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
 * Decodes a PDF/TIFF `LZWDecode` byte stream supporting `EarlyChange` `0` and `1` under limits.
 *
 * @param bytes - LZW-compressed MSB-first byte stream
 * @param earlyChange - Early code-width change flag (`1` default for PDF, `0` for TIFF)
 * @param options - Optional byte and expansion-ratio caps
 * @returns Decompressed bytes
 * @throws {@link PDFError} With `FORMAT` on invalid codes, or `LIMIT` on cap breach
 *
 * @example
 * ```ts
 * decodeLZW(new Uint8Array([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01])).length > 0 // true
 * ```
 */
export function decodeLZW(
	bytes: Uint8Array,
	earlyChange = 1,
	options?: PDFInflateOptions,
): Uint8Array<ArrayBuffer> {
	if (earlyChange !== 0 && earlyChange !== 1) {
		throw new PDFError(`Invalid LZW EarlyChange parameter ${String(earlyChange)}.`, {
			code: 'FORMAT',
			context: { earlyChange },
		})
	}
	if (bytes.length === 0) return new Uint8Array(0)
	const limit = computeStreamLimit(bytes.length, options)
	const prefix = new Int32Array(4096)
	const suffix = new Uint8Array(4096)
	const lengths = new Uint16Array(4096)
	for (let i = 0; i < 256; i += 1) {
		prefix[i] = -1
		suffix[i] = i
		lengths[i] = 1
	}
	const totalBits = bytes.length * 8
	let bitPos = 0
	let codeBits = 9
	let nextCode = 258
	let prevCode = -1
	let outPos = 0
	let out: Uint8Array<ArrayBuffer> = new Uint8Array(Math.min(limit, Math.max(64, bytes.length * 2)))
	let done = false
	for (let step = 0; step <= totalBits; step += 1) {
		if (bitPos + codeBits > totalBits) break
		const code = readBigEndianBits(bytes, bitPos, codeBits)
		bitPos += codeBits
		if (code === 257) {
			done = true
			break
		}
		if (code === 256) {
			codeBits = 9
			nextCode = 258
			prevCode = -1
			continue
		}
		if (code > nextCode || (code === nextCode && prevCode === -1)) {
			throw new PDFError(`Invalid LZW code ${code} (table size ${nextCode}).`, {
				code: 'FORMAT',
				context: { code, nextCode },
			})
		}
		const isSpecial = code === nextCode
		const entryLen = isSpecial ? (lengths[prevCode] ?? 0) + 1 : (lengths[code] ?? 0)
		if (outPos + entryLen > limit) {
			throw new PDFError(
				`LZWDecode output exceeded limit of ${limit} bytes (${outPos + entryLen} bytes).`,
				{ code: 'LIMIT', context: { bytes: outPos + entryLen, limit } },
			)
		}
		out = growPDFInflateOutput(out, outPos, entryLen, limit)
		const walkStart = isSpecial ? prevCode : code
		const walkLen = isSpecial ? entryLen - 1 : entryLen
		let cur = walkStart
		for (let back = walkLen - 1; back >= 0; back -= 1) {
			out[outPos + back] = suffix[cur] ?? 0
			cur = prefix[cur] ?? -1
		}
		const firstByte = out[outPos] ?? 0
		if (isSpecial) out[outPos + walkLen] = firstByte
		outPos += entryLen
		if (prevCode !== -1 && nextCode < 4096) {
			prefix[nextCode] = prevCode
			suffix[nextCode] = firstByte
			lengths[nextCode] = (lengths[prevCode] ?? 0) + 1
			nextCode += 1
		}
		prevCode = code
		if (codeBits < 12 && nextCode === (1 << codeBits) - 1 - earlyChange) {
			codeBits += 1
		}
	}
	if (!done) {
		throw new PDFError('LZWDecode stream ended before EOD code 257.', { code: 'FORMAT' })
	}
	return out.slice(0, outPos)
}

/**
 * Reverses PNG scanline filtering (`Predictor` `10` through `15`) on decoded stream bytes.
 *
 * @param bytes - Decoded bytes carrying one filter-type byte before each scanline
 * @param parms - Optional `/DecodeParms` geometry (`colors`, `bitsPerComponent`, `columns`)
 * @returns Unfiltered scanline bytes
 * @throws {@link PDFError} With `FORMAT` on invalid filter types or geometry
 *
 * @example
 * ```ts
 * applyPNGPredictor(new Uint8Array([1, 10, 5]), { colors: 1, bitsPerComponent: 8, columns: 2 }) // Uint8Array [10, 15]
 * ```
 */
export function applyPNGPredictor(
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
 * @param bytes - Decoded bytes encoded with horizontal differencing
 * @param parms - Optional `/DecodeParms` geometry (`colors`, `bitsPerComponent`, `columns`)
 * @returns Unfiltered sample bytes
 * @throws {@link PDFError} With `FORMAT` or `UNSUPPORTED` on invalid geometry or bit depth
 *
 * @example
 * ```ts
 * applyTIFFPredictor(new Uint8Array([10, 5, 2]), { colors: 1, bitsPerComponent: 8, columns: 3 }) // Uint8Array [10, 15, 17]
 * ```
 */
export function applyTIFFPredictor(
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
		for (let b = 0; b < rowBytes; b += 1) out[rowStart + b] = 0
		for (let s = 0; s < samplesPerRow; s += 1) {
			const byteIdx = rowStart + Math.floor(s / perByte)
			const shift = (perByte - 1 - (s % perByte)) * bpc
			out[byteIdx] = (out[byteIdx] ?? 0) | ((samples[s] ?? 0) << shift)
		}
	}
	return out
}

/**
 * Applies a PDF `/Predictor` transform (`1` none, `2` TIFF, `10..15` PNG) to decoded bytes.
 *
 * @param bytes - Decoded stream payload
 * @param parms - Optional `/DecodeParms` settings
 * @returns Unfiltered stream bytes
 * @throws {@link PDFError} With `UNSUPPORTED` when `/Predictor` is outside supported codes
 *
 * @example
 * ```ts
 * applyPDFPredictor(new Uint8Array([1, 2, 3])) // Uint8Array [1, 2, 3]
 * ```
 */
export function applyPDFPredictor(
	bytes: Uint8Array<ArrayBuffer>,
	parms?: PDFDecodeParms,
): Uint8Array<ArrayBuffer> {
	const predictor = parms?.predictor ?? 1
	if (predictor === 1) return bytes
	if (predictor === 2) return applyTIFFPredictor(bytes, parms)
	if (predictor >= 10 && predictor <= 15) return applyPNGPredictor(bytes, parms)
	throw new PDFError(`Unsupported PDF stream /Predictor ${predictor}.`, {
		code: 'UNSUPPORTED',
		context: { predictor },
	})
}

/**
 * Decodes a {@link PDFStream} through its `/Filter` pipeline and `/DecodeParms` predictors under `limits`.
 *
 * @param stream - Parsed PDF stream object
 * @param limits - Optional safety limit overrides
 * @returns Decoded byte array
 * @throws {@link PDFError} With `LIMIT`, `FORMAT`, or `UNSUPPORTED` on failure
 *
 * @example
 * ```ts
 * decodePDFStream({ category: 'stream', dict: new Map(), raw: new Uint8Array([65]) }) // Uint8Array [65]
 * ```
 */
export function decodePDFStream(
	stream: PDFStream,
	limits?: Partial<PDFLimits>,
): Uint8Array<ArrayBuffer> {
	const resolved = resolvePDFLimits(limits)
	const inflateOptions: PDFInflateOptions = {
		maxBytes: resolved.maxStreamBytes,
		maxRatio: resolved.maxExpansionRatio,
	}
	const rawFilter = stream.dict.get('Filter')
	const filters: readonly PDFObject[] =
		rawFilter === undefined ? [] : Array.isArray(rawFilter) ? rawFilter : [rawFilter]
	if (filters.length === 0) {
		if (stream.raw.length > resolved.maxStreamBytes) {
			throw new PDFError(
				`Uncompressed stream size ${stream.raw.length} exceeds limit of ${resolved.maxStreamBytes} bytes.`,
				{ code: 'LIMIT', context: { bytes: stream.raw.length, limit: resolved.maxStreamBytes } },
			)
		}
		return new Uint8Array(stream.raw)
	}
	const rawParms = stream.dict.get('DecodeParms')
	const parmsList: readonly PDFObject[] = Array.isArray(rawParms)
		? rawParms
		: rawParms !== undefined
			? [rawParms]
			: []
	let data: Uint8Array<ArrayBuffer> = new Uint8Array(stream.raw)
	for (let index = 0; index < filters.length; index += 1) {
		const filter = filters[index]
		if (!isPDFName(filter)) {
			throw new PDFError('PDF stream /Filter entry must be a name.', { code: 'FORMAT' })
		}
		const parms = parseDecodeParms(parmsList[index])
		const name = filter.value
		if (name === 'FlateDecode' || name === 'Fl') {
			data = applyPDFPredictor(inflateZlib(data, inflateOptions), parms)
		} else if (name === 'LZWDecode' || name === 'LZW') {
			data = applyPDFPredictor(decodeLZW(data, parms?.earlyChange ?? 1, inflateOptions), parms)
		} else if (name === 'ASCIIHexDecode' || name === 'AHx') {
			data = decodeASCIIHex(data, inflateOptions)
		} else if (name === 'ASCII85Decode' || name === 'A85') {
			data = decodeASCII85(data, inflateOptions)
		} else {
			throw new PDFError(`Unsupported PDF stream filter /${name}.`, {
				code: 'UNSUPPORTED',
				context: { filter: name },
			})
		}
	}
	return data
}

/**
 * Validates that a {@link PDFBox} has positive extent and stays within `maxExtent`.
 *
 * @param box - Normalized `[x0, y0, x1, y1]` box in points
 * @param maxExtent - Maximum width or height in points
 * @returns The validated box
 * @throws {@link PDFError} With `LIMIT` when width or height exceeds `maxExtent`, or `FORMAT` when empty
 *
 * @example
 * ```ts
 * validatePDFBox([0, 0, 612, 792], 20_000) // [0, 0, 612, 792]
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
 * Intersects `/CropBox` with `/MediaBox` and validates the resulting rectangle.
 *
 * @param mediaBox - Validated `/MediaBox`
 * @param cropBox - Validated `/CropBox`
 * @returns Clipped intersection rectangle
 * @throws {@link PDFError} With `FORMAT` when the intersection is empty
 *
 * @example
 * ```ts
 * intersectPDFBox([0, 0, 612, 792], [10, 10, 600, 780]) // [10, 10, 600, 780]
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
 * @param value - Resolved `/Rotate` entry or `undefined`
 * @param fallback - Inherited fallback rotation
 * @returns Normalized rotation degree (`0`, `90`, `180`, or `270`)
 * @throws {@link PDFError} With `FORMAT` when `/Rotate` is not a multiple of 90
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
 * Reads an indirect object at `offset` from `source`, growing the read window if truncated before `endobj`.
 *
 * @param source - Random-access byte source
 * @param offset - Byte offset of the indirect object
 * @param limits - Resolved document safety limits
 * @param signal - Optional abort signal
 * @returns Parsed indirect object metadata and the window buffer containing its header
 * @throws {@link PDFError} With `FORMAT` or `LIMIT` when out of bounds or truncated
 *
 * @example
 * ```ts
 * typeof readIndirectAtOffset // 'function'
 * ```
 */
export async function readIndirectAtOffset(
	source: PDFSourceInterface,
	offset: number,
	limits: PDFLimits,
	signal?: AbortSignal,
): Promise<{ readonly parsed: PDFIndirectObjectParse; readonly window: Uint8Array<ArrayBuffer> }> {
	if (!isPDFNonNegativeInteger(offset) || offset >= source.size) {
		throw new PDFError(`Indirect object offset ${offset} is outside ${source.size}-byte source.`, {
			code: 'FORMAT',
			context: { offset, size: source.size },
		})
	}
	const maxWindow = Math.min(
		source.size - offset,
		Math.max(PDF_WINDOW_BYTES, limits.maxStreamBytes),
	)
	let winLen = Math.min(PDF_WINDOW_BYTES, maxWindow)
	for (let attempt = 0; attempt < 24; attempt += 1) {
		const window = await source.read(offset, winLen, signal)
		const parsed = parsePDFIndirectObject(window, 0, limits.maxObjectDepth)
		if (parsed !== undefined) return { parsed, window }
		if (winLen >= maxWindow) break
		winLen = Math.min(maxWindow, winLen * 2)
	}
	throw new PDFError(`Indirect object at offset ${offset} is truncated or exceeds window limit.`, {
		code: 'FORMAT',
		context: { offset },
	})
}

/**
 * Reads a classic `xref` table or PDF 1.5+ `/XRef` stream at `offset` in one initial read.
 *
 * @param source - Random-access byte source
 * @param offset - Byte offset of the cross-reference section
 * @param limits - Resolved document safety limits
 * @param signal - Optional abort signal
 * @returns Parsed entries map and trailer dictionary
 * @throws {@link PDFError} With `FORMAT`, `ENCRYPTED`, `LIMIT`, or `UNSUPPORTED` on failure
 *
 * @example
 * ```ts
 * typeof readXRefAtOffset // 'function'
 * ```
 */
export async function readXRefAtOffset(
	source: PDFSourceInterface,
	offset: number,
	limits: PDFLimits,
	signal?: AbortSignal,
): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
	const firstWindow = await source.read(
		offset,
		Math.min(PDF_XREF_WINDOW_BYTES, source.size - offset),
		signal,
	)
	if (decodeLatin1(firstWindow.subarray(0, 16)).trimStart().startsWith('xref')) {
		const initialClassic = parseXRefTable(firstWindow, limits.maxObjectDepth)
		if (initialClassic !== undefined) return initialClassic
		return readClassicXRefAtOffset(source, offset, limits, signal)
	}
	return readXRefStreamAtOffset(source, offset, limits, signal, firstWindow)
}

/**
 * Reads a classic `xref` table at `offset`, expanding the read window if the table exceeds 4 KiB.
 *
 * @param source - Random-access byte source
 * @param offset - Byte offset of the `xref` table
 * @param limits - Resolved document safety limits
 * @param signal - Optional abort signal
 * @returns Parsed entries map and trailer dictionary
 * @throws {@link PDFError} With `FORMAT` when truncated or malformed
 *
 * @example
 * ```ts
 * typeof readClassicXRefAtOffset // 'function'
 * ```
 */
export async function readClassicXRefAtOffset(
	source: PDFSourceInterface,
	offset: number,
	limits: PDFLimits,
	signal?: AbortSignal,
): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
	const maxWindow = Math.min(
		source.size - offset,
		Math.max(PDF_XREF_WINDOW_BYTES, limits.maxStreamBytes),
	)
	let winLen = Math.min(PDF_XREF_WINDOW_BYTES * 2, maxWindow)
	for (let attempt = 0; attempt < 24; attempt += 1) {
		const window = await source.read(offset, winLen, signal)
		const parsed = parseXRefTable(window, limits.maxObjectDepth)
		if (parsed !== undefined) return parsed
		if (winLen >= maxWindow) break
		winLen = Math.min(maxWindow, winLen * 2)
	}
	throw new PDFError(`Classic xref table at offset ${offset} is truncated or malformed.`, {
		code: 'FORMAT',
		context: { offset },
	})
}

/**
 * Reads a single `/XRef` cross-reference stream at `offset` and parses its entries and dictionary.
 *
 * @param source - Random-access byte source
 * @param offset - Byte offset of the `/XRef` indirect stream object
 * @param limits - Resolved document safety limits
 * @param signal - Optional abort signal
 * @param prefetched - Optional already-fetched window starting at `offset`
 * @returns Parsed `/XRef` entries and trailer dictionary
 * @throws {@link PDFError} With `FORMAT`, `ENCRYPTED`, `LIMIT`, or `UNSUPPORTED` on failure
 *
 * @example
 * ```ts
 * typeof readXRefStreamAtOffset // 'function'
 * ```
 */
export async function readXRefStreamAtOffset(
	source: PDFSourceInterface,
	offset: number,
	limits: PDFLimits,
	signal?: AbortSignal,
	prefetched?: Uint8Array<ArrayBuffer>,
): Promise<{ readonly entries: ReadonlyMap<number, PDFXRefEntry>; readonly trailer: PDFDict }> {
	const prefetchedParsed =
		prefetched !== undefined
			? parsePDFIndirectObject(prefetched, 0, limits.maxObjectDepth)
			: undefined
	const { parsed, window } =
		prefetchedParsed !== undefined && prefetched !== undefined
			? { parsed: prefetchedParsed, window: prefetched }
			: await readIndirectAtOffset(source, offset, limits, signal)
	if (!isPDFDict(parsed.value) || parsed.streamOffset === undefined) {
		throw new PDFError(`Expected /XRef stream object at offset ${offset}.`, {
			code: 'FORMAT',
			context: { offset },
		})
	}
	const dict = parsed.value
	if (dict.get('Encrypt') !== undefined) {
		throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
	}
	const declaredLength = dict.get('Length')
	if (!isPDFNonNegativeInteger(declaredLength)) {
		throw new PDFError('/XRef stream missing valid integer /Length.', { code: 'FORMAT' })
	}
	if (declaredLength > limits.maxStreamBytes) {
		throw new PDFError(`/XRef stream length ${declaredLength} exceeds limit.`, {
			code: 'LIMIT',
			context: { bytes: declaredLength, limit: limits.maxStreamBytes },
		})
	}
	const streamStart = offset + parsed.streamOffset
	if (streamStart + declaredLength > source.size) {
		throw new PDFError('/XRef stream payload runs past source end.', { code: 'FORMAT' })
	}
	const raw =
		parsed.streamOffset + declaredLength <= window.length
			? new Uint8Array(window.subarray(parsed.streamOffset, parsed.streamOffset + declaredLength))
			: await source.read(streamStart, declaredLength, signal)
	const stream: PDFStream = { category: 'stream', dict, raw }
	const decoded = decodePDFStream(stream, limits)
	return { entries: parseXRefStreamEntries(dict, decoded), trailer: dict }
}

/**
 * Resolves a single indirect object from a cross-reference map during document opening.
 *
 * @param source - Random-access byte source
 * @param xref - Merged cross-reference map
 * @param limits - Validated document safety limits
 * @param ref - Indirect reference to resolve
 * @param signal - Optional abort signal
 * @param active - Active object ids visited to prevent cycles
 * @returns Resolved PDF object or `null`
 * @throws {@link PDFError} With `FORMAT`, `CYCLE`, or `LIMIT` on failure
 *
 * @example
 * ```ts
 * typeof resolveInitialObject // 'function'
 * ```
 */
export async function resolveInitialObject(
	source: PDFSourceInterface,
	xref: ReadonlyMap<number, PDFXRefEntry>,
	limits: PDFLimits,
	ref: PDFObject,
	signal?: AbortSignal,
	active: ReadonlySet<number> = new Set<number>(),
): Promise<PDFObject> {
	if (!isPDFRef(ref)) return ref
	if (active.has(ref.id)) {
		throw new PDFError(`Cyclic indirect reference at object ${ref.id}.`, {
			code: 'CYCLE',
			context: { id: ref.id },
		})
	}
	const entry = xref.get(ref.id)
	if (entry === undefined || entry.category === 'free') return null
	const nextActive = new Set(active)
	nextActive.add(ref.id)
	if (entry.category === 'compressed') {
		const stmObj = await resolveInitialObject(
			source,
			xref,
			limits,
			{ category: 'ref', id: entry.streamId, generation: 0 },
			signal,
			nextActive,
		)
		if (!isPDFStream(stmObj)) {
			throw new PDFError(`Compressed object container ${entry.streamId} is not a stream.`, {
				code: 'FORMAT',
				context: { streamId: entry.streamId },
			})
		}
		const nVal = await resolveInitialObject(
			source,
			xref,
			limits,
			stmObj.dict.get('N') ?? null,
			signal,
			nextActive,
		)
		const firstVal = await resolveInitialObject(
			source,
			xref,
			limits,
			stmObj.dict.get('First') ?? null,
			signal,
			nextActive,
		)
		if (!isPDFNonNegativeInteger(nVal) || !isPDFNonNegativeInteger(firstVal)) {
			throw new PDFError(`/ObjStm ${entry.streamId} missing valid /N or /First.`, {
				code: 'FORMAT',
			})
		}
		const decoded = decodePDFStream(stmObj, limits)
		const slices = parseObjStmSlices(decoded, nVal, firstVal)
		const slice = slices.get(ref.id)
		if (slice === undefined) return null
		const parsed = parsePDFValue(slice, 0, limits.maxObjectDepth, 0)
		if (parsed === undefined) {
			throw new PDFError(`Compressed object ${ref.id} in /ObjStm ${entry.streamId} is truncated.`, {
				code: 'FORMAT',
			})
		}
		return parsed[0]
	}
	const { parsed, window } = await readIndirectAtOffset(source, entry.offset, limits, signal)
	if (isPDFDict(parsed.value) && parsed.streamOffset !== undefined) {
		const lenObj = await resolveInitialObject(
			source,
			xref,
			limits,
			parsed.value.get('Length') ?? null,
			signal,
			nextActive,
		)
		if (!isPDFNonNegativeInteger(lenObj)) {
			throw new PDFError(`Stream object ${ref.id} missing valid /Length.`, { code: 'FORMAT' })
		}
		if (lenObj > limits.maxStreamBytes) {
			throw new PDFError(`Stream object ${ref.id} length ${lenObj} exceeds limit.`, {
				code: 'LIMIT',
			})
		}
		const streamStart = entry.offset + parsed.streamOffset
		if (streamStart + lenObj > source.size) {
			throw new PDFError(`Stream object ${ref.id} runs past source end.`, { code: 'FORMAT' })
		}
		const raw =
			parsed.streamOffset + lenObj <= window.length
				? new Uint8Array(window.subarray(parsed.streamOffset, parsed.streamOffset + lenObj))
				: await source.read(streamStart, lenObj, signal)
		return { category: 'stream', dict: parsed.value, raw }
	}
	return parsed.value
}

/**
 * Opens a random-access PDF document from bytes or a {@link PDFSourceInterface} using tail-first parsing.
 *
 * @remarks
 * Validates the `%PDF-` header, scans the trailing 64 KiB for `startxref`, walks `/Prev` chains with
 * cycle and hop-limit protection, rejects `/Encrypt` dictionaries with `ENCRYPTED`, and reads `/Root`
 * and `/Pages` count without loading unrelated pages or streams.
 *
 * @param source - PDF byte array or random-access {@link PDFSourceInterface}
 * @param options - Optional safety limits and abort signal
 * @returns Opened {@link PDFDocumentInterface} ready for lazy page and object reads
 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `CYCLE`, `ENCRYPTED`, `ABORT`, or `SOURCE` on failure
 *
 * @example
 * ```ts
 * const document = await openPDF(bytes)
 * const firstPage = await document.page(0)
 * ```
 */
export async function openPDF(
	source: PDFSourceInput,
	options?: OpenPDFOptions,
): Promise<PDFDocumentInterface> {
	const signal = options?.signal
	checkPDFSignal(signal, 'Opening the PDF')
	const limits = resolvePDFLimits(options?.limits)
	const resolvedSource: PDFSourceInterface =
		source instanceof Uint8Array ? new PDFMemorySource(source) : source
	if (resolvedSource.size < 8) {
		throw new PDFError('PDF source is too small to contain a valid PDF document.', {
			code: 'FORMAT',
			context: { size: resolvedSource.size },
		})
	}
	const meteredSource = new PDFMeteredSource(resolvedSource)
	const headBytes = await meteredSource.read(
		0,
		Math.min(PDF_HEADER_SCAN_BYTES, meteredSource.size),
		signal,
	)
	const version = parsePDFHeader(headBytes)
	if (version === undefined) {
		throw new PDFError('PDF source is missing a valid %PDF- header.', { code: 'FORMAT' })
	}
	const initialTailLength = Math.min(PDF_TAIL_INITIAL_BYTES, meteredSource.size)
	const initialTail = await meteredSource.read(
		meteredSource.size - initialTailLength,
		initialTailLength,
		signal,
	)
	const initialStartXRef = parseStartXRef(initialTail)
	const firstXRefOffset =
		initialStartXRef !== undefined
			? initialStartXRef
			: meteredSource.size > initialTailLength
				? parseStartXRef(
						await meteredSource.read(
							meteredSource.size - Math.min(PDF_TAIL_SCAN_BYTES, meteredSource.size),
							Math.min(PDF_TAIL_SCAN_BYTES, meteredSource.size),
							signal,
						),
					)
				: undefined
	if (firstXRefOffset === undefined || firstXRefOffset >= meteredSource.size) {
		throw new PDFError('PDF trailer is missing a valid startxref offset.', {
			code: 'FORMAT',
			context: { startxref: firstXRefOffset },
		})
	}
	const mergedXRef = new Map<number, PDFXRefEntry>()
	const seenOffsets = new Set<number>()
	let primaryTrailer: PDFDict | undefined = undefined
	let nextOffset: number | undefined = firstXRefOffset
	for (let hop = 0; hop <= limits.maxPrevHops; hop += 1) {
		if (nextOffset === undefined) break
		if (hop === limits.maxPrevHops) {
			throw new PDFError(`XRef /Prev chain exceeded limit of ${limits.maxPrevHops} hops.`, {
				code: 'LIMIT',
				context: { hops: hop, limit: limits.maxPrevHops },
			})
		}
		if (seenOffsets.has(nextOffset)) {
			throw new PDFError(`Cyclic xref /Prev pointer at offset ${nextOffset}.`, {
				code: 'CYCLE',
				context: { offset: nextOffset },
			})
		}
		seenOffsets.add(nextOffset)
		if (nextOffset < 0 || nextOffset >= meteredSource.size) {
			throw new PDFError(`XRef offset ${nextOffset} is out of bounds.`, {
				code: 'FORMAT',
				context: { offset: nextOffset, size: meteredSource.size },
			})
		}
		const section: {
			readonly entries: ReadonlyMap<number, PDFXRefEntry>
			readonly trailer: PDFDict
		} = await readXRefAtOffset(meteredSource, nextOffset, limits, signal)
		if (section.trailer.get('Encrypt') !== undefined) {
			throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
		}
		if (primaryTrailer === undefined) primaryTrailer = section.trailer
		for (const [id, entry] of section.entries) {
			if (!mergedXRef.has(id)) mergedXRef.set(id, entry)
		}
		const hybridStm: PDFObject | undefined = section.trailer.get('XRefStm')
		if (isPDFNonNegativeInteger(hybridStm) && !seenOffsets.has(hybridStm)) {
			seenOffsets.add(hybridStm)
			const hybrid: {
				readonly entries: ReadonlyMap<number, PDFXRefEntry>
				readonly trailer: PDFDict
			} = await readXRefStreamAtOffset(meteredSource, hybridStm, limits, signal)
			if (hybrid.trailer.get('Encrypt') !== undefined) {
				throw new PDFError('Encrypted PDF documents are not supported.', { code: 'ENCRYPTED' })
			}
			for (const [id, entry] of hybrid.entries) {
				if (!mergedXRef.has(id)) mergedXRef.set(id, entry)
			}
		}
		const prev: PDFObject | undefined = section.trailer.get('Prev')
		if (prev === undefined) {
			nextOffset = undefined
		} else if (isPDFNonNegativeInteger(prev)) {
			nextOffset = prev
		} else {
			throw new PDFError('XRef trailer /Prev entry is not a valid byte offset.', {
				code: 'FORMAT',
			})
		}
	}
	if (primaryTrailer === undefined) {
		throw new PDFError('No PDF trailer dictionary was found.', { code: 'FORMAT' })
	}
	const rootRef = primaryTrailer.get('Root')
	if (!isPDFRef(rootRef)) {
		throw new PDFError('PDF trailer is missing a valid /Root catalog reference.', {
			code: 'FORMAT',
		})
	}
	const catalogObj = await resolveInitialObject(meteredSource, mergedXRef, limits, rootRef, signal)
	if (!isPDFDict(catalogObj)) {
		throw new PDFError('PDF /Root catalog is not a dictionary.', { code: 'FORMAT' })
	}
	const pagesRef = catalogObj.get('Pages')
	if (!isPDFRef(pagesRef)) {
		throw new PDFError('PDF catalog is missing a valid /Pages reference.', { code: 'FORMAT' })
	}
	const pagesRoot = await resolveInitialObject(meteredSource, mergedXRef, limits, pagesRef, signal)
	if (!isPDFDict(pagesRoot)) {
		throw new PDFError('PDF /Pages root is not a dictionary.', { code: 'FORMAT' })
	}
	const rawCount = pagesRoot.get('Count')
	const countVal = isPDFRef(rawCount)
		? await resolveInitialObject(meteredSource, mergedXRef, limits, rawCount, signal)
		: rawCount
	if (!isPDFNonNegativeInteger(countVal)) {
		throw new PDFError('PDF /Pages root is missing a valid integer /Count.', { code: 'FORMAT' })
	}
	return new PDFDocument(
		meteredSource,
		{ version, trailer: primaryTrailer, xref: mergedXRef },
		catalogObj,
		pagesRef,
		countVal,
		limits,
	)
}

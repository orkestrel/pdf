import type {
	OpenPDFOptions,
	PDFBox,
	PDFCFFFontData,
	PDFClipRegion,
	PDFColorSpace,
	PDFContour,
	PDFDecodedImage,
	PDFDecodeParms,
	PDFDict,
	PDFDocumentInterface,
	PDFGrid,
	PDFGridOptions,
	PDFIndirectObjectParse,
	PDFInflateOptions,
	PDFJPEGHuffmanTable,
	PDFLimits,
	PDFMatrix,
	PDFObject,
	PDFOutline,
	PDFOutlineSegment,
	PDFPageInterface,
	PDFPoint,
	PDFRasterResult,
	PDFRasterStrip,
	PDFRenderOptions,
	PDFResolvedFont,
	PDFScannedImage,
	PDFSourceInput,
	PDFSourceInterface,
	PDFStream,
	PDFTrueTypeFontData,
	PDFType1FontData,
	PDFXRefEntry,
} from './types.js'
import { decodeLatin1 } from '@orkestrel/codec'
import { isFiniteNumber } from '@orkestrel/contract'
import {
	DEFAULT_PDF_LIMITS,
	PDF_CODE_ORDER,
	PDF_CRC32_TABLE,
	PDF_DEFAULT_GRID_ALIGN,
	PDF_DEFAULT_MAX_EXPANSION_RATIO,
	PDF_DEFAULT_MAX_STREAM_BYTES,
	PDF_DEFAULT_RATIO_FLOOR,
	PDF_DEFAULT_STRIP_ROWS,
	PDF_DISTANCE_CODES,
	PDF_FIXED_DISTANCE_LENGTHS,
	PDF_FIXED_LITERAL_LENGTHS,
	PDF_GLYPH_NAME_UNICODE,
	PDF_GRID_PRESET_TOKENS,
	PDF_HEADER_SCAN_BYTES,
	PDF_LENGTH_CODES,
	PDF_MACROMAN_UNICODE,
	PDF_PIECE_LIMIT,
	PDF_STANDARD_ENCODING_NAMES,
	PDF_STANDARD_GLYPH_STROKES,
	PDF_TAIL_INITIAL_BYTES,
	PDF_TAIL_SCAN_BYTES,
	PDF_UNICODE_GLYPH_NAME,
	PDF_WINANSI_UNICODE,
	PDF_WINDOW_BYTES,
	PDF_XREF_WINDOW_BYTES,
} from './constants.js'
import { PDFDocument } from './documents/PDFDocument.js'
import { isPDFError, PDFError } from './errors.js'
import { PDFJPEGDecoder } from './images/PDFJPEGDecoder.js'
import {
	parseDecodeParms,
	parseObjStmSlices,
	parsePDFContentTokens,
	parsePDFHeader,
	parsePDFIndirectObject,
	parsePDFValue,
	parseStartXRef,
	parseXRefStreamEntries,
	parseXRefTable,
} from './parsers.js'
import { PDFPageRenderer } from './renderers/PDFPageRenderer.js'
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

/**
 * Executes a single CFF Type 2 charstring byte slice, recursively invoking subroutines up to depth 16.
 *
 * @param font - Parsed CFF font data
 * @param localSubrs - Local subroutines for the glyph's FD
 * @param bytes - Charstring or subroutine byte slice
 * @param stack - Operand stack shared across subroutine calls
 * @param segments - Output outline segments array
 * @param state - Mutable cursor, width-seen flag, stem count, and open-path flag
 * @param depth - Current subroutine recursion depth
 * @returns True if `endchar` terminated the charstring; false otherwise
 *
 * @example
 * ```ts
 * typeof execPDFType2Slice // 'function'
 * ```
 */
export function execPDFType2Slice(
	font: PDFCFFFontData,
	localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>,
	bytes: Uint8Array,
	stack: number[],
	segments: PDFOutlineSegment[],
	state: { x: number; y: number; open: boolean; hasWidth: boolean; nStems: number },
	depth: number,
): boolean {
	if (depth > 16) return true
	let pos = 0
	for (let step = 0; step < bytes.length * 2 && pos < bytes.length; step += 1) {
		const b0 = bytes[pos] ?? 0
		if (b0 >= 32 && b0 <= 246) {
			stack.push(b0 - 139)
			pos += 1
		} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
			stack.push((b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108)
			pos += 2
		} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
			stack.push(-(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108)
			pos += 2
		} else if (b0 === 28 && pos + 2 < bytes.length) {
			const raw = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0)
			stack.push(raw >= 0x8000 ? raw - 0x10000 : raw)
			pos += 3
		} else if (b0 === 255 && pos + 4 < bytes.length) {
			const raw =
				((bytes[pos + 1] ?? 0) << 24) |
				((bytes[pos + 2] ?? 0) << 16) |
				((bytes[pos + 3] ?? 0) << 8) |
				(bytes[pos + 4] ?? 0)
			stack.push((raw | 0) / 65_536)
			pos += 5
		} else if (b0 === 12 && pos + 1 < bytes.length) {
			const b1 = bytes[pos + 1] ?? 0
			pos += 2
			if (b1 === 12) {
				const b = stack.pop() ?? 1
				const a = stack.pop() ?? 0
				stack.push(b === 0 ? 0 : a / b)
			} else if (b1 === 9) {
				stack.push(Math.abs(stack.pop() ?? 0))
			} else if (b1 === 10) {
				const b = stack.pop() ?? 0
				stack.push((stack.pop() ?? 0) + b)
			} else if (b1 === 11) {
				const b = stack.pop() ?? 0
				stack.push((stack.pop() ?? 0) - b)
			} else if (b1 === 14) {
				stack.push(-(stack.pop() ?? 0))
			} else if (b1 === 24) {
				const b = stack.pop() ?? 0
				stack.push((stack.pop() ?? 0) * b)
			} else if (b1 === 26) {
				stack.push(Math.sqrt(Math.max(0, stack.pop() ?? 0)))
			} else if (b1 === 18) {
				stack.pop()
			} else if (b1 === 27) {
				stack.push(stack[stack.length - 1] ?? 0)
			} else if (b1 === 28) {
				const b = stack.pop() ?? 0
				const a = stack.pop() ?? 0
				stack.push(b, a)
			} else if (b1 === 34 && stack.length >= 7) {
				const vals = stack.splice(0, 7)
				const p1x = state.x + (vals[0] ?? 0)
				const p1y = state.y
				const p2x = p1x + (vals[1] ?? 0)
				const p2y = p1y + (vals[2] ?? 0)
				const p3x = p2x + (vals[3] ?? 0)
				const p3y = p2y
				const p4x = p3x + (vals[4] ?? 0)
				const p4y = p3y
				const p5x = p4x + (vals[5] ?? 0)
				const p5y = state.y
				const p6x = p5x + (vals[6] ?? 0)
				const p6y = state.y
				segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
				segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
				state.x = p6x
				state.y = p6y
				stack.length = 0
			} else if (b1 === 35 && stack.length >= 13) {
				const vals = stack.splice(0, 13)
				const p1x = state.x + (vals[0] ?? 0)
				const p1y = state.y + (vals[1] ?? 0)
				const p2x = p1x + (vals[2] ?? 0)
				const p2y = p1y + (vals[3] ?? 0)
				const p3x = p2x + (vals[4] ?? 0)
				const p3y = p2y + (vals[5] ?? 0)
				const p4x = p3x + (vals[6] ?? 0)
				const p4y = p3y + (vals[7] ?? 0)
				const p5x = p4x + (vals[8] ?? 0)
				const p5y = p4y + (vals[9] ?? 0)
				const p6x = p5x + (vals[10] ?? 0)
				const p6y = p5y + (vals[11] ?? 0)
				segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
				segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
				state.x = p6x
				state.y = p6y
				stack.length = 0
			} else if (b1 === 36 && stack.length >= 9) {
				const vals = stack.splice(0, 9)
				const p1x = state.x + (vals[0] ?? 0)
				const p1y = state.y + (vals[1] ?? 0)
				const p2x = p1x + (vals[2] ?? 0)
				const p2y = p1y + (vals[3] ?? 0)
				const p3x = p2x + (vals[4] ?? 0)
				const p3y = p2y
				const p4x = p3x + (vals[5] ?? 0)
				const p4y = p3y
				const p5x = p4x + (vals[6] ?? 0)
				const p5y = p4y + (vals[7] ?? 0)
				const p6x = p5x + (vals[8] ?? 0)
				const p6y = state.y
				segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
				segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
				state.x = p6x
				state.y = p6y
				stack.length = 0
			} else if (b1 === 37 && stack.length >= 11) {
				const vals = stack.splice(0, 11)
				const p1x = state.x + (vals[0] ?? 0)
				const p1y = state.y + (vals[1] ?? 0)
				const p2x = p1x + (vals[2] ?? 0)
				const p2y = p1y + (vals[3] ?? 0)
				const p3x = p2x + (vals[4] ?? 0)
				const p3y = p2y + (vals[5] ?? 0)
				const p4x = p3x + (vals[6] ?? 0)
				const p4y = p3y + (vals[7] ?? 0)
				const p5x = p4x + (vals[8] ?? 0)
				const p5y = p4y + (vals[9] ?? 0)
				const dxSum = p5x - state.x
				const dySum = p5y - state.y
				const p6x = Math.abs(dxSum) > Math.abs(dySum) ? p5x + (vals[10] ?? 0) : state.x
				const p6y = Math.abs(dxSum) > Math.abs(dySum) ? state.y : p5y + (vals[10] ?? 0)
				segments.push({ command: 'C', x1: p1x, y1: p1y, x2: p2x, y2: p2y, x: p3x, y: p3y })
				segments.push({ command: 'C', x1: p4x, y1: p4y, x2: p5x, y2: p5y, x: p6x, y: p6y })
				state.x = p6x
				state.y = p6y
				stack.length = 0
			} else {
				stack.length = 0
			}
		} else {
			pos += 1
			if (b0 === 10) {
				const idx = (stack.pop() ?? 0) + computePDFCFFSubrBias(localSubrs.length)
				const sub = localSubrs[idx]
				if (
					sub !== undefined &&
					execPDFType2Slice(font, localSubrs, sub, stack, segments, state, depth + 1)
				) {
					return true
				}
			} else if (b0 === 29) {
				const idx = (stack.pop() ?? 0) + computePDFCFFSubrBias(font.globalSubrs.length)
				const sub = font.globalSubrs[idx]
				if (
					sub !== undefined &&
					execPDFType2Slice(font, localSubrs, sub, stack, segments, state, depth + 1)
				) {
					return true
				}
			} else if (b0 === 11) {
				return false
			} else if (b0 === 14) {
				if (state.open) segments.push({ command: 'Z' })
				stack.length = 0
				return true
			} else if (b0 === 1 || b0 === 3 || b0 === 18 || b0 === 23) {
				if (!state.hasWidth && stack.length % 2 === 1) stack.shift()
				state.hasWidth = true
				state.nStems += stack.length >>> 1
				stack.length = 0
			} else if (b0 === 19 || b0 === 20) {
				if (!state.hasWidth && stack.length % 2 === 1) stack.shift()
				state.hasWidth = true
				state.nStems += stack.length >>> 1
				stack.length = 0
				pos += Math.ceil(state.nStems / 8)
			} else if (b0 === 21) {
				if (!state.hasWidth && stack.length > 2) stack.shift()
				state.hasWidth = true
				if (state.open) segments.push({ command: 'Z' })
				state.x += stack[0] ?? 0
				state.y += stack[1] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 22) {
				if (!state.hasWidth && stack.length > 1) stack.shift()
				state.hasWidth = true
				if (state.open) segments.push({ command: 'Z' })
				state.x += stack[0] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 4) {
				if (!state.hasWidth && stack.length > 1) stack.shift()
				state.hasWidth = true
				if (state.open) segments.push({ command: 'Z' })
				state.y += stack[0] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 5) {
				for (let i = 0; i + 1 < stack.length; i += 2) {
					state.x += stack[i] ?? 0
					state.y += stack[i + 1] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
				}
				stack.length = 0
			} else if (b0 === 6 || b0 === 7) {
				for (let i = 0; i < stack.length; i += 1) {
					const isHoriz = b0 === 6 ? i % 2 === 0 : i % 2 === 1
					if (isHoriz) state.x += stack[i] ?? 0
					else state.y += stack[i] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
				}
				stack.length = 0
			} else if (b0 === 8) {
				for (let i = 0; i + 5 < stack.length; i += 6) {
					const x1 = state.x + (stack[i] ?? 0)
					const y1 = state.y + (stack[i + 1] ?? 0)
					const x2 = x1 + (stack[i + 2] ?? 0)
					const y2 = y1 + (stack[i + 3] ?? 0)
					const x3 = x2 + (stack[i + 4] ?? 0)
					const y3 = y2 + (stack[i + 5] ?? 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
				}
				stack.length = 0
			} else if (b0 === 24) {
				const curveEnd = Math.floor((stack.length - 2) / 6) * 6
				for (let i = 0; i < curveEnd; i += 6) {
					const x1 = state.x + (stack[i] ?? 0)
					const y1 = state.y + (stack[i + 1] ?? 0)
					const x2 = x1 + (stack[i + 2] ?? 0)
					const y2 = y1 + (stack[i + 3] ?? 0)
					const x3 = x2 + (stack[i + 4] ?? 0)
					const y3 = y2 + (stack[i + 5] ?? 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
				}
				if (curveEnd + 1 < stack.length) {
					state.x += stack[curveEnd] ?? 0
					state.y += stack[curveEnd + 1] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
				}
				stack.length = 0
			} else if (b0 === 25) {
				const lineEnd = Math.floor((stack.length - 6) / 2) * 2
				for (let i = 0; i < lineEnd; i += 2) {
					state.x += stack[i] ?? 0
					state.y += stack[i + 1] ?? 0
					segments.push({ command: 'L', x: state.x, y: state.y })
				}
				if (lineEnd + 5 < stack.length) {
					const x1 = state.x + (stack[lineEnd] ?? 0)
					const y1 = state.y + (stack[lineEnd + 1] ?? 0)
					const x2 = x1 + (stack[lineEnd + 2] ?? 0)
					const y2 = y1 + (stack[lineEnd + 3] ?? 0)
					const x3 = x2 + (stack[lineEnd + 4] ?? 0)
					const y3 = y2 + (stack[lineEnd + 5] ?? 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
				}
				stack.length = 0
			} else if (b0 === 26 || b0 === 27) {
				const hasStartDx = stack.length % 4 === 1
				const startOffset = hasStartDx ? 1 : 0
				for (let i = startOffset; i + 3 < stack.length; i += 4) {
					const lead = i === startOffset && hasStartDx ? (stack[0] ?? 0) : 0
					const x1 = state.x + (b0 === 26 ? lead : (stack[i] ?? 0))
					const y1 = state.y + (b0 === 26 ? (stack[i] ?? 0) : lead)
					const x2 = x1 + (stack[i + 1] ?? 0)
					const y2 = y1 + (stack[i + 2] ?? 0)
					const x3 = x2 + (b0 === 26 ? 0 : (stack[i + 3] ?? 0))
					const y3 = y2 + (b0 === 26 ? (stack[i + 3] ?? 0) : 0)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
				}
				stack.length = 0
			} else if (b0 === 30 || b0 === 31) {
				const startHoriz = b0 === 31
				for (let stepIdx = 0; stepIdx * 4 + 3 < stack.length; stepIdx += 1) {
					const i = stepIdx * 4
					const horiz = stepIdx % 2 === 0 ? startHoriz : !startHoriz
					const isLast = i + 5 === stack.length
					const lastExtra = isLast ? (stack[i + 4] ?? 0) : 0
					const x1 = state.x + (horiz ? (stack[i] ?? 0) : 0)
					const y1 = state.y + (horiz ? 0 : (stack[i] ?? 0))
					const x2 = x1 + (stack[i + 1] ?? 0)
					const y2 = y1 + (stack[i + 2] ?? 0)
					const x3 = x2 + (horiz ? lastExtra : (stack[i + 3] ?? 0))
					const y3 = y2 + (horiz ? (stack[i + 3] ?? 0) : lastExtra)
					segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
					state.x = x3
					state.y = y3
					if (isLast) break
				}
				stack.length = 0
			} else {
				stack.length = 0
			}
		}
	}
	return false
}

/**
 * Executes a CFF Type 2 charstring program into normalized font-space outline segments.
 *
 * @param font - Parsed {@link PDFCFFFontData}
 * @param gid - Glyph index
 * @returns Array of {@link PDFOutlineSegment} commands transformed by `font.fontMatrix`
 *
 * @example
 * ```ts
 * typeof extractPDFCFFOutline // 'function'
 * ```
 */
export function extractPDFCFFOutline(font: PDFCFFFontData, gid: number): PDFOutline {
	const charBytes = font.charStrings[gid]
	if (charBytes === undefined) return []
	const fdIdx = font.fdSelect?.get(gid)
	const localSubrs =
		fdIdx !== undefined ? (font.fdPrivates[fdIdx]?.localSubrs ?? font.localSubrs) : font.localSubrs
	const stack: number[] = []
	const segments: PDFOutlineSegment[] = []
	const state = { x: 0, y: 0, open: false, hasWidth: false, nStems: 0 }
	execPDFType2Slice(font, localSubrs, charBytes, stack, segments, state, 0)
	const [a, b, c, d, e, f] = font.fontMatrix
	return segments.map((seg) => {
		if (seg.command === 'Z') return seg
		if (seg.command === 'M' || seg.command === 'L') {
			return { command: seg.command, x: a * seg.x + c * seg.y + e, y: b * seg.x + d * seg.y + f }
		}
		if (seg.command === 'C') {
			return {
				command: 'C',
				x1: a * seg.x1 + c * seg.y1 + e,
				y1: b * seg.x1 + d * seg.y1 + f,
				x2: a * seg.x2 + c * seg.y2 + e,
				y2: b * seg.x2 + d * seg.y2 + f,
				x: a * seg.x + c * seg.y + e,
				y: b * seg.x + d * seg.y + f,
			}
		}
		return seg
	})
}

/**
 * Executes a Type 1 charstring byte slice into outline segments.
 *
 * @param font - Parsed {@link PDFType1FontData}
 * @param bytes - Decrypted charstring or subroutine bytes
 * @param stack - Operand stack
 * @param psStack - PostScript `callothersubr`/`pop` return stack
 * @param segments - Output outline segment list
 * @param state - Mutable cursor and open-path state
 * @param depth - Current subroutine recursion depth
 * @returns True if `endchar` terminated execution; false otherwise
 *
 * @example
 * ```ts
 * typeof execPDFType1Slice // 'function'
 * ```
 */
export function execPDFType1Slice(
	font: PDFType1FontData,
	bytes: Uint8Array,
	stack: number[],
	psStack: number[],
	segments: PDFOutlineSegment[],
	state: { x: number; y: number; open: boolean },
	depth: number,
): boolean {
	if (depth > 16) return true
	let pos = 0
	for (let step = 0; step < bytes.length * 2 && pos < bytes.length; step += 1) {
		const b0 = bytes[pos] ?? 0
		if (b0 >= 32 && b0 <= 246) {
			stack.push(b0 - 139)
			pos += 1
		} else if (b0 >= 247 && b0 <= 250 && pos + 1 < bytes.length) {
			stack.push((b0 - 247) * 256 + (bytes[pos + 1] ?? 0) + 108)
			pos += 2
		} else if (b0 >= 251 && b0 <= 254 && pos + 1 < bytes.length) {
			stack.push(-(b0 - 251) * 256 - (bytes[pos + 1] ?? 0) - 108)
			pos += 2
		} else if (b0 === 255 && pos + 4 < bytes.length) {
			const raw =
				((bytes[pos + 1] ?? 0) << 24) |
				((bytes[pos + 2] ?? 0) << 16) |
				((bytes[pos + 3] ?? 0) << 8) |
				(bytes[pos + 4] ?? 0)
			stack.push(raw | 0)
			pos += 5
		} else if (b0 === 12 && pos + 1 < bytes.length) {
			const b1 = bytes[pos + 1] ?? 0
			pos += 2
			if (b1 === 7) {
				state.x = stack[0] ?? 0
				state.y = stack[1] ?? 0
				stack.length = 0
			} else if (b1 === 12) {
				const num2 = stack.pop() ?? 1
				const num1 = stack.pop() ?? 0
				stack.push(num2 === 0 ? 0 : num1 / num2)
			} else if (b1 === 16) {
				const otherSubr = stack.pop() ?? 0
				const nArgs = stack.pop() ?? 0
				const args = stack.splice(Math.max(0, stack.length - nArgs), nArgs)
				if (otherSubr === 0 && args.length >= 3) {
					psStack.push(args[0] ?? 0, args[1] ?? 0)
				} else {
					for (let k = args.length - 1; k >= 0; k -= 1) psStack.push(args[k] ?? 0)
				}
			} else if (b1 === 17) {
				stack.push(psStack.pop() ?? 0)
			} else {
				stack.length = 0
			}
		} else {
			pos += 1
			if (b0 === 10) {
				const idx = stack.pop() ?? 0
				const sub = font.subrs[idx]
				if (
					sub !== undefined &&
					execPDFType1Slice(font, sub, stack, psStack, segments, state, depth + 1)
				) {
					return true
				}
			} else if (b0 === 11) {
				return false
			} else if (b0 === 14) {
				if (state.open) segments.push({ command: 'Z' })
				stack.length = 0
				return true
			} else if (b0 === 9) {
				if (state.open) {
					segments.push({ command: 'Z' })
					state.open = false
				}
				stack.length = 0
			} else if (b0 === 13) {
				state.x = stack[0] ?? 0
				state.y = 0
				stack.length = 0
			} else if (b0 === 21) {
				state.x += stack[0] ?? 0
				state.y += stack[1] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 22) {
				state.x += stack[0] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 4) {
				state.y += stack[0] ?? 0
				segments.push({ command: 'M', x: state.x, y: state.y })
				state.open = true
				stack.length = 0
			} else if (b0 === 5) {
				state.x += stack[0] ?? 0
				state.y += stack[1] ?? 0
				segments.push({ command: 'L', x: state.x, y: state.y })
				stack.length = 0
			} else if (b0 === 6) {
				state.x += stack[0] ?? 0
				segments.push({ command: 'L', x: state.x, y: state.y })
				stack.length = 0
			} else if (b0 === 7) {
				state.y += stack[0] ?? 0
				segments.push({ command: 'L', x: state.x, y: state.y })
				stack.length = 0
			} else if (b0 === 8) {
				const x1 = state.x + (stack[0] ?? 0)
				const y1 = state.y + (stack[1] ?? 0)
				const x2 = x1 + (stack[2] ?? 0)
				const y2 = y1 + (stack[3] ?? 0)
				const x3 = x2 + (stack[4] ?? 0)
				const y3 = y2 + (stack[5] ?? 0)
				segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
				state.x = x3
				state.y = y3
				stack.length = 0
			} else if (b0 === 30) {
				const x1 = state.x
				const y1 = state.y + (stack[0] ?? 0)
				const x2 = x1 + (stack[1] ?? 0)
				const y2 = y1 + (stack[2] ?? 0)
				const x3 = x2 + (stack[3] ?? 0)
				const y3 = y2
				segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
				state.x = x3
				state.y = y3
				stack.length = 0
			} else if (b0 === 31) {
				const x1 = state.x + (stack[0] ?? 0)
				const y1 = state.y
				const x2 = x1 + (stack[1] ?? 0)
				const y2 = y1 + (stack[2] ?? 0)
				const x3 = x2
				const y3 = y2 + (stack[3] ?? 0)
				segments.push({ command: 'C', x1, y1, x2, y2, x: x3, y: y3 })
				state.x = x3
				state.y = y3
				stack.length = 0
			} else {
				stack.length = 0
			}
		}
	}
	return false
}

/**
 * Extracts normalized font-space vector outline segments for a Type 1 glyph by name.
 *
 * @param font - Parsed {@link PDFType1FontData}
 * @param glyphName - PostScript glyph name such as `'A'` or `'dollar'`
 * @returns Outline segments transformed by `font.fontMatrix`
 *
 * @example
 * ```ts
 * typeof extractPDFType1Outline // 'function'
 * ```
 */
export function extractPDFType1Outline(font: PDFType1FontData, glyphName: string): PDFOutline {
	const bytes = font.charStrings.get(glyphName)
	if (bytes === undefined) return []
	const stack: number[] = []
	const psStack: number[] = []
	const segments: PDFOutlineSegment[] = []
	const state = { x: 0, y: 0, open: false }
	execPDFType1Slice(font, bytes, stack, psStack, segments, state, 0)
	const [a, b, c, d, e, f] = font.fontMatrix
	return segments.map((seg) => {
		if (seg.command === 'Z') return seg
		if (seg.command === 'M' || seg.command === 'L') {
			return { command: seg.command, x: a * seg.x + c * seg.y + e, y: b * seg.x + d * seg.y + f }
		}
		if (seg.command === 'C') {
			return {
				command: 'C',
				x1: a * seg.x1 + c * seg.y1 + e,
				y1: b * seg.x1 + d * seg.y1 + f,
				x2: a * seg.x2 + c * seg.y2 + e,
				y2: b * seg.x2 + d * seg.y2 + f,
				x: a * seg.x + c * seg.y + e,
				y: b * seg.x + d * seg.y + f,
			}
		}
		return seg
	})
}

/**
 * Computes stroked polygon contours from open or closed polylines with caps, joins, and dash patterns.
 *
 * @param contours - Input polylines in pixel space
 * @param lineWidth - Stroke width in pixels
 * @param lineCap - Line cap (`0` butt, `1` round, `2` square)
 * @param lineJoin - Line join (`0` miter, `1` round, `2` bevel)
 * @param miterLimit - Maximum miter length ratio
 * @param dashArray - Dash on/off pixel lengths (empty for solid)
 * @param dashPhase - Initial dash offset in pixels
 * @param closed - If `true`, joins last vertex back to first vertex
 * @returns Filled polygon contours approximating the stroked geometry
 *
 * @example
 * ```ts
 * strokePDFContours([[[0, 0], [10, 0]]], 2, 0, 0, 4, [], 0, false).length // 1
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
 * Computes the starting dash pattern index and remaining segment length for `dashPhase`.
 *
 * @param pattern - Even-length dash on/off array
 * @param dashPhase - Initial phase offset in pixels
 * @returns Tuple `{ index, remaining }`
 *
 * @example
 * ```ts
 * resolvePDFDashStart([4, 2], 1) // { index: 0, remaining: 3 }
 * ```
 */
export function resolvePDFDashStart(
	pattern: readonly number[],
	dashPhase: number,
): { readonly index: number; readonly remaining: number } {
	const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
	const startOffset = ((dashPhase % cycle) + cycle) % cycle
	let patIdx = 0
	let rem = startOffset
	for (let step = 0; step < pattern.length; step += 1) {
		const len = Math.max(0, pattern[patIdx] ?? 0)
		if (rem < len) return { index: patIdx, remaining: len - rem }
		rem -= len
		patIdx = (patIdx + 1) % pattern.length
	}
	return { index: 0, remaining: Math.max(1e-4, pattern[0] ?? 1) }
}

/**
 * Splits polylines according to a PDF dash pattern `[on, off, ...]` and `dashPhase`.
 *
 * @param contours - Input polylines
 * @param dashArray - Positive dash lengths
 * @param dashPhase - Starting offset into the dash pattern
 * @param closed - Whether input contours are closed rings
 * @returns Array of visible dashed sub-polylines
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
): ReadonlyArray<{ readonly poly: PDFContour; readonly closed: boolean }> {
	const pattern = dashArray.length % 2 === 1 ? [...dashArray, ...dashArray] : dashArray
	const cycle = pattern.reduce((sum, v) => sum + Math.max(0, v), 0)
	if (cycle <= 1e-4) return contours.map((poly) => ({ poly, closed }))
	const result: Array<{ readonly poly: PDFContour; readonly closed: boolean }> = []
	for (const poly of contours) {
		if (poly.length < 2) continue
		const startDash = resolvePDFDashStart(pattern, dashPhase)
		const initialCurrent: PDFPoint[] =
			startDash.index % 2 === 0 && poly[0] !== undefined ? [poly[0]] : []
		const dashState = {
			patIdx: startDash.index,
			rem: startDash.remaining,
			drawing: startDash.index % 2 === 0,
			current: initialCurrent,
		}
		const segCount = closed ? poly.length : poly.length - 1
		for (let i = 0; i < segCount; i += 1) {
			const a = poly[i]
			const b = poly[(i + 1) % poly.length]
			if (a === undefined || b === undefined) continue
			const segLen = Math.hypot(b[0] - a[0], b[1] - a[1])
			if (segLen < 1e-5) continue
			let pos = 0
			for (let guard = 0; guard < 10_000 && pos < segLen - 1e-5; guard += 1) {
				const stepLen = Math.min(dashState.rem, segLen - pos)
				const nextPos = pos + stepLen
				const t = nextPos / segLen
				const pt: PDFPoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
				if (dashState.drawing) {
					if (dashState.current.length === 0) {
						const t0 = pos / segLen
						dashState.current.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0])
					}
					dashState.current.push(pt)
				}
				pos = nextPos
				dashState.rem -= stepLen
				if (dashState.rem <= 1e-5) {
					if (dashState.drawing && dashState.current.length >= 2) {
						result.push({ poly: dashState.current, closed: false })
					}
					dashState.current = []
					dashState.patIdx = (dashState.patIdx + 1) % pattern.length
					dashState.drawing = dashState.patIdx % 2 === 0
					dashState.rem = Math.max(1e-4, pattern[dashState.patIdx] ?? 1)
				}
			}
		}
		if (dashState.drawing && dashState.current.length >= 2) {
			result.push({ poly: dashState.current, closed: false })
		}
	}
	return result
}

/**
 * Builds an N-sided polygonal circle contour centered at `(cx, cy)` with radius `r`.
 *
 * @param cx - Center X
 * @param cy - Center Y
 * @param radius - Circle radius
 * @param sides - Polygon side count
 * @returns Closed {@link PDFContour}
 *
 * @example
 * ```ts
 * buildPDFCircleContour(0, 0, 5, 8).length // 8
 * ```
 */
export function buildPDFCircleContour(
	cx: number,
	cy: number,
	radius: number,
	sides: number,
): PDFContour {
	return Array.from({ length: sides }, (_, idx) => {
		const theta = (idx / sides) * Math.PI * 2
		return [cx + Math.cos(theta) * radius, cy + Math.sin(theta) * radius] as const
	})
}

/**
 * Builds stroked filled contours for a printable ASCII code point from Standard-14 stroke tables.
 *
 * @param codePoint - Unicode code point
 * @param matrix - Combined glyph-to-pixel transformation matrix
 * @param advanceEm - Glyph width in em units
 * @returns Pixel-space filled polygon contours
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
	const strokes = PDF_STANDARD_GLYPH_STROKES.get(codePoint)
	if (strokes === undefined) return []
	const widthFactor = Math.max(0.35, Math.min(1.1, advanceEm))
	const transformed = strokes.map((poly) =>
		poly.map(([gx, gy]) => transformPDFPoint(matrix, gx * widthFactor, gy)),
	)
	const strokePx = Math.max(0.75, Math.hypot(matrix[0], matrix[1]) * 0.085)
	return strokePDFContours(transformed, strokePx, 1, 1, 4, [], 0, false)
}

/**
 * Flattens a quadratic Bézier curve adaptively into `out` within pixel flatness `tolerance`.
 *
 * @param p0x - Start X in pixels
 * @param p0y - Start Y in pixels
 * @param p1x - Control X in pixels
 * @param p1y - Control Y in pixels
 * @param p2x - End X in pixels
 * @param p2y - End Y in pixels
 * @param tolerance - Maximum midpoint deviation in pixels
 * @param depth - Current subdivision depth
 * @param out - Target point array receiving intermediate and end vertices
 *
 * @example
 * ```ts
 * const pts: PDFPoint[] = [[0, 0]]; flattenPDFQuadratic(0, 0, 5, 10, 10, 0, 0.25, 0, pts); pts.length > 2 // true
 * ```
 */
export function flattenPDFQuadratic(
	p0x: number,
	p0y: number,
	p1x: number,
	p1y: number,
	p2x: number,
	p2y: number,
	tolerance: number,
	depth: number,
	out: PDFPoint[],
): void {
	const midChordX = (p0x + p2x) * 0.5
	const midChordY = (p0y + p2y) * 0.5
	const qx = (p0x + 2 * p1x + p2x) * 0.25
	const qy = (p0y + 2 * p1y + p2y) * 0.25
	if (depth >= 6 || Math.hypot(qx - midChordX, qy - midChordY) <= tolerance) {
		out.push([p2x, p2y])
		return
	}
	const m01x = (p0x + p1x) * 0.5
	const m01y = (p0y + p1y) * 0.5
	const m12x = (p1x + p2x) * 0.5
	const m12y = (p1y + p2y) * 0.5
	flattenPDFQuadratic(p0x, p0y, m01x, m01y, qx, qy, tolerance, depth + 1, out)
	flattenPDFQuadratic(qx, qy, m12x, m12y, p2x, p2y, tolerance, depth + 1, out)
}

/**
 * Flattens a cubic Bézier curve adaptively into `out` within pixel flatness `tolerance`.
 *
 * @param p0x - Start X in pixels
 * @param p0y - Start Y in pixels
 * @param p1x - Control 1 X in pixels
 * @param p1y - Control 1 Y in pixels
 * @param p2x - Control 2 X in pixels
 * @param p2y - Control 2 Y in pixels
 * @param p3x - End X in pixels
 * @param p3y - End Y in pixels
 * @param tolerance - Maximum deviation in pixels
 * @param depth - Current subdivision depth
 * @param out - Target point array receiving intermediate and end vertices
 *
 * @example
 * ```ts
 * const pts: PDFPoint[] = [[0, 0]]; flattenPDFCubic(0, 0, 3, 10, 7, 10, 10, 0, 0.25, 0, pts); pts.length > 2 // true
 * ```
 */
export function flattenPDFCubic(
	p0x: number,
	p0y: number,
	p1x: number,
	p1y: number,
	p2x: number,
	p2y: number,
	p3x: number,
	p3y: number,
	tolerance: number,
	depth: number,
	out: PDFPoint[],
): void {
	const dx = p3x - p0x
	const dy = p3y - p0y
	const d2 = Math.abs((p1x - p3x) * dy - (p1y - p3y) * dx)
	const d3 = Math.abs((p2x - p3x) * dy - (p2y - p3y) * dx)
	const lenSq = dx * dx + dy * dy
	if (depth >= 6 || (d2 + d3) * (d2 + d3) <= tolerance * tolerance * (lenSq + 1)) {
		out.push([p3x, p3y])
		return
	}
	const p01x = (p0x + p1x) * 0.5
	const p01y = (p0y + p1y) * 0.5
	const p12x = (p1x + p2x) * 0.5
	const p12y = (p1y + p2y) * 0.5
	const p23x = (p2x + p3x) * 0.5
	const p23y = (p2y + p3y) * 0.5
	const p012x = (p01x + p12x) * 0.5
	const p012y = (p01y + p12y) * 0.5
	const p123x = (p12x + p23x) * 0.5
	const p123y = (p12y + p23y) * 0.5
	const midX = (p012x + p123x) * 0.5
	const midY = (p012y + p123y) * 0.5
	flattenPDFCubic(p0x, p0y, p01x, p01y, p012x, p012y, midX, midY, tolerance, depth + 1, out)
	flattenPDFCubic(midX, midY, p123x, p123y, p23x, p23y, p3x, p3y, tolerance, depth + 1, out)
}

/**
 * Transforms and adaptively flattens a {@link PDFOutline} into pixel-space polyline contours.
 *
 * @param outline - Outline segment sequence
 * @param matrix - Font/user-to-pixel affine matrix
 * @param tolerance - Curve flatness tolerance in pixels (default `0.15`)
 * @returns Array of flattened contours
 *
 * @example
 * ```ts
 * flattenPDFOutline([{ command: 'M', x: 0, y: 0 }, { command: 'L', x: 1, y: 0 }, { command: 'L', x: 0, y: 1 }, { command: 'Z' }], [10, 0, 0, 10, 0, 0]).length // 1
 * ```
 */
export function flattenPDFOutline(
	outline: PDFOutline,
	matrix: PDFMatrix,
	tolerance = 0.15,
): readonly PDFContour[] {
	const contours: PDFContour[] = []
	let current: PDFPoint[] = []
	let curX = 0
	let curY = 0
	for (let i = 0; i < outline.length; i += 1) {
		const seg = outline[i]
		if (seg === undefined) continue
		if (seg.command === 'M') {
			if (current.length >= 3) contours.push(current)
			const pt = transformPDFPoint(matrix, seg.x, seg.y)
			curX = pt[0]
			curY = pt[1]
			current = [pt]
		} else if (seg.command === 'L') {
			const pt = transformPDFPoint(matrix, seg.x, seg.y)
			curX = pt[0]
			curY = pt[1]
			current.push(pt)
		} else if (seg.command === 'Q') {
			const c1 = transformPDFPoint(matrix, seg.x1, seg.y1)
			const end = transformPDFPoint(matrix, seg.x, seg.y)
			flattenPDFQuadratic(curX, curY, c1[0], c1[1], end[0], end[1], tolerance, 0, current)
			curX = end[0]
			curY = end[1]
		} else if (seg.command === 'C') {
			const c1 = transformPDFPoint(matrix, seg.x1, seg.y1)
			const c2 = transformPDFPoint(matrix, seg.x2, seg.y2)
			const end = transformPDFPoint(matrix, seg.x, seg.y)
			flattenPDFCubic(curX, curY, c1[0], c1[1], c2[0], c2[1], end[0], end[1], tolerance, 0, current)
			curX = end[0]
			curY = end[1]
		} else if (seg.command === 'Z') {
			if (current.length >= 3) contours.push(current)
			current = []
		}
	}
	if (current.length >= 3) contours.push(current)
	return contours
}

/**
 * Resolves a character or CID code to its glyph ID inside a CFF font program.
 *
 * @param font - Resolved font metadata
 * @param cff - Parsed CFF font data
 * @param code - Character byte or 2-byte CID
 * @returns Numeric GID
 *
 * @example
 * ```ts
 * typeof resolvePDFCFFGlyphId // 'function'
 * ```
 */
export function resolvePDFCFFGlyphId(
	font: PDFResolvedFont,
	cff: PDFCFFFontData,
	code: number,
): number {
	if (font.isTwoByte) {
		return font.cidToGid !== undefined
			? ((font.cidToGid[code * 2] ?? 0) << 8) | (font.cidToGid[code * 2 + 1] ?? 0)
			: code
	}
	const name =
		font.codeToName.get(code) ?? PDF_UNICODE_GLYPH_NAME.get(font.codeToUnicode.get(code) ?? code)
	if (name !== undefined && cff.nameToGid.has(name)) {
		return cff.nameToGid.get(name) ?? 0
	}
	return cff.codeToGid.get(code) ?? code
}

/**
 * Resolves a character code or 2-byte CID to outline segments using embedded font tables or Standard-14 fallback.
 *
 * @param font - Resolved {@link PDFResolvedFont}
 * @param code - Character byte or 2-byte CID
 * @returns Outline segments in normalized 1-em space
 *
 * @example
 * ```ts
 * typeof extractPDFGlyphOutline // 'function'
 * ```
 */
export function extractPDFGlyphOutline(font: PDFResolvedFont, code: number): PDFOutline {
	if (font.trueType !== undefined) {
		if (font.trueType.cff !== undefined) {
			return extractPDFCFFOutline(
				font.trueType.cff,
				resolvePDFCFFGlyphId(font, font.trueType.cff, code),
			)
		}
		if (font.isTwoByte) {
			const gid =
				font.cidToGid !== undefined
					? ((font.cidToGid[code * 2] ?? 0) << 8) | (font.cidToGid[code * 2 + 1] ?? 0)
					: code
			return extractPDFTrueTypeOutline(font.trueType, gid)
		}
		const mappedUnicode = font.toUnicode?.get(code)
		const uni =
			font.codeToUnicode.get(code) ??
			(mappedUnicode !== undefined && mappedUnicode.length > 0
				? mappedUnicode.codePointAt(0)
				: undefined) ??
			code
		const gid =
			font.trueType.unicodeToGid.get(uni) ??
			font.trueType.codeToGid.get(code) ??
			font.trueType.unicodeToGid.get(code) ??
			code
		return extractPDFTrueTypeOutline(font.trueType, gid)
	}
	if (font.cff !== undefined) {
		return extractPDFCFFOutline(font.cff, resolvePDFCFFGlyphId(font, font.cff, code))
	}
	if (font.type1 !== undefined) {
		const name =
			font.codeToName.get(code) ??
			font.type1.encoding.get(code) ??
			PDF_UNICODE_GLYPH_NAME.get(font.codeToUnicode.get(code) ?? code) ??
			PDF_STANDARD_ENCODING_NAMES.get(code) ??
			'.notdef'
		return extractPDFType1Outline(font.type1, name)
	}
	return []
}

/**
 * Computes fractional scanline coverage for one sub-scanline over `contours` into `coverage`.
 *
 * @param contours - Closed polygon contours in pixel space
 * @param scanY - Sub-scanline Y coordinate
 * @param weight - Sub-scanline weight (such as `0.25` for 4-row supersampling)
 * @param evenOdd - Uses even-odd fill rule when `true`; non-zero winding when `false`
 * @param width - Target strip pixel width
 * @param coverage - Row coverage accumulator buffer of length `width`
 * @param crossings - Reusable scratch array for edge intersection `[x, dir]` pairs
 *
 * @example
 * ```ts
 * const cov = new Float32Array(4); accumulatePDFScanlineCoverage([[[0, 0], [2, 0], [2, 2], [0, 2]]], 0.5, 1, false, 4, cov, []); cov[0] // 1
 * ```
 */
export function accumulatePDFScanlineCoverage(
	contours: readonly PDFContour[],
	scanY: number,
	weight: number,
	evenOdd: boolean,
	width: number,
	coverage: Float32Array,
	crossings: Array<readonly [x: number, dir: number]>,
): void {
	crossings.length = 0
	for (let c = 0; c < contours.length; c += 1) {
		const poly = contours[c]
		if (poly === undefined || poly.length < 3) continue
		const n = poly.length
		for (let i = 0; i < n; i += 1) {
			const p1 = poly[i]
			const p2 = poly[(i + 1) % n]
			if (p1 === undefined || p2 === undefined) continue
			const y1 = p1[1]
			const y2 = p2[1]
			if (y1 <= scanY && y2 > scanY) {
				const x = p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1)
				crossings.push([x, 1])
			} else if (y2 <= scanY && y1 > scanY) {
				const x = p1[0] + ((scanY - y1) * (p2[0] - p1[0])) / (y2 - y1)
				crossings.push([x, -1])
			}
		}
	}
	if (crossings.length < 2) return
	crossings.sort((a, b) => a[0] - b[0])
	if (evenOdd) {
		for (let i = 0; i + 1 < crossings.length; i += 2) {
			const x0 = Math.max(0, crossings[i]?.[0] ?? 0)
			const x1 = Math.min(width, crossings[i + 1]?.[0] ?? 0)
			if (x1 <= x0) continue
			const px0 = Math.floor(x0)
			const px1 = Math.floor(Math.max(x0, x1 - 1e-6))
			if (px0 === px1) {
				if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (x1 - x0) * weight
			} else {
				if (px0 >= 0 && px0 < width) {
					coverage[px0] = (coverage[px0] ?? 0) + (px0 + 1 - x0) * weight
				}
				for (let px = px0 + 1; px < px1; px += 1) {
					if (px >= 0 && px < width) coverage[px] = (coverage[px] ?? 0) + weight
				}
				if (px1 >= 0 && px1 < width) {
					coverage[px1] = (coverage[px1] ?? 0) + (x1 - px1) * weight
				}
			}
		}
		return
	}
	let winding = 0
	for (let i = 0; i + 1 < crossings.length; i += 1) {
		winding += crossings[i]?.[1] ?? 0
		if (winding === 0) continue
		const x0 = Math.max(0, crossings[i]?.[0] ?? 0)
		const x1 = Math.min(width, crossings[i + 1]?.[0] ?? 0)
		if (x1 <= x0) continue
		const px0 = Math.floor(x0)
		const px1 = Math.floor(Math.max(x0, x1 - 1e-6))
		if (px0 === px1) {
			if (px0 >= 0 && px0 < width) coverage[px0] = (coverage[px0] ?? 0) + (x1 - x0) * weight
		} else {
			if (px0 >= 0 && px0 < width) {
				coverage[px0] = (coverage[px0] ?? 0) + (px0 + 1 - x0) * weight
			}
			for (let px = px0 + 1; px < px1; px += 1) {
				if (px >= 0 && px < width) coverage[px] = (coverage[px] ?? 0) + weight
			}
			if (px1 >= 0 && px1 < width) {
				coverage[px1] = (coverage[px1] ?? 0) + (x1 - px1) * weight
			}
		}
	}
}

/**
 * Rasterizes filled polygon `contours` into an RGB24 `strip` buffer with 4x sub-scanline analytic coverage antialiasing.
 *
 * @param contours - Pixel-space polygon contours
 * @param rgb - Source RGB24 color `[r, g, b]`
 * @param alpha - Opacity in `[0..1]`
 * @param evenOdd - Uses even-odd fill rule when `true`; non-zero winding when `false`
 * @param clips - Active clipping regions
 * @param width - Strip width in pixels
 * @param y0 - Top global pixel Y of this strip
 * @param rows - Number of rows in this strip
 * @param strip - Mutable RGB24 strip buffer (`width * rows * 3`)
 * @param coverage - Reusable `Float32Array(width)` scratch buffer
 * @param clipCoverage - Reusable `Float32Array(width)` scratch buffer for non-rectangular clips
 *
 * @example
 * ```ts
 * const strip = new Uint8Array(4 * 4 * 3).fill(255)
 * rasterizePDFContoursIntoStrip([[[0, 0], [4, 0], [4, 4], [0, 4]]], [0, 0, 0], 1, false, [], 4, 0, 4, strip, new Float32Array(4), new Float32Array(4))
 * strip[0] // 0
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
			minX: Math.max(acc.minX, clip.minX),
			minY: Math.max(acc.minY, clip.minY),
			maxX: Math.min(acc.maxX, clip.maxX),
			maxY: Math.min(acc.maxY, clip.maxY),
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
	const crossings: Array<readonly [x: number, dir: number]> = []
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
				crossings,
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
						clip.evenOdd,
						width,
						clipCoverage,
						crossings,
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
 * Composites an image XObject into an RGB24 `strip` buffer using its affine pixel `matrix` and `clips`.
 *
 * @param matrix - Image-unit-square `[0..1]x[0..1]` to pixel-space affine matrix
 * @param image - Decoded {@link PDFDecodedImage}
 * @param alpha - Graphics state fill opacity in `[0..1]`
 * @param clips - Active clipping regions
 * @param width - Strip width in pixels
 * @param y0 - Top global pixel Y of this strip
 * @param rows - Number of rows in this strip
 * @param strip - Mutable RGB24 strip buffer
 *
 * @example
 * ```ts
 * const strip = new Uint8Array(2 * 2 * 3).fill(255)
 * compositePDFImageIntoStrip([2, 0, 0, -2, 0, 2], { width: 1, height: 1, rgb: Uint8Array.of(0, 0, 0) }, 1, [], 2, 0, 2, strip)
 * strip[0] // 0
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
			minX: Math.max(acc.minX, clip.minX),
			minY: Math.max(acc.minY, clip.minY),
			maxX: Math.min(acc.maxX, clip.maxX),
			maxY: Math.min(acc.maxY, clip.maxY),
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
			scaleX: width / widthPt,
			scaleY: height / heightPt,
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
			scaleX: width / widthPt,
			scaleY: height / heightPt,
		}
	}
	const budget = options?.maxTokens ?? PDF_GRID_PRESET_TOKENS[options?.preset ?? 'balanced']
	if (!isPDFPositiveInteger(budget)) {
		throw new PDFError(`Invalid grid maxTokens ${String(budget)}.`, { code: 'FORMAT' })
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
		scaleX: width / widthPt,
		scaleY: height / heightPt,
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
 * Multiplies two 6-element PDF 2D affine matrices `left * right`.
 *
 * @param left - Outer affine matrix `[a, b, c, d, e, f]`
 * @param right - Inner affine matrix `[a, b, c, d, e, f]`
 * @returns Combined affine matrix
 *
 * @example
 * ```ts
 * multiplyPDFMatrix([2, 0, 0, 2, 0, 0], [1, 0, 0, 1, 5, 3]) // [2, 0, 0, 2, 10, 6]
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
 * Transforms a 2D point `(x, y)` by a 6-element PDF affine matrix.
 *
 * @param matrix - Affine matrix `[a, b, c, d, e, f]`
 * @param x - Source X coordinate
 * @param y - Source Y coordinate
 * @returns Transformed `[x, y]` point
 *
 * @example
 * ```ts
 * transformPDFPoint([2, 0, 0, -1, 0, 10], 3, 4) // [6, 6]
 * ```
 */
export function transformPDFPoint(matrix: PDFMatrix, x: number, y: number): PDFPoint {
	return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
}

/**
 * Inverts a 6-element 2D affine matrix, returning `undefined` when singular.
 *
 * @param matrix - Affine matrix `[a, b, c, d, e, f]`
 * @returns Inverted affine matrix, or `undefined` when determinant is zero
 *
 * @example
 * ```ts
 * invertPDFMatrix([2, 0, 0, 2, 10, 20]) // [0.5, 0, 0, 0.5, -5, -10]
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
 * Computes the initial page-to-pixel transformation matrix for `cropBox`, `rotate`, and target buffer size.
 *
 * @param cropBox - Effective clipped `/CropBox` `[cx0, cy0, cx1, cy1]` in points
 * @param rotate - Normalized clockwise rotation (`0`, `90`, `180`, or `270`)
 * @param targetWidth - Target raster width in pixels
 * @param targetHeight - Target raster height in pixels
 * @param isotropic - If `true`, preserves uniform aspect ratio centered inside target; if `false`, fills target directly
 * @returns Initial CTM mapping PDF user space into top-down target pixel coordinates
 *
 * @example
 * ```ts
 * computePDFPageTransform([0, 0, 612, 792], 0, 612, 792) // [1, 0, 0, -1, 0, 792]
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
 * Drains all compressed byte chunks from a `CompressionStream` readable reader.
 *
 * @param reader - ReadableStream byte chunk reader
 * @returns Collected byte array chunks
 *
 * @example
 * ```ts
 * typeof readPDFCompressedChunks // 'function'
 * ```
 */
export async function readPDFCompressedChunks(
	reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<ReadonlyArray<Uint8Array<ArrayBuffer>>> {
	const parts: Array<Uint8Array<ArrayBuffer>> = []
	for (let step = 0; step < 1_000_000; step += 1) {
		const next = await reader.read()
		if (next.done) break
		parts.push(new Uint8Array(next.value))
	}
	return parts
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
	const reader = compressed.readable.getReader()
	const readTask = readPDFCompressedChunks(reader)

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
	const compressedParts = await readTask

	const idatLen = compressedParts.reduce((sum, part) => sum + part.length, 0)
	const idatPayload = new Uint8Array(idatLen)
	let idatPos = 0
	for (let i = 0; i < compressedParts.length; i += 1) {
		const part = compressedParts[i]
		if (part === undefined) continue
		idatPayload.set(part, idatPos)
		idatPos += part.length
	}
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
 * Builds a JPEG canonical Huffman lookup table from 16-bit-length counts and symbol values.
 *
 * @param counts - 16-entry array of code counts for bit lengths `1..16`
 * @param values - Ordered symbol values matching `counts`
 * @returns Accelerated {@link PDFJPEGHuffmanTable}
 *
 * @example
 * ```ts
 * buildPDFJPEGHuffmanTable(Uint8Array.from({ length: 16 }, () => 0), new Uint8Array(0)).fast.length // 256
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
 * Runs an 8x8 JPEG inverse discrete cosine transform over dequantized DCT coefficients into `out`.
 *
 * @param coeffs - 64 natural-order DCT coefficients
 * @param quant - 64 natural-order quantization scale entries
 * @param out - Target byte plane
 * @param outOffset - Top-left byte offset inside `out`
 * @param stride - Row stride of `out` in bytes
 *
 * @example
 * ```ts
 * const out = new Uint8Array(64); computePDFJPEGIDCTBlock(new Int16Array(64), new Int32Array(64), out, 0, 8); out[0] // 128
 * ```
 */
export function computePDFJPEGIDCTBlock(
	coeffs: Int16Array,
	quant: Int32Array,
	out: Uint8Array,
	outOffset: number,
	stride: number,
): void {
	const tmp = new Float64Array(64)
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
		const dstOff = outOffset + y * stride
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
			const clamped = Math.max(0, Math.min(255, Math.round(val + 128)))
			out[dstOff + x] = clamped
		}
	}
}

/**
 * Composites RGB24 pixels with an optional 8-bit alpha mask onto an opaque white `#FFFFFF` canvas.
 *
 * @param width - Image width in pixels
 * @param height - Image height in pixels
 * @param rgb - Source RGB24 buffer (`width * height * 3`)
 * @param alpha - Optional 8-bit alpha mask (`width * height`)
 * @returns White-composited RGB24 pixel buffer
 *
 * @example
 * ```ts
 * compositePDFWhiteRGB(1, 1, new Uint8Array([0, 0, 0]), new Uint8Array([0])) // Uint8Array [255, 255, 255]
 * ```
 */
export function compositePDFWhiteRGB(
	width: number,
	height: number,
	rgb: Uint8Array,
	alpha?: Uint8Array,
): Uint8Array<ArrayBuffer> {
	const count = width * height
	const out = new Uint8Array(count * 3)
	if (alpha === undefined) {
		out.set(rgb.subarray(0, count * 3))
		return out
	}
	for (let i = 0; i < count; i += 1) {
		const a = (alpha[i] ?? 255) / 255
		const inv = 1 - a
		out[i * 3] = Math.round((rgb[i * 3] ?? 0) * a + 255 * inv)
		out[i * 3 + 1] = Math.round((rgb[i * 3 + 1] ?? 0) * a + 255 * inv)
		out[i * 3 + 2] = Math.round((rgb[i * 3 + 2] ?? 0) * a + 255 * inv)
	}
	return out
}

/**
 * Maps a raw PDF color tuple in `[0..1]` under `space` to 8-bit `[r, g, b]`.
 *
 * @param space - Parsed {@link PDFColorSpace}
 * @param values - Normalized component values in `[0..1]`
 * @returns RGB24 triplet `[r, g, b]` in `0..255`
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
 * Extracts raw decoded pixel samples for an Image XObject or inline image into RGB24 and optional alpha.
 *
 * @param rawSamples - Decoded image sample bytes
 * @param width - Image width in pixels
 * @param height - Image height in pixels
 * @param space - Parsed {@link PDFColorSpace}
 * @param bpc - Bits per component (`1`, `2`, `4`, `8`, or `16`)
 * @param decode - Optional `/Decode` array `[min0, max0, ...]`
 * @param isMask - If `true`, treats 1-bit samples as an `ImageMask` painted with `maskFillRgb`
 * @param maskFillRgb - Fill color used when `isMask` is `true`
 * @param maskColorRange - Optional chroma-key `/Mask` array `[min0, max0, ...]`
 * @param smask - Optional already-decoded grayscale `/SMask` or 1-bit explicit `/Mask` image
 * @returns Decoded {@link PDFDecodedImage}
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
	smask?: {
		readonly width: number
		readonly height: number
		readonly samples: Uint8Array
		readonly binaryMask?: boolean
	},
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
 * Resolves a single-byte PDF font encoding dictionary or name into code-to-name and code-to-Unicode maps.
 *
 * @param encoding - Resolved `/Encoding` object (name or dictionary) or `undefined`
 * @param fallbackCodeToName - Optional fallback built-in font encoding map
 * @returns Tuple `{ codeToName, codeToUnicode }`
 *
 * @example
 * ```ts
 * resolvePDFEncodingMaps({ category: 'name', value: 'WinAnsiEncoding' }).codeToUnicode.get(65) // 65
 * ```
 */
export function resolvePDFEncodingMaps(
	encoding: PDFObject | undefined,
	fallbackCodeToName?: ReadonlyMap<number, string>,
): {
	readonly codeToName: ReadonlyMap<number, string>
	readonly codeToUnicode: ReadonlyMap<number, number>
} {
	const codeToName = new Map<number, string>()
	const codeToUnicode = new Map<number, number>()
	const baseEncoding = isPDFDict(encoding) ? encoding.get('BaseEncoding') : undefined
	const baseName = isPDFName(encoding)
		? encoding.value
		: isPDFName(baseEncoding)
			? baseEncoding.value
			: undefined

	if (baseName === 'MacRomanEncoding') {
		for (let c = 0; c < 256; c += 1) {
			const uni = PDF_MACROMAN_UNICODE[c]
			if (uni !== undefined) codeToUnicode.set(c, uni)
		}
	} else if (baseName === 'StandardEncoding') {
		for (const [c, name] of PDF_STANDARD_ENCODING_NAMES) {
			codeToName.set(c, name)
			const uni = PDF_GLYPH_NAME_UNICODE.get(name)
			if (uni !== undefined) codeToUnicode.set(c, uni)
		}
	} else if (
		baseName === 'WinAnsiEncoding' ||
		(encoding === undefined && fallbackCodeToName === undefined)
	) {
		for (let c = 0; c < 256; c += 1) {
			const uni = PDF_WINANSI_UNICODE[c]
			if (uni !== undefined) codeToUnicode.set(c, uni)
		}
	} else if (fallbackCodeToName !== undefined) {
		for (const [c, name] of fallbackCodeToName) {
			codeToName.set(c, name)
			const uni = PDF_GLYPH_NAME_UNICODE.get(name)
			if (uni !== undefined) codeToUnicode.set(c, uni)
		}
	}

	if (isPDFDict(encoding)) {
		const diffs = encoding.get('Differences')
		if (Array.isArray(diffs)) {
			let curCode = 0
			for (let i = 0; i < diffs.length; i += 1) {
				const entry = diffs[i]
				if (isFiniteNumber(entry)) {
					curCode = Math.floor(entry)
				} else if (isPDFName(entry)) {
					codeToName.set(curCode, entry.value)
					const uni = PDF_GLYPH_NAME_UNICODE.get(entry.value)
					if (uni !== undefined) codeToUnicode.set(curCode, uni)
					curCode += 1
				}
			}
		}
	}
	return { codeToName, codeToUnicode }
}

/**
 * Reads delta-encoded TrueType `glyf` X or Y coordinates into normalized 1-em units.
 *
 * @param sfnt - TrueType SFNT byte buffer
 * @param dv - DataView over `sfnt`
 * @param flags - Point flag bytes
 * @param startPos - Starting byte offset inside `sfnt`
 * @param shortMask - Flag bit indicating 1-byte delta (`2` for X, `4` for Y)
 * @param sameMask - Flag bit indicating positive/repeated delta (`16` for X, `32` for Y)
 * @param invEm - Reciprocal of `unitsPerEm`
 * @returns Tuple `[coordinates, nextByteOffset]`
 *
 * @example
 * ```ts
 * typeof readPDFTrueTypeCoords // 'function'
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
 * Extracts vector outline segments in 1-em normalized coordinates for a TrueType glyph `gid`.
 *
 * @param font - Parsed {@link PDFTrueTypeFontData}
 * @param gid - Glyph index inside `glyf`/`loca`
 * @param depth - Recursion guard depth for compound glyphs (default `0`)
 * @returns Sequence of {@link PDFOutlineSegment} commands in font space
 *
 * @example
 * ```ts
 * typeof extractPDFTrueTypeOutline // 'function'
 * ```
 */
export function extractPDFTrueTypeOutline(
	font: PDFTrueTypeFontData,
	gid: number,
	depth = 0,
): PDFOutline {
	if (depth > 8 || font.glyfOffset === 0 || font.locaOffset === 0 || gid < 0) return []
	if (font.numGlyphs > 0 && gid >= font.numGlyphs) return []
	const sfnt = font.sfnt
	const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
	const locaEntryBytes = font.indexToLocFormat === 0 ? 2 : 4
	if (font.locaOffset + (gid + 2) * locaEntryBytes > sfnt.length) return []
	const gOff =
		font.indexToLocFormat === 0
			? dv.getUint16(font.locaOffset + gid * 2, false) * 2
			: dv.getUint32(font.locaOffset + gid * 4, false)
	const gNext =
		font.indexToLocFormat === 0
			? dv.getUint16(font.locaOffset + (gid + 1) * 2, false) * 2
			: dv.getUint32(font.locaOffset + (gid + 1) * 4, false)
	if (gNext <= gOff || font.glyfOffset + gOff + 10 > sfnt.length) return []

	const start = font.glyfOffset + gOff
	const numContours = dv.getInt16(start, false)
	const invEm = 1 / font.unitsPerEm
	if (numContours < 0) {
		const out: PDFOutlineSegment[] = []
		let pos = start + 10
		for (let comp = 0; comp < 64 && pos + 4 <= sfnt.length; comp += 1) {
			const flags = dv.getUint16(pos, false)
			const compGid = dv.getUint16(pos + 2, false)
			pos += 4
			const dxRaw =
				(flags & 1) !== 0
					? (flags & 2) !== 0
						? dv.getInt16(pos, false)
						: dv.getUint16(pos, false)
					: (flags & 2) !== 0
						? dv.getInt8(pos)
						: dv.getUint8(pos)
			const dyRaw =
				(flags & 1) !== 0
					? (flags & 2) !== 0
						? dv.getInt16(pos + 2, false)
						: dv.getUint16(pos + 2, false)
					: (flags & 2) !== 0
						? dv.getInt8(pos + 1)
						: dv.getUint8(pos + 1)
			pos += (flags & 1) !== 0 ? 4 : 2
			const tx = (flags & 2) !== 0 ? dxRaw * invEm : 0
			const ty = (flags & 2) !== 0 ? dyRaw * invEm : 0
			const a =
				(flags & 8) !== 0
					? dv.getInt16(pos, false) / 16384
					: (flags & 64) !== 0 || (flags & 128) !== 0
						? dv.getInt16(pos, false) / 16384
						: 1
			const b = (flags & 128) !== 0 ? dv.getInt16(pos + 2, false) / 16384 : 0
			const c = (flags & 128) !== 0 ? dv.getInt16(pos + 4, false) / 16384 : 0
			const d =
				(flags & 8) !== 0
					? a
					: (flags & 64) !== 0
						? dv.getInt16(pos + 2, false) / 16384
						: (flags & 128) !== 0
							? dv.getInt16(pos + 6, false) / 16384
							: 1
			pos += (flags & 8) !== 0 ? 2 : (flags & 64) !== 0 ? 4 : (flags & 128) !== 0 ? 8 : 0
			const sub = extractPDFTrueTypeOutline(font, compGid, depth + 1)
			for (const seg of sub) {
				if (seg.command === 'Z') {
					out.push(seg)
				} else if (seg.command === 'M' || seg.command === 'L') {
					out.push({
						command: seg.command,
						x: a * seg.x + c * seg.y + tx,
						y: b * seg.x + d * seg.y + ty,
					})
				} else if (seg.command === 'Q') {
					out.push({
						command: 'Q',
						x1: a * seg.x1 + c * seg.y1 + tx,
						y1: b * seg.x1 + d * seg.y1 + ty,
						x: a * seg.x + c * seg.y + tx,
						y: b * seg.x + d * seg.y + ty,
					})
				}
			}
			if ((flags & 32) === 0) break
		}
		return out
	}
	if (numContours === 0 || start + 12 + numContours * 2 > sfnt.length) return []
	const endPts: number[] = []
	for (let i = 0; i < numContours; i += 1) {
		endPts.push(dv.getUint16(start + 10 + i * 2, false))
	}
	const numPts = (endPts[numContours - 1] ?? 0) + 1
	const insLen = dv.getUint16(start + 10 + numContours * 2, false)
	const flagsStart = start + 12 + numContours * 2 + insLen
	const flags: number[] = []
	let flagsPos = flagsStart
	for (let step = 0; step < numPts && flags.length < numPts && flagsPos < sfnt.length; step += 1) {
		const fl = sfnt[flagsPos] ?? 0
		flagsPos += 1
		flags.push(fl)
		if ((fl & 8) !== 0 && flagsPos < sfnt.length) {
			const rep = sfnt[flagsPos] ?? 0
			flagsPos += 1
			for (let r = 0; r < rep && flags.length < numPts; r += 1) flags.push(fl)
		}
	}
	if (flags.length < numPts) return []
	const [xs, ysPos] = readPDFTrueTypeCoords(sfnt, dv, flags, flagsPos, 2, 16, invEm)
	const [ys] = readPDFTrueTypeCoords(sfnt, dv, flags, ysPos, 4, 32, invEm)
	const out: PDFOutlineSegment[] = []
	let first = 0
	for (let contourIdx = 0; contourIdx < endPts.length; contourIdx += 1) {
		const last = endPts[contourIdx] ?? 0
		const count = last - first + 1
		if (count >= 2) {
			const p0x = xs[first] ?? 0
			const p0y = ys[first] ?? 0
			const p0On = ((flags[first] ?? 0) & 1) !== 0
			const pLastX = xs[last] ?? 0
			const pLastY = ys[last] ?? 0
			const pLastOn = ((flags[last] ?? 0) & 1) !== 0
			const startX = p0On ? p0x : pLastOn ? pLastX : (p0x + pLastX) * 0.5
			const startY = p0On ? p0y : pLastOn ? pLastY : (p0y + pLastY) * 0.5
			out.push({ command: 'M', x: startX, y: startY })
			let idx = p0On ? 1 : 0
			for (let step = 0; step <= count && idx < count; step += 1) {
				const cur = first + idx
				const curOn = ((flags[cur] ?? 0) & 1) !== 0
				const curX = xs[cur] ?? 0
				const curY = ys[cur] ?? 0
				if (curOn) {
					out.push({ command: 'L', x: curX, y: curY })
					idx += 1
				} else {
					const nextIdx = (idx + 1) % count
					const next = first + nextIdx
					const nextOn = ((flags[next] ?? 0) & 1) !== 0
					const nextX = xs[next] ?? 0
					const nextY = ys[next] ?? 0
					if (nextOn) {
						out.push({ command: 'Q', x1: curX, y1: curY, x: nextX, y: nextY })
						idx += 2
					} else {
						out.push({
							command: 'Q',
							x1: curX,
							y1: curY,
							x: (curX + nextX) * 0.5,
							y: (curY + nextY) * 0.5,
						})
						idx += 1
					}
				}
			}
			if (idx === count && !p0On) {
				// Already closed onto startX/startY if last point was off-curve
			} else if (idx <= count && p0On) {
				out.push({ command: 'L', x: startX, y: startY })
			}
			out.push({ command: 'Z' })
		}
		first = last + 1
	}
	return out
}

/**
 * Computes the CFF Type 2 subroutine bias for `count` subroutine entries.
 *
 * @param count - Number of entries in the subroutine INDEX
 * @returns Integer bias (`107`, `1131`, or `32768`)
 *
 * @example
 * ```ts
 * computePDFCFFSubrBias(10) // 107
 * ```
 */
export function computePDFCFFSubrBias(count: number): number {
	return count < 1240 ? 107 : count < 33_900 ? 1131 : 32_768
}

/**
 * Decodes a baseline, extended sequential, or progressive JPEG byte buffer into RGB24 pixels.
 *
 * @param bytes - Encoded JPEG or `DCTDecode` byte stream
 * @returns Decoded {@link PDFDecodedImage}
 * @throws {@link PDFError} With `FORMAT` or `UNSUPPORTED` when the JPEG stream is invalid or unsupported
 *
 * @example
 * ```ts
 * typeof decodePDFJPEG // 'function'
 * ```
 */
export function decodePDFJPEG(bytes: Uint8Array): PDFDecodedImage {
	return new PDFJPEGDecoder(bytes).decode()
}

/**
 * Resolves a named `/Image` XObject stream from a page's `/Resources` dictionary.
 *
 * @param page - Resolved PDF page handle
 * @param resources - Resolved page `/Resources` dictionary
 * @param imageName - XObject resource key without leading `/`
 * @param signal - Optional abort signal cancelling object reads
 * @returns Resolved image {@link PDFStream}, or `undefined` when absent or not a stream
 *
 * @example
 * ```ts
 * typeof resolvePDFPageImageXObject // 'function'
 * ```
 */
export async function resolvePDFPageImageXObject(
	page: PDFPageInterface,
	resources: PDFDict | undefined,
	imageName: string | undefined,
	signal?: AbortSignal,
): Promise<PDFStream | undefined> {
	if (resources === undefined || imageName === undefined) return undefined
	const rawXObjs = resources.get('XObject')
	const xobjDict = isPDFRef(rawXObjs) ? await page.document.resolve(rawXObjs, signal) : rawXObjs
	if (!isPDFDict(xobjDict)) return undefined
	const rawRef = xobjDict.get(imageName)
	const resolved = isPDFRef(rawRef) ? await page.document.resolve(rawRef, signal) : rawRef
	return isPDFStream(resolved) ? resolved : undefined
}

/**
 * Extracts a single-dominant-image scanned PDF page with zero-reencode `DCTDecode` passthrough when eligible.
 *
 * @param page - Resolved PDF page handle
 * @param signal - Optional abort signal cancelling reads and decoding
 * @returns Extracted {@link PDFScannedImage}, or `undefined` when the page contains text, vector artwork, or multiple images
 *
 * @example
 * ```ts
 * typeof extractPDFScannedImage // 'function'
 * ```
 */
export async function extractPDFScannedImage(
	page: PDFPageInterface,
	signal?: AbortSignal,
): Promise<PDFScannedImage | undefined> {
	checkPDFSignal(signal, 'Extracting scanned PDF page')
	const resources = await page.resources(signal)
	const content = await page.contents(signal)
	if (content.length === 0) return undefined
	const tokens = parsePDFContentTokens(content)
	const textOrVectorOps = new Set([
		'Tj',
		'TJ',
		"'",
		'"',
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
	let imageCount = 0
	let imageName: string | undefined = undefined
	let inlineStream: PDFStream | undefined = undefined
	let activeCtm: PDFMatrix = [1, 0, 0, 1, 0, 0]
	let imageCtm: PDFMatrix = [1, 0, 0, 1, 0, 0]
	const ctmStack: PDFMatrix[] = []
	const numStack: number[] = []
	let lastName: string | undefined = undefined

	for (let i = 0; i < tokens.length; i += 1) {
		const tok = tokens[i]
		if (tok === undefined) continue
		if (tok.category === 'number') {
			numStack.push(tok.value)
			continue
		}
		if (tok.category === 'name') {
			lastName = tok.value
			continue
		}
		if (tok.category === 'inline-image') {
			imageCount += 1
			inlineStream = { category: 'stream', dict: tok.dict, raw: tok.raw }
			imageCtm = activeCtm
			numStack.length = 0
			lastName = undefined
			continue
		}
		if (tok.category !== 'op') {
			numStack.length = 0
			lastName = undefined
			continue
		}
		const op = tok.value
		if (textOrVectorOps.has(op)) return undefined
		if (op === 'q') {
			ctmStack.push(activeCtm)
		} else if (op === 'Q') {
			activeCtm = ctmStack.pop() ?? activeCtm
		} else if (op === 'cm' && numStack.length >= 6) {
			const tail = numStack.slice(numStack.length - 6)
			activeCtm = multiplyPDFMatrix(activeCtm, [
				tail[0] ?? 1,
				tail[1] ?? 0,
				tail[2] ?? 0,
				tail[3] ?? 1,
				tail[4] ?? 0,
				tail[5] ?? 0,
			])
		} else if (op === 'Do' && lastName !== undefined) {
			imageCount += 1
			imageName = lastName
			imageCtm = activeCtm
		}
		numStack.length = 0
		lastName = undefined
	}
	if (imageCount !== 1) return undefined

	const xobjEntry =
		inlineStream !== undefined
			? inlineStream
			: await resolvePDFPageImageXObject(page, resources, imageName, signal)
	if (xobjEntry === undefined) return undefined
	const subtype = xobjEntry.dict.get('Subtype')
	if (inlineStream === undefined && (!isPDFName(subtype) || subtype.value !== 'Image')) {
		return undefined
	}
	const imgW = xobjEntry.dict.get('Width')
	const imgH = xobjEntry.dict.get('Height')
	if (!isPDFPositiveInteger(imgW) || !isPDFPositiveInteger(imgH)) return undefined

	const drawnW = Math.hypot(imageCtm[0], imageCtm[1])
	const drawnH = Math.hypot(imageCtm[2], imageCtm[3])
	const pageArea = page.width * page.height
	if (drawnW * drawnH < pageArea * 0.5) return undefined

	const filter = xobjEntry.dict.get('Filter')
	const isDirectJpeg =
		isPDFName(filter) &&
		(filter.value === 'DCTDecode' || filter.value === 'DCT') &&
		xobjEntry.dict.get('SMask') === undefined &&
		xobjEntry.dict.get('Mask') === undefined &&
		xobjEntry.dict.get('Decode') === undefined

	const cropMatchesImage =
		page.rotate === 0 &&
		Math.abs(page.cropBox[0]) < 0.5 &&
		Math.abs(page.cropBox[1]) < 0.5 &&
		Math.abs(page.cropBox[2] - imgW) < 0.5 &&
		Math.abs(page.cropBox[3] - imgH) < 0.5 &&
		Math.abs(imageCtm[0] - imgW) < 0.5 &&
		Math.abs(imageCtm[1]) < 0.1 &&
		Math.abs(imageCtm[2]) < 0.1 &&
		Math.abs(imageCtm[3] - imgH) < 0.5 &&
		Math.abs(imageCtm[4]) < 0.5 &&
		Math.abs(imageCtm[5]) < 0.5

	if (isDirectJpeg && cropMatchesImage) {
		const decoded = decodePDFJPEG(xobjEntry.raw)
		return {
			encoding: 'jpeg',
			width: decoded.width,
			height: decoded.height,
			pixels: decoded.rgb,
			jpeg: xobjEntry.raw,
		}
	}

	const pxPerPtX = drawnW > 0 ? imgW / drawnW : 1
	const pxPerPtY = drawnH > 0 ? imgH / drawnH : 1
	const swapped = page.rotate === 90 || page.rotate === 270
	const targetW = Math.max(1, Math.round(page.width * (swapped ? pxPerPtY : pxPerPtX)))
	const targetH = Math.max(1, Math.round(page.height * (swapped ? pxPerPtX : pxPerPtY)))
	const rendered = await renderPDFPage(page, {
		width: targetW,
		height: targetH,
		...(signal !== undefined ? { signal } : {}),
	})
	return {
		encoding: 'decoded',
		width: rendered.width,
		height: rendered.height,
		pixels: rendered.pixels,
	}
}

/**
 * Streams a PDF page as opaque white-composited RGB24 horizontal strips of bounded memory.
 *
 * @param page - Resolved PDF page handle
 * @param options - Optional target sizing, strip row height (default `64`), and abort signal
 * @returns Async generator yielding {@link PDFRasterStrip} buffers in top-to-bottom order
 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
 *
 * @example
 * ```ts
 * typeof streamPDFStrips // 'function'
 * ```
 */
export async function* streamPDFStrips(
	page: PDFPageInterface,
	options?: PDFRenderOptions,
): AsyncGenerator<PDFRasterStrip, void, undefined> {
	checkPDFSignal(options?.signal, 'Streaming PDF page strips')
	const stripRows = options?.stripRows ?? PDF_DEFAULT_STRIP_ROWS
	if (!isPDFPositiveInteger(stripRows)) {
		throw new PDFError(`Invalid stripRows ${String(stripRows)}; expected a positive integer.`, {
			code: 'FORMAT',
			context: { stripRows },
		})
	}
	const { width, height } = resolvePDFRenderDimensions(page.width, page.height, options)
	const renderer = new PDFPageRenderer(page, width, height, stripRows)
	await renderer.prepare(options?.signal)
	for await (const strip of renderer.strips(options?.signal)) {
		yield strip
	}
}

/**
 * Rasterizes a PDF page through the 64-row strip-streaming engine into an RGB24 {@link PDFRasterResult}.
 *
 * @param page - Resolved PDF page handle
 * @param options - Optional target sizing, strip row height (default `64`), and abort signal
 * @returns Assembled {@link PDFRasterResult} with `peakStripBytes` and streaming `.png()` encoder
 * @throws {@link PDFError} With `FORMAT`, `LIMIT`, `UNSUPPORTED`, or `ABORT` on failure
 *
 * @example
 * ```ts
 * typeof renderPDFPage // 'function'
 * ```
 */
export async function renderPDFPage(
	page: PDFPageInterface,
	options?: PDFRenderOptions,
): Promise<PDFRasterResult> {
	checkPDFSignal(options?.signal, 'Rendering PDF page')
	const stripRows = options?.stripRows ?? PDF_DEFAULT_STRIP_ROWS
	if (!isPDFPositiveInteger(stripRows)) {
		throw new PDFError(`Invalid stripRows ${String(stripRows)}; expected a positive integer.`, {
			code: 'FORMAT',
			context: { stripRows },
		})
	}
	const { width, height } = resolvePDFRenderDimensions(page.width, page.height, options)
	const renderer = new PDFPageRenderer(page, width, height, stripRows)
	await renderer.prepare(options?.signal)
	const pixels = new Uint8Array(width * height * 3)
	for await (const strip of renderer.strips(options?.signal)) {
		pixels.set(strip.pixels, strip.y * width * 3)
	}
	const peakStripBytes = renderer.peakStripBytes
	return {
		width,
		height,
		channels: 3,
		pixels,
		peakStripBytes,
		png: () => encodePDFPNG(width, height, pixels, options?.signal),
	}
}

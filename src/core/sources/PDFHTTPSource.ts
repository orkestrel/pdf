import type { PDFHTTPSourceOptions, PDFSourceInterface } from '../types.js'
import { isFunction } from '@orkestrel/contract'
import { PDF_PIECE_LIMIT } from '../constants.js'
import { PDFError } from '../errors.js'
import {
	buildPDFRangeHeaders,
	checkPDFRead,
	checkPDFSignal,
	checkPDFSourcePiece,
	checkPDFSourceSize,
	computePDFPieces,
	describePDFRangeResponse,
	describePDFReceivedValue,
	quotePDFFaultText,
	readPDFResponseBytes,
	requestPDFRange,
} from '../helpers.js'
import { parsePDFRangeResponse } from '../parsers.js'
import { isPDFHeaderRecord } from '../validators.js'

/**
 * Reads a remote PDF over HTTP using bounded `Range` byte requests.
 *
 * @remarks
 * Every read sends `Range: bytes=first-last` and accepts only a `206` response whose `Content-Range`
 * matches the exact requested byte span and total `size` and whose body contains exactly that many
 * bytes. Construct through {@link createPDFHTTPSource} to probe range support and discover `size`.
 *
 * @example
 * ```ts
 * const source = new PDFHTTPSource('https://example.com/doc.pdf', { size: 65536 })
 * const head = await source.read(0, 8)
 * ```
 */
export class PDFHTTPSource implements PDFSourceInterface {
	readonly #url: string
	readonly #size: number
	readonly #piece: number
	readonly #blockSize: number
	readonly #headers: Readonly<Record<string, string>> | undefined
	readonly #fetch: typeof fetch
	readonly #blocks = new Map<number, Uint8Array<ArrayBuffer>>()

	/**
	 * Creates an HTTP byte-range source over a PDF of known `size`.
	 *
	 * @param url - Remote PDF URL
	 * @param options - Known byte size, optional piece limit, headers, and custom `fetch`
	 */
	constructor(url: string | URL, options: PDFHTTPSourceOptions) {
		const { size, piece = PDF_PIECE_LIMIT } = options
		checkPDFSourceSize(size, 'An HTTP source')
		checkPDFSourcePiece(piece, 'An HTTP source')
		const { headers, fetch = globalThis.fetch } = options
		if (headers !== undefined && !isPDFHeaderRecord(headers)) {
			throw new PDFError(
				`An HTTP source needs headers to be a plain record of string values; it received ${describePDFReceivedValue(headers)}.`,
				{ code: 'SOURCE', context: { key: 'headers' } },
			)
		}
		if (!isFunction(fetch)) {
			throw new PDFError(
				`An HTTP source needs fetch to be a function; it received ${describePDFReceivedValue(fetch)}.`,
				{ code: 'SOURCE', context: { key: 'fetch' } },
			)
		}
		this.#url = String(url)
		this.#size = size
		this.#piece = piece
		this.#blockSize = Math.min(piece, 65_536)
		this.#headers = headers === undefined ? undefined : Object.freeze({ ...headers })
		this.#fetch = fetch
	}

	/** Holds the total byte length of the remote PDF. */
	get size(): number {
		return this.#size
	}

	/**
	 * Reads `length` bytes starting at `offset` using one or more bounded range requests.
	 *
	 * @param offset - Non-negative integer starting byte offset
	 * @param length - Non-negative integer byte count
	 * @param signal - Optional abort signal cancelling the HTTP requests
	 * @returns Fresh `Uint8Array<ArrayBuffer>` containing the requested bytes
	 */
	async read(
		offset: number,
		length: number,
		signal?: AbortSignal,
	): Promise<Uint8Array<ArrayBuffer>> {
		checkPDFRead(offset, length, this.#size)
		checkPDFSignal(signal, 'The read')
		if (length === 0) return new Uint8Array(0)
		if (length <= this.#blockSize) return this.#readCached(offset, length, signal)
		if (length <= this.#piece) return this.#readRange(offset, length, signal)
		const bytes = new Uint8Array(length)
		for (const [first, size] of computePDFPieces(offset, length, this.#piece)) {
			bytes.set(await this.#readRange(first, size, signal), first - offset)
		}
		return bytes
	}

	// Serves a small read from the bounded read-ahead block cache, spanning at most two aligned blocks.
	async #readCached(
		offset: number,
		length: number,
		signal: AbortSignal | undefined,
	): Promise<Uint8Array<ArrayBuffer>> {
		const blockSize = this.#blockSize
		const firstBlock = Math.floor(offset / blockSize)
		const lastBlock = Math.floor((offset + length - 1) / blockSize)
		if (firstBlock === lastBlock) {
			const block = await this.#readBlock(firstBlock, signal)
			const start = offset - firstBlock * blockSize
			return block.slice(start, start + length)
		}
		const out = new Uint8Array(length)
		const left = await this.#readBlock(firstBlock, signal)
		const leftStart = offset - firstBlock * blockSize
		const leftLen = left.length - leftStart
		out.set(left.subarray(leftStart), 0)
		const right = await this.#readBlock(lastBlock, signal)
		out.set(right.subarray(0, length - leftLen), leftLen)
		return out
	}

	// Reads and caches one aligned read-ahead block in LRU order up to 16 blocks.
	async #readBlock(
		blockIndex: number,
		signal: AbortSignal | undefined,
	): Promise<Uint8Array<ArrayBuffer>> {
		const cached = this.#blocks.get(blockIndex)
		if (cached !== undefined) {
			this.#blocks.delete(blockIndex)
			this.#blocks.set(blockIndex, cached)
			return cached
		}
		const start = blockIndex * this.#blockSize
		const length = Math.min(this.#blockSize, this.#size - start)
		const block = await this.#readRange(start, length, signal)
		if (this.#blocks.size >= 16) {
			const oldest = this.#blocks.keys().next().value
			if (oldest !== undefined) this.#blocks.delete(oldest)
		}
		this.#blocks.set(blockIndex, block)
		return block
	}

	// Sends one byte-range request and enforces exact 206 Content-Range and body length.
	async #readRange(
		offset: number,
		length: number,
		signal: AbortSignal | undefined,
	): Promise<Uint8Array<ArrayBuffer>> {
		const last = offset + length - 1
		const response = await requestPDFRange(
			this.#fetch,
			this.#url,
			buildPDFRangeHeaders(this.#headers, offset, last),
			signal,
		)
		const range = parsePDFRangeResponse(response)
		if (
			range === undefined ||
			range[0] !== offset ||
			range[1] !== last ||
			range[2] !== this.#size
		) {
			await response.body?.cancel()
			throw new PDFError(
				`The server answered range ${offset}-${last} of ${quotePDFFaultText(this.#url)} with ${describePDFRangeResponse(response)}; expected 206 with bytes ${offset}-${last}/${this.#size}.`,
				{ code: 'SOURCE', context: { offset, length, status: response.status } },
			)
		}
		const bytes = await readPDFResponseBytes(response, signal)
		if (bytes.length !== length) {
			throw new PDFError(
				`The server sent ${bytes.length} bytes for the ${length}-byte range at ${offset} of ${quotePDFFaultText(this.#url)}.`,
				{ code: 'SOURCE', context: { offset, length, received: bytes.length } },
			)
		}
		return bytes
	}
}

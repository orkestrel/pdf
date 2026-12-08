import type { PDFSourceInterface } from '../types.js'
import { checkPDFRead, checkPDFSignal } from '../helpers.js'

/**
 * Reads a PDF held in memory as a `Uint8Array` without copying the underlying buffer.
 *
 * @remarks
 * Copies only the requested slice on each `read` call so the caller retains ownership of the backing
 * buffer. Reads out of bounds reject with `SOURCE`, and aborted signals reject with `ABORT`.
 *
 * @example
 * ```ts
 * const source = new PDFInMemorySource(bytes)
 * const header = await source.read(0, 8)
 * ```
 */
export class PDFInMemorySource implements PDFSourceInterface {
	readonly #bytes: Uint8Array

	/**
	 * Creates an in-memory random-access PDF source.
	 *
	 * @param bytes - Complete PDF byte buffer
	 */
	constructor(bytes: Uint8Array) {
		this.#bytes = bytes
	}

	/** Holds the byte length of the backing PDF buffer. */
	get size(): number {
		return this.#bytes.length
	}

	/**
	 * Reads `length` bytes starting at `offset`.
	 *
	 * @param offset - Non-negative integer starting byte offset
	 * @param length - Non-negative integer byte count
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Fresh `Uint8Array<ArrayBuffer>` containing the requested slice
	 */
	async read(
		offset: number,
		length: number,
		signal?: AbortSignal,
	): Promise<Uint8Array<ArrayBuffer>> {
		checkPDFRead(offset, length, this.#bytes.length)
		checkPDFSignal(signal, 'The read')
		return new Uint8Array(this.#bytes.subarray(offset, offset + length))
	}
}

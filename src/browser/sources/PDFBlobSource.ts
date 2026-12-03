import type { PDFSourceInterface } from '@src/core'
import type { PDFBlobSourceOptions } from '../types.js'
import {
	buildPDFSourceError,
	checkPDFRead,
	checkPDFSignal,
	checkPDFSourcePiece,
	computePDFPieces,
	PDF_PIECE_LIMIT,
	PDFError,
} from '@src/core'

/**
 * Reads a PDF backed by a browser `Blob`, `File`, or OPFS `FileSystemFileHandle.getFile()` result.
 *
 * @remarks
 * Uses `blob.slice(offset, offset + length).arrayBuffer()` in bounded pieces without loading the
 * entire file into memory.
 *
 * @example
 * ```ts
 * const source = new PDFBlobSource(new Blob([bytes]))
 * const header = await source.read(0, 8)
 * ```
 */
export class PDFBlobSource implements PDFSourceInterface {
	readonly #blob: Blob
	readonly #piece: number

	/**
	 * Creates a random-access source over a `Blob` or `File`.
	 *
	 * @param blob - Backing `Blob` or `File` instance
	 * @param options - Optional maximum piece size per slice read
	 */
	constructor(blob: Blob, options?: PDFBlobSourceOptions) {
		const piece = options?.piece ?? PDF_PIECE_LIMIT
		checkPDFSourcePiece(piece, 'A blob source')
		this.#blob = blob
		this.#piece = piece
	}

	/** Holds the byte length of the backing `Blob`. */
	get size(): number {
		return this.#blob.size
	}

	/**
	 * Reads `length` bytes starting at `offset` using `Blob.prototype.slice`.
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
		checkPDFRead(offset, length, this.#blob.size)
		checkPDFSignal(signal, 'The read')
		if (length === 0) return new Uint8Array(0)
		const out = new Uint8Array(length)
		for (const [first, size] of computePDFPieces(offset, length, this.#piece)) {
			checkPDFSignal(signal, 'The read')
			const buffer = await this.#blob
				.slice(first, first + size)
				.arrayBuffer()
				.catch((error: unknown) => {
					throw buildPDFSourceError(error, 'The Blob slice could not be read.', signal)
				})
			checkPDFSignal(signal, 'The read')
			const chunk = new Uint8Array(buffer)
			if (chunk.length !== size) {
				throw new PDFError(
					`Blob slice at ${first} returned ${chunk.length} bytes instead of ${size}.`,
					{ code: 'SOURCE', context: { offset: first, length: size, received: chunk.length } },
				)
			}
			out.set(chunk, first - offset)
		}
		return out
	}
}

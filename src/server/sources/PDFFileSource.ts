import type { PDFSourceInterface } from '@src/core'
import type { PDFFileHandleInterface, PDFFileSourceOptions } from '../types.js'
import {
	buildPDFSourceError,
	checkPDFRead,
	checkPDFSignal,
	checkPDFSourcePiece,
	checkPDFSourceSize,
	computePDFPieces,
	PDF_PIECE_LIMIT,
	PDFError,
} from '@src/core'

/**
 * Reads a local PDF file in Node using positioned `FileHandle.read` calls without loading the whole file.
 *
 * @remarks
 * Holds an open `FileHandle` across reads for low-overhead random access and exposes {@link close}
 * to release the descriptor. Construct through {@link createPDFFileSource}.
 *
 * @example
 * ```ts
 * const source = await createPDFFileSource('document.pdf')
 * try {
 *   const header = await source.read(0, 8)
 * } finally {
 *   await source.close()
 * }
 * ```
 */
export class PDFFileSource implements PDFSourceInterface {
	readonly #handle: PDFFileHandleInterface
	readonly #size: number
	readonly #piece: number
	#closed = false

	/**
	 * Creates a positioned file source over an opened `FileHandle`.
	 *
	 * @param handle - Open read-only `FileHandle`
	 * @param options - File size in bytes and optional maximum read piece size
	 */
	constructor(handle: PDFFileHandleInterface, options: PDFFileSourceOptions) {
		const { size, piece = PDF_PIECE_LIMIT } = options
		checkPDFSourceSize(size, 'A file source')
		checkPDFSourcePiece(piece, 'A file source')
		this.#handle = handle
		this.#size = size
		this.#piece = piece
	}

	/** Holds the byte length of the opened file. */
	get size(): number {
		return this.#size
	}

	/** Reports whether {@link close} has been called on this source. */
	get closed(): boolean {
		return this.#closed
	}

	/**
	 * Reads `length` bytes starting at `offset` through positioned `FileHandle.read`.
	 *
	 * @param offset - Non-negative integer starting byte offset
	 * @param length - Non-negative integer byte count
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Fresh `Uint8Array<ArrayBuffer>` containing the requested bytes
	 */
	async read(
		offset: number,
		length: number,
		signal?: AbortSignal,
	): Promise<Uint8Array<ArrayBuffer>> {
		if (this.#closed) {
			throw new PDFError('Cannot read from a closed PDF file source.', { code: 'SOURCE' })
		}
		checkPDFRead(offset, length, this.#size)
		checkPDFSignal(signal, 'The read')
		const out = new Uint8Array(length)
		if (length === 0) return out
		for (const [first, size] of computePDFPieces(offset, length, this.#piece)) {
			checkPDFSignal(signal, 'The read')
			let filled = 0
			for (let attempt = 0; attempt <= size; attempt += 1) {
				if (filled === size) break
				const result = await this.#handle
					.read(out, first - offset + filled, size - filled, first + filled)
					.catch((error: unknown) => {
						throw buildPDFSourceError(error, 'The file handle read failed.', signal)
					})
				if (result.bytesRead === 0) {
					throw new PDFError(
						`The file returned unexpected EOF at offset ${first + filled} (${filled}/${size} bytes read).`,
						{ code: 'SOURCE', context: { offset: first + filled, expected: size, read: filled } },
					)
				}
				filled += result.bytesRead
			}
		}
		checkPDFSignal(signal, 'The read')
		return out
	}

	/**
	 * Closes the underlying `FileHandle`. Calling `close` more than once is a no-op.
	 */
	async close(): Promise<void> {
		if (this.#closed) return
		this.#closed = true
		await this.#handle.close()
	}
}

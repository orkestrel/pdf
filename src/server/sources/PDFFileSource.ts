import type {
	PDFFileHandleInterface,
	PDFFileSourceInterface,
	PDFFileSourceOptions,
} from '../types.js'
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
 * Holds an open `FileHandle` across reads for low-overhead random access and exposes
 * {@link PDFFileSource.destroy} to release the descriptor. Construct through
 * {@link createPDFFileSource}.
 *
 * @example
 * ```ts
 * const source = await createPDFFileSource('document.pdf')
 * try {
 *   const header = await source.read(0, 8)
 * } finally {
 *   await source.destroy()
 * }
 * ```
 */
export class PDFFileSource implements PDFFileSourceInterface {
	readonly #handle: PDFFileHandleInterface
	readonly #size: number
	readonly #piece: number
	#destroyed = false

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

	/** Indicates whether {@link PDFFileSource.destroy} released the file handle. */
	get destroyed(): boolean {
		return this.#destroyed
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
		if (this.#destroyed) {
			throw new PDFError('Cannot read from a destroyed PDF file source.', { code: 'STATE' })
		}
		checkPDFRead(offset, length, this.#size)
		checkPDFSignal(signal, 'The read')
		const out = new Uint8Array(length)
		if (length === 0) return out
		for (const [first, size] of computePDFPieces(offset, length, this.#piece)) {
			checkPDFSignal(signal, 'The read')
			await this.#fillPiece(out, first - offset, first, size, 0, signal)
		}
		checkPDFSignal(signal, 'The read')
		return out
	}

	/**
	 * Releases the underlying `FileHandle`; repeated calls do nothing.
	 */
	async destroy(): Promise<void> {
		if (this.#destroyed) return
		this.#destroyed = true
		await this.#handle.close()
	}

	// Fills `size` bytes of `out` at `target` from file `position`, repeating short reads from `filled` on.
	async #fillPiece(
		out: Uint8Array<ArrayBuffer>,
		target: number,
		position: number,
		size: number,
		filled: number,
		signal: AbortSignal | undefined,
	): Promise<void> {
		if (filled === size) return
		const result = await this.#handle
			.read(out, target + filled, size - filled, position + filled)
			.catch((error: unknown) => {
				throw buildPDFSourceError(error, 'The file handle read failed.', signal)
			})
		if (result.bytesRead === 0) {
			throw new PDFError(
				`The file returned unexpected EOF at offset ${position + filled} (${filled}/${size} bytes read).`,
				{ code: 'SOURCE', context: { offset: position + filled, expected: size, read: filled } },
			)
		}
		return this.#fillPiece(out, target, position, size, filled + result.bytesRead, signal)
	}
}

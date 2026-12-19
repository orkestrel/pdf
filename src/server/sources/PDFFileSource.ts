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
	readonly #blockSize: number
	readonly #blocks = new Map<number, Uint8Array<ArrayBuffer>>()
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
		this.#blockSize = Math.min(piece, 65_536)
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
		this.#assertAlive()
		checkPDFRead(offset, length, this.#size)
		checkPDFSignal(signal, 'The read')
		if (length === 0) return new Uint8Array(0)
		if (length <= this.#blockSize) return this.#readCached(offset, length, signal)
		const out = new Uint8Array(length)
		for (const [first, size] of computePDFPieces(offset, length, this.#piece)) {
			checkPDFSignal(signal, 'The read')
			await this.#fillPiece(out, first - offset, first, size, signal)
		}
		this.#assertAlive()
		checkPDFSignal(signal, 'The read')
		return out
	}

	/**
	 * Releases the underlying `FileHandle`; repeated calls do nothing.
	 */
	async destroy(): Promise<void> {
		if (this.#destroyed) return
		this.#destroyed = true
		this.#blocks.clear()
		await this.#handle.close()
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
		const size = Math.min(this.#blockSize, this.#size - start)
		const block = new Uint8Array(size)
		await this.#fillPiece(block, 0, start, size, signal)
		this.#assertAlive()
		if (this.#blocks.size >= 16) {
			const oldest = this.#blocks.keys().next().value
			if (oldest !== undefined) this.#blocks.delete(oldest)
		}
		this.#blocks.set(blockIndex, block)
		return block
	}

	// Iteratively fills `size` bytes of `out` at `target` from file `position`, repeating short reads without recursion.
	async #fillPiece(
		out: Uint8Array<ArrayBuffer>,
		target: number,
		position: number,
		size: number,
		signal: AbortSignal | undefined,
	): Promise<void> {
		let filled = 0
		for (let step = 0; step < size && filled < size; step += 1) {
			this.#assertAlive()
			checkPDFSignal(signal, 'The read')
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
			filled += result.bytesRead
		}
	}

	// Refuses reads on a handle that destroy() has already closed or begun closing.
	#assertAlive(): void {
		if (this.#destroyed) {
			throw new PDFError('Cannot read from a destroyed PDF file source.', { code: 'STATE' })
		}
	}
}

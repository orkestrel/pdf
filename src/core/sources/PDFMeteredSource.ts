import type { PDFReadMetrics, PDFSourceInterface } from '../types.js'

/**
 * Wraps a {@link PDFSourceInterface} to record cumulative read calls and fetched byte counts.
 *
 * @example
 * ```ts
 * const metered = new PDFMeteredSource(createPDFMemorySource(bytes))
 * await metered.read(0, 8)
 * metered.metrics.calls // 1
 * ```
 */
export class PDFMeteredSource implements PDFSourceInterface {
	readonly #inner: PDFSourceInterface
	#calls = 0
	#bytes = 0

	/**
	 * Creates a metered wrapper around an existing byte source.
	 *
	 * @param source - Underlying random-access byte source
	 */
	constructor(source: PDFSourceInterface) {
		this.#inner = source
	}

	/** Holds the total byte length of the wrapped source. */
	get size(): number {
		return this.#inner.size
	}

	/** Computes a snapshot of cumulative read metrics. */
	get metrics(): PDFReadMetrics {
		const size = this.#inner.size
		return {
			calls: this.#calls,
			bytes: this.#bytes,
			size,
			fraction: size === 0 ? 0 : this.#bytes / size,
		}
	}

	/**
	 * Reads `length` bytes starting at `offset` and updates cumulative read metrics.
	 *
	 * @param offset - Non-negative integer starting byte offset
	 * @param length - Non-negative integer byte count
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Fresh `Uint8Array<ArrayBuffer>` returned by the wrapped source
	 */
	async read(
		offset: number,
		length: number,
		signal?: AbortSignal,
	): Promise<Uint8Array<ArrayBuffer>> {
		const chunk = await this.#inner.read(offset, length, signal)
		this.#calls += 1
		this.#bytes += chunk.length
		return chunk
	}
}

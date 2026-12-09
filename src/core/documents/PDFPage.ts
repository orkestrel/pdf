import type {
	PDFBox,
	PDFDictionary,
	PDFDocumentInterface,
	PDFLimitPolicy,
	PDFObject,
	PDFPageInterface,
	PDFPageOptions,
	PDFReference,
	PDFStream,
} from '../types.js'
import { PDFError } from '../errors.js'
import { checkPDFSignal } from '../helpers.js'
import { isPDFDictionary, isPDFReference, isPDFStream } from '../validators.js'

/**
 * Represents one resolved PDF page with validated bounds and lazy resource/content loading.
 *
 * @example
 * ```ts
 * const page = await document.page(0)
 * const bytes = await page.contents()
 * ```
 */
export class PDFPage implements PDFPageInterface {
	readonly #index: number
	readonly #reference: PDFReference
	readonly #mediaBox: PDFBox
	readonly #cropBox: PDFBox
	readonly #rotate: number
	readonly #dictionary: PDFDictionary
	readonly #inheritedResources: PDFObject | undefined
	readonly #document: PDFDocumentInterface
	readonly #limits: PDFLimitPolicy

	/**
	 * Creates a page handle over its owning document and resolved page-tree metadata.
	 *
	 * @param document - Owning document used to lazily resolve indirect resources and streams
	 * @param options - Resolved page geometry, reference, dictionary, inherited resources, and safety caps
	 */
	constructor(document: PDFDocumentInterface, options: PDFPageOptions) {
		this.#index = options.index
		this.#reference = options.reference
		this.#mediaBox = options.mediaBox
		this.#cropBox = options.cropBox
		this.#rotate = options.rotate
		this.#dictionary = options.dictionary
		this.#inheritedResources = options.resources
		this.#document = document
		this.#limits = options.limits
	}

	/** Holds the zero-based page index. */
	get index(): number {
		return this.#index
	}

	/** Holds the one-based page number. */
	get number(): number {
		return this.#index + 1
	}

	/** Holds the indirect reference to the page dictionary. */
	get reference(): PDFReference {
		return this.#reference
	}

	/** Holds the resolved `/MediaBox` in points (mirrors PDF `/MediaBox`). */
	get mediaBox(): PDFBox {
		return this.#mediaBox
	}

	/** Holds the effective `/CropBox` clipped to `/MediaBox` in points (mirrors PDF `/CropBox`). */
	get cropBox(): PDFBox {
		return this.#cropBox
	}

	/** Holds the effective rotated page width in points. */
	get width(): number {
		const rawWidth = this.#cropBox[2] - this.#cropBox[0]
		const rawHeight = this.#cropBox[3] - this.#cropBox[1]
		return this.#rotate === 90 || this.#rotate === 270 ? rawHeight : rawWidth
	}

	/** Holds the effective rotated page height in points. */
	get height(): number {
		const rawWidth = this.#cropBox[2] - this.#cropBox[0]
		const rawHeight = this.#cropBox[3] - this.#cropBox[1]
		return this.#rotate === 90 || this.#rotate === 270 ? rawWidth : rawHeight
	}

	/** Holds the normalized page rotation (`0`, `90`, `180`, or `270`). */
	get rotate(): number {
		return this.#rotate
	}

	/** Holds the raw page dictionary. */
	get dictionary(): PDFDictionary {
		return this.#dictionary
	}

	/** Holds the owning PDF document used to resolve indirect resources and streams. */
	get document(): PDFDocumentInterface {
		return this.#document
	}

	/** Holds the document safety caps applied to this page. */
	get limits(): PDFLimitPolicy {
		return this.#limits
	}

	/**
	 * Resolves the page's effective `/Resources` dictionary, falling back to inherited `/Pages` resources.
	 *
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Resolved `/Resources` dictionary, or `undefined` when absent
	 */
	async resources(signal?: AbortSignal): Promise<PDFDictionary | undefined> {
		checkPDFSignal(signal, 'Reading page resources')
		const raw = this.#dictionary.get('Resources') ?? this.#inheritedResources
		if (raw === undefined || raw === null) return undefined
		const resolved = isPDFReference(raw) ? await this.#document.resolve(raw, signal) : raw
		if (resolved === null) return undefined
		if (!isPDFDictionary(resolved)) {
			throw new PDFError(`Page ${this.number} /Resources entry is not a dictionary.`, {
				code: 'FORMAT',
				context: { page: this.number },
			})
		}
		return resolved
	}

	/**
	 * Resolves and decodes all `/Contents` streams for this page in order.
	 *
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Concatenated decoded content stream bytes separated by LF
	 */
	async contents(signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
		checkPDFSignal(signal, 'Reading page contents')
		const entry = this.#dictionary.get('Contents')
		if (entry === undefined || entry === null) return new Uint8Array(0)
		const resolvedEntry = isPDFReference(entry)
			? await this.#document.resolve(entry, signal)
			: entry
		if (resolvedEntry === null) return new Uint8Array(0)
		const items: readonly PDFObject[] = Array.isArray(resolvedEntry)
			? resolvedEntry
			: [resolvedEntry]
		if (items.length > this.#limits.contents) {
			throw new PDFError(
				`Page ${this.number} references ${items.length} /Contents objects, exceeding limit ${this.#limits.contents}.`,
				{ code: 'LIMIT', context: { page: this.number, count: items.length } },
			)
		}
		const decodedParts: Array<Uint8Array<ArrayBuffer>> = []
		for (const item of items) {
			const stream = await this.#resolveContentStream(item, signal)
			if (stream === undefined) continue
			decodedParts.push(this.#document.decode(stream))
			const runningBytes = decodedParts.reduce((sum, part) => sum + part.length, 0)
			if (runningBytes > this.#limits.stream.bytes) {
				throw new PDFError(
					`Page ${this.number} decoded /Contents exceeded ${this.#limits.stream.bytes} bytes.`,
					{ code: 'LIMIT', context: { page: this.number, bytes: runningBytes } },
				)
			}
		}
		if (decodedParts.length === 0) return new Uint8Array(0)
		if (decodedParts.length === 1) return decodedParts[0] ?? new Uint8Array(0)
		const total = decodedParts.reduce((sum, part) => sum + part.length + 1, -1)
		if (total > this.#limits.stream.bytes) {
			throw new PDFError(
				`Page ${this.number} concatenated /Contents exceeded ${this.#limits.stream.bytes} bytes.`,
				{ code: 'LIMIT', context: { page: this.number, bytes: total } },
			)
		}
		const out = new Uint8Array(total)
		let offset = 0
		for (let index = 0; index < decodedParts.length; index += 1) {
			const part = decodedParts[index]
			if (part === undefined) continue
			out.set(part, offset)
			offset += part.length
			if (index + 1 < decodedParts.length) {
				out[offset] = 10
				offset += 1
			}
		}
		return out
	}

	async #resolveContentStream(
		item: PDFObject,
		signal: AbortSignal | undefined,
	): Promise<PDFStream | undefined> {
		const resolved = isPDFReference(item) ? await this.#document.resolve(item, signal) : item
		if (resolved === null) return undefined
		if (!isPDFStream(resolved)) {
			throw new PDFError(`Page ${this.number} /Contents entry is not a stream.`, {
				code: 'FORMAT',
				context: { page: this.number },
			})
		}
		return resolved
	}
}

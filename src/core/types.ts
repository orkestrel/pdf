import type { PDF_ERROR_CODES } from './constants.js'

/**
 * Names the condition a PDF failure carries, one of the {@link PDF_ERROR_CODES} members.
 *
 * @example
 * ```ts
 * const code: PDFErrorCode = 'FORMAT'
 * ```
 */
export type PDFErrorCode = (typeof PDF_ERROR_CODES)[number]

/**
 * Carries structured facts about a PDF failure beside its message.
 *
 * @example
 * ```ts
 * const context: PDFErrorContext = { offset: 0, length: 4 }
 * ```
 */
export type PDFErrorContext = Readonly<Record<string, unknown>>

/**
 * Configures one PDF failure with its condition code, optional context, and optional cause.
 *
 * @example
 * ```ts
 * const options: PDFErrorOptions = { code: 'FORMAT', context: { offset: 0 } }
 * ```
 */
export interface PDFErrorOptions {
	/** Names the failure condition. */
	readonly code: PDFErrorCode
	/** Holds structured values locating the failure. */
	readonly context?: PDFErrorContext
	/** Holds the underlying failure, preserved without coercion. */
	readonly cause?: unknown
}

/**
 * Defines a random-access byte source over a PDF document of known byte length.
 *
 * @example
 * ```ts
 * const source: PDFSourceInterface = createPDFMemorySource(bytes)
 * const header = await source.read(0, 8)
 * ```
 */
export interface PDFSourceInterface {
	/** Holds the total byte length of the source. */
	readonly size: number
	/**
	 * Reads `length` bytes starting at `offset`.
	 *
	 * @param offset - Non-negative integer starting byte offset
	 * @param length - Non-negative integer byte count to read
	 * @param signal - Optional abort signal cancelling the read
	 * @returns A fresh byte array containing exactly `length` bytes
	 */
	read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>
}

/**
 * Accepts either an in-memory byte array or a random-access {@link PDFSourceInterface}.
 *
 * @example
 * ```ts
 * const input: PDFSourceInput = new Uint8Array([37, 80, 68, 70])
 * ```
 */
export type PDFSourceInput = Uint8Array | PDFSourceInterface

/**
 * Configures an HTTP range byte source whose byte length is already known.
 *
 * @example
 * ```ts
 * const options: PDFHTTPSourceOptions = { size: 4096 }
 * ```
 */
export interface PDFHTTPSourceOptions {
	/** Holds the known byte length of the remote PDF. */
	readonly size: number
	/** Limits the maximum bytes requested per HTTP range request. */
	readonly piece?: number
	/** Supplies extra HTTP request headers merged with `Range`. */
	readonly headers?: Readonly<Record<string, string>>
	/** Supplies a custom `fetch` implementation. */
	readonly fetch?: typeof fetch
}

/**
 * Configures creation of an HTTP range byte source probed through a `bytes=0-0` request.
 *
 * @example
 * ```ts
 * const options: PDFHTTPSourceInput = { headers: { authorization: 'Bearer token' } }
 * ```
 */
export interface PDFHTTPSourceInput {
	/** Limits the maximum bytes requested per HTTP range request. */
	readonly piece?: number
	/** Supplies extra HTTP request headers merged with `Range`. */
	readonly headers?: Readonly<Record<string, string>>
	/** Supplies a custom `fetch` implementation. */
	readonly fetch?: typeof fetch
	/** Cancels the initial probe request when aborted. */
	readonly signal?: AbortSignal
}

/**
 * Bounds stream decompression output size and expansion ratio.
 *
 * @example
 * ```ts
 * const limits: PDFStreamLimits = { maxStreamBytes: 1024, maxExpansionRatio: 50 }
 * ```
 */
export interface PDFStreamLimits {
	/** Caps decoded stream output size in bytes. */
	readonly maxStreamBytes: number
	/** Caps decoded-to-compressed expansion ratio above the floor allowance. */
	readonly maxExpansionRatio: number
	/** Sets the minimum byte floor below which expansion ratio checks do not reject small streams. */
	readonly ratioFloor?: number
}

/**
 * Configures safety caps enforced while opening, parsing, and decoding a PDF document.
 *
 * @example
 * ```ts
 * const limits: Partial<PDFLimits> = { maxBoxExtent: 10_000 }
 * ```
 */
export interface PDFLimits {
	/** Caps decoded stream output size in bytes. */
	readonly maxStreamBytes: number
	/** Caps decoded-to-compressed expansion ratio above the ratio floor. */
	readonly maxExpansionRatio: number
	/** Caps the maximum number of `/Prev` cross-reference hops followed. */
	readonly maxPrevHops: number
	/** Caps the maximum nesting depth of the `/Pages` tree. */
	readonly maxPagesDepth: number
	/** Caps the maximum nesting depth of parsed PDF arrays and dictionaries. */
	readonly maxObjectDepth: number
	/** Caps the maximum width or height of `/MediaBox` and `/CropBox` in points. */
	readonly maxBoxExtent: number
	/** Caps the maximum number of content objects/streams resolved per page. */
	readonly maxObjectsPerPage: number
	/** Caps the maximum number of cached indirect objects in the document LRU cache. */
	readonly maxCacheEntries: number
}

/**
 * Configures bounded zlib or raw deflate decompression.
 *
 * @example
 * ```ts
 * const options: PDFInflateOptions = { maxBytes: 1024, maxRatio: 20 }
 * ```
 */
export interface PDFInflateOptions {
	/** Caps decoded output bytes. */
	readonly maxBytes?: number
	/** Caps expansion ratio above `ratioFloor`. */
	readonly maxRatio?: number
	/** Sets the small-stream byte floor before ratio rejection applies. */
	readonly ratioFloor?: number
}

/**
 * Mirrors PDF stream `/DecodeParms` settings used by predictors and LZW filters.
 *
 * @example
 * ```ts
 * const parms: PDFDecodeParms = { predictor: 12, colors: 3, bitsPerComponent: 8, columns: 128 }
 * ```
 */
export interface PDFDecodeParms {
	/** Mirrors `/Predictor` (1 = none, 2 = TIFF, 10-15 = PNG). */
	readonly predictor?: number
	/** Mirrors `/Colors` (channels per sample). */
	readonly colors?: number
	/** Mirrors `/BitsPerComponent` (bits per channel sample). */
	readonly bitsPerComponent?: number
	/** Mirrors `/Columns` (samples per row). */
	readonly columns?: number
	/** Mirrors `/EarlyChange` for LZWDecode (0 or 1). */
	readonly earlyChange?: number
}

/**
 * Represents a normalized PDF rectangle `[x0, y0, x1, y1]` in points.
 *
 * @example
 * ```ts
 * const box: PDFBox = [0, 0, 612, 792]
 * ```
 */
export type PDFBox = readonly [x0: number, y0: number, x1: number, y1: number]

/**
 * Represents a PDF name token such as `/FlateDecode` with its unescaped name value.
 *
 * @example
 * ```ts
 * const name: PDFName = { category: 'name', value: 'FlateDecode' }
 * ```
 */
export interface PDFName {
	/** Discriminates PDF names from other object variants. */
	readonly category: 'name'
	/** Holds the decoded name string without a leading slash. */
	readonly value: string
}

/**
 * Represents an indirect PDF object reference `id generation R`.
 *
 * @example
 * ```ts
 * const ref: PDFRef = { category: 'ref', id: 3, generation: 0 }
 * ```
 */
export interface PDFRef {
	/** Discriminates indirect references from other object variants. */
	readonly category: 'ref'
	/** Holds the non-negative indirect object number. */
	readonly id: number
	/** Holds the non-negative generation number. */
	readonly generation: number
}

/**
 * Represents a PDF dictionary mapping string keys to {@link PDFObject} values.
 *
 * @example
 * ```ts
 * const dict: PDFDict = new Map([['Count', 1]])
 * ```
 */
export type PDFDict = ReadonlyMap<string, PDFObject>

/**
 * Represents a PDF stream holding its dictionary and encoded payload bytes.
 *
 * @example
 * ```ts
 * const stream: PDFStream = { category: 'stream', dict: new Map(), raw: new Uint8Array(0) }
 * ```
 */
export interface PDFStream {
	/** Discriminates PDF streams from other object variants. */
	readonly category: 'stream'
	/** Holds the stream dictionary. */
	readonly dict: PDFDict
	/** Holds the raw encoded stream payload bytes. */
	readonly raw: Uint8Array<ArrayBuffer>
}

/**
 * Represents any parsed PDF syntactic object.
 *
 * @example
 * ```ts
 * const obj: PDFObject = { category: 'name', value: 'Catalog' }
 * ```
 */
export type PDFObject =
	| null
	| boolean
	| number
	| Uint8Array<ArrayBuffer>
	| PDFName
	| PDFRef
	| PDFDict
	| PDFStream
	| readonly PDFObject[]

/**
 * Reports byte-read efficiency metrics recorded for an opened PDF document.
 *
 * @example
 * ```ts
 * const fraction = document.reads.fraction
 * ```
 */
export interface PDFReadMetrics {
	/** Holds the total number of `source.read` calls issued. */
	readonly calls: number
	/** Holds the total number of bytes fetched from `source`. */
	readonly bytes: number
	/** Holds the underlying source byte length. */
	readonly size: number
	/** Holds `bytes / size` (or `0` when `size === 0`). */
	readonly fraction: number
}

/**
 * Configures opening a PDF document through {@link openPDF}.
 *
 * @example
 * ```ts
 * const doc = await openPDF(bytes, { limits: { maxStreamBytes: 1_048_576 } })
 * ```
 */
export interface OpenPDFOptions {
	/** Overrides any subset of {@link DEFAULT_PDF_LIMITS}. */
	readonly limits?: Partial<PDFLimits>
	/** Cancels opening and subsequent reads when aborted. */
	readonly signal?: AbortSignal
}

/**
 * Represents one resolved PDF page with validated geometry and lazy resource/content access.
 *
 * @example
 * ```ts
 * const page = await document.page(0)
 * const bytes = await page.contents()
 * ```
 */
export interface PDFPageInterface {
	/** Holds the zero-based page index. */
	readonly index: number
	/** Holds the one-based page number. */
	readonly number: number
	/** Holds the indirect reference to the page dictionary. */
	readonly reference: PDFRef
	/** Holds the resolved `/MediaBox` in points (mirrors PDF `/MediaBox`). */
	readonly mediaBox: PDFBox
	/** Holds the effective `/CropBox` clipped to `/MediaBox` in points (mirrors PDF `/CropBox`). */
	readonly cropBox: PDFBox
	/** Holds the effective rotated page width in points. */
	readonly width: number
	/** Holds the effective rotated page height in points. */
	readonly height: number
	/** Holds the normalized page rotation (`0`, `90`, `180`, or `270`). */
	readonly rotate: number
	/** Holds the raw page dictionary. */
	readonly dictionary: PDFDict
	/**
	 * Resolves the page's effective `/Resources` dictionary, inheriting from `/Pages` ancestors.
	 *
	 * @param signal - Optional abort signal cancelling the read
	 * @returns The resolved `/Resources` dictionary, or `undefined` when absent
	 */
	resources(signal?: AbortSignal): Promise<PDFDict | undefined>
	/**
	 * Resolves and decodes all `/Contents` streams for this page in order.
	 *
	 * @param signal - Optional abort signal cancelling the read
	 * @returns Concatenated decoded content stream bytes separated by LF
	 */
	contents(signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>
}

/**
 * Represents an opened random-access PDF document with lazy page and object resolution.
 *
 * @example
 * ```ts
 * const doc = await openPDF(source)
 * const first = await doc.page(0)
 * ```
 */
export interface PDFDocumentInterface {
	/** Holds the PDF header version string such as `'1.4'` or `'1.7'`. */
	readonly version: string
	/** Holds the declared page count from the `/Pages` root. */
	readonly count: number
	/** Holds the primary trailer dictionary. */
	readonly trailer: PDFDict
	/** Holds the resolved `/Root` catalog dictionary. */
	readonly catalog: PDFDict
	/** Holds cumulative random-access read metrics for this document. */
	readonly reads: PDFReadMetrics
	/**
	 * Lazily traverses `/Pages` to resolve the page at zero-based `index`.
	 *
	 * @param index - Zero-based page index
	 * @param signal - Optional abort signal cancelling the read
	 * @returns The resolved page handle
	 */
	page(index: number, signal?: AbortSignal): Promise<PDFPageInterface>
	/**
	 * Resolves an indirect reference, reading from source or `/ObjStm` on demand.
	 *
	 * @param ref - Indirect object reference to resolve
	 * @param signal - Optional abort signal cancelling the read
	 * @returns The resolved object, or `null` for free or missing entries
	 */
	resolve(ref: PDFRef, signal?: AbortSignal): Promise<PDFObject>
	/**
	 * Decodes a PDF stream through its `/Filter` pipeline and `/DecodeParms` predictors.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded stream bytes within configured safety limits
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer>
}

/**
 * Describes one entry in the cross-reference table or stream.
 *
 * @example
 * ```ts
 * const entry: PDFXRefEntry = { category: 'inuse', offset: 15, generation: 0 }
 * ```
 */
export type PDFXRefEntry =
	| {
			readonly category: 'free'
			readonly nextFree: number
			readonly generation: number
	  }
	| {
			readonly category: 'inuse'
			readonly offset: number
			readonly generation: number
	  }
	| {
			readonly category: 'compressed'
			readonly streamId: number
			readonly index: number
	  }

/**
 * Captures the parsed initial document metadata produced by opening a PDF source.
 *
 * @example
 * ```ts
 * const state: PDFTrailerState = { version: '1.7', trailer: new Map(), xref: new Map() }
 * ```
 */
export interface PDFTrailerState {
	/** Holds the header version string. */
	readonly version: string
	/** Holds the primary trailer dictionary. */
	readonly trailer: PDFDict
	/** Holds the merged cross-reference map indexed by object number. */
	readonly xref: ReadonlyMap<number, PDFXRefEntry>
}

/**
 * Captures the result of parsing a PDF indirect object definition header and body.
 *
 * @example
 * ```ts
 * const parsed: PDFIndirectObjectParse = { id: 1, generation: 0, value: 42, streamOffset: undefined, nextOffset: 18 }
 * ```
 */
export interface PDFIndirectObjectParse {
	/** Holds the parsed indirect object number. */
	readonly id: number
	/** Holds the parsed object generation number. */
	readonly generation: number
	/** Holds the parsed object value or stream dictionary. */
	readonly value: PDFObject
	/** Holds the relative byte offset where stream data begins, or `undefined` when not a stream. */
	readonly streamOffset: number | undefined
	/** Holds the byte offset immediately after `endobj` or after the `stream` header line break. */
	readonly nextOffset: number
}

/**
 * Holds inherited page-tree attributes accumulated while descending `/Pages`.
 *
 * @example
 * ```ts
 * const inherited: PDFPageInherited = { rotate: 0 }
 * ```
 */
export interface PDFPageInherited {
	/** Holds the nearest inherited `/MediaBox`. */
	readonly mediaBox?: PDFBox
	/** Holds the nearest inherited `/CropBox`. */
	readonly cropBox?: PDFBox
	/** Holds the nearest inherited `/Rotate`. */
	readonly rotate?: number
	/** Holds the nearest inherited `/Resources` object or reference. */
	readonly resources?: PDFObject
}

/**
 * Bundles the resolved page metadata needed to construct a {@link PDFPageInterface}.
 *
 * @example
 * ```ts
 * const init: PDFPageState = { index: 0, reference: { category: 'ref', id: 3, generation: 0 }, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0, dictionary: new Map() }
 * ```
 */
export interface PDFPageState {
	/** Holds the zero-based page index. */
	readonly index: number
	/** Holds the indirect page reference. */
	readonly reference: PDFRef
	/** Holds the resolved `/MediaBox`. */
	readonly mediaBox: PDFBox
	/** Holds the resolved `/CropBox` clipped to `/MediaBox`. */
	readonly cropBox: PDFBox
	/** Holds the normalized rotation in degrees. */
	readonly rotate: number
	/** Holds the page dictionary. */
	readonly dictionary: PDFDict
	/** Holds the inherited `/Resources` fallback when the page omits `/Resources`. */
	readonly inheritedResources?: PDFObject
}

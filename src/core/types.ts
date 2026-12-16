import type { PDF_ERROR_CODES, PDF_JOB_OPERATIONS, PDF_JOB_REFUSAL_CODES } from './constants.js'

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
 * const source: PDFSourceInterface = createPDFInMemorySource(bytes)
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
 * @remarks
 * Takes every {@link PDFHTTPSourceOptions} setting but `size`, which the probe reads, plus the
 * `signal` that cancels the probe request.
 *
 * @example
 * ```ts
 * const input: PDFHTTPSourceInput = { headers: { authorization: 'Bearer token' } }
 * ```
 */
export type PDFHTTPSourceInput = Omit<PDFHTTPSourceOptions, 'size'> & {
	/** Cancels the initial probe request when aborted. */
	readonly signal?: AbortSignal
}

/**
 * Holds the safety caps enforced while opening, parsing, and decoding a PDF document.
 *
 * @remarks
 * `stream.bytes` caps decoded stream output, `stream.ratio` caps the decoded-to-encoded expansion
 * ratio, and `stream.floor` is the decoded size below which the ratio cap never refuses. `hops` caps
 * followed `/Prev` cross-reference sections, `depth.pages` caps `/Pages` tree nesting,
 * `depth.objects` caps array and dictionary nesting, `extent` caps `/MediaBox` and `/CropBox` width
 * or height in points, `contents` caps `/Contents` streams per page, and `cache` caps cached
 * indirect objects.
 *
 * @example
 * ```ts
 * const limits: PDFLimitPolicy = PDF_DEFAULT_LIMIT_POLICY
 * limits.stream.bytes // 67108864
 * ```
 */
export interface PDFLimitPolicy {
	/** Holds the stream decompression caps. */
	readonly stream: {
		readonly bytes: number
		readonly ratio: number
		readonly floor: number
	}
	/** Caps the number of `/Prev` cross-reference hops followed. */
	readonly hops: number
	/** Holds the nesting caps of the `/Pages` tree and of parsed objects. */
	readonly depth: {
		readonly pages: number
		readonly objects: number
	}
	/** Caps the width or height of `/MediaBox` and `/CropBox` in points. */
	readonly extent: number
	/** Caps the number of content streams resolved per page (mirrors PDF `/Contents`). */
	readonly contents: number
	/** Caps the number of cached indirect objects in the document cache. */
	readonly cache: number
}

/**
 * Overrides any subset of {@link PDFLimitPolicy}, nested groups included.
 *
 * @example
 * ```ts
 * const input: PDFLimitInput = { stream: { bytes: 1_048_576 }, extent: 10_000 }
 * ```
 */
export interface PDFLimitInput {
	/** Overrides any stream decompression cap. */
	readonly stream?: Partial<PDFLimitPolicy['stream']>
	/** Overrides the `/Prev` hop cap. */
	readonly hops?: number
	/** Overrides any nesting cap. */
	readonly depth?: Partial<PDFLimitPolicy['depth']>
	/** Overrides the page box extent cap. */
	readonly extent?: number
	/** Overrides the per-page content stream cap. */
	readonly contents?: number
	/** Overrides the object cache cap. */
	readonly cache?: number
}

/**
 * Inflates raw RFC 1951 deflate bytes under an uncompressed byte ceiling.
 *
 * @remarks
 * `bytes` holds the raw deflate payload after stripping the 2-byte RFC 1950 zlib header, and
 * `limit` bounds the maximum uncompressed output length in bytes.
 *
 * @param bytes - Raw RFC 1951 deflate payload bytes
 * @param limit - Maximum uncompressed output byte length
 * @returns Inflated byte buffer
 *
 * @example
 * ```ts
 * const inflate: PDFStreamInflateFunction = (bytes) => new Uint8Array(bytes)
 * ```
 */
export type PDFStreamInflateFunction = (bytes: Uint8Array, limit: number) => Uint8Array<ArrayBuffer>

/**
 * Configures a stream decoder with the decompression caps and optional raw inflater it uses.
 *
 * @example
 * ```ts
 * const options: PDFStreamDecoderOptions = { limits: PDF_DEFAULT_LIMIT_POLICY.stream }
 * ```
 */
export interface PDFStreamDecoderOptions {
	/** Holds the output byte cap, expansion ratio cap, and small-stream floor. */
	readonly limits: PDFLimitPolicy['stream']
	/** Supplies an optional raw RFC 1951 deflate decoder replacing the default JS zlib inflater. */
	readonly inflate?: PDFStreamInflateFunction
}

/**
 * Defines a synchronous PDF stream filter decoder bound to decompression caps.
 *
 * @example
 * ```ts
 * const decoder: PDFStreamDecoderInterface = new PDFStreamDecoder({ limits: PDF_DEFAULT_LIMIT_POLICY.stream })
 * ```
 */
export interface PDFStreamDecoderInterface {
	/** Holds the decompression caps this decoder enforces. */
	readonly limits: PDFLimitPolicy['stream']
	/**
	 * Decodes a stream through its `/Filter` pipeline and `/DecodeParms` predictors.
	 *
	 * @param stream - Parsed PDF stream object
	 * @returns Decoded stream bytes
	 */
	decode(stream: PDFStream): Uint8Array<ArrayBuffer>
}

/**
 * Mirrors PDF stream `/DecodeParms` settings used by predictors and LZW filters.
 *
 * @example
 * ```ts
 * const policy: PDFDecodePolicy = { predictor: 12, colors: 3, bitsPerComponent: 8, columns: 128 }
 * ```
 */
export interface PDFDecodePolicy {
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
 * const reference: PDFReference = { category: 'reference', id: 3, generation: 0 }
 * ```
 */
export interface PDFReference {
	/** Discriminates indirect references from other object variants. */
	readonly category: 'reference'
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
 * const dictionary: PDFDictionary = new Map([['Count', 1]])
 * ```
 */
export type PDFDictionary = ReadonlyMap<string, PDFObject>

/**
 * Represents a PDF stream holding its dictionary and encoded payload bytes.
 *
 * @example
 * ```ts
 * const stream: PDFStream = { category: 'stream', dictionary: new Map(), raw: new Uint8Array(0) }
 * ```
 */
export interface PDFStream {
	/** Discriminates PDF streams from other object variants. */
	readonly category: 'stream'
	/** Holds the stream dictionary. */
	readonly dictionary: PDFDictionary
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
	| PDFReference
	| PDFDictionary
	| PDFStream
	| readonly PDFObject[]

/**
 * Reports the byte-read profile recorded for an opened PDF document.
 *
 * @example
 * ```ts
 * const fraction = document.reads.fraction
 * ```
 */
export interface PDFReadProfile {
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
 * Defines a byte source that records the profile of every read it forwards.
 *
 * @example
 * ```ts
 * const metered: PDFMeteredSourceInterface = new PDFMeteredSource(createPDFInMemorySource(bytes))
 * await metered.read(0, 8)
 * metered.profile.calls // 1
 * ```
 */
export interface PDFMeteredSourceInterface extends PDFSourceInterface {
	/** Holds a snapshot of the cumulative read profile. */
	readonly profile: PDFReadProfile
}

/**
 * Configures a PDF document's safety caps and the signal that cancels opening it.
 *
 * @example
 * ```ts
 * const document = await createPDFDocument(bytes, { limits: { stream: { bytes: 1_048_576 } } })
 * ```
 */
export interface PDFDocumentOptions {
	/** Overrides any subset of {@link PDF_DEFAULT_LIMIT_POLICY}. */
	readonly limits?: PDFLimitInput
	/** Cancels opening when aborted. */
	readonly signal?: AbortSignal
	/** Supplies an optional raw RFC 1951 deflate decoder forwarded to the document stream decoder. */
	readonly inflate?: PDFStreamInflateFunction
}

/**
 * Configures one resolved page of an opened document.
 *
 * @example
 * ```ts
 * const options: PDFPageOptions = { index: 0, reference: { category: 'reference', id: 3, generation: 0 }, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0, dictionary: new Map(), limits: PDF_DEFAULT_LIMIT_POLICY }
 * ```
 */
export interface PDFPageOptions {
	/** Holds the zero-based page index. */
	readonly index: number
	/** Holds the indirect page reference. */
	readonly reference: PDFReference
	/** Holds the resolved `/MediaBox` (mirrors PDF `/MediaBox`). */
	readonly mediaBox: PDFBox
	/** Holds the resolved `/CropBox` clipped to `/MediaBox` (mirrors PDF `/CropBox`). */
	readonly cropBox: PDFBox
	/** Holds the normalized rotation in degrees. */
	readonly rotate: number
	/** Holds the page dictionary. */
	readonly dictionary: PDFDictionary
	/** Holds the inherited `/Resources` fallback used when the page omits `/Resources`. */
	readonly resources?: PDFObject
	/** Holds the document safety caps applied to the page's content streams. */
	readonly limits: PDFLimitPolicy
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
	readonly reference: PDFReference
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
	readonly dictionary: PDFDictionary
	/** Holds the owning PDF document used to resolve indirect resources and streams. */
	readonly document: PDFDocumentInterface
	/** Holds the document safety caps applied to this page, when provided. */
	readonly limits?: PDFLimitPolicy
	/**
	 * Resolves the page's effective `/Resources` dictionary, inheriting from `/Pages` ancestors.
	 *
	 * @param signal - Optional abort signal cancelling the read
	 * @returns The resolved `/Resources` dictionary, or `undefined` when absent
	 */
	resources(signal?: AbortSignal): Promise<PDFDictionary | undefined>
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
 * const document = await createPDFDocument(source)
 * const first = await document.page(0)
 * ```
 */
export interface PDFDocumentInterface {
	/**
	 * Reads the header, cross-reference chain, catalog, and page count; repeated calls share one read.
	 *
	 * @param signal - Optional abort signal cancelling the reads
	 */
	open(signal?: AbortSignal): Promise<void>
	/** Holds the PDF header version string such as `'1.4'` or `'1.7'`. */
	readonly version: string
	/** Holds the declared page count from the `/Pages` root. */
	readonly count: number
	/** Holds the primary trailer dictionary. */
	readonly trailer: PDFDictionary
	/** Holds the resolved `/Root` catalog dictionary. */
	readonly catalog: PDFDictionary
	/** Holds the cumulative random-access read profile of this document. */
	readonly reads: PDFReadProfile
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
	 * @param reference - Indirect object reference to resolve
	 * @param signal - Optional abort signal cancelling the read
	 * @returns The resolved object, or `null` for free or missing entries
	 */
	resolve(reference: PDFReference, signal?: AbortSignal): Promise<PDFObject>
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
			readonly next: number
			readonly generation: number
	  }
	| {
			readonly category: 'inuse'
			readonly offset: number
			readonly generation: number
	  }
	| {
			readonly category: 'compressed'
			readonly stream: number
			readonly index: number
	  }

/**
 * Holds the cross-reference state an opened document reads objects through.
 *
 * @example
 * ```ts
 * const state: PDFDocumentState = { version: '1.7', trailer: new Map(), catalog: new Map(), pages: { category: 'reference', id: 2, generation: 0 }, count: 1 }
 * ```
 */
export interface PDFDocumentState {
	/** Holds the header version string. */
	readonly version: string
	/** Holds the primary trailer dictionary. */
	readonly trailer: PDFDictionary
	/** Holds the resolved `/Root` catalog dictionary. */
	readonly catalog: PDFDictionary
	/** Holds the reference to the `/Pages` root node. */
	readonly pages: PDFReference
	/** Holds the declared page count. */
	readonly count: number
}

/**
 * Holds one parsed indirect object definition and where its stream data or successor begins.
 *
 * @example
 * ```ts
 * const parsed: PDFIndirectObjectResult = { id: 1, generation: 0, value: 42, next: 18 }
 * ```
 */
export interface PDFIndirectObjectResult {
	/** Holds the parsed indirect object number. */
	readonly id: number
	/** Holds the parsed object generation number. */
	readonly generation: number
	/** Holds the parsed object value or stream dictionary. */
	readonly value: PDFObject
	/** Holds the relative byte offset where stream data begins, absent when the object is no stream. */
	readonly stream?: number
	/** Holds the byte offset immediately after `endobj` or after the `stream` header line break. */
	readonly next: number
}

/**
 * Holds where a dash pattern starts for a phase: the pattern slot and the length left in it.
 *
 * @example
 * ```ts
 * const start: PDFDashStart = { index: 0, left: 3 }
 * ```
 */
export interface PDFDashStart {
	/** Holds the index of the pattern slot the phase falls in. */
	readonly index: number
	/** Holds the length left in that slot after the phase. */
	readonly left: number
}

/**
 * Holds one parsed cross-reference section: its object entries and its trailer dictionary.
 *
 * @example
 * ```ts
 * const section: PDFXRefSection = { entries: new Map(), trailer: new Map() }
 * ```
 */
export interface PDFXRefSection {
	/** Holds the section's entries keyed by object number. */
	readonly entries: ReadonlyMap<number, PDFXRefEntry>
	/** Holds the trailer dictionary that follows or carries the section. */
	readonly trailer: PDFDictionary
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
	/** Holds the nearest inherited `/MediaBox` (mirrors PDF `/MediaBox`). */
	readonly mediaBox?: PDFBox
	/** Holds the nearest inherited `/CropBox` (mirrors PDF `/CropBox`). */
	readonly cropBox?: PDFBox
	/** Holds the nearest inherited `/Rotate`. */
	readonly rotate?: number
	/** Holds the nearest inherited `/Resources` object or reference. */
	readonly resources?: PDFObject
}

/**
 * Names a vision token budget preset supported by {@link computePDFGrid}.
 *
 * @example
 * ```ts
 * const preset: PDFGridPreset = 'balanced'
 * ```
 */
export type PDFGridPreset = 'sparse' | 'balanced' | 'dense'

/**
 * Configures target pixel grid calculation in {@link computePDFGrid}.
 *
 * @example
 * ```ts
 * const options: PDFGridOptions = { preset: 'dense' }
 * ```
 */
export interface PDFGridOptions {
	/** Selects a named vision token budget preset (`'sparse'` 300, `'balanced'` 512, `'dense'` 1008). */
	readonly preset?: PDFGridPreset
	/** Caps the number of vision grid tokens (`columns * rows`). */
	readonly tokens?: number
	/** Sets the target rendering resolution in dots per inch (72 points per inch). */
	readonly dpi?: number
	/** Sets an explicit target width in pixels. */
	readonly width?: number
	/** Sets an explicit target height in pixels. */
	readonly height?: number
	/** Sets the pixel alignment multiple for width and height. Default: `32`. */
	readonly align?: number
}

/**
 * Describes an aligned pixel buffer geometry and its vision-encoder patch grid.
 *
 * @example
 * ```ts
 * const grid: PDFGrid = { width: 640, height: 800, columns: 20, rows: 25, tokens: 500, scale: [1.0458, 1.0101] }
 * ```
 */
export interface PDFGrid {
	/** Holds the target pixel width. */
	readonly width: number
	/** Holds the target pixel height. */
	readonly height: number
	/** Holds the number of horizontal `align`-sized grid columns. */
	readonly columns: number
	/** Holds the number of vertical `align`-sized grid rows. */
	readonly rows: number
	/** Holds the total vision token count (`columns * rows`). */
	readonly tokens: number
	/** Holds the horizontal and vertical scale factors from points to pixels. */
	readonly scale: PDFPoint
}

/**
 * Configures the raster size and strip height of a page renderer created by {@link createPDFPageRenderer}.
 *
 * @example
 * ```ts
 * const input: PDFPageRendererInput = { preset: 'dense', rows: 64 }
 * ```
 */
export interface PDFPageRendererInput extends PDFGridOptions {
	/** Sets the number of pixel rows rendered per strip window. Default: `64`. */
	readonly rows?: number
}

/**
 * Configures a page renderer's resolved raster size and strip height.
 *
 * @example
 * ```ts
 * const options: PDFPageRendererOptions = { width: 640, height: 800, rows: 64 }
 * ```
 */
export interface PDFPageRendererOptions {
	/** Holds the raster width in pixels. */
	readonly width: number
	/** Holds the raster height in pixels. */
	readonly height: number
	/** Holds the number of pixel rows rendered per strip window. */
	readonly rows: number
}

/**
 * Defines a page rasterizer that streams strips, assembles a full raster, or extracts a scanned image.
 *
 * @example
 * ```ts
 * const renderer: PDFPageRendererInterface = createPDFPageRenderer(page, { preset: 'dense' })
 * const raster = await renderer.render()
 * ```
 */
export interface PDFPageRendererInterface {
	/** Holds the raster width in pixels. */
	readonly width: number
	/** Holds the raster height in pixels. */
	readonly height: number
	/** Holds the number of pixel rows per strip window. */
	readonly rows: number
	/**
	 * Yields opaque white-composited RGB24 strips of at most `rows` rows, top to bottom.
	 *
	 * @param signal - Optional abort signal cancelling interpretation and rasterization
	 */
	strips(signal?: AbortSignal): AsyncGenerator<PDFRasterStrip, void, undefined>
	/**
	 * Assembles every strip into one RGB24 raster with a PNG encoder.
	 *
	 * @param signal - Optional abort signal cancelling interpretation and rasterization
	 */
	render(signal?: AbortSignal): Promise<PDFRasterResult>
	/**
	 * Extracts the one dominant image of a scanned page without re-encoding eligible JPEG bytes.
	 *
	 * @param signal - Optional abort signal cancelling reads and decoding
	 * @returns The scanned image, or `undefined` when the page holds text, vector art, or several images
	 */
	scan(signal?: AbortSignal): Promise<PDFScannedImage | undefined>
	/**
	 * Extracts the one dominant image of a scanned page, decoding eligible JPEGs into RGB24 pixels.
	 *
	 * @param options - Scan options with `decoded` omitted or `true`
	 * @param signal - Optional abort signal cancelling reads and decoding
	 */
	scan(
		options: { readonly decoded?: true },
		signal?: AbortSignal,
	): Promise<PDFScannedImage | undefined>
	/**
	 * Extracts the one dominant image of a scanned page, omitting `pixels` for eligible direct JPEGs.
	 *
	 * @param options - Scan options with `decoded: false`
	 * @param signal - Optional abort signal cancelling reads and decoding
	 */
	scan(
		options: { readonly decoded: false },
		signal?: AbortSignal,
	): Promise<PDFScannedJPEG | Extract<PDFScannedImage, { readonly format: 'raw' }> | undefined>
	/**
	 * Extracts the one dominant image of a scanned page under explicit {@link PDFScanOptions}.
	 *
	 * @param options - Scan options controlling whether eligible direct JPEGs decode pixels
	 * @param signal - Optional abort signal cancelling reads and decoding
	 */
	scan(options?: PDFScanOptions, signal?: AbortSignal): Promise<PDFScanResult | undefined>
}

/**
 * Represents one rendered RGB24 horizontal strip yielded by {@link PDFPageRendererInterface.strips}.
 *
 * @example
 * ```ts
 * const strip: PDFRasterStrip = { y: 0, width: 640, height: 64, channels: 3, pixels: new Uint8Array(640 * 64 * 3), peak: 640 * 64 * 3 }
 * ```
 */
export interface PDFRasterStrip {
	/** Holds the zero-based top pixel row index of this strip. */
	readonly y: number
	/** Holds the strip width in pixels. */
	readonly width: number
	/** Holds the number of pixel rows in this strip. */
	readonly height: number
	/** Holds the channel count (`3` for opaque white-composited RGB24). */
	readonly channels: 3
	/** Holds the RGB24 pixel bytes (`width * height * 3`). */
	readonly pixels: Uint8Array<ArrayBuffer>
	/** Holds the peak working strip framebuffer byte size allocated for streaming. */
	readonly peak: number
}

/**
 * Holds a complete RGB24 rasterized page image with its peak strip memory and a PNG encoder.
 *
 * @example
 * ```ts
 * const png = await raster.png()
 * ```
 */
export interface PDFRasterResult {
	/** Holds the raster width in pixels. */
	readonly width: number
	/** Holds the raster height in pixels. */
	readonly height: number
	/** Holds the channel count (`3` for opaque white-composited RGB24). */
	readonly channels: 3
	/** Holds the assembled RGB24 pixel buffer (`width * height * 3`). */
	readonly pixels: Uint8Array<ArrayBuffer>
	/** Holds the peak strip framebuffer size in bytes used during rasterization. */
	readonly peak: number
	/** Encodes this RGB24 raster into PNG bytes. */
	png(): Promise<Uint8Array<ArrayBuffer>>
}

/**
 * Configures whether {@link PDFPageRendererInterface.scan} decodes eligible direct JPEGs into RGB24 pixels.
 *
 * @example
 * ```ts
 * const options: PDFScanOptions = { decoded: false }
 * ```
 */
export interface PDFScanOptions {
	/** If `true`, decodes an eligible direct `DCTDecode` JPEG into RGB24 `pixels`; if `false`, omits `pixels`. Default: `true`. */
	readonly decoded?: boolean
}

/**
 * Holds the extracted image of a single-image scanned PDF page.
 *
 * @remarks
 * The `'jpeg'` member carries the original DCTDecode JPEG bytes beside their decoded pixels; the
 * `'raw'` member carries pixels rendered at the image's native resolution.
 *
 * @example
 * ```ts
 * if (scanned?.format === 'jpeg') console.log(scanned.jpeg.length)
 * ```
 */
export type PDFScannedImage =
	| {
			readonly format: 'jpeg'
			readonly width: number
			readonly height: number
			readonly pixels: Uint8Array<ArrayBuffer>
			readonly jpeg: Uint8Array<ArrayBuffer>
	  }
	| {
			readonly format: 'raw'
			readonly width: number
			readonly height: number
			readonly pixels: Uint8Array<ArrayBuffer>
	  }

/**
 * Holds an un-decoded eligible direct `DCTDecode` JPEG extracted from a single-image scanned page.
 *
 * @example
 * ```ts
 * const scanned: PDFScannedJPEG = { format: 'jpeg', width: 8, height: 8, jpeg: new Uint8Array(4) }
 * ```
 */
export interface PDFScannedJPEG {
	/** Discriminates JPEG scans from `'raw'` raster scans. */
	readonly format: 'jpeg'
	/** Holds the JPEG pixel width. */
	readonly width: number
	/** Holds the JPEG pixel height. */
	readonly height: number
	/** Holds the original `DCTDecode` JPEG bytes. */
	readonly jpeg: Uint8Array<ArrayBuffer>
}

/**
 * Holds the result of {@link PDFPageRendererInterface.scan}, either a decoded {@link PDFScannedImage} or an un-decoded {@link PDFScannedJPEG}.
 *
 * @example
 * ```ts
 * if (scanned?.format === 'jpeg' && 'pixels' in scanned) console.log(scanned.pixels.length)
 * ```
 */
export type PDFScanResult = PDFScannedImage | PDFScannedJPEG

/**
 * Holds the immutable state a scan of one page's content tokens carries from token to token.
 *
 * @example
 * ```ts
 * const state: PDFScanState = {
 *   count: 0,
 *   name: undefined,
 *   inline: undefined,
 *   ctm: [1, 0, 0, 1, 0, 0],
 *   drawn: [1, 0, 0, 1, 0, 0],
 *   stack: [],
 *   numbers: [],
 *   last: undefined,
 * }
 * ```
 */
export interface PDFScanState {
	/** Holds how many images the tokens drew so far. */
	readonly count: number
	/** Holds the resource name of the last `Do` image, or `undefined` before one. */
	readonly name: string | undefined
	/** Holds the last inline image as a stream, or `undefined` before one. */
	readonly inline: PDFStream | undefined
	/** Holds the current transformation matrix. */
	readonly ctm: PDFMatrix
	/** Holds the matrix that was current when the last image drew. */
	readonly drawn: PDFMatrix
	/** Holds the matrices saved by `q` and not yet restored by `Q`, most recent last. */
	readonly stack: readonly PDFMatrix[]
	/** Holds the numeric operands read since the last operator. */
	readonly numbers: readonly number[]
	/** Holds the last name operand read since the last operator, or `undefined`. */
	readonly last: string | undefined
	/** Holds whether a blocking path-painting or visible text-showing operator appeared. */
	readonly blocked?: boolean
	/** Holds the active text rendering mode (`Tr`), defaulting to `0`. */
	readonly renderMode?: number
	/** Holds the text rendering modes saved by `q` and not yet restored by `Q`. */
	readonly modeStack?: readonly number[]
	/** Holds whether a clipping operator (`W` or `W*`) appeared. */
	readonly clipped?: boolean
	/** Holds the `/ExtGState` resource names applied by `gs` operators. */
	readonly extGStates?: readonly string[]
}

/**
 * Represents a 2D affine matrix `[a, b, c, d, e, f]` matching PDF CTM/Tm order.
 *
 * @example
 * ```ts
 * const identity: PDFMatrix = [1, 0, 0, 1, 0, 0]
 * ```
 */
export type PDFMatrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number]

/**
 * Represents a 2D point `[x, y]`.
 *
 * @example
 * ```ts
 * const point: PDFPoint = [10, 20]
 * ```
 */
export type PDFPoint = readonly [x: number, y: number]

/**
 * Represents a flattened closed or open polyline contour of 2D points.
 *
 * @example
 * ```ts
 * const contour: PDFContour = [[0, 0], [10, 0], [10, 10]]
 * ```
 */
export type PDFContour = readonly PDFPoint[]

/**
 * Holds one dash of a stroked path: the polyline it follows and whether it closes on itself.
 *
 * @example
 * ```ts
 * const dash: PDFDashedContour = { points: [[0, 0], [3, 0]], closed: false }
 * ```
 */
export interface PDFDashedContour {
	/** Holds the polyline points the dash follows. */
	readonly points: PDFContour
	/** Holds whether the polyline joins its last point back to its first. */
	readonly closed: boolean
}

/**
 * Represents one vector outline command in font or path space.
 *
 * @example
 * ```ts
 * const move: PDFOutlineSegment = { command: 'M', x: 0, y: 0 }
 * ```
 */
export type PDFOutlineSegment =
	| { readonly command: 'M'; readonly x: number; readonly y: number }
	| { readonly command: 'L'; readonly x: number; readonly y: number }
	| {
			readonly command: 'Q'
			readonly x1: number
			readonly y1: number
			readonly x: number
			readonly y: number
	  }
	| {
			readonly command: 'C'
			readonly x1: number
			readonly y1: number
			readonly x2: number
			readonly y2: number
			readonly x: number
			readonly y: number
	  }
	| { readonly command: 'Z' }

/**
 * Represents a sequence of vector outline segments in font or path space.
 *
 * @example
 * ```ts
 * const outline: PDFOutline = [{ command: 'M', x: 0, y: 0 }]
 * ```
 */
export type PDFOutline = readonly PDFOutlineSegment[]

/**
 * Represents a decoded image buffer with RGB24 samples and optional per-pixel alpha mask.
 *
 * @example
 * ```ts
 * const image: PDFDecodedImage = { width: 1, height: 1, rgb: new Uint8Array([255, 0, 0]) }
 * ```
 */
export interface PDFDecodedImage {
	/** Holds the image width in pixels. */
	readonly width: number
	/** Holds the image height in pixels. */
	readonly height: number
	/** Holds RGB24 sample bytes (`width * height * 3`). */
	readonly rgb: Uint8Array<ArrayBuffer>
	/** Holds optional 8-bit alpha mask bytes (`width * height`). */
	readonly alpha?: Uint8Array<ArrayBuffer>
}

/**
 * Describes a parsed PDF color space used to decode image samples and color operands.
 *
 * @example
 * ```ts
 * const space: PDFColorSpace = { category: 'rgb' }
 * ```
 */
export type PDFColorSpace =
	| { readonly category: 'gray' }
	| { readonly category: 'rgb' }
	| { readonly category: 'cmyk' }
	| {
			readonly category: 'indexed'
			readonly base: PDFColorSpace
			readonly hival: number
			readonly lookup: Uint8Array<ArrayBuffer>
	  }

/**
 * Decodes the filters of one PDF stream into its plain bytes.
 *
 * @example
 * ```ts
 * const decode: PDFStreamDecodeFunction = (stream) => stream.raw
 * ```
 */
export type PDFStreamDecodeFunction = (stream: PDFStream) => Uint8Array<ArrayBuffer>

/**
 * Describes a decoded soft-mask sample grid that scales onto an image's alpha channel.
 *
 * @example
 * ```ts
 * const mask: PDFImageMask = { width: 1, height: 1, samples: new Uint8Array([255]) }
 * ```
 */
export interface PDFImageMask {
	/** Holds the mask width in samples. */
	readonly width: number
	/** Holds the mask height in samples. */
	readonly height: number
	/** Holds one 8-bit alpha sample per mask pixel, row-major. */
	readonly samples: Uint8Array
	/** If `true`, sample `0` is opaque (`255`) and any non-zero sample is transparent (`0`), matching PDF explicit `/Mask` polarity; if `false` or absent, the sample is the alpha. */
	readonly binary?: boolean
	/** Holds optional `/Matte` pre-blending color components in the parent image's color space (`0..1`) to un-premultiply. */
	readonly matte?: readonly number[]
}

/**
 * Holds the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names.
 *
 * @example
 * ```ts
 * const bundle: PDFResourceBundle = {
 * 	fonts: new Map(),
 * 	xobjects: new Map(),
 * 	states: new Map(),
 * 	spaces: new Map(),
 * }
 * ```
 */
export interface PDFResourceBundle {
	/** Maps resource names to resolved fonts (mirrors PDF `/Font`). */
	readonly fonts: ReadonlyMap<string, PDFResolvedFont>
	/** Maps resource names to XObject streams (mirrors PDF `/XObject`). */
	readonly xobjects: ReadonlyMap<string, PDFStream>
	/** Maps resource names to graphics-state dictionaries (mirrors PDF `/ExtGState`). */
	readonly states: ReadonlyMap<string, PDFDictionary>
	/** Maps resource names to parsed color spaces (mirrors PDF `/ColorSpace`). */
	readonly spaces: ReadonlyMap<string, PDFColorSpace>
}

/**
 * Represents one lexical token of a `/ToUnicode` CMap: a hex string, an array bracket, or a keyword.
 *
 * @example
 * ```ts
 * const token: PDFCMapToken = { category: 'hex', value: '0041' }
 * ```
 */
export type PDFCMapToken =
	| { readonly category: 'hex'; readonly value: string }
	| { readonly category: 'bracket'; readonly value: '[' | ']' }
	| { readonly category: 'keyword'; readonly value: string }

/**
 * Holds the result of running one charstring slice: whether the glyph ended and the operand stack left behind.
 *
 * @example
 * ```ts
 * const outcome: PDFCharstringOutcome = { done: false, stack: [] }
 * ```
 */
export interface PDFCharstringOutcome {
	/** If `true`, the glyph program ended with `endchar`; if `false`, the slice returned or ran out. */
	readonly done: boolean
	/** Holds the operand stack the slice left for its caller. */
	readonly stack: readonly number[]
}

/**
 * Represents a parsed token from a PDF content stream including inline `BI/ID/EI` images.
 *
 * @example
 * ```ts
 * const token: PDFContentToken = { category: 'operator', value: 'BT' }
 * ```
 */
export type PDFContentToken =
	| { readonly category: 'operator'; readonly value: string }
	| { readonly category: 'name'; readonly value: string }
	| { readonly category: 'number'; readonly value: number }
	| { readonly category: 'bytes'; readonly value: Uint8Array<ArrayBuffer> }
	| { readonly category: 'array'; readonly value: readonly PDFContentToken[] }
	| { readonly category: 'dictionary'; readonly value: PDFDictionary }
	| {
			readonly category: 'image'
			readonly dictionary: PDFDictionary
			readonly raw: Uint8Array<ArrayBuffer>
	  }

/**
 * Holds one content stream operator or inline image with the operands that precede it.
 *
 * @example
 * ```ts
 * const step: PDFContentStep = { token: { category: 'operator', value: 'rg' }, operands: [] }
 * ```
 */
export interface PDFContentStep {
	/** Holds the operator or inline image token that ends the step. */
	readonly token: Extract<PDFContentToken, { readonly category: 'operator' | 'image' }>
	/** Holds the operand tokens between the previous step and this one; an inline image takes none. */
	readonly operands: readonly PDFContentToken[]
}

/**
 * Names the PDF fill rule that decides which points a path covers.
 *
 * @example
 * ```ts
 * const rule: PDFFillRule = 'evenodd'
 * ```
 */
export type PDFFillRule = 'nonzero' | 'evenodd'

/**
 * Describes a single clipping region on the PDF graphics state stack.
 *
 * @example
 * ```ts
 * const clip: PDFClipRegion = { contours: [], rule: 'nonzero', bounds: [0, 0, 100, 100], rectangle: [0, 0, 100, 100] }
 * ```
 */
export interface PDFClipRegion {
	/** Holds the flattened clipping contours in pixel coordinates. */
	readonly contours: readonly PDFContour[]
	/** Holds the fill rule the clip path applies. */
	readonly rule: PDFFillRule
	/** Holds the pixel bounds `[x0, y0, x1, y1]` of the clip contours. */
	readonly bounds: PDFBox
	/** Holds exact axis-aligned bounds when the clip is a simple rectangle. */
	readonly rectangle?: PDFBox
}

/**
 * Represents one strip-sortable draw command emitted by content-stream interpretation.
 *
 * @example
 * ```ts
 * const command: PDFDrawCommand = { category: 'fill', contours: [], color: [0, 0, 0], alpha: 1, rule: 'nonzero', clips: [], bounds: [0, 0, 0, 0] }
 * ```
 */
export type PDFDrawCommand =
	| {
			readonly category: 'fill'
			readonly contours: readonly PDFContour[]
			readonly color: PDFColor
			readonly alpha: number
			readonly rule: PDFFillRule
			readonly clips: readonly PDFClipRegion[]
			readonly bounds: PDFBox
	  }
	| {
			readonly category: 'image'
			readonly matrix: PDFMatrix
			readonly image: PDFDecodedImage
			readonly alpha: number
			readonly clips: readonly PDFClipRegion[]
			readonly bounds: PDFBox
	  }

/**
 * Represents an RGB color `[r, g, b]` with channels in `0..255`.
 *
 * @example
 * ```ts
 * const black: PDFColor = [0, 0, 0]
 * ```
 */
export type PDFColor = readonly [r: number, g: number, b: number]

/**
 * Defines one parsed embedded font program that extracts glyph outlines.
 *
 * @example
 * ```ts
 * const program: PDFFontProgramInterface = new PDFFontProgram(fontFileBytes)
 * ```
 */
export interface PDFFontProgramInterface {
	/** Holds the Type 1 built-in encoding mapping byte codes to glyph names, when present. */
	readonly encoding: ReadonlyMap<number, string> | undefined
	/**
	 * Extracts the outline of one character code in normalized 1-em glyph space.
	 *
	 * @param font - Resolved font whose encoding and CID maps select the glyph
	 * @param code - Character byte or 2-byte CID
	 */
	outline(font: PDFResolvedFont, code: number): PDFOutline
}

/**
 * Holds the parsed TrueType/OpenType SFNT tables glyph outline extraction reads.
 *
 * @example
 * ```ts
 * const font: Partial<PDFTrueTypeFont> = { unitsPerEm: 1000 }
 * ```
 */
export interface PDFTrueTypeFont {
	/** Holds the raw SFNT font bytes. */
	readonly sfnt: Uint8Array<ArrayBuffer>
	/** Holds the design units per em (mirrors the SFNT `head.unitsPerEm` field). */
	readonly unitsPerEm: number
	/** Holds the `loca` offset width, `0` short and `1` long (mirrors the SFNT `head.indexToLocFormat` field). */
	readonly indexToLocFormat: number
	/** Holds the byte offsets of the `glyf` and `loca` tables, `0` for an absent table. */
	readonly offsets: { readonly glyf: number; readonly loca: number }
	/** Holds the number of glyphs (mirrors the SFNT `maxp.numGlyphs` field). */
	readonly count: number
	/** Holds the `cmap` glyph mappings: Unicode-to-GID and MacRoman or symbol code-to-GID. */
	readonly gids: {
		readonly unicode: ReadonlyMap<number, number>
		readonly code: ReadonlyMap<number, number>
	}
	/** Holds the embedded OpenType `CFF ` table, present instead of `glyf`. */
	readonly cff?: PDFCFFFont
}

/**
 * Holds parsed CFF (Compact Font Format) font data for Type 2 charstring outline extraction.
 *
 * @example
 * ```ts
 * const font: Partial<PDFCFFFont> = { fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }
 * ```
 */
export interface PDFCFFFont {
	/** Holds the raw CFF table bytes. */
	readonly cff: Uint8Array<ArrayBuffer>
	/** Holds per-GID charstring byte slices (mirrors the CFF `CharStrings` INDEX). */
	readonly charStrings: ReadonlyArray<Uint8Array<ArrayBuffer>>
	/** Holds the global and default local subroutine byte slices. */
	readonly subroutines: {
		readonly global: ReadonlyArray<Uint8Array<ArrayBuffer>>
		readonly local: ReadonlyArray<Uint8Array<ArrayBuffer>>
	}
	/** Holds the glyph scaling `[a, b, c, d, e, f]`, default `[0.001, 0, 0, 0.001, 0, 0]` (mirrors the CFF `FontMatrix` operator). */
	readonly fontMatrix: PDFMatrix
	/** Holds the glyph mappings: charset glyph name to GID and internal-encoding code to GID. */
	readonly gids: {
		readonly name: ReadonlyMap<string, number>
		readonly code: ReadonlyMap<number, number>
	}
	/** Holds each Font DICT's local subroutines for a CID-keyed font (mirrors the CFF `FDArray` Private DICTs). */
	readonly privates: ReadonlyArray<{ readonly subroutines: ReadonlyArray<Uint8Array<ArrayBuffer>> }>
	/** Holds the GID-to-Font-DICT index mapping of a CID-keyed font (mirrors the CFF `FDSelect` table). */
	readonly fdSelect?: ReadonlyMap<number, number>
}

/**
 * Holds parsed Type 1 font data for `/FontFile` charstring outline extraction.
 *
 * @example
 * ```ts
 * const font: Partial<PDFType1Font> = { lenIV: 4 }
 * ```
 */
export interface PDFType1Font {
	/** Holds the random prefix byte count of each charstring, default `4` (mirrors the Type 1 `/lenIV` entry). */
	readonly lenIV: number
	/** Holds the glyph scaling `[a, b, c, d, e, f]` (mirrors the Type 1 `/FontMatrix` entry). */
	readonly fontMatrix: PDFMatrix
	/** Holds decrypted subroutine byte slices (mirrors the Type 1 `/Subrs` array). */
	readonly subroutines: ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>
	/** Holds decrypted charstring byte slices keyed by glyph name (mirrors the Type 1 `/CharStrings` dictionary). */
	readonly charStrings: ReadonlyMap<string, Uint8Array<ArrayBuffer>>
	/** Holds the built-in encoding mapping byte codes to glyph names. */
	readonly encoding: ReadonlyMap<number, string>
}

/**
 * Bundles resolved font widths, encoding, `/ToUnicode` mapping, and the embedded font program.
 *
 * @remarks
 * `widths.missing` is the width of a code `widths.codes` omits (mirrors PDF `/DW` or
 * `/MissingWidth`), `widths.codes` holds explicit code or CID widths (mirrors PDF `/Widths` or `/W`),
 * and `widths.standard` is the Standard-14 fallback table a simple font without an embedded program
 * reads. Every width is in 1/1000 em.
 *
 * @example
 * ```ts
 * const font: Partial<PDFResolvedFont> = { composite: true, widths: { missing: 1000, codes: new Map() } }
 * ```
 */
export interface PDFResolvedFont {
	/** Indicates 2-byte CID codes (`/Type0` composite fonts). */
	readonly composite: boolean
	/** Holds the missing, explicit, and Standard-14 fallback widths. */
	readonly widths: {
		readonly missing: number
		readonly codes: ReadonlyMap<number, number>
		readonly standard?: ReadonlyMap<number, number>
	}
	/** Holds the `/ToUnicode` CMap mapping codes to text (mirrors PDF `/ToUnicode`). */
	readonly toUnicode?: ReadonlyMap<number, string>
	/** Holds the single-byte code-to-glyph-name and code-to-Unicode tables with `/Differences` applied. */
	readonly encoding: PDFFontEncoding
	/** Holds `/CIDToGIDMap` stream bytes, big-endian uint16 per CID (mirrors PDF `/CIDToGIDMap`). */
	readonly cidToGID?: Uint8Array<ArrayBuffer>
	/** Holds the parsed embedded font program, absent for a non-embedded font. */
	readonly program?: PDFFontProgramInterface
}

/**
 * Represents the PDF graphics state snapshot that `q` saves and `Q` restores.
 *
 * @example
 * ```ts
 * const alpha = state.fill.alpha // 1
 * ```
 */
export interface PDFGraphicsState {
	/** Holds the current transformation matrix in pixel space. */
	readonly ctm: PDFMatrix
	/** Holds the active clipping stack. */
	readonly clips: readonly PDFClipRegion[]
	/** Holds the non-stroking color, alpha (`ca`), and color space. */
	readonly fill: {
		readonly color: PDFColor
		readonly alpha: number
		readonly space: PDFColorSpace
	}
	/** Holds the stroking color, alpha (`CA`), color space, and line style. */
	readonly stroke: {
		readonly color: PDFColor
		readonly alpha: number
		readonly space: PDFColorSpace
		readonly width: number
		readonly cap: number
		readonly join: number
		readonly miter: number
		readonly dash: { readonly pattern: readonly number[]; readonly phase: number }
	}
}

/**
 * Holds the text state parameters that `Tf`, `Tc`, `Tw`, `Tz`, `TL`, `Tr`, and `Ts` set and `q` saves.
 *
 * @example
 * ```ts
 * const style: PDFTextStyle = { font: 'F1', size: 12, character: 0, word: 0, scale: 100, leading: 0, mode: 0, rise: 0 }
 * ```
 */
export interface PDFTextStyle {
	/** Holds the font resource name (mirrors the `Tf` name operand). */
	readonly font: string
	/** Holds the font size in text space units (mirrors the `Tf` size operand). */
	readonly size: number
	/** Holds the character spacing (mirrors `Tc`). */
	readonly character: number
	/** Holds the word spacing applied to single-byte code 32 (mirrors `Tw`). */
	readonly word: number
	/** Holds the horizontal scaling in percent (mirrors `Tz`). */
	readonly scale: number
	/** Holds the leading `T*` moves down by (mirrors `TL`). */
	readonly leading: number
	/** Holds the text rendering mode `0..7` (mirrors `Tr`). */
	readonly mode: number
	/** Holds the text rise (mirrors `Ts`). */
	readonly rise: number
}

/**
 * Holds one glyph a text-showing operator placed: its code, glyph-space matrix, and advance width.
 *
 * @example
 * ```ts
 * const glyph: PDFTextGlyph = { code: 72, matrix: [12, 0, 0, 12, 72, 700], width: 0.722 }
 * ```
 */
export interface PDFTextGlyph {
	/** Holds the character code: one byte, or two bytes for a composite font. */
	readonly code: number
	/** Holds the matrix mapping 1-em glyph space into user space, before the current transformation matrix. */
	readonly matrix: PDFMatrix
	/** Holds the advance width in em. */
	readonly width: number
}

/**
 * Holds the immutable text state a walk of one content stream carries from operator to operator.
 *
 * @example
 * ```ts
 * const state: PDFTextState = PDF_TEXT_INITIAL
 * state.matrix // [1, 0, 0, 1, 0, 0]
 * ```
 */
export interface PDFTextState {
	/** Holds the text state parameters. */
	readonly style: PDFTextStyle
	/** Holds the text matrix (mirrors PDF `Tm`). */
	readonly matrix: PDFMatrix
	/** Holds the text line matrix (mirrors PDF `Tlm`). */
	readonly line: PDFMatrix
	/** Holds the styles saved by `q` and not yet restored by `Q`, most recent last. */
	readonly stack: readonly PDFTextStyle[]
	/** Holds the glyphs the last step showed, in showing order. */
	readonly glyphs: readonly PDFTextGlyph[]
}

/**
 * Holds a simple font's code-to-glyph-name and code-to-Unicode tables with `/Differences` applied.
 *
 * @example
 * ```ts
 * const encoding: PDFFontEncoding = { names: new Map([[65, 'A']]), unicodes: new Map([[65, 65]]) }
 * ```
 */
export interface PDFFontEncoding {
	/** Maps single-byte codes to glyph names. */
	readonly names: ReadonlyMap<number, string>
	/** Maps single-byte codes to Unicode code points. */
	readonly unicodes: ReadonlyMap<number, number>
}

/**
 * Holds one positioned piece of page text in upright top-left page points.
 *
 * @remarks
 * The `box` coordinates sit in points after the `/CropBox` origin and the `/Rotate` turn are
 * applied, with `y` growing downward, so a {@link PDFGrid} `scale` maps them directly to pixels.
 *
 * @example
 * ```ts
 * const run: PDFTextRun = { box: [72, 80, 78, 92], text: 'H', size: 12, hidden: false }
 * ```
 */
export interface PDFTextRun {
	/** Holds the bounding box `[x0, y0, x1, y1]` in upright top-left page points. */
	readonly box: PDFBox
	/** Holds the decoded Unicode text. */
	readonly text: string
	/** Holds the effective font size in page points. */
	readonly size: number
	/** If `true`, the text paints nothing (invisible rendering mode `3`); if `false`, it shows, clipping mode `7` included. */
	readonly hidden: boolean
	/** Holds extra character spacing (`Tc`) in page points applied after this glyph, when positive. */
	readonly tracking?: number
	/** Clockwise quarter turn of the text in upright page coordinates; omitted when upright (`0`). */
	readonly rotate?: 90 | 180 | 270
}

/**
 * Holds one block of text lines that the geometric reading-order cut keeps together.
 *
 * @example
 * ```ts
 * const block: PDFTextBlock = { box: [72, 80, 300, 120], lines: ['Invoice', 'Due Date: 2026-12-19'] }
 * ```
 */
export interface PDFTextBlock {
	/** Holds the bounding box `[x0, y0, x1, y1]` of the block's runs in upright top-left page points. */
	readonly box: PDFBox
	/** Holds the block's lines, top to bottom, each with its runs joined left to right. */
	readonly lines: readonly string[]
	/** Holds rectangular table cells top to bottom when the block forms a table; omitted otherwise. */
	readonly rows?: ReadonlyArray<readonly string[]>
	/** Clockwise quarter turn of the text in upright page coordinates; omitted when upright (`0`). */
	readonly rotate?: 90 | 180 | 270
}

/**
 * Configures plain GFM Markdown rendering in {@link renderPDFMarkdown}.
 *
 * @example
 * ```ts
 * const options: PDFMarkdownOptions = { dehyphenated: true }
 * ```
 */
export interface PDFMarkdownOptions {
	/** If `true`, joins ASCII `-` line wraps before a lowercase letter; soft hyphens (`\u00AD`) always join. Default: `false`. */
	readonly dehyphenated?: boolean
}

/**
 * Holds the text of one page as blocks in reading order with its glyph counts.
 *
 * @example
 * ```ts
 * const page: PDFTextPage = { index: 0, width: 612, height: 792, blocks: [], glyphs: 0, unmapped: 0 }
 * ```
 */
export interface PDFTextPage {
	/** Holds the zero-based page index. */
	readonly index: number
	/** Holds the upright page width in points. */
	readonly width: number
	/** Holds the upright page height in points. */
	readonly height: number
	/** Holds the text blocks in reading order. */
	readonly blocks: readonly PDFTextBlock[]
	/** Holds the number of glyphs the page shows, invisible ones included. */
	readonly glyphs: number
	/** Holds the number of shown glyphs with no Unicode mapping. */
	readonly unmapped: number
}

/**
 * Configures the line grouping and reading-order cut of {@link collectPDFTextBlocks}, in em of the text size.
 *
 * @example
 * ```ts
 * const options: PDFTextLayoutOptions = { gutter: 1.5 }
 * ```
 */
export interface PDFTextLayoutOptions {
	/** Sets the horizontal gap above which two runs on one line join with a space. Default: `0.15`. */
	readonly word?: number
	/** Sets the vertical overlap fraction of the shorter run at which two runs share a line. Default: `0.5`. */
	readonly line?: number
	/** Sets the narrowest vertical gutter that splits a region into columns. Default: `1`. */
	readonly gutter?: number
	/** Sets the narrowest horizontal gap that splits a region into blocks. Default: `1`. */
	readonly block?: number
}

/**
 * Holds what one page draws: glyph counts, images, painted paths, and the image coverage.
 *
 * @example
 * ```ts
 * const profile: PDFPageProfile = { glyphs: 0, unmapped: 0, hidden: 0, images: 1, paths: 0, coverage: 1 }
 * ```
 */
export interface PDFPageProfile {
	/** Holds the number of glyphs the page shows, invisible ones included. */
	readonly glyphs: number
	/** Holds the number of shown glyphs with no Unicode mapping. */
	readonly unmapped: number
	/** Holds the number of shown glyphs that paint nothing (invisible rendering mode `3`). */
	readonly hidden: number
	/** Holds the number of images drawn, inline images included. */
	readonly images: number
	/** Holds the number of fill and stroke painting operators. */
	readonly paths: number
	/** Holds the fraction `0..1` of the page area the union of image bounding boxes covers. */
	readonly coverage: number
}

/**
 * Holds the policy thresholds {@link inferPDFPageCategory} derives a page category from.
 *
 * @example
 * ```ts
 * const threshold: PDFPageThreshold = { glyphs: 16, coverage: 0.5, paths: 8 }
 * ```
 */
export interface PDFPageThreshold {
	/** Sets the fewest visible glyphs that make a page carry text. */
	readonly glyphs: number
	/** Sets the smallest image coverage fraction that makes a page carry a scan. */
	readonly coverage: number
	/** Sets the fewest painted paths that make a page without text or scan carry a drawing. */
	readonly paths: number
}

/**
 * Names what a page carries: nothing, a scan, digital text, or text beside a scan or a drawing.
 *
 * @example
 * ```ts
 * const category: PDFPageCategory = 'scanned'
 * ```
 */
export type PDFPageCategory = 'blank' | 'scanned' | 'digital' | 'mixed'

/**
 * Represents one fact a page analysis step records: a glyph, an image, a painted path, or a form to enter.
 *
 * @example
 * ```ts
 * const mark: PDFPageMark = { category: 'image', box: [0, 0, 612, 792] }
 * ```
 */
export type PDFPageMark =
	| { readonly category: 'glyph'; readonly run: PDFTextRun; readonly mapped: boolean }
	| { readonly category: 'image'; readonly box: PDFBox }
	| { readonly category: 'path'; readonly edges?: readonly PDFBox[] }
	| {
			readonly category: 'form'
			readonly stream: PDFStream
			readonly ctm: PDFMatrix
			readonly text: PDFTextState
	  }

/**
 * Holds the immutable state a page analysis carries from content step to content step.
 *
 * @example
 * ```ts
 * const state: PDFAnalysisState = { ctm: [1, 0, 0, -1, 0, 792], stack: [], text: PDF_TEXT_INITIAL, marks: [] }
 * ```
 */
export interface PDFAnalysisState {
	/** Holds the matrix mapping user space to upright top-left page points. */
	readonly ctm: PDFMatrix
	/** Holds the matrices saved by `q` and not yet restored by `Q`, most recent last. */
	readonly stack: readonly PDFMatrix[]
	/** Holds the text state. */
	readonly text: PDFTextState
	/** Holds the marks the last step recorded. */
	readonly marks: readonly PDFPageMark[]
}

/**
 * Holds the outcome of one page analysis pass: the text runs and the page profile.
 *
 * @example
 * ```ts
 * const analysis: PDFPageAnalysis = { runs: [], profile: { glyphs: 0, unmapped: 0, hidden: 0, images: 0, paths: 0, coverage: 0 } }
 * ```
 */
export interface PDFPageAnalysis {
	/** Holds the visible and invisible text runs with a Unicode mapping, in content order. */
	readonly runs: readonly PDFTextRun[]
	/** Holds the straight horizontal and vertical rule boxes painted on the page; omitted when empty. */
	readonly edges?: readonly PDFBox[]
	/** Holds the page profile. */
	readonly profile: PDFPageProfile
}

/**
 * Configures a page analyzer's text layout.
 *
 * @example
 * ```ts
 * const options: PDFPageAnalyzerOptions = { layout: { gutter: 1.5 } }
 * ```
 */
export interface PDFPageAnalyzerOptions {
	/** Sets the line grouping and reading-order thresholds passed to {@link collectPDFTextBlocks}. */
	readonly layout?: PDFTextLayoutOptions
}

/**
 * Defines a page analyzer that extracts reading-order text and profiles what a page draws.
 *
 * @example
 * ```ts
 * const analyzer: PDFPageAnalyzerInterface = createPDFPageAnalyzer(page)
 * const text = await analyzer.text()
 * ```
 */
export interface PDFPageAnalyzerInterface {
	/**
	 * Extracts the page text as blocks in geometric reading order.
	 *
	 * @param signal - Optional abort signal cancelling reads and interpretation
	 */
	text(signal?: AbortSignal): Promise<PDFTextPage>
	/**
	 * Profiles the glyphs, images, paths, and image coverage the page draws.
	 *
	 * @param signal - Optional abort signal cancelling reads and interpretation
	 */
	profile(signal?: AbortSignal): Promise<PDFPageProfile>
}

/**
 * Names the work one {@link PDFJob} requests, one of the {@link PDF_JOB_OPERATIONS} members.
 *
 * @example
 * ```ts
 * const operation: PDFJobOperation = 'text'
 * ```
 */
export type PDFJobOperation = (typeof PDF_JOB_OPERATIONS)[number]

/**
 * Names the condition a {@link PDFJobRefusal} carries, one of the {@link PDF_JOB_REFUSAL_CODES} members.
 *
 * @example
 * ```ts
 * const code: PDFJobRefusalCode = 'ENCRYPTED'
 * ```
 */
export type PDFJobRefusalCode = (typeof PDF_JOB_REFUSAL_CODES)[number]

/**
 * Names where a job reads its PDF: bytes sent with the job, or a URL served with byte ranges.
 *
 * @remarks
 * Both members cross a structured-clone boundary intact. The `url` member mirrors the
 * {@link createPDFHTTPSource} `headers` and `piece` options.
 *
 * @example
 * ```ts
 * const source: PDFJobSource = { via: 'url', url: 'https://example.com/document.pdf', piece: 65_536 }
 * ```
 */
export type PDFJobSource =
	| { readonly via: 'bytes'; readonly bytes: Uint8Array<ArrayBuffer> }
	| {
			readonly via: 'url'
			readonly url: string
			readonly headers?: Readonly<Record<string, string>>
			readonly piece?: number
	  }

/**
 * Describes one structured-cloneable unit of PDF work: an operation, its source, and its options.
 *
 * @remarks
 * Every operation but `count` names a zero-based page `index`. `render` and `png` take the
 * {@link PDFPageRendererInput} of {@link createPDFPageRenderer}, `scan` takes {@link PDFScanOptions},
 * `text` takes the {@link PDFTextLayoutOptions} of {@link createPDFPageAnalyzer}, and every operation
 * takes the document `limits`. `TSource` widens the source a host face accepts. Default: {@link PDFJobSource}.
 *
 * @example
 * ```ts
 * const job: PDFJob = { operation: 'png', source: { via: 'bytes', bytes }, index: 0, render: { width: 64, height: 64 } }
 * ```
 */
export type PDFJob<TSource = PDFJobSource> =
	| { readonly operation: 'count'; readonly source: TSource; readonly limits?: PDFLimitInput }
	| {
			readonly operation: 'render' | 'png'
			readonly source: TSource
			readonly index: number
			readonly render?: PDFPageRendererInput
			readonly limits?: PDFLimitInput
	  }
	| {
			readonly operation: 'scan'
			readonly source: TSource
			readonly index: number
			readonly scan?: PDFScanOptions
			readonly limits?: PDFLimitInput
	  }
	| {
			readonly operation: 'profile'
			readonly source: TSource
			readonly index: number
			readonly limits?: PDFLimitInput
	  }
	| {
			readonly operation: 'text'
			readonly source: TSource
			readonly index: number
			readonly layout?: PDFTextLayoutOptions
			readonly limits?: PDFLimitInput
	  }

/**
 * Holds the structured-cloneable answer to one {@link PDFJob}, discriminated by its `operation`.
 *
 * @remarks
 * Every byte array it carries owns its whole backing `ArrayBuffer`, so a reply can transfer it.
 *
 * @example
 * ```ts
 * const result: PDFJobResult = { operation: 'count', count: 1, version: '1.4' }
 * ```
 */
export type PDFJobResult =
	| { readonly operation: 'count'; readonly count: number; readonly version: string }
	| {
			readonly operation: 'render'
			readonly index: number
			readonly width: number
			readonly height: number
			readonly channels: number
			readonly pixels: Uint8Array<ArrayBuffer>
			readonly peak: number
	  }
	| {
			readonly operation: 'png'
			readonly index: number
			readonly width: number
			readonly height: number
			readonly png: Uint8Array<ArrayBuffer>
	  }
	| {
			readonly operation: 'scan'
			readonly index: number
			readonly image: PDFScanResult | undefined
	  }
	| { readonly operation: 'text'; readonly index: number; readonly text: PDFTextPage }
	| { readonly operation: 'profile'; readonly index: number; readonly profile: PDFPageProfile }

/**
 * Holds a job's deterministic refusal: the document or page cannot answer, and a retry would not change that.
 *
 * @example
 * ```ts
 * const refusal: PDFJobRefusal = { operation: 'text', code: 'ENCRYPTED', message: 'Encrypted PDF documents are not supported.' }
 * ```
 */
export interface PDFJobRefusal {
	/** Holds the operation the refused job requested. */
	readonly operation: PDFJobOperation
	/** Holds the refusal condition, mirroring the {@link PDFError} `code`. */
	readonly code: PDFJobRefusalCode
	/** Holds the {@link PDFError} message. */
	readonly message: string
}

/**
 * Holds what one {@link PDFJob} settles with: a {@link PDFJobResult} or a {@link PDFJobRefusal}.
 *
 * @example
 * ```ts
 * const outcome: PDFJobOutcome = await executePDFJob(job, bytes)
 * if ('code' in outcome) console.log(outcome.code)
 * ```
 */
export type PDFJobOutcome = PDFJobResult | PDFJobRefusal

/**
 * Holds one cached opened document and its optional underlying resource in a {@link PDFDocumentCache}.
 *
 * @example
 * ```ts
 * const entry: PDFDocumentCacheEntry = { document }
 * entry.document.count // 1
 * ```
 */
export interface PDFDocumentCacheEntry {
	/** Holds the opened document instance. */
	readonly document: PDFDocumentInterface
	/** Holds the normalized file path when cached from a file source for stale-entry eviction. */
	readonly path?: string
	/** Holds the owned immutable PDF bytes when cached from an in-memory buffer for exact verification. */
	readonly bytes?: Uint8Array
	/** Releases any owned handles or buffers when the entry is evicted without active leases. */
	readonly destroy?: () => Promise<void>
}

/**
 * Tracks one cached document entry and its active lease tokens inside {@link PDFDocumentCache}.
 *
 * @example
 * ```ts
 * const slot: PDFDocumentCacheSlot = { entry: { document }, leases: new Set() }
 * slot.leases.size // 0
 * ```
 */
export interface PDFDocumentCacheSlot {
	/** Holds the cached document entry and optional cleanup callback. */
	readonly entry: PDFDocumentCacheEntry
	/** Holds the active lease tokens checking out this slot. */
	readonly leases: ReadonlySet<symbol>
}

/**
 * Represents one checked-out lease on a cached {@link PDFDocumentInterface} from {@link PDFDocumentCache.acquire}.
 *
 * @example
 * ```ts
 * await lease.release()
 * ```
 */
export interface PDFDocumentCacheLease {
	/** Holds the leased opened document instance. */
	readonly document: PDFDocumentInterface
	/**
	 * Releases the caller's lease and destroys any evicted or destroyed idle resources.
	 *
	 * @example
	 * ```ts
	 * await lease.release()
	 * ```
	 */
	release(): Promise<void>
}

/**
 * Configures one cache acquisition attempt on {@link PDFDocumentCache.acquire}.
 *
 * @example
 * ```ts
 * const options: PDFDocumentCacheAcquireOptions = { open: async () => ({ document }) }
 * ```
 */
export interface PDFDocumentCacheAcquireOptions {
	/** Opens and constructs the cache entry on a cache miss. */
	readonly open: () => Promise<PDFDocumentCacheEntry>
	/** Verifies that an existing entry matching the key also matches exact input bytes or policy. */
	readonly match?: (entry: PDFDocumentCacheEntry) => boolean
	/** Evicts prior cached entries associated with the named file path before opening a fresh entry. */
	readonly stale?: string
}

/**
 * Defines a bounded LRU document cache with concurrent miss deduplication and lease-guarded destruction.
 *
 * @example
 * ```ts
 * const cache: PDFDocumentCacheInterface = new PDFDocumentCache(4)
 * cache.size // 0
 * ```
 */
export interface PDFDocumentCacheInterface {
	/** Holds the current number of cached entries. */
	readonly size: number
	/** Acquires a leased document for `key`, deduplicating concurrent misses and evicting idle oldest entries past capacity. */
	acquire(key: string, options: PDFDocumentCacheAcquireOptions): Promise<PDFDocumentCacheLease>
	/** Removes all cached entries matching `path` and destroys idle entries immediately. */
	evict(path: string): Promise<void>
	/** Destroys the cache and all idle entries immediately, deferring leased entries to their `release()`. */
	destroy(): Promise<void>
}

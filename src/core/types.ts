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
 * Configures safety caps enforced while opening, parsing, and decoding a PDF document.
 *
 * @remarks
 * `stream.bytes` caps decoded stream output, `stream.ratio` caps the decoded-to-encoded expansion
 * ratio, and `stream.floor` is the decoded size below which the ratio cap never refuses. `hops` caps
 * followed `/Prev` cross-reference sections, `depth.pages` caps `/Pages` tree nesting,
 * `depth.objects` caps array and dictionary nesting, `extent` caps `/MediaBox` and `/CropBox` width
 * or height in points, `objects` caps `/Contents` streams per page, and `cache` caps cached indirect
 * objects.
 *
 * @example
 * ```ts
 * const limits: PDFLimits = PDF_DEFAULT_LIMITS
 * limits.stream.bytes // 67108864
 * ```
 */
export interface PDFLimits {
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
	/** Caps the number of content streams resolved per page. */
	readonly objects: number
	/** Caps the number of cached indirect objects in the document cache. */
	readonly cache: number
}

/**
 * Overrides any subset of {@link PDFLimits}, nested groups included.
 *
 * @example
 * ```ts
 * const input: PDFLimitsInput = { stream: { bytes: 1_048_576 }, extent: 10_000 }
 * ```
 */
export interface PDFLimitsInput {
	/** Overrides any stream decompression cap. */
	readonly stream?: Partial<PDFLimits['stream']>
	/** Overrides the `/Prev` hop cap. */
	readonly hops?: number
	/** Overrides any nesting cap. */
	readonly depth?: Partial<PDFLimits['depth']>
	/** Overrides the page box extent cap. */
	readonly extent?: number
	/** Overrides the per-page content stream cap. */
	readonly objects?: number
	/** Overrides the object cache cap. */
	readonly cache?: number
}

/**
 * Defines a synchronous PDF stream filter decoder bound to decompression caps.
 *
 * @example
 * ```ts
 * const inflater: PDFInflaterInterface = new PDFInflater(PDF_DEFAULT_LIMITS.stream)
 * ```
 */
export interface PDFInflaterInterface {
	/** Holds the decompression caps this decoder enforces. */
	readonly limits: PDFLimits['stream']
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
 * const dictionary: PDFDict = new Map([['Count', 1]])
 * ```
 */
export type PDFDict = ReadonlyMap<string, PDFObject>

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
	readonly dictionary: PDFDict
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
 * Configures a PDF document's safety caps and the signal that cancels opening it.
 *
 * @example
 * ```ts
 * const document = await createPDFDocument(bytes, { limits: { stream: { bytes: 1_048_576 } } })
 * ```
 */
export interface PDFDocumentOptions {
	/** Overrides any subset of {@link PDF_DEFAULT_LIMITS}. */
	readonly limits?: PDFLimitsInput
	/** Cancels opening when aborted. */
	readonly signal?: AbortSignal
}

/**
 * Configures one resolved page of an opened document.
 *
 * @example
 * ```ts
 * const options: PDFPageOptions = { index: 0, reference: { category: 'ref', id: 3, generation: 0 }, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0, dictionary: new Map(), limits: PDF_DEFAULT_LIMITS }
 * ```
 */
export interface PDFPageOptions {
	/** Holds the zero-based page index. */
	readonly index: number
	/** Holds the indirect page reference. */
	readonly reference: PDFRef
	/** Holds the resolved `/MediaBox` (mirrors PDF `/MediaBox`). */
	readonly mediaBox: PDFBox
	/** Holds the resolved `/CropBox` clipped to `/MediaBox` (mirrors PDF `/CropBox`). */
	readonly cropBox: PDFBox
	/** Holds the normalized rotation in degrees. */
	readonly rotate: number
	/** Holds the page dictionary. */
	readonly dictionary: PDFDict
	/** Holds the inherited `/Resources` fallback used when the page omits `/Resources`. */
	readonly resources?: PDFObject
	/** Holds the document safety caps applied to the page's content streams. */
	readonly limits: PDFLimits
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
	/** Holds the owning PDF document used to resolve indirect resources and streams. */
	readonly document: PDFDocumentInterface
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
 * const state: PDFDocumentState = { version: '1.7', trailer: new Map(), catalog: new Map(), pages: { category: 'ref', id: 2, generation: 0 }, count: 1 }
 * ```
 */
export interface PDFDocumentState {
	/** Holds the header version string. */
	readonly version: string
	/** Holds the primary trailer dictionary. */
	readonly trailer: PDFDict
	/** Holds the resolved `/Root` catalog dictionary. */
	readonly catalog: PDFDict
	/** Holds the reference to the `/Pages` root node. */
	readonly pages: PDFRef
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
 * const start: PDFDashStart = { index: 0, remaining: 3 }
 * ```
 */
export interface PDFDashStart {
	/** Holds the index of the pattern slot the phase falls in. */
	readonly index: number
	/** Holds the length left in that slot after the phase. */
	readonly remaining: number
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
	readonly trailer: PDFDict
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
 * const options: PDFRenderOptions = { preset: 'dense', rows: 64 }
 * ```
 */
export interface PDFRenderOptions extends PDFGridOptions {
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
	 * Extracts the one dominant image of a scanned page, keeping eligible JPEG bytes unencoded.
	 *
	 * @param signal - Optional abort signal cancelling reads and decoding
	 * @returns The scanned image, or `undefined` when the page holds text, vector art, or several images
	 */
	scan(signal?: AbortSignal): Promise<PDFScannedImage | undefined>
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
 * Holds the extracted image of a single-image scanned PDF page.
 *
 * @remarks
 * The `'jpeg'` member carries the page's `DCTDecode` bytes unencoded beside their decoded pixels; the
 * `'decoded'` member carries pixels rendered at the image's native resolution.
 *
 * @example
 * ```ts
 * if (scanned?.encoding === 'jpeg') console.log(scanned.jpeg.length)
 * ```
 */
export type PDFScannedImage =
	| {
			readonly encoding: 'jpeg'
			readonly width: number
			readonly height: number
			readonly pixels: Uint8Array<ArrayBuffer>
			readonly jpeg: Uint8Array<ArrayBuffer>
	  }
	| {
			readonly encoding: 'decoded'
			readonly width: number
			readonly height: number
			readonly pixels: Uint8Array<ArrayBuffer>
	  }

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
 * const dash: PDFDashedContour = { poly: [[0, 0], [3, 0]], closed: false }
 * ```
 */
export interface PDFDashedContour {
	/** Holds the polyline points the dash follows. */
	readonly poly: PDFContour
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
 * const decode: PDFStreamDecoder = (stream) => stream.raw
 * ```
 */
export type PDFStreamDecoder = (stream: PDFStream) => Uint8Array<ArrayBuffer>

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
	/** If `true`, any non-zero sample is fully opaque; if `false` or absent, the sample is the alpha. */
	readonly binaryMask?: boolean
}

/**
 * Holds the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names.
 *
 * @example
 * ```ts
 * const bundle: PDFResourceBundle = {
 * 	fonts: new Map(),
 * 	xobjects: new Map(),
 * 	extGStates: new Map(),
 * 	colorSpaces: new Map(),
 * }
 * ```
 */
export interface PDFResourceBundle {
	/** Maps resource names to resolved fonts. */
	readonly fonts: ReadonlyMap<string, PDFResolvedFont>
	/** Maps resource names to XObject streams. */
	readonly xobjects: ReadonlyMap<string, PDFStream>
	/** Maps resource names to `/ExtGState` dictionaries. */
	readonly extGStates: ReadonlyMap<string, PDFDict>
	/** Maps resource names to parsed color spaces. */
	readonly colorSpaces: ReadonlyMap<string, PDFColorSpace>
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
	| { readonly category: 'dictionary'; readonly value: PDFDict }
	| {
			readonly category: 'image'
			readonly dictionary: PDFDict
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
 * const clip: PDFClipRegion = { contours: [], rule: 'nonzero', bounds: [0, 0, 100, 100], rect: [0, 0, 100, 100] }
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
	readonly rect?: PDFBox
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
 * Holds parsed TrueType/OpenType SFNT font tables needed for glyph outline and width extraction.
 *
 * @example
 * ```ts
 * const data: Partial<PDFTrueTypeFontData> = { unitsPerEm: 1000 }
 * ```
 */
export interface PDFTrueTypeFontData {
	/** Holds the raw SFNT font bytes. */
	readonly sfnt: Uint8Array<ArrayBuffer>
	/** Holds `head.unitsPerEm`. */
	readonly unitsPerEm: number
	/** Holds `head.indexToLocFormat` (`0` = short, `1` = long). */
	readonly indexToLocFormat: number
	/** Holds the byte offset of the `glyf` table, or `0` when absent. */
	readonly glyfOffset: number
	/** Holds the byte offset of the `loca` table, or `0` when absent. */
	readonly locaOffset: number
	/** Holds the number of glyphs from `maxp` (or `loca` fallback). */
	readonly numGlyphs: number
	/** Holds the byte offset of the `hmtx` table, or `0` when absent. */
	readonly hmtxOffset: number
	/** Holds `hhea.numberOfHMetrics`. */
	readonly numberOfHMetrics: number
	/** Holds parsed `cmap` Unicode-to-GID mapping. */
	readonly unicodeToGid: ReadonlyMap<number, number>
	/** Holds parsed MacRoman or symbol `cmap` code-to-GID mapping. */
	readonly codeToGid: ReadonlyMap<number, number>
	/** Holds embedded OpenType `CFF ` table when present instead of `glyf`. */
	readonly cff?: PDFCFFFontData
}

/**
 * Holds parsed CFF (Compact Font Format) font data for Type 2 charstring outline extraction.
 *
 * @example
 * ```ts
 * const sample: Partial<PDFCFFFontData> = { defaultWidthX: 0 }
 * ```
 */
export interface PDFCFFFontData {
	/** Holds the raw CFF table bytes. */
	readonly cff: Uint8Array<ArrayBuffer>
	/** Holds the glyph count. */
	readonly glyphCount: number
	/** Holds per-GID charstring byte slices. */
	readonly charStrings: ReadonlyArray<Uint8Array<ArrayBuffer>>
	/** Holds global subroutine byte slices. */
	readonly globalSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>
	/** Holds default local subroutine byte slices. */
	readonly localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>
	/** Holds default width X for Type 2 width deltas. */
	readonly defaultWidthX: number
	/** Holds nominal width X for Type 2 width deltas. */
	readonly nominalWidthX: number
	/** Holds optional FontMatrix scaling `[a, b, c, d, e, f]` (default `[0.001, 0, 0, 0.001, 0, 0]`). */
	readonly fontMatrix: PDFMatrix
	/** Holds glyph name to GID map for non-CID CFF fonts. */
	readonly nameToGid: ReadonlyMap<string, number>
	/** Holds code to GID map from CFF internal encoding. */
	readonly codeToGid: ReadonlyMap<number, number>
	/** Holds per-FD Private subrs/widths for CID-keyed CFF fonts. */
	readonly fdPrivates: ReadonlyArray<{
		readonly localSubrs: ReadonlyArray<Uint8Array<ArrayBuffer>>
		readonly defaultWidthX: number
		readonly nominalWidthX: number
	}>
	/** Holds GID to FD index mapping for CID-keyed CFF fonts. */
	readonly fdSelect?: ReadonlyMap<number, number>
}

/**
 * Holds parsed Type 1 font data for `/FontFile` charstring outline extraction.
 *
 * @example
 * ```ts
 * const sample: Partial<PDFType1FontData> = { lenIV: 4 }
 * ```
 */
export interface PDFType1FontData {
	/** Holds `lenIV` random prefix byte count (default `4`). */
	readonly lenIV: number
	/** Holds FontMatrix scaling `[a, b, c, d, e, f]`. */
	readonly fontMatrix: PDFMatrix
	/** Holds decrypted Type 1 subroutine byte slices. */
	readonly subrs: ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>
	/** Holds decrypted Type 1 charstring byte slices keyed by glyph name. */
	readonly charStrings: ReadonlyMap<string, Uint8Array<ArrayBuffer>>
	/** Holds built-in Type 1 encoding mapping byte codes to glyph names. */
	readonly encoding: ReadonlyMap<number, string>
}

/**
 * Bundles resolved font metrics, encoding, `/ToUnicode` mapping, and the embedded font program.
 *
 * @example
 * ```ts
 * const font: Partial<PDFResolvedFont> = { composite: true, defaultWidth: 1000 }
 * ```
 */
export interface PDFResolvedFont {
	/** Indicates 2-byte CID codes (`/Type0` composite fonts). */
	readonly composite: boolean
	/** Holds the base font name with its subset tag (mirrors PDF `/BaseFont`). */
	readonly baseFont: string
	/** Holds the default glyph width in 1/1000 em (mirrors PDF `/DW` or `/MissingWidth`). */
	readonly defaultWidth: number
	/** Holds explicit code or CID widths in 1/1000 em (mirrors PDF `/Widths` or `/W`). */
	readonly widths: ReadonlyMap<number, number>
	/** Holds the `/ToUnicode` CMap mapping codes to text (mirrors PDF `/ToUnicode`). */
	readonly toUnicode?: ReadonlyMap<number, string>
	/** Holds single-byte code-to-glyph-name encoding with `/Differences` applied. */
	readonly codeToName: ReadonlyMap<number, string>
	/** Holds the single-byte code-to-Unicode table. */
	readonly codeToUnicode: ReadonlyMap<number, number>
	/** Holds `/CIDToGIDMap` stream bytes, big-endian uint16 per CID (mirrors PDF `/CIDToGIDMap`). */
	readonly cidToGid?: Uint8Array<ArrayBuffer>
	/** Holds the parsed embedded font program, absent for a non-embedded font. */
	readonly program?: PDFFontProgramInterface
	/** Holds the Standard-14 fallback width table used when no embedded program exists. */
	readonly standardWidths?: ReadonlyMap<number, number>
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
 * const encoding: PDFFontEncoding = { codeToName: new Map([[65, 'A']]), codeToUnicode: new Map([[65, 65]]) }
 * ```
 */
export interface PDFFontEncoding {
	/** Maps single-byte codes to glyph names. */
	readonly codeToName: ReadonlyMap<number, string>
	/** Maps single-byte codes to Unicode code points. */
	readonly codeToUnicode: ReadonlyMap<number, number>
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
 * const thresholds: PDFPageThresholds = { glyphs: 16, coverage: 0.5, paths: 8 }
 * ```
 */
export interface PDFPageThresholds {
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
	| { readonly category: 'path' }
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
 * {@link PDFRenderOptions} of {@link createPDFPageRenderer}, `text` takes the
 * {@link PDFTextLayoutOptions} of {@link createPDFPageAnalyzer}, and every operation takes the
 * document `limits`. `TSource` widens the source a host face accepts. Default: {@link PDFJobSource}.
 *
 * @example
 * ```ts
 * const job: PDFJob = { operation: 'png', source: { via: 'bytes', bytes }, index: 0, render: { width: 64, height: 64 } }
 * ```
 */
export type PDFJob<TSource = PDFJobSource> =
	| { readonly operation: 'count'; readonly source: TSource; readonly limits?: PDFLimitsInput }
	| {
			readonly operation: 'render' | 'png'
			readonly source: TSource
			readonly index: number
			readonly render?: PDFRenderOptions
			readonly limits?: PDFLimitsInput
	  }
	| {
			readonly operation: 'scan' | 'profile'
			readonly source: TSource
			readonly index: number
			readonly limits?: PDFLimitsInput
	  }
	| {
			readonly operation: 'text'
			readonly source: TSource
			readonly index: number
			readonly layout?: PDFTextLayoutOptions
			readonly limits?: PDFLimitsInput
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
			readonly image: PDFScannedImage | undefined
	  }
	| { readonly operation: 'text'; readonly text: PDFTextPage }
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
 * Describes one component channel inside a parsed JPEG frame header.
 *
 * @example
 * ```ts
 * const comp: PDFJPEGComponent = { id: 1, hSample: 1, vSample: 1, quantizer: 0, dcTable: 0, acTable: 0 }
 * ```
 */
export interface PDFJPEGComponent {
	/** Holds the JPEG component identifier (`1..255`). */
	readonly id: number
	/** Holds horizontal sampling factor (`1..4`). */
	readonly hSample: number
	/** Holds vertical sampling factor (`1..4`). */
	readonly vSample: number
	/** Holds quantization table selector (`0..3`). */
	readonly quantizer: number
	/** Holds DC Huffman table selector (`0..3`). */
	readonly dcTable: number
	/** Holds AC Huffman table selector (`0..3`). */
	readonly acTable: number
}

/**
 * Describes a parsed JPEG Huffman lookup table with fast 8-bit acceleration and full code arrays.
 *
 * @example
 * ```ts
 * const empty: PDFJPEGHuffmanTable = { fast: new Int32Array(256), codes: [], values: new Uint8Array(0), maxCode: new Int32Array(17), valOffset: new Int32Array(17) }
 * ```
 */
export interface PDFJPEGHuffmanTable {
	/** Holds 8-bit fast lookup entries `(symbol << 4) | bitLength`, or `-1` when code > 8 bits. */
	readonly fast: Int32Array
	/** Holds ordered canonical Huffman codes. */
	readonly codes: readonly number[]
	/** Holds symbol values corresponding to `codes`. */
	readonly values: Uint8Array<ArrayBuffer>
	/** Holds maximum code per bit length `1..16`, or `-1` when none. */
	readonly maxCode: Int32Array
	/** Holds starting index in `values` minus minimum code for each bit length `1..16`. */
	readonly valOffset: Int32Array
}

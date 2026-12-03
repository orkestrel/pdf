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

/**
 * Names a vision token budget preset supported by {@link computePDFGrid}.
 *
 * @example
 * ```ts
 * const preset: PDFGridPreset = 'balanced'
 * ```
 */
export type PDFGridPreset = 'fast' | 'balanced' | 'dense'

/**
 * Configures target pixel grid calculation in {@link computePDFGrid}.
 *
 * @example
 * ```ts
 * const options: PDFGridOptions = { preset: 'dense' }
 * ```
 */
export interface PDFGridOptions {
	/** Selects a named vision token budget preset (`'fast'` 300, `'balanced'` 512, `'dense'` 1008). */
	readonly preset?: PDFGridPreset
	/** Caps the maximum number of vision grid tokens (`columns * rows`). */
	readonly maxTokens?: number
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
 * Describes an aligned pixel buffer geometry and its Qwen3.5 vision token grid.
 *
 * @example
 * ```ts
 * const grid: PDFGrid = { width: 640, height: 800, columns: 20, rows: 25, tokens: 500, scaleX: 1.0458, scaleY: 1.0101 }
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
	/** Holds the horizontal scale factor from points to pixels (`width / widthPt`). */
	readonly scaleX: number
	/** Holds the vertical scale factor from points to pixels (`height / heightPt`). */
	readonly scaleY: number
}

/**
 * Configures strip-streamed or full-page PDF rasterization.
 *
 * @example
 * ```ts
 * const options: PDFRenderOptions = { preset: 'dense', stripRows: 64 }
 * ```
 */
export interface PDFRenderOptions extends PDFGridOptions {
	/** Sets the number of pixel rows rendered per strip window. Default: `64`. */
	readonly stripRows?: number
	/** Cancels rasterization when aborted. */
	readonly signal?: AbortSignal
}

/**
 * Represents one rendered RGB24 horizontal strip emitted by {@link streamPDFStrips}.
 *
 * @example
 * ```ts
 * const strip: PDFRasterStrip = { y: 0, width: 640, height: 64, channels: 3, pixels: new Uint8Array(640 * 64 * 3), peakStripBytes: 640 * 64 * 3 }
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
	readonly peakStripBytes: number
}

/**
 * Holds a complete RGB24 rasterized page image with memory metrics and streaming PNG encoding.
 *
 * @example
 * ```ts
 * const pngBytes = await raster.png()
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
	readonly peakStripBytes: number
	/** Encodes this RGB24 raster into PNG bytes. */
	png(): Promise<Uint8Array<ArrayBuffer>>
}

/**
 * Holds the fast-path extracted image from a single-image scanned PDF page.
 *
 * @example
 * ```ts
 * if (scanned?.jpeg !== undefined) { const rawJpeg = scanned.jpeg }
 * ```
 */
export interface PDFScannedImage {
	/** Indicates whether raw zero-reencode JPEG bytes are preserved or decoded pixels were transformed. */
	readonly encoding: 'jpeg' | 'decoded'
	/** Holds the effective rotated and cropped image width in pixels. */
	readonly width: number
	/** Holds the effective rotated and cropped image height in pixels. */
	readonly height: number
	/** Holds the decoded opaque white-composited RGB24 pixels (`width * height * 3`). */
	readonly pixels: Uint8Array<ArrayBuffer>
	/** Holds the raw zero-reencode `DCTDecode` JPEG bytes when passthrough is valid. */
	readonly jpeg?: Uint8Array<ArrayBuffer>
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
 * Represents a parsed token from a PDF content stream including inline `BI/ID/EI` images.
 *
 * @example
 * ```ts
 * const token: PDFContentToken = { category: 'op', value: 'BT' }
 * ```
 */
export type PDFContentToken =
	| { readonly category: 'op'; readonly value: string }
	| { readonly category: 'name'; readonly value: string }
	| { readonly category: 'number'; readonly value: number }
	| { readonly category: 'bytes'; readonly value: Uint8Array<ArrayBuffer> }
	| { readonly category: 'array'; readonly value: readonly PDFContentToken[] }
	| { readonly category: 'dict'; readonly value: PDFDict }
	| {
			readonly category: 'inline-image'
			readonly dict: PDFDict
			readonly raw: Uint8Array<ArrayBuffer>
	  }

/**
 * Describes a single clipping region on the PDF graphics state stack.
 *
 * @example
 * ```ts
 * const clip: PDFClipRegion = { contours: [], evenOdd: false, minX: 0, minY: 0, maxX: 100, maxY: 100, rect: [0, 0, 100, 100] }
 * ```
 */
export interface PDFClipRegion {
	/** Holds the flattened clipping contours in pixel coordinates. */
	readonly contours: readonly PDFContour[]
	/** Uses the even-odd rule when `true`; non-zero winding when `false`. */
	readonly evenOdd: boolean
	/** Holds the minimum pixel X coordinate of the clip bounds. */
	readonly minX: number
	/** Holds the minimum pixel Y coordinate of the clip bounds. */
	readonly minY: number
	/** Holds the maximum pixel X coordinate of the clip bounds. */
	readonly maxX: number
	/** Holds the maximum pixel Y coordinate of the clip bounds. */
	readonly maxY: number
	/** Holds exact axis-aligned bounds `[x0, y0, x1, y1]` when the clip is a simple rectangle. */
	readonly rect?: readonly [x0: number, y0: number, x1: number, y1: number]
}

/**
 * Represents one strip-sortable draw command emitted by content-stream interpretation.
 *
 * @example
 * ```ts
 * const cmd: PDFDrawCommand = { category: 'fill', contours: [], rgb: [0, 0, 0], alpha: 1, evenOdd: false, clips: [], minX: 0, minY: 0, maxX: 0, maxY: 0 }
 * ```
 */
export type PDFDrawCommand =
	| {
			readonly category: 'fill'
			readonly contours: readonly PDFContour[]
			readonly rgb: readonly [number, number, number]
			readonly alpha: number
			readonly evenOdd: boolean
			readonly clips: readonly PDFClipRegion[]
			readonly minX: number
			readonly minY: number
			readonly maxX: number
			readonly maxY: number
	  }
	| {
			readonly category: 'image'
			readonly matrix: PDFMatrix
			readonly image: PDFDecodedImage
			readonly alpha: number
			readonly clips: readonly PDFClipRegion[]
			readonly minX: number
			readonly minY: number
			readonly maxX: number
			readonly maxY: number
	  }

/**
 * Holds parsed TrueType/OpenType SFNT font tables needed for glyph outline and width extraction.
 *
 * @example
 * ```ts
 * typeof ({} as unknown) // metadata shape for parsed SFNT font tables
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
 * Bundles resolved font metrics, encoding, ToUnicode mapping, and embedded outline tables.
 *
 * @example
 * ```ts
 * const font: Partial<PDFResolvedFont> = { isTwoByte: true, defaultWidth: 1000 }
 * ```
 */
export interface PDFResolvedFont {
	/** Indicates 2-byte CID encoding (`/Type0` composite fonts). */
	readonly isTwoByte: boolean
	/** Holds base font name (with subset tag preserved). */
	readonly baseFont: string
	/** Holds default glyph width in 1/1000 em units. */
	readonly defaultWidth: number
	/** Holds explicit code/CID width overrides in 1/1000 em units. */
	readonly widths: ReadonlyMap<number, number>
	/** Holds optional `ToUnicode` CMap mapping codes to strings. */
	readonly toUnicode?: ReadonlyMap<number, string>
	/** Holds single-byte code-to-glyph-name encoding (with `/Differences` applied). */
	readonly codeToName: ReadonlyMap<number, string>
	/** Holds single-byte code-to-Unicode table. */
	readonly codeToUnicode: ReadonlyMap<number, number>
	/** Holds `/CIDToGIDMap` stream bytes when present (big-endian uint16 per CID). */
	readonly cidToGid?: Uint8Array<ArrayBuffer>
	/** Holds parsed TrueType SFNT tables when `/FontFile2` or `/OpenType` is present. */
	readonly trueType?: PDFTrueTypeFontData
	/** Holds parsed CFF tables when `/FontFile3` is present. */
	readonly cff?: PDFCFFFontData
	/** Holds parsed Type 1 tables when `/FontFile` is present. */
	readonly type1?: PDFType1FontData
	/** Holds fallback Standard-14 width map when no embedded font program exists. */
	readonly standardWidths?: ReadonlyMap<number, number>
}

/**
 * Represents the mutable snapshot of PDF graphics state saved and restored by `q` and `Q`.
 *
 * @example
 * ```ts
 * const alpha = 1
 * ```
 */
export interface PDFGraphicsState {
	/** Holds the current transformation matrix in pixel space. */
	readonly ctm: PDFMatrix
	/** Holds the current fill RGB color `[r, g, b]` in `0..255`. */
	readonly fillRgb: readonly [number, number, number]
	/** Holds the current stroke RGB color `[r, g, b]` in `0..255`. */
	readonly strokeRgb: readonly [number, number, number]
	/** Holds the current non-stroking alpha (`ca`). */
	readonly fillAlpha: number
	/** Holds the current stroking alpha (`CA`). */
	readonly strokeAlpha: number
	/** Holds the current stroke line width in user space units. */
	readonly lineWidth: number
	/** Holds the line cap style (`0` butt, `1` round, `2` square). */
	readonly lineCap: number
	/** Holds the line join style (`0` miter, `1` round, `2` bevel). */
	readonly lineJoin: number
	/** Holds the miter limit ratio. */
	readonly miterLimit: number
	/** Holds the stroke dash pattern array. */
	readonly dashArray: readonly number[]
	/** Holds the stroke dash phase offset. */
	readonly dashPhase: number
	/** Holds the active clipping stack. */
	readonly clips: readonly PDFClipRegion[]
	/** Holds the active non-stroking color space. */
	readonly fillColorSpace: PDFColorSpace
	/** Holds the active stroking color space. */
	readonly strokeColorSpace: PDFColorSpace
	/** Holds the active font resource name. */
	readonly fontName: string
	/** Holds the active font size in text space units. */
	readonly fontSize: number
	/** Holds character spacing `Tc`. */
	readonly charSpace: number
	/** Holds word spacing `Tw`. */
	readonly wordSpace: number
	/** Holds horizontal scaling `Tz` (percentage, default `100`). */
	readonly horizScale: number
	/** Holds text leading `TL`. */
	readonly leading: number
	/** Holds text rendering mode `Tr`. */
	readonly renderMode: number
	/** Holds text rise `Ts`. */
	readonly rise: number
}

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

/**
 * Holds parsed JPEG frame header metadata before scan decoding.
 *
 * @example
 * ```ts
 * const color = 3
 * ```
 */
export interface PDFJPEGFrame {
	/** Holds image width in pixels. */
	readonly width: number
	/** Holds image height in pixels. */
	readonly height: number
	/** Indicates progressive DCT (`SOF2`) vs baseline/sequential (`SOF0`/`SOF1`). */
	readonly progressive: boolean
	/** Holds the maximum horizontal sampling factor across components. */
	readonly maxH: number
	/** Holds the maximum vertical sampling factor across components. */
	readonly maxV: number
	/** Holds frame components in order. */
	readonly components: readonly PDFJPEGComponent[]
	/** Holds quantization tables (`0..3`), each 64 natural-order entries. */
	readonly quantizers: ReadonlyArray<Int32Array | undefined>
	/** Holds DC Huffman tables (`0..3`). */
	readonly dcTables: ReadonlyArray<PDFJPEGHuffmanTable | undefined>
	/** Holds AC Huffman tables (`0..3`). */
	readonly acTables: ReadonlyArray<PDFJPEGHuffmanTable | undefined>
	/** Holds restart interval in MCUs (`0` when disabled). */
	readonly restartInterval: number
	/** Holds Adobe APP14 transform (`0` CMYK/RGB, `1` YCbCr, `2` YCCK, or `-1` absent). */
	readonly adobeTransform: number
	/** Indicates whether a JFIF APP0 marker was seen. */
	readonly hasJFIF: boolean
}

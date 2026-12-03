# PDF

> A bounded-memory PDF reader and rasterizer: random-access byte sources, a streaming parser, and strip-by-strip RGB24 rendering with a PNG encoder, in pure TypeScript for Node and the browser.

The package opens a PDF through a random-access byte source and reads only the bytes a request
needs: the header, the trailing cross-reference, and the objects a page names. A source is a byte
array in memory, an HTTP server that honours byte ranges, a browser `Blob` or `File`, or a local
file read by position. `createPDFDocument` opens one, `document.page` resolves a page lazily, and
`createPDFPageRenderer` rasterizes that page into opaque RGB24 strips of bounded height, so the
peak raster memory is one strip and never the whole page. `render` assembles the strips, `png`
encodes them, and `scan` returns the dominant image of a scanned page without re-encoding an
eligible JPEG. `createPDFPageAnalyzer` reads the same page's text in geometric reading order and
profiles what it draws, so `inferPDFPageCategory` can tell a blank, scanned, digital, or mixed
page apart. Every refusal is a `PDFError` carrying a machine-readable `code`, and every
safety cap (stream bytes, object counts, cross-reference hops) is a limit the caller can tighten.
Source: [`src/core`](../src/core) (sources, parser, decoders, renderer, analyzer), [`src/browser`](../src/browser)
(the `Blob` source), and [`src/server`](../src/server) (the local-file source). Surfaced through the
`@orkestrel/pdf`, `@orkestrel/pdf/browser`, and `@orkestrel/pdf/server` exports.

## Surface

Open a document, resolve a page, and stream it as strips:

```ts
import { createPDFDocument, createPDFPageRenderer } from '@orkestrel/pdf'

const document = await createPDFDocument(bytes)
const page = await document.page(0)
const renderer = createPDFPageRenderer(page, { width: 64, height: 64, rows: 16 })
for await (const strip of renderer.strips()) {
	strip.pixels.length // 3072, one strip of 64 * 16 * 3 bytes
}
```

### Factories

`createPDFMemorySource`, `createPDFHTTPSource`, `createPDFDocument`, `createPDFPageRenderer`, and
`createPDFPageAnalyzer` are the `@orkestrel/pdf` exports; `createPDFBlobSource` is the `@orkestrel/pdf/browser` export and
`createPDFFileSource` is the `@orkestrel/pdf/server` export.

| Name                    | Kind     | Signature                                                                                | Summary                                                                                                |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `createPDFMemorySource` | function | `(bytes: Uint8Array) => PDFMemorySource`                                                 | Creates a random-access `PDFMemorySource` over an in-memory PDF byte array.                            |
| `createPDFHTTPSource`   | function | `(url: string \| URL, options?: PDFHTTPSourceInput) => Promise<PDFHTTPSource>`           | Creates a `PDFHTTPSource` after probing HTTP `206` byte-range support with `Range: bytes=0-0`.         |
| `createPDFDocument`     | function | `(source: PDFSourceInput, options?: PDFDocumentOptions) => Promise<PDFDocument>`         | Creates and opens a random-access PDF document over bytes or a `PDFSourceInterface`.                   |
| `createPDFPageRenderer` | function | `(page: PDFPageInterface, options?: PDFRenderOptions) => PDFPageRenderer`                | Creates a page renderer sized by the grid, DPI, or explicit pixel options.                             |
| `createPDFBlobSource`   | function | `(blob: Blob, options?: PDFBlobSourceOptions) => PDFBlobSource`                          | Creates a `PDFBlobSource` over a browser `Blob`, `File`, or OPFS file object.                          |
| `createPDFFileSource`   | function | `(path: string \| URL, options?: PDFFileSourceInput) => Promise<PDFFileSource>`          | Opens a local PDF file handle for random-access positioned reads without loading the file into memory. |
| `createPDFPageAnalyzer` | function | `(page: PDFPageInterface, options?: PDFPageAnalyzerOptions) => PDFPageAnalyzerInterface` | Creates a page analyzer that extracts reading-order text and profiles what the page draws.             |

### Classes

The classes the core, browser, and server faces export:

| Name               | Kind  | Signature                                                                                       | Summary                                                                                                                         |
| ------------------ | ----- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `PDFError`         | class | `new (message: string, options: PDFErrorOptions) => PDFError`                                   | Reports one PDF failure under a machine-readable condition code.                                                                |
| `PDFMemorySource`  | class | `new (bytes: Uint8Array) => PDFSourceInterface`                                                 | Reads a PDF held in memory as a `Uint8Array` without copying the underlying buffer.                                             |
| `PDFHTTPSource`    | class | `new (url: string \| URL, options: PDFHTTPSourceOptions) => PDFSourceInterface`                 | Reads a remote PDF over HTTP using bounded `Range` byte requests.                                                               |
| `PDFMeteredSource` | class | `new (source: PDFSourceInterface) => PDFSourceInterface`                                        | Wraps a `PDFSourceInterface` to record cumulative read calls and fetched byte counts.                                           |
| `PDFInflater`      | class | `new (limits: PDFLimits['stream']) => PDFInflaterInterface`                                     | Decodes PDF stream filters synchronously under byte and expansion-ratio caps.                                                   |
| `PDFFontProgram`   | class | `new (bytes: Uint8Array) => PDFFontProgramInterface`                                            | Parses one embedded TrueType, OpenType, CFF, or Type 1 font program and extracts glyph outlines.                                |
| `PDFPage`          | class | `new (document: PDFDocumentInterface, options: PDFPageOptions) => PDFPageInterface`             | Represents one resolved PDF page with validated bounds and lazy resource/content loading.                                       |
| `PDFDocument`      | class | `new (source: PDFSourceInterface, options?: PDFDocumentOptions) => PDFDocumentInterface`        | Provides random-access indirect object resolution, bounded stream decoding, and lazy `/Pages` traversal over a PDF byte source. |
| `PDFJPEGDecoder`   | class | `new (bytes: Uint8Array) => PDFJPEGDecoder`                                                     | Decodes baseline, extended sequential, and progressive JPEG byte streams into RGB24 pixels.                                     |
| `PDFPageRenderer`  | class | `new (page: PDFPageInterface, options: PDFPageRendererOptions) => PDFPageRendererInterface`     | Interprets a page's content streams and rasterizes its vector, text, and image commands in strips.                              |
| `PDFBlobSource`    | class | `new (blob: Blob, options?: PDFBlobSourceOptions) => PDFSourceInterface`                        | Reads a PDF backed by a browser `Blob`, `File`, or OPFS `FileSystemFileHandle.getFile()` result.                                |
| `PDFFileSource`    | class | `new (handle: PDFFileHandleInterface, options: PDFFileSourceOptions) => PDFFileSourceInterface` | Reads a local PDF file in Node using positioned `FileHandle.read` calls without loading the whole file.                         |
| `PDFPageAnalyzer`  | class | `new (page: PDFPageInterface, options?: PDFPageAnalyzerOptions) => PDFPageAnalyzerInterface`    | Extracts a page's text in geometric reading order and profiles what the page draws.                                             |

### Validators

| Name                      | Kind     | Signature                                                       | Summary                                                                                               |
| ------------------------- | -------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `isPDFError`              | function | `(value: unknown) => value is PDFError`                         | Checks whether an unknown value is a `PDFError`.                                                      |
| `isPDFNonNegativeInteger` | function | `(value: unknown) => value is number`                           | Checks whether an unknown value is a non-negative safe integer.                                       |
| `isPDFPositiveInteger`    | function | `(value: unknown) => value is number`                           | Checks whether an unknown value is a positive safe integer.                                           |
| `isPDFPositiveNumber`     | function | `(value: unknown) => value is number`                           | Checks whether an unknown value is a positive finite number.                                          |
| `isPDFHeaderRecord`       | function | `(value: unknown) => value is Readonly<Record<string, string>>` | Checks whether an unknown value is a plain record whose every value is a string, as HTTP headers are. |
| `isPDFSource`             | function | `(value: unknown) => value is PDFSourceInterface`               | Checks whether an unknown value satisfies `PDFSourceInterface`.                                       |
| `isPDFName`               | function | `(value: unknown) => value is PDFName`                          | Checks whether an unknown value is a `PDFName`.                                                       |
| `isPDFRef`                | function | `(value: unknown) => value is PDFRef`                           | Checks whether an unknown value is a `PDFRef`.                                                        |
| `isPDFDict`               | function | `(value: unknown) => value is PDFDict`                          | Checks whether an unknown value is a `PDFDict`.                                                       |
| `isPDFStream`             | function | `(value: unknown) => value is PDFStream`                        | Checks whether an unknown value is a `PDFStream`.                                                     |
| `isPDFArray`              | function | `(value: unknown) => value is readonly PDFObject[]`             | Checks whether an unknown value is a readonly PDF array.                                              |
| `isPDFBox`                | function | `(value: unknown) => value is PDFBox`                           | Checks whether an unknown value is a four-number `PDFBox`.                                            |
| `isPDFObject`             | function | `(value: unknown, depth?: number) => value is PDFObject`        | Checks whether an unknown value is a valid `PDFObject` within a recursion cap.                        |

### Parsers

| Name                         | Kind     | Signature                                                                                                                                 | Summary                                                                                                         |
| ---------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `parsePDFColorSpace`         | function | `(value: PDFObject \| undefined, decode?: PDFStreamDecoder) => PDFColorSpace`                                                             | Parses a resolved PDF `/ColorSpace` entry into a `PDFColorSpace`.                                               |
| `parsePDFCFFFont`            | function | `(cff: Uint8Array) => PDFCFFFontData \| undefined`                                                                                        | Parses a Compact Font Format (CFF) table into charstrings, subroutines, charset, and encoding.                  |
| `parsePDFType1Font`          | function | `(bytes: Uint8Array) => PDFType1FontData \| undefined`                                                                                    | Parses an embedded Type 1 `/FontFile` (PFB or PFA) into charstrings, subroutines, and encoding.                 |
| `parsePDFTrueTypeFont`       | function | `(sfnt: Uint8Array) => PDFTrueTypeFontData \| undefined`                                                                                  | Parses a TrueType or OpenType SFNT font into table offsets and `cmap` glyph mappings.                           |
| `parsePDFToUnicodeOffset`    | function | `(hex: string, offset: number) => string \| undefined`                                                                                    | Parses a `/ToUnicode` destination hex string advanced by an offset applied to its final character.              |
| `parsePDFContentRange`       | function | `(header: string \| null) => readonly [first: number, last: number, size: number] \| undefined`                                           | Parses an HTTP `Content-Range` header of the form `bytes first-last/total`.                                     |
| `parsePDFRangeResponse`      | function | `(response: Response) => readonly [first: number, last: number, size: number] \| undefined`                                               | Parses the satisfied range from a `206 Partial Content` HTTP response.                                          |
| `parsePDFToken`              | function | `(bytes: Uint8Array, offset: number) => readonly [token: string, nextOffset: number] \| undefined`                                        | Parses a single PDF delimiter or regular token starting at `offset`.                                            |
| `parsePDFLiteralString`      | function | `(bytes: Uint8Array, offset: number) => readonly [value: Uint8Array<ArrayBuffer>, nextOffset: number] \| undefined`                       | Parses a PDF literal string `(...)` starting at its opening `(` byte.                                           |
| `parsePDFHexString`          | function | `(bytes: Uint8Array, offset: number) => readonly [value: Uint8Array<ArrayBuffer>, nextOffset: number] \| undefined`                       | Parses a PDF hex string `<...>` starting at its opening `<` byte.                                               |
| `parsePDFValue`              | function | `(bytes: Uint8Array, offset?: number, maxDepth?: number, depth?: number) => readonly [value: PDFObject, nextOffset: number] \| undefined` | Parses a single PDF value starting at `offset`, returning `undefined` on buffer truncation.                     |
| `parsePDFHeader`             | function | `(bytes: Uint8Array) => string \| undefined`                                                                                              | Parses the `%PDF-M.N` header version from the leading bytes of a PDF file.                                      |
| `parsePDFStartXRef`          | function | `(bytes: Uint8Array) => number \| undefined`                                                                                              | Parses the last `startxref` byte offset from a trailing window of a PDF file.                                   |
| `parsePDFIndirectObject`     | function | `(bytes: Uint8Array, offset?: number, maxDepth?: number) => PDFIndirectObjectResult \| undefined`                                         | Parses an indirect PDF object `<id> <gen> obj <value>` that starts at `offset`.                                 |
| `parsePDFXRefTable`          | function | `(bytes: Uint8Array, maxDepth?: number) => PDFXRefSection \| undefined`                                                                   | Parses a classic PDF `xref` cross-reference table and its trailing `trailer` dictionary.                        |
| `parsePDFXRefStreamEntries`  | function | `(dict: PDFDict, decoded: Uint8Array) => ReadonlyMap<number, PDFXRefEntry>`                                                               | Parses decoded PDF 1.5+ `/XRef` stream entries using the `/W`, `/Size`, and `/Index` entries of its dictionary. |
| `parsePDFObjectStreamSlices` | function | `(bytes: Uint8Array, count: number, first: number) => ReadonlyMap<number, Uint8Array<ArrayBuffer>>`                                       | Parses `/ObjStm` header object-number and offset pairs and slices each embedded object payload.                 |
| `parsePDFHexBytes`           | function | `(bytes: Uint8Array) => Uint8Array<ArrayBuffer>`                                                                                          | Parses hexadecimal digit bytes into the raw bytes they spell, skipping every non-digit byte.                    |
| `parsePDFToUnicodeHex`       | function | `(hex: string) => string`                                                                                                                 | Parses a hex-encoded UTF-16BE string from a `/ToUnicode` CMap into a JavaScript string.                         |
| `parsePDFToUnicodeCMap`      | function | `(bytes: Uint8Array) => ReadonlyMap<number, string>`                                                                                      | Parses a PDF `/ToUnicode` CMap stream into a map from character or CID codes to Unicode strings.                |
| `parsePDFCFFIndex`           | function | `(bytes: Uint8Array, offset: number) => readonly [items: ReadonlyArray<Uint8Array<ArrayBuffer>>, nextOffset: number] \| undefined`        | Parses a CFF `INDEX` structure starting at `offset` into its item slices and the offset after it.               |
| `parsePDFCFFReal`            | function | `(bytes: Uint8Array, offset: number) => readonly [value: number, nextOffset: number]`                                                     | Parses a CFF DICT binary-coded real number whose `0x1e` marker byte sits at `offset`.                           |
| `parsePDFCFFDict`            | function | `(bytes: Uint8Array) => ReadonlyMap<number, readonly number[]>`                                                                           | Parses a CFF DICT byte slice into operator-keyed numeric operand arrays.                                        |
| `parsePDFCFFString`          | function | `(sid: number, strings: readonly string[]) => string`                                                                                     | Parses a CFF string identifier into its name from the standard strings plus the font's own strings.             |
| `parsePDFContentArray`       | function | `(bytes: Uint8Array, offset: number, depth?: number) => readonly [token: PDFContentToken, nextOffset: number] \| undefined`               | Parses a content stream array literal `[...]` that starts at its opening `[` byte into an array token.          |
| `parsePDFInlineImage`        | function | `(bytes: Uint8Array, offset: number) => readonly [token: PDFContentToken, nextOffset: number] \| undefined`                               | Parses an inline image `BI ... ID <data> EI` block that starts right after the `BI` operator.                   |
| `parsePDFContentTokens`      | function | `(bytes: Uint8Array) => readonly PDFContentToken[]`                                                                                       | Parses a PDF content stream buffer into a sequence of content tokens, inline images included.                   |
| `parsePDFDecodeParms`        | function | `(value: PDFObject \| undefined) => PDFDecodeParms \| undefined`                                                                          | Parses a stream `/DecodeParms` entry into predictor and LZW parameters.                                         |
| `parsePDFBox`                | function | `(value: PDFObject) => PDFBox \| undefined`                                                                                               | Parses a four-number PDF rectangle array into a normalized `[x0, y0, x1, y1]` `PDFBox`.                         |
| `parsePDFGlyphName`          | function | `(name: string) => number \| undefined`                                                                                                   | Parses a glyph name into its Unicode code point through the Adobe Glyph List and its `uni` and `u` forms.       |
| `parsePDFCIDWidths`          | function | `(value: PDFObject) => ReadonlyMap<number, number>`                                                                                       | Parses a composite font `/W` array into widths keyed by CID.                                                    |
| `parsePDFHexDigit`           | function | `(byte: number) => number \| undefined`                                                                                                   | Parses a single hexadecimal digit byte into its 0..15 nibble value.                                             |
| `parsePDFName`               | function | `(bytes: Uint8Array, offset: number) => readonly [value: PDFObject, nextOffset: number]`                                                  | Parses a PDF `/Name` token starting at its leading `/` byte.                                                    |

### Helpers

| Name                            | Kind     | Signature                                                                                                                                                                                                                                                                | Summary                                                                                                           |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `convertPDFColorToRGB`          | function | `(space: PDFColorSpace, values: readonly number[]) => readonly [number, number, number]`                                                                                                                                                                                 | Converts a raw PDF color tuple in `0..1` under a color space to 8-bit `[r, g, b]`.                                |
| `buildPDFClipRegion`            | function | `(contours: readonly PDFContour[], rule: PDFFillRule) => PDFClipRegion \| undefined`                                                                                                                                                                                     | Builds a clip region with its pixel bounds and, for an axis-aligned rectangle, its exact rectangle.               |
| `buildPDFDecodedImage`          | function | `(rawSamples: Uint8Array, width: number, height: number, space: PDFColorSpace, bpc: number, decode?: readonly number[], isMask?: boolean, maskFillRgb?: readonly [number, number, number], maskColorRange?: readonly number[], smask?: PDFImageMask) => PDFDecodedImage` | Decodes raw image samples under a color space into RGB24 with an optional alpha channel.                          |
| `strokePDFContours`             | function | `(contours: readonly PDFContour[], lineWidth: number, lineCap: number, lineJoin: number, miterLimit: number, dashArray: readonly number[], dashPhase: number, closed: boolean) => readonly PDFContour[]`                                                                 | Expands open or closed polylines into filled polygon contours covering their stroke with caps, joins, and dashes. |
| `rasterizePDFContoursIntoStrip` | function | `(contours: readonly PDFContour[], rgb: readonly [number, number, number], alpha: number, evenOdd: boolean, clips: readonly PDFClipRegion[], width: number, y0: number, rows: number, strip: Uint8Array, coverage: Float32Array, clipCoverage: Float32Array) => void`    | Rasterizes filled polygon contours into an RGB24 strip with 4x sub-scanline analytic coverage antialiasing.       |
| `compositePDFImageIntoStrip`    | function | `(matrix: PDFMatrix, image: PDFDecodedImage, alpha: number, clips: readonly PDFClipRegion[], width: number, y0: number, rows: number, strip: Uint8Array) => void`                                                                                                        | Composites an image into an RGB24 strip through its affine pixel matrix and clip regions.                         |
| `readPDFInflateBits`            | function | `(bytes: Uint8Array, position: number, count: number) => number`                                                                                                                                                                                                         | Reads LSB-first bits from a deflate stream, refusing a read past the stream end.                                  |
| `readPDFInflateSymbol`          | function | `(bytes: Uint8Array, position: number, table: Int32Array) => number`                                                                                                                                                                                                     | Reads the next Huffman table entry `(symbol << 4) \| bitLength` at a bit offset.                                  |
| `scanPDFCMapTokens`             | function | `(text: string, limit?: number) => readonly PDFCMapToken[]`                                                                                                                                                                                                              | Scans `/ToUnicode` CMap text into hex-string, bracket, and keyword tokens in one linear pass.                     |
| `findPDFCMapRunEnd`             | function | `(tokens: readonly PDFCMapToken[], from: number) => number`                                                                                                                                                                                                              | Finds the index after the run of hex-string tokens that starts at an index.                                       |
| `quotePDFFaultText`             | function | `(text: string) => string`                                                                                                                                                                                                                                               | Quotes untrusted text as a JSON string truncated to 160 characters for safe diagnostic messages.                  |
| `buildPDFSourceError`           | function | `(cause: unknown, message: string, signal?: AbortSignal) => PDFError`                                                                                                                                                                                                    | Wraps a host read failure into a `PDFError`, mapping aborted signals to `ABORT`.                                  |
| `checkPDFSignal`                | function | `(signal: AbortSignal \| undefined, subject: string) => void`                                                                                                                                                                                                            | Throws a `PDFError` with code `ABORT` when `signal` has already aborted.                                          |
| `checkPDFRead`                  | function | `(offset: number, length: number, size: number) => void`                                                                                                                                                                                                                 | Validates that `[offset, offset + length)` is a non-negative integer byte range within `size`.                    |
| `checkPDFSourceSize`            | function | `(size: number, subject: string) => void`                                                                                                                                                                                                                                | Validates that a byte source `size` is a non-negative safe integer.                                               |
| `checkPDFSourcePiece`           | function | `(piece: number, subject: string) => void`                                                                                                                                                                                                                               | Validates that a source `piece` chunk size is an integer from `1` through `PDF_PIECE_LIMIT`.                      |
| `computePDFPieces`              | function | `(offset: number, length: number, piece: number) => ReadonlyArray<readonly [offset: number, length: number]>`                                                                                                                                                            | Splits `[offset, offset + length)` into consecutive `[start, pieceLength]` chunks of at most `piece` bytes.       |
| `buildPDFRangeHeaders`          | function | `(headers: Readonly<Record<string, string>> \| undefined, first: number, last: number) => Readonly<Record<string, string>>`                                                                                                                                              | Builds HTTP headers merging caller headers (stripping any existing `range`) with `Range: bytes=first-last`.       |
| `renderPDFRangeResponse`        | function | `(response: Response) => string`                                                                                                                                                                                                                                         | Formats HTTP status and `Content-Range` header details for diagnostics.                                           |
| `requestPDFRange`               | function | `(fetcher: typeof fetch, url: string, headers: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<Response>`                                                                                                                                             | Executes a single HTTP byte-range `fetch` request and maps failures to `ABORT` or `SOURCE`.                       |
| `readPDFResponseBytes`          | function | `(response: Response, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                                                                                                                                                                         | Reads an HTTP response body into a fresh byte array, mapping failures to `ABORT` or `SOURCE`.                     |
| `renderPDFReceivedValue`        | function | `(value: unknown) => string`                                                                                                                                                                                                                                             | Renders a received option value for a refusal message without serializing nested data.                            |
| `checkPDFLimitGroup`            | function | `(value: unknown, path: string, keys: readonly string[]) => asserts value is Readonly<Record<string, unknown>>`                                                                                                                                                          | Checks that a limit group is a plain record whose keys all belong to the declared group.                          |
| `resolvePDFLimit`               | function | `(value: unknown, fallback: number, path: string, guard: (value: unknown) => value is number, expected: string) => number`                                                                                                                                               | Returns one validated limit value, or its default when the caller omitted it.                                     |
| `resolvePDFLimits`              | function | `(limits?: PDFLimitsInput) => PDFLimits`                                                                                                                                                                                                                                 | Merges limit overrides with `PDF_DEFAULT_LIMITS` after admitting the override record whole.                       |
| `snapPDFGridSide`               | function | `(value: number, align: number) => number`                                                                                                                                                                                                                               | Snaps a raw pixel length to the nearest positive multiple of `align`.                                             |
| `computePDFGrid`                | function | `(widthPt: number, heightPt: number, options?: PDFGridOptions) => PDFGrid`                                                                                                                                                                                               | Computes `align`-aligned pixel dimensions and vision-encoder patch-grid token counts for a PDF page size.         |
| `resolvePDFRenderDimensions`    | function | `(widthPt: number, heightPt: number, options?: PDFGridOptions) => { readonly width: number; readonly height: number; }`                                                                                                                                                  | Resolves pixel buffer dimensions for page rasterization, honoring unaligned explicit pixel sizes.                 |
| `computePDFCRC32`               | function | `(bytes: Uint8Array, seed?: number) => number`                                                                                                                                                                                                                           | Computes the IEEE 802.3 CRC-32 checksum over `bytes`.                                                             |
| `buildPDFPNGChunk`              | function | `(chunkType: string, payload: Uint8Array) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                    | Builds one length-prefixed, CRC-32-authenticated PNG chunk.                                                       |
| `encodePDFPNG`                  | function | `(width: number, height: number, pixels: Uint8Array \| Iterable<PDFRasterStrip> \| AsyncIterable<PDFRasterStrip>, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                                                                             | Encodes RGB24 pixel data or streamed RGB24 strips into a valid color-type-2 PNG byte buffer.                      |
| `skipPDFTrivia`                 | function | `(bytes: Uint8Array, offset: number) => number`                                                                                                                                                                                                                          | Parses PDF whitespace and `%` comment runs starting at `offset`.                                                  |
| `fitPDFGridSides`               | function | `(columns: number, rows: number, budget: number, aspect: number, depth?: number) => readonly [columns: number, rows: number]`                                                                                                                                            | Trims a patch grid one column or row at a time until it fits `budget`, keeping the page aspect.                   |
| `listPDFDifferences`            | function | `(differences: readonly PDFObject[]) => ReadonlyArray<readonly [code: number, name: string]>`                                                                                                                                                                            | Lists the code-to-glyph-name pairs a font encoding's `/Differences` array assigns.                                |
| `applyPDFFormMatrix`            | function | `(ctm: PDFMatrix, matrix: PDFObject) => PDFMatrix`                                                                                                                                                                                                                       | Applies a form XObject's `/Matrix` entry to the matrix current where the form is drawn.                           |
| `checkPDFPageExtent`            | function | `(widthPt: number, heightPt: number) => void`                                                                                                                                                                                                                            | Throws a `PDFError` with code `FORMAT` unless a page extent is positive and finite.                               |
| `extractPDFStandardContours`    | function | `(codePoint: number, matrix: PDFMatrix, advanceEm: number) => readonly PDFContour[]`                                                                                                                                                                                     | Builds stroked contours for a printable ASCII code point from the Standard-14 stroke tables.                      |
| `flattenPDFQuadratic`           | function | `(start: PDFPoint, control: PDFPoint, end: PDFPoint, tolerance: number, depth?: number) => readonly PDFPoint[]`                                                                                                                                                          | Flattens a quadratic Bézier curve adaptively into the points after its start within a flatness tolerance.         |
| `flattenPDFCubic`               | function | `(start: PDFPoint, first: PDFPoint, second: PDFPoint, end: PDFPoint, tolerance: number, depth?: number) => readonly PDFPoint[]`                                                                                                                                          | Flattens a cubic Bézier curve adaptively into the points after its start within a flatness tolerance.             |
| `flattenPDFOutline`             | function | `(outline: PDFOutline, matrix: PDFMatrix, tolerance?: number) => readonly PDFContour[]`                                                                                                                                                                                  | Transforms and flattens an outline into pixel-space polyline contours.                                            |
| `multiplyPDFMatrix`             | function | `(left: PDFMatrix, right: PDFMatrix) => PDFMatrix`                                                                                                                                                                                                                       | Multiplies two 6-element PDF 2D affine matrices as `left * right`.                                                |
| `transformPDFPoint`             | function | `(matrix: PDFMatrix, x: number, y: number) => PDFPoint`                                                                                                                                                                                                                  | Transforms a 2D point by a 6-element PDF affine matrix.                                                           |
| `invertPDFMatrix`               | function | `(matrix: PDFMatrix) => PDFMatrix \| undefined`                                                                                                                                                                                                                          | Inverts a 6-element PDF affine matrix.                                                                            |
| `computePDFPageTransform`       | function | `(cropBox: PDFBox, rotate: number, targetWidth: number, targetHeight: number, isotropic?: boolean) => PDFMatrix`                                                                                                                                                         | Computes the page-to-pixel transformation matrix for a crop box, a page rotation, and a target buffer size.       |
| `advancePDFScan`                | function | `(state: PDFScanState, token: PDFContentToken) => PDFScanState`                                                                                                                                                                                                          | Advances a page scan by one content token without changing the state it receives.                                 |
| `resolvePDFDashStart`           | function | `(pattern: readonly number[], dashPhase: number) => PDFDashStart`                                                                                                                                                                                                        | Finds the dash pattern slot and the length left in it where a dash `phase` begins.                                |
| `peekPDFInflateBits`            | function | `(bytes: Uint8Array, position: number, count: number) => number`                                                                                                                                                                                                         | Reads up to 24 least-significant-bit-first bits from a deflate stream, zero-padding past its end.                 |
| `readPDFBigEndianBits`          | function | `(bytes: Uint8Array, bitPosition: number, bitCount: number) => number`                                                                                                                                                                                                   | Reads up to 16 most-significant-bit-first bits from a byte buffer, zero-padding past its end.                     |
| `buildPDFInflateTable`          | function | `(lengths: ArrayLike<number>) => Int32Array`                                                                                                                                                                                                                             | Builds an RFC 1951 canonical Huffman lookup table from symbol bit lengths.                                        |
| `growPDFInflateOutput`          | function | `(output: Uint8Array<ArrayBuffer>, length: number, need: number, limit: number) => Uint8Array<ArrayBuffer>`                                                                                                                                                              | Grows an inflate output buffer so `need` more bytes fit after `length`, without exceeding `limit`.                |
| `computePDFCFFSubrBias`         | function | `(count: number) => number`                                                                                                                                                                                                                                              | Computes the CFF Type 2 subroutine bias for a subroutine index of `count` entries.                                |
| `resolvePDFCIDGlyphId`          | function | `(font: PDFResolvedFont, code: number) => number`                                                                                                                                                                                                                        | Maps a 2-byte CID through a font's `/CIDToGIDMap` to a glyph id, or keeps the CID when the font has none.         |
| `decryptPDFType1Cipher`         | function | `(bytes: Uint8Array, initialKey: number, skipBytes: number) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                  | Decrypts PostScript Type 1 `eexec` or charstring cipher bytes with the standard 52845/22719 key schedule.         |
| `extendPDFJPEGValue`            | function | `(value: number, bits: number) => number`                                                                                                                                                                                                                                | Extends a JPEG coefficient magnitude of `bits` bits into its signed value.                                        |
| `buildPDFJPEGHuffmanTable`      | function | `(counts: Uint8Array, values: Uint8Array) => PDFJPEGHuffmanTable`                                                                                                                                                                                                        | Builds a JPEG canonical Huffman lookup table from per-length code counts and symbol values.                       |
| `applyPDFPNGPredictor`          | function | `(bytes: Uint8Array, parms?: PDFDecodeParms) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                 | Reverses PNG scanline filtering (`Predictor` `10` through `15`) on decoded stream bytes.                          |
| `applyPDFTIFFPredictor`         | function | `(bytes: Uint8Array, parms?: PDFDecodeParms) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                 | Reverses TIFF Predictor 2 horizontal differencing on decoded stream bytes.                                        |
| `validatePDFBox`                | function | `(box: PDFBox, maxExtent: number) => PDFBox`                                                                                                                                                                                                                             | Checks that a page box has positive extent and stays within `maxExtent`.                                          |
| `intersectPDFBox`               | function | `(mediaBox: PDFBox, cropBox: PDFBox) => PDFBox`                                                                                                                                                                                                                          | Intersects a `/CropBox` with a `/MediaBox`.                                                                       |
| `normalizePDFRotate`            | function | `(value: PDFObject \| undefined, fallback: number) => number`                                                                                                                                                                                                            | Normalizes a PDF `/Rotate` value to `0`, `90`, `180`, or `270`.                                                   |
| `popPDFNumbers`                 | function | `(operands: readonly PDFContentToken[], count: number) => readonly number[] \| undefined`                                                                                                                                                                                | Reads the last `count` content stream operands as numbers.                                                        |
| `readPDFLastNumber`             | function | `(operands: readonly PDFContentToken[]) => number \| undefined`                                                                                                                                                                                                          | Reads the final content stream operand as a number.                                                               |
| `groupPDFContentTokens`         | function | `(tokens: readonly PDFContentToken[]) => readonly PDFContentStep[]`                                                                                                                                                                                                      | Splits content stream tokens into operator and inline image steps with their operands.                            |
| `measurePDFContours`            | function | `(contours: readonly PDFContour[]) => PDFBox \| undefined`                                                                                                                                                                                                               | Measures the bounds `[x0, y0, x1, y1]` of contours.                                                               |
| `buildPDFCircleContour`         | function | `(cx: number, cy: number, radius: number, sides: number) => PDFContour`                                                                                                                                                                                                  | Builds a regular polygon that approximates a circle.                                                              |
| `dashPDFContours`               | function | `(contours: readonly PDFContour[], dashArray: readonly number[], dashPhase: number, closed: boolean) => readonly PDFDashedContour[]`                                                                                                                                     | Splits polylines by a PDF dash pattern `[on, off, ...]` and `dashPhase`.                                          |
| `accumulatePDFScanlineCoverage` | function | `(contours: readonly PDFContour[], scanY: number, weight: number, evenOdd: boolean, width: number, coverage: Float32Array) => void`                                                                                                                                      | Adds the fractional coverage of one sub-scanline over filled contours into a coverage row.                        |
| `readPDFTrueTypeCoords`         | function | `(sfnt: Uint8Array, dv: DataView, flags: readonly number[], startPos: number, shortMask: number, sameMask: number, invEm: number) => readonly [coords: Float64Array, nextOffset: number]`                                                                                | Reads delta-encoded TrueType `glyf` X or Y coordinates into normalized 1-em units.                                |
| `computePDFJPEGIDCTBlock`       | function | `(coeffs: Int16Array, quant: Int32Array) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                     | Runs an 8x8 JPEG inverse discrete cosine transform over quantized DCT coefficients.                               |
| `computePDFChromaRowPair`       | function | `(y: number, scaleY: number, planeH: number) => readonly [nearRow: number, farRow: number]`                                                                                                                                                                              | Picks the near and far chroma plane rows an output row blends for upsampling.                                     |
| `readPDFBigEndianUint`          | function | `(bytes: Uint8Array, offset: number, width: number) => number`                                                                                                                                                                                                           | Parses an unsigned big-endian integer of `width` bytes (`0 <= width <= 6`) from `bytes`.                          |
| `decodePDFGlyph`                | function | `(font: PDFResolvedFont, code: number) => string \| undefined`                                                                                                                                                                                                           | Decodes the Unicode text one character code of a font stands for.                                                 |
| `showPDFText`                   | function | `(state: PDFTextState, items: readonly PDFContentToken[], fonts: ReadonlyMap<string, PDFResolvedFont>) => PDFTextState`                                                                                                                                                  | Shows the strings and kerning adjustments of one text operator, placing glyphs and advancing the text matrix.     |
| `advancePDFText`                | function | `(state: PDFTextState, step: PDFContentStep, fonts: ReadonlyMap<string, PDFResolvedFont>) => PDFTextState`                                                                                                                                                               | Advances a content stream's text state by one step without changing the state it receives.                        |
| `advancePDFAnalysis`            | function | `(state: PDFAnalysisState, step: PDFContentStep, bundle: PDFResourceBundle) => PDFAnalysisState`                                                                                                                                                                         | Advances a page analysis by one content step without changing the state it receives.                              |
| `measurePDFUnitSquare`          | function | `(matrix: PDFMatrix) => PDFBox`                                                                                                                                                                                                                                          | Measures the bounding box of the unit square a matrix maps, the area an image draws into.                         |
| `findPDFGaps`                   | function | `(spans: ReadonlyArray<readonly [start: number, end: number]>, minimum: number) => ReadonlyArray<readonly [start: number, end: number]>`                                                                                                                                 | Finds the empty intervals between spans on one axis.                                                              |
| `resolvePDFTextLayout`          | function | `(options?: PDFTextLayoutOptions) => Required<PDFTextLayoutOptions>`                                                                                                                                                                                                     | Resolves text layout options against `PDF_TEXT_LAYOUT`.                                                           |
| `cutPDFTextRuns`                | function | `(runs: readonly PDFTextRun[], layout: Required<PDFTextLayoutOptions>) => ReadonlyArray<readonly PDFTextRun[]>`                                                                                                                                                          | Cuts text runs into reading-order regions with a recursive geometric XY cut.                                      |
| `collectPDFTextLines`           | function | `(runs: readonly PDFTextRun[], layout: Required<PDFTextLayoutOptions>) => readonly string[]`                                                                                                                                                                             | Collects the runs of one region into lines, top to bottom, each joined left to right.                             |
| `normalizePDFText`              | function | `(text: string) => string`                                                                                                                                                                                                                                               | Normalizes extracted text: NFC composition, whitespace runs collapsed to one space, and the ends trimmed.         |
| `collectPDFTextBlocks`          | function | `(runs: readonly PDFTextRun[], options?: PDFTextLayoutOptions) => readonly PDFTextBlock[]`                                                                                                                                                                               | Collects text runs into blocks of lines in geometric reading order.                                               |
| `renderPDFText`                 | function | `(page: PDFTextPage) => string`                                                                                                                                                                                                                                          | Renders a text page as plain text: lines joined by a line feed and blocks by a blank line.                        |
| `computePDFCoverage`            | function | `(boxes: readonly PDFBox[], width: number, height: number) => number`                                                                                                                                                                                                    | Computes the fraction of a page the union of boxes covers, each box clipped to the page.                          |
| `computePDFPageAnalysis`        | function | `(marks: readonly PDFPageMark[], width: number, height: number) => PDFPageAnalysis`                                                                                                                                                                                      | Computes a page's text runs and profile from the marks its analysis recorded.                                     |
| `inferPDFPageCategory`          | function | `(profile: PDFPageProfile, thresholds?: PDFPageThresholds) => PDFPageCategory`                                                                                                                                                                                           | Infers what a page carries from its profile.                                                                      |

### Shapers

| Name                     | Kind     | Signature                                                                                                                                                                                         | Summary                                                                                                 |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `readPDFObject`          | function | `(document: PDFDocumentInterface, value: PDFObject \| undefined, signal?: AbortSignal) => Promise<PDFObject>`                                                                                     | Reads an object through a document, resolving an indirect reference.                                    |
| `resolvePDFFontEncoding` | function | `(encoding: PDFObject \| undefined, fallback?: ReadonlyMap<number, string>) => PDFFontEncoding`                                                                                                   | Resolves a simple font's `/Encoding` into code-to-glyph-name and code-to-Unicode tables.                |
| `readPDFFontProgram`     | function | `(document: PDFDocumentInterface, descriptor: PDFDict, load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface, signal?: AbortSignal) => Promise<PDFFontProgramInterface \| undefined>` | Reads the first embedded `/FontFile2`, `/FontFile3`, or `/FontFile` program a font descriptor names.    |
| `readPDFFont`            | function | `(document: PDFDocumentInterface, dictionary: PDFDict, load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface, signal?: AbortSignal) => Promise<PDFResolvedFont>`                      | Reads a font dictionary into its metrics, encoding, `/ToUnicode` map, and embedded program.             |
| `readPDFColorSpace`      | function | `(document: PDFDocumentInterface, value: PDFObject \| undefined, signal?: AbortSignal) => Promise<PDFColorSpace>`                                                                                 | Reads a color space object, resolving the references an `/Indexed` or `/ICCBased` space holds.          |
| `readPDFEntries`         | function | `(document: PDFDocumentInterface, value: PDFObject \| undefined, signal?: AbortSignal) => Promise<ReadonlyArray<readonly [name: string, value: PDFObject]>>`                                      | Reads a resource sub-dictionary such as `/Font` or `/XObject` into its resolved entries.                |
| `readPDFResources`       | function | `(document: PDFDocumentInterface, resources: PDFDict \| undefined, load: (bytes: Uint8Array<ArrayBuffer>) => PDFFontProgramInterface, signal?: AbortSignal) => Promise<PDFResourceBundle>`        | Reads the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names. |

### Constants

| Name                            | Kind  | Signature                                                                                                  | Summary                                                                                                    |
| ------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `PDF_MAX_GRAPHICS_DEPTH`        | const | `64`                                                                                                       | Bounds the nesting of saved graphics states (`q` operators and form XObject entries) in one page render.   |
| `PDF_MAX_CMAP_ENTRIES`          | const | `262144`                                                                                                   | Bounds the code mappings one `/ToUnicode` CMap may declare, counting each `bfrange` code individually.     |
| `PDF_MAX_CMAP_SPAN`             | const | `65536`                                                                                                    | Bounds the codes one `bfrange` of a `/ToUnicode` CMap may map, the size of a two-byte code space.          |
| `PDF_CMAP_TOKEN`                | const | `RegExp`                                                                                                   | Matches one `/ToUnicode` CMap token in a single linear pass: a hex string, an array bracket, or a word.    |
| `PDF_CHARCODE_CHUNK`            | const | `8192`                                                                                                     | Bounds the arguments one `String.fromCharCode` call receives when a long run of UTF-16 units decodes.      |
| `PDF_SCAN_SAFE_OPERATORS`       | const | `readonly string[]`                                                                                        | Lists the text-showing and path-painting operators that rule a page out as a single-image scan.            |
| `PDF_SCAN_INITIAL`              | const | `PDFScanState`                                                                                             | Holds the state a scan of a page's content tokens starts from: no image drawn and the identity matrix.     |
| `PDF_ERROR_CODES`               | const | `readonly ["FORMAT", "LIMIT", "CYCLE", "ENCRYPTED", "UNSUPPORTED", "ABORT", "SOURCE", "STATE"]`            | Lists the failure condition codes raised by `PDFError`.                                                    |
| `PDF_ERROR_BRAND`               | const | `unique symbol`                                                                                            | Keys the global brand symbol attached to `PDFError` instances for cross-copy recognition.                  |
| `PDF_PIECE_LIMIT`               | const | `16777216`                                                                                                 | Caps the maximum byte length requested in a single byte-source read operation.                             |
| `PDF_HEADER_SCAN_BYTES`         | const | `1024`                                                                                                     | Bounds the leading window scanned for the `%PDF-` file header signature.                                   |
| `PDF_TAIL_INITIAL_BYTES`        | const | `2048`                                                                                                     | Bounds the fast initial trailing window scanned from end-of-file for `startxref`.                          |
| `PDF_TAIL_SCAN_BYTES`           | const | `65536`                                                                                                    | Bounds the fallback trailing window scanned from end-of-file for `startxref` and `%%EOF`.                  |
| `PDF_WINDOW_BYTES`              | const | `1024`                                                                                                     | Defines the initial window size in bytes fetched when reading an indirect object.                          |
| `PDF_XREF_WINDOW_BYTES`         | const | `4096`                                                                                                     | Defines the initial window size in bytes fetched when scanning a cross-reference section.                  |
| `PDF_OBJECT_STREAM_CACHE_LIMIT` | const | `32`                                                                                                       | Caps the maximum number of decoded `/ObjStm` object streams kept in the document LRU cache.                |
| `PDF_DEFAULT_LIMITS`            | const | `PDFLimits`                                                                                                | Holds the default safety caps applied when opening, parsing, and decoding PDF files.                       |
| `PDF_CODE_ORDER`                | const | `readonly number[]`                                                                                        | Lists the RFC 1951 dynamic Huffman code-length alphabet permutation order.                                 |
| `PDF_LENGTH_CODES`              | const | `ReadonlyArray<readonly [base: number, extra: number]>`                                                    | Maps RFC 1951 length symbols 257..285 to `[baseLength, extraBits]` pairs.                                  |
| `PDF_DISTANCE_CODES`            | const | `ReadonlyArray<readonly [base: number, extra: number]>`                                                    | Maps RFC 1951 distance symbols 0..29 to `[baseDistance, extraBits]` pairs.                                 |
| `PDF_FIXED_LITERAL_LENGTHS`     | const | `readonly number[]`                                                                                        | Holds the RFC 1951 fixed Huffman literal/length bit lengths.                                               |
| `PDF_FIXED_DISTANCE_LENGTHS`    | const | `readonly number[]`                                                                                        | Holds the RFC 1951 fixed Huffman distance bit lengths.                                                     |
| `PDF_GRID_PRESET_TOKENS`        | const | `Readonly<Record<PDFGridPreset, number>>`                                                                  | Maps named vision-encoder token budget presets to target patch-grid token counts.                          |
| `PDF_DEFAULT_GRID_ALIGN`        | const | `32`                                                                                                       | Defaults the vision-encoder patch-grid alignment multiple to 32 pixels.                                    |
| `PDF_DEFAULT_STRIP_ROWS`        | const | `64`                                                                                                       | Defaults the rasterizer strip height to 64 pixel rows.                                                     |
| `PDF_CRC32_TABLE`               | const | `readonly number[]`                                                                                        | Holds the precomputed IEEE 802.3 CRC-32 lookup table used by PNG chunk encoding.                           |
| `PDF_JPEG_ZIGZAG`               | const | `readonly number[]`                                                                                        | Maps JPEG 8x8 zigzag indices to natural row-major 8x8 block positions.                                     |
| `PDF_WINANSI_UNICODE`           | const | `readonly number[]`                                                                                        | Maps PDF `WinAnsiEncoding` byte codes `0..255` to Unicode code points.                                     |
| `PDF_MACROMAN_UNICODE`          | const | `readonly number[]`                                                                                        | Maps PDF `MacRomanEncoding` byte codes `0..255` to Unicode code points.                                    |
| `PDF_STANDARD_ENCODING_NAMES`   | const | `ReadonlyArray<readonly [code: number, name: string]>`                                                     | Maps PDF Adobe `StandardEncoding` byte codes `0..255` to glyph names.                                      |
| `PDF_GLYPH_NAME_UNICODE`        | const | `ReadonlyArray<readonly [name: string, code: number]>`                                                     | Maps common PostScript and PDF Adobe Glyph List names to Unicode code points.                              |
| `PDF_CFF_STANDARD_STRINGS`      | const | `readonly string[]`                                                                                        | Lists the CFF standard strings indexed by SID `0..390`.                                                    |
| `PDF_HELVETICA_WIDTHS`          | const | `readonly number[]`                                                                                        | Holds fallback glyph advance widths in 1/1000 em units for PDF Standard-14 Helvetica ASCII range.          |
| `PDF_STANDARD_GLYPH_STROKES`    | const | `ReadonlyArray<readonly [code: number, strokes: ReadonlyArray<ReadonlyArray<readonly [number, number]>>]>` | Maps printable ASCII code points (`33..126`) to normalized vector stroke polylines in a 1x1 em box.        |
| `PDF_STANDARD_STROKES`          | const | `ReadonlyMap<number, ReadonlyArray<ReadonlyArray<readonly [number, number]>>>`                             | Maps printable ASCII code points to their `PDF_STANDARD_GLYPH_STROKES` polylines for constant-time lookup. |
| `PDF_MAX_FORM_DEPTH`            | const | `8`                                                                                                        | Bounds how deep form XObjects nest inside one page; a deeper form draws nothing.                           |
| `PDF_PAINT_OPERATORS`           | const | `readonly string[]`                                                                                        | Lists the path-painting operators that fill or stroke the current path.                                    |
| `PDF_TEXT_DESCENT`              | const | `0.2`                                                                                                      | Holds how far a glyph box reaches below the baseline, in em.                                               |
| `PDF_TEXT_ASCENT`               | const | `0.8`                                                                                                      | Holds how far a glyph box reaches above the baseline, in em.                                               |
| `PDF_TEXT_INITIAL`              | const | `PDFTextState`                                                                                             | Holds the text state a content stream starts from: default style, identity matrices, and no glyphs.        |
| `PDF_TEXT_LAYOUT`               | const | `Required<PDFTextLayoutOptions>`                                                                           | Holds the default line grouping and reading-order thresholds, in em of the text size.                      |
| `PDF_PAGE_THRESHOLDS`           | const | `PDFPageThresholds`                                                                                        | Holds the default thresholds a page category derives from.                                                 |
| `PDF_GLYPH_UNICODES`            | const | `ReadonlyMap<string, number>`                                                                              | Maps Adobe Glyph List names to Unicode code points for constant-time lookup.                               |

### Types

Each type and interface the core, browser, and server faces publish:

| Name                       | Kind      | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Summary                                                                                                      |
| -------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `PDFScanState`             | interface | `{ count, name, inline, ctm, drawn, stack, numbers, last }`                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Holds the immutable state a scan of one page's content tokens carries from token to token.                   |
| `PDFDashStart`             | interface | `{ index, remaining }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds where a dash pattern starts for a phase: the pattern slot and the length left in it.                   |
| `PDFXRefSection`           | interface | `{ entries, trailer }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Holds one parsed cross-reference section: its object entries and its trailer dictionary.                     |
| `PDFErrorCode`             | type      | `(typeof PDF_ERROR_CODES)[number]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Names the condition a PDF failure carries, one of the `PDF_ERROR_CODES` members.                             |
| `PDFErrorContext`          | type      | `Readonly<Record<string, unknown>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Carries structured facts about a PDF failure beside its message.                                             |
| `PDFErrorOptions`          | interface | `{ code, context?, cause? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Configures one PDF failure with its condition code, optional context, and optional cause.                    |
| `PDFSourceInterface`       | interface | `{ size, read() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Defines a random-access byte source over a PDF document of known byte length.                                |
| `PDFSourceInput`           | type      | `Uint8Array \| PDFSourceInterface`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Accepts either an in-memory byte array or a random-access `PDFSourceInterface`.                              |
| `PDFHTTPSourceOptions`     | interface | `{ size, piece?, headers?, fetch? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Configures an HTTP range byte source whose byte length is already known.                                     |
| `PDFHTTPSourceInput`       | interface | `{ piece?, headers?, fetch?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Configures creation of an HTTP range byte source probed through a `bytes=0-0` request.                       |
| `PDFLimits`                | interface | `{ stream, hops, depth, extent, objects, cache }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Configures safety caps enforced while opening, parsing, and decoding a PDF document.                         |
| `PDFLimitsInput`           | interface | `{ stream?, hops?, depth?, extent?, objects?, cache? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Overrides any subset of `PDFLimits`, nested groups included.                                                 |
| `PDFInflaterInterface`     | interface | `{ limits, decode() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Defines a synchronous PDF stream filter decoder bound to decompression caps.                                 |
| `PDFDecodeParms`           | interface | `{ predictor?, colors?, bitsPerComponent?, columns?, earlyChange? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Mirrors PDF stream `/DecodeParms` settings used by predictors and LZW filters.                               |
| `PDFBox`                   | type      | `readonly [x0: number, y0: number, x1: number, y1: number]`                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Represents a normalized PDF rectangle `[x0, y0, x1, y1]` in points.                                          |
| `PDFName`                  | interface | `{ category, value }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Represents a PDF name token such as `/FlateDecode` with its unescaped name value.                            |
| `PDFRef`                   | interface | `{ category, id, generation }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents an indirect PDF object reference `id generation R`.                                               |
| `PDFDict`                  | type      | `ReadonlyMap<string, PDFObject>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents a PDF dictionary mapping string keys to `PDFObject` values.                                       |
| `PDFStream`                | interface | `{ category, dictionary, raw }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Represents a PDF stream holding its dictionary and encoded payload bytes.                                    |
| `PDFObject`                | type      | `null \| boolean \| number \| Uint8Array<ArrayBuffer> \| PDFName \| PDFRef \| PDFDict \| PDFStream \| readonly PDFObject[]`                                                                                                                                                                                                                                                                                                                                                                                            | Represents any parsed PDF syntactic object.                                                                  |
| `PDFReadMetrics`           | interface | `{ calls, bytes, size, fraction }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Reports byte-read efficiency metrics recorded for an opened PDF document.                                    |
| `PDFDocumentOptions`       | interface | `{ limits?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Configures a PDF document's safety caps and the signal that cancels opening it.                              |
| `PDFPageOptions`           | interface | `{ index, reference, mediaBox, cropBox, rotate, dictionary, resources?, limits }`                                                                                                                                                                                                                                                                                                                                                                                                                                      | Configures one resolved page of an opened document.                                                          |
| `PDFPageInterface`         | interface | `{ index, number, reference, mediaBox, cropBox, width, height, rotate, dictionary, document, resources(), contents() }`                                                                                                                                                                                                                                                                                                                                                                                                | Represents one resolved PDF page with validated geometry and lazy resource/content access.                   |
| `PDFDocumentInterface`     | interface | `{ open(), version, count, trailer, catalog, reads, page(), resolve(), decode() }`                                                                                                                                                                                                                                                                                                                                                                                                                                     | Represents an opened random-access PDF document with lazy page and object resolution.                        |
| `PDFXRefEntry`             | type      | `{ readonly category: 'free'; readonly next: number; readonly generation: number; } \| { readonly category: 'inuse'; readonly offset: number; readonly generation: number; } \| { readonly category: 'compressed'; readonly stream: number; readonly index: number; }`                                                                                                                                                                                                                                                 | Describes one entry in the cross-reference table or stream.                                                  |
| `PDFDocumentState`         | interface | `{ version, trailer, catalog, pages, count }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds the cross-reference state an opened document reads objects through.                                    |
| `PDFIndirectObjectResult`  | interface | `{ id, generation, value, stream?, next }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Holds one parsed indirect object definition and where its stream data or successor begins.                   |
| `PDFPageInherited`         | interface | `{ mediaBox?, cropBox?, rotate?, resources? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Holds inherited page-tree attributes accumulated while descending `/Pages`.                                  |
| `PDFGridPreset`            | type      | `'sparse' \| 'balanced' \| 'dense'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Names a vision token budget preset supported by `computePDFGrid`.                                            |
| `PDFGridOptions`           | interface | `{ preset?, tokens?, dpi?, width?, height?, align? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Configures target pixel grid calculation in `computePDFGrid`.                                                |
| `PDFGrid`                  | interface | `{ width, height, columns, rows, tokens, scale }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Describes an aligned pixel buffer geometry and its vision-encoder patch grid.                                |
| `PDFRenderOptions`         | interface | `{ rows? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Configures the raster size and strip height of a page renderer created by `createPDFPageRenderer`.           |
| `PDFPageRendererOptions`   | interface | `{ width, height, rows }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Configures a page renderer's resolved raster size and strip height.                                          |
| `PDFPageRendererInterface` | interface | `{ width, height, rows, strips(), render(), scan() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Defines a page rasterizer that streams strips, assembles a full raster, or extracts a scanned image.         |
| `PDFRasterStrip`           | interface | `{ y, width, height, channels, pixels, peak }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents one rendered RGB24 horizontal strip yielded by `PDFPageRendererInterface.strips`.                 |
| `PDFRasterResult`          | interface | `{ width, height, channels, pixels, peak, png() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Holds a complete RGB24 rasterized page image with its peak strip memory and a PNG encoder.                   |
| `PDFScannedImage`          | type      | `{ readonly encoding: 'jpeg'; readonly width: number; readonly height: number; readonly pixels: Uint8Array<ArrayBuffer>; readonly jpeg: Uint8Array<ArrayBuffer>; } \| { readonly encoding: 'decoded'; readonly width: number; readonly height: number; readonly pixels: Uint8Array<ArrayBuffer>; }`                                                                                                                                                                                                                    | Holds the extracted image of a single-image scanned PDF page.                                                |
| `PDFMatrix`                | type      | `readonly [a: number, b: number, c: number, d: number, e: number, f: number]`                                                                                                                                                                                                                                                                                                                                                                                                                                          | Represents a 2D affine matrix `[a, b, c, d, e, f]` matching PDF CTM/Tm order.                                |
| `PDFPoint`                 | type      | `readonly [x: number, y: number]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Represents a 2D point `[x, y]`.                                                                              |
| `PDFStreamDecoder`         | type      | `(stream: PDFStream) => Uint8Array<ArrayBuffer>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Decodes the filters of one PDF stream into its plain bytes.                                                  |
| `PDFImageMask`             | interface | `{ width, height, samples, binaryMask? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Describes a decoded soft-mask sample grid that scales onto an image's alpha channel.                         |
| `PDFResourceBundle`        | interface | `{ fonts, xobjects, extGStates, colorSpaces }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Holds the fonts, XObjects, graphics-state dictionaries, and color spaces one resource dictionary names.      |
| `PDFCMapToken`             | type      | `{ readonly category: 'hex'; readonly value: string; } \| { readonly category: 'bracket'; readonly value: '[' \| ']'; } \| { readonly category: 'keyword'; readonly value: string; }`                                                                                                                                                                                                                                                                                                                                  | Represents one lexical token of a `/ToUnicode` CMap: a hex string, an array bracket, or a keyword.           |
| `PDFCharstringOutcome`     | interface | `{ done, stack }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Holds the result of running one charstring slice: whether the glyph ended and the operand stack left behind. |
| `PDFDashedContour`         | interface | `{ poly, closed }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Holds one dash of a stroked path: the polyline it follows and whether it closes on itself.                   |
| `PDFContour`               | type      | `readonly PDFPoint[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Represents a flattened closed or open polyline contour of 2D points.                                         |
| `PDFOutlineSegment`        | type      | `{ readonly command: 'M'; readonly x: number; readonly y: number; } \| { readonly command: 'L'; readonly x: number; readonly y: number; } \| { readonly command: 'Q'; readonly x1: number; readonly y1: number; readonly x: number; readonly y: number; } \| { readonly command: 'C'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly x: number; readonly y: number; } \| { readonly command: 'Z'; }`                                                                     | Represents one vector outline command in font or path space.                                                 |
| `PDFOutline`               | type      | `readonly PDFOutlineSegment[]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents a sequence of vector outline segments in font or path space.                                      |
| `PDFDecodedImage`          | interface | `{ width, height, rgb, alpha? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Represents a decoded image buffer with RGB24 samples and optional per-pixel alpha mask.                      |
| `PDFColorSpace`            | type      | `{ readonly category: 'gray'; } \| { readonly category: 'rgb'; } \| { readonly category: 'cmyk'; } \| { readonly category: 'indexed'; readonly base: PDFColorSpace; readonly hival: number; readonly lookup: Uint8Array<ArrayBuffer>; }`                                                                                                                                                                                                                                                                               | Describes a parsed PDF color space used to decode image samples and color operands.                          |
| `PDFContentStep`           | interface | `{ token, operands }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Holds one content stream operator or inline image with the operands that precede it.                         |
| `PDFContentToken`          | type      | `{ readonly category: 'operator'; readonly value: string; } \| { readonly category: 'name'; readonly value: string; } \| { readonly category: 'number'; readonly value: number; } \| { readonly category: 'bytes'; readonly value: Uint8Array<ArrayBuffer>; } \| { readonly category: 'array'; readonly value: readonly PDFContentToken[]; } \| { readonly category: 'dictionary'; readonly value: PDFDict; } \| { readonly category: 'image'; readonly dictionary: PDFDict; readonly raw: Uint8Array<ArrayBuffer>; }` | Represents a parsed token from a PDF content stream including inline `BI/ID/EI` images.                      |
| `PDFFillRule`              | type      | `'nonzero' \| 'evenodd'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Names the PDF fill rule that decides which points a path covers.                                             |
| `PDFClipRegion`            | interface | `{ contours, rule, bounds, rect? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Describes a single clipping region on the PDF graphics state stack.                                          |
| `PDFDrawCommand`           | type      | `{ readonly category: 'fill'; readonly contours: readonly PDFContour[]; readonly color: PDFColor; readonly alpha: number; readonly rule: PDFFillRule; readonly clips: readonly PDFClipRegion[]; readonly bounds: PDFBox; } \| { readonly category: 'image'; readonly matrix: PDFMatrix; readonly image: PDFDecodedImage; readonly alpha: number; readonly clips: readonly PDFClipRegion[]; readonly bounds: PDFBox; }`                                                                                                 | Represents one strip-sortable draw command emitted by content-stream interpretation.                         |
| `PDFColor`                 | type      | `readonly [r: number, g: number, b: number]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Represents an RGB color `[r, g, b]` with channels in `0..255`.                                               |
| `PDFFontProgramInterface`  | interface | `{ encoding, outline() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Defines one parsed embedded font program that extracts glyph outlines.                                       |
| `PDFTrueTypeFontData`      | interface | `{ sfnt, unitsPerEm, indexToLocFormat, glyfOffset, locaOffset, numGlyphs, hmtxOffset, numberOfHMetrics, unicodeToGid, codeToGid, cff? }`                                                                                                                                                                                                                                                                                                                                                                               | Holds parsed TrueType/OpenType SFNT font tables needed for glyph outline and width extraction.               |
| `PDFCFFFontData`           | interface | `{ cff, glyphCount, charStrings, globalSubrs, localSubrs, defaultWidthX, nominalWidthX, fontMatrix, nameToGid, codeToGid, fdPrivates, fdSelect? }`                                                                                                                                                                                                                                                                                                                                                                     | Holds parsed CFF (Compact Font Format) font data for Type 2 charstring outline extraction.                   |
| `PDFType1FontData`         | interface | `{ lenIV, fontMatrix, subrs, charStrings, encoding }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Holds parsed Type 1 font data for `/FontFile` charstring outline extraction.                                 |
| `PDFResolvedFont`          | interface | `{ composite, baseFont, defaultWidth, widths, toUnicode?, codeToName, codeToUnicode, cidToGid?, program?, standardWidths? }`                                                                                                                                                                                                                                                                                                                                                                                           | Bundles resolved font metrics, encoding, `/ToUnicode` mapping, and the embedded font program.                |
| `PDFGraphicsState`         | interface | `{ ctm, clips, fill, stroke }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Represents the PDF graphics state snapshot that `q` saves and `Q` restores.                                  |
| `PDFJPEGComponent`         | interface | `{ id, hSample, vSample, quantizer, dcTable, acTable }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Describes one component channel inside a parsed JPEG frame header.                                           |
| `PDFJPEGHuffmanTable`      | interface | `{ fast, codes, values, maxCode, valOffset }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Describes a parsed JPEG Huffman lookup table with fast 8-bit acceleration and full code arrays.              |
| `PDFBlobSourceOptions`     | interface | `{ piece? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Configures a `PDFBlobSource` over a browser `Blob`, `File`, or OPFS file handle blob.                        |
| `PDFFileSourceInterface`   | interface | `{ destroyed, destroy() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Defines a local-file byte source that holds an open descriptor until destroyed.                              |
| `PDFFileHandleInterface`   | type      | `Pick<FileHandle, 'read' \| 'close'>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Defines the minimal Node `FileHandle` operations required by `PDFFileSource`.                                |
| `PDFFileSourceOptions`     | interface | `{ size, piece? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Configures a `PDFFileSource` over an already-opened Node `FileHandle`.                                       |
| `PDFFileSourceInput`       | interface | `{ piece?, open?, signal? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Configures opening a local file through `createPDFFileSource`.                                               |
| `PDFTextStyle`             | interface | `{ font, size, character, word, scale, leading, mode, rise }`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds the text state parameters that `Tf`, `Tc`, `Tw`, `Tz`, `TL`, `Tr`, and `Ts` set and `q` saves.         |
| `PDFTextGlyph`             | interface | `{ code, matrix, width }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Holds one glyph a text-showing operator placed: its code, glyph-space matrix, and advance width.             |
| `PDFTextState`             | interface | `{ style, matrix, line, stack, glyphs }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Holds the immutable text state a walk of one content stream carries from operator to operator.               |
| `PDFFontEncoding`          | interface | `{ codeToName, codeToUnicode }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Holds a simple font's code-to-glyph-name and code-to-Unicode tables with `/Differences` applied.             |
| `PDFTextRun`               | interface | `{ box, text, size, hidden }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds one positioned piece of page text in upright top-left page points.                                     |
| `PDFTextBlock`             | interface | `{ box, lines }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Holds one block of text lines that the geometric reading-order cut keeps together.                           |
| `PDFTextPage`              | interface | `{ index, width, height, blocks, glyphs, unmapped }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds the text of one page as blocks in reading order with its glyph counts.                                 |
| `PDFTextLayoutOptions`     | interface | `{ word?, line?, gutter?, block? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Configures the line grouping and reading-order cut of `collectPDFTextBlocks`, in em of the text size.        |
| `PDFPageProfile`           | interface | `{ glyphs, unmapped, hidden, images, paths, coverage }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds what one page draws: glyph counts, images, painted paths, and the image coverage.                      |
| `PDFPageThresholds`        | interface | `{ glyphs, coverage, paths }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds the policy thresholds `inferPDFPageCategory` derives a page category from.                             |
| `PDFPageCategory`          | type      | `'blank' \| 'scanned' \| 'digital' \| 'mixed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Names what a page carries: nothing, a scan, digital text, or text beside a scan or a drawing.                |
| `PDFPageMark`              | type      | `{ readonly category: 'glyph'; readonly run: PDFTextRun; readonly mapped: boolean; } \| { readonly category: 'image'; readonly box: PDFBox; } \| { readonly category: 'path'; } \| { readonly category: 'form'; readonly stream: PDFStream; readonly ctm: PDFMatrix; readonly text: PDFTextState; }`                                                                                                                                                                                                                   | Represents one fact a page analysis step records: a glyph, an image, a painted path, or a form to enter.     |
| `PDFAnalysisState`         | interface | `{ ctm, stack, text, marks }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Holds the immutable state a page analysis carries from content step to content step.                         |
| `PDFPageAnalysis`          | interface | `{ runs, profile }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Holds the outcome of one page analysis pass: the text runs and the page profile.                             |
| `PDFPageAnalyzerOptions`   | interface | `{ layout? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Configures a page analyzer's text layout.                                                                    |
| `PDFPageAnalyzerInterface` | interface | `{ text(), profile() }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Defines a page analyzer that extracts reading-order text and profiles what a page draws.                     |

## Methods

The public methods of each behavioral interface and of each class that carries members of its
own. An interface table serves the class named for it: `PDFDocument` implements
`PDFDocumentInterface`, so one table covers both. A class that implements an interface of another
name carries its own table.

#### `PDFSourceInterface`

| Method | Returns                            | Summary                                    |
| ------ | ---------------------------------- | ------------------------------------------ |
| `read` | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset`. |

#### `PDFMemorySource`

| Method | Returns                            | Summary                                    |
| ------ | ---------------------------------- | ------------------------------------------ |
| `read` | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset`. |

#### `PDFHTTPSource`

| Method | Returns                            | Summary                                                                             |
| ------ | ---------------------------------- | ----------------------------------------------------------------------------------- |
| `read` | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset` using one or more bounded range requests. |

#### `PDFMeteredSource`

| Method | Returns                            | Summary                                                                        |
| ------ | ---------------------------------- | ------------------------------------------------------------------------------ |
| `read` | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset` and updates cumulative read metrics. |

#### `PDFBlobSource`

| Method | Returns                            | Summary                                                                 |
| ------ | ---------------------------------- | ----------------------------------------------------------------------- |
| `read` | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset` using `Blob.prototype.slice`. |

#### `PDFFileSource`

| Method    | Returns                            | Summary                                                                         |
| --------- | ---------------------------------- | ------------------------------------------------------------------------------- |
| `read`    | `Promise<Uint8Array<ArrayBuffer>>` | Reads `length` bytes starting at `offset` through positioned `FileHandle.read`. |
| `destroy` | `Promise<void>`                    | Releases the underlying `FileHandle`; repeated calls do nothing.                |

#### `PDFInflaterInterface`

| Method   | Returns                   | Summary                                                                        |
| -------- | ------------------------- | ------------------------------------------------------------------------------ |
| `decode` | `Uint8Array<ArrayBuffer>` | Decodes a stream through its `/Filter` pipeline and `/DecodeParms` predictors. |

#### `PDFFontProgramInterface`

| Method    | Returns      | Summary                                                                    |
| --------- | ------------ | -------------------------------------------------------------------------- |
| `outline` | `PDFOutline` | Extracts the outline of one character code in normalized 1-em glyph space. |

#### `PDFPageInterface`

| Method      | Returns                            | Summary                                                                                    |
| ----------- | ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `resources` | `Promise<PDFDict \| undefined>`    | Resolves the page's effective `/Resources` dictionary, inheriting from `/Pages` ancestors. |
| `contents`  | `Promise<Uint8Array<ArrayBuffer>>` | Resolves and decodes all `/Contents` streams for this page in order.                       |

#### `PDFDocumentInterface`

| Method    | Returns                     | Summary                                                                                          |
| --------- | --------------------------- | ------------------------------------------------------------------------------------------------ |
| `open`    | `Promise<void>`             | Reads the header, cross-reference chain, catalog, and page count; repeated calls share one read. |
| `page`    | `Promise<PDFPageInterface>` | Lazily traverses `/Pages` to resolve the page at zero-based `index`.                             |
| `resolve` | `Promise<PDFObject>`        | Resolves an indirect reference, reading from source or `/ObjStm` on demand.                      |
| `decode`  | `Uint8Array<ArrayBuffer>`   | Decodes a PDF stream through its `/Filter` pipeline and `/DecodeParms` predictors.               |

#### `PDFPageRendererInterface`

| Method   | Returns                                           | Summary                                                                                   |
| -------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `strips` | `AsyncGenerator<PDFRasterStrip, void, undefined>` | Yields opaque white-composited RGB24 strips of at most `rows` rows, top to bottom.        |
| `render` | `Promise<PDFRasterResult>`                        | Assembles every strip into one RGB24 raster with a PNG encoder.                           |
| `scan`   | `Promise<PDFScannedImage \| undefined>`           | Extracts the one dominant image of a scanned page, keeping eligible JPEG bytes unencoded. |

#### `PDFPageAnalyzerInterface`

| Method    | Returns                   | Summary                                                                |
| --------- | ------------------------- | ---------------------------------------------------------------------- |
| `text`    | `Promise<PDFTextPage>`    | Extracts the page text as blocks in geometric reading order.           |
| `profile` | `Promise<PDFPageProfile>` | Profiles the glyphs, images, paths, and image coverage the page draws. |

#### `PDFJPEGDecoder`

| Method   | Returns           | Summary                                                                                           |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------- |
| `decode` | `PDFDecodedImage` | Parses JPEG markers, decodes all scans, applies IDCT, upsamples chroma, and outputs RGB24 pixels. |

## Patterns

### Open a document and meter its reads

Wrap any source in `PDFMeteredSource` to count the reads a document makes. The document reads the
header, the trailing cross-reference, and the objects a page names, and nothing else:

```ts
import { createPDFDocument, PDFMemorySource, PDFMeteredSource } from '@orkestrel/pdf'

const metered = new PDFMeteredSource(new PDFMemorySource(bytes))
const header = await metered.read(0, 8)
new TextDecoder().decode(header) // '%PDF-1.4'

const document = await createPDFDocument(metered)
const page = await document.page(0)
document.count // 1
page.width // 612
page.height // 792
metered.metrics.calls > 1 // true, the header read plus every read the open and the page needed
```

### Resolve objects and decode streams

`createPDFDocument` constructs and opens a `PDFDocument` in one call. Construct one directly to call
`open` yourself, then `resolve` any indirect reference and `decode` any stream. A page exposes its
`/Resources` dictionary and its decoded content stream:

```ts
import { isPDFDict, isPDFName, isPDFStream, PDFDocument, PDFMemorySource } from '@orkestrel/pdf'

const document = new PDFDocument(new PDFMemorySource(bytes))
await document.open()
const page = await document.page(0)

const dictionary = await document.resolve(page.reference)
isPDFDict(dictionary) && isPDFName(dictionary.get('Type')) // true, the page dictionary

const resources = await page.resources()
resources?.has('Font') // true
const contents = await page.contents()
new TextDecoder().decode(contents) // 'BT\n/F1 18 Tf\n72 700 Td\n(HELLO-PDF) Tj\nET\n'

const stream = await document.resolve({ category: 'ref', id: 5, generation: 0 })
isPDFStream(stream) && document.decode(stream).length === contents.length // true
```

### Stream strips and encode a PNG

`createPDFPageRenderer` sizes a raster from explicit pixels, a DPI, or a grid preset. The `strips`
generator yields at most `rows` rows at a time, `render` assembles them, and `png` encodes the
result. `encodePDFPNG` encodes any RGB24 buffer or strip sequence the same way:

```ts
import { createPDFDocument, createPDFPageRenderer, encodePDFPNG } from '@orkestrel/pdf'

const document = await createPDFDocument(bytes)
const page = await document.page(0)
const renderer = createPDFPageRenderer(page, { width: 64, height: 64, rows: 16 })

const heights: number[] = []
for await (const strip of renderer.strips()) heights.push(strip.height)
heights // [16, 16, 16, 16]

const raster = await renderer.render()
raster.peak // 3072, one strip of 64 * 16 * 3 bytes
const png = await raster.png()
png.slice(0, 4) // Uint8Array [137, 80, 78, 71]
const encoded = await encodePDFPNG(raster.width, raster.height, raster.pixels)
encoded.length === png.length // true
```

### Extract a scanned page

`scan` answers the one dominant image of a scanned page. A JPEG drawn unrotated over the whole crop
box returns as `'jpeg'` with its original bytes, and a page that draws text or vector paths
answers `undefined`:

```ts
import { createPDFDocument, createPDFPageRenderer } from '@orkestrel/pdf'

const document = await createPDFDocument(scanBytes)
const scanned = await createPDFPageRenderer(await document.page(0)).scan()
scanned?.encoding // 'jpeg'
scanned?.encoding === 'jpeg' && scanned.jpeg.length > 0 // true, the original DCTDecode bytes
await createPDFPageRenderer(await document.page(1)).scan() // undefined, the page fills a vector path
```

### Size a raster on the vision token grid

`computePDFGrid` snaps a page size to a grid of vision tokens, and `createPDFPageRenderer` takes the
same options. The `preset` option is `'sparse'` (300 tokens), `'balanced'` (512), or `'dense'`
(1008):

```ts
import { computePDFGrid, createPDFPageRenderer } from '@orkestrel/pdf'

const grid = computePDFGrid(612, 792, { preset: 'dense' })
grid.width // 896
grid.height // 1152
grid.tokens // 1008

createPDFPageRenderer(page, { preset: 'dense' }).width // 896
```

### Scan content tokens and map page space to pixels

`parsePDFContentTokens` reads a content stream into tokens, and `advancePDFScan` folds them into an
immutable `PDFScanState` that counts the images drawn. The page transform maps page space onto the
pixel grid:

```ts
import {
	advancePDFScan,
	computePDFPageTransform,
	parsePDFContentTokens,
	PDF_SCAN_INITIAL,
	PDF_SCAN_SAFE_OPERATORS,
	transformPDFPoint,
} from '@orkestrel/pdf'

const tokens = parsePDFContentTokens(new TextEncoder().encode('q 8 0 0 8 0 0 cm /Im1 Do Q'))
tokens.length // 11
tokens.some(
	(token) => token.category === 'operator' && PDF_SCAN_SAFE_OPERATORS.includes(token.value),
) // false

const scan = tokens.reduce(advancePDFScan, PDF_SCAN_INITIAL)
scan.count // 1
scan.name // 'Im1'
scan.drawn // [8, 0, 0, 8, 0, 0]

const matrix = computePDFPageTransform([0, 0, 100, 200], 0, 50, 100)
transformPDFPoint(matrix, 0, 200) // [0, 0]
```

### Extract text and profile a page

`createPDFPageAnalyzer` reads a page's text and profile in one interpretation pass that `text` and
`profile` share. `renderPDFText` joins the blocks into plain text, and `inferPDFPageCategory` reads
the profile against `PDF_PAGE_THRESHOLDS` or the thresholds you pass:

```ts
import {
	createPDFDocument,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	PDF_PAGE_THRESHOLDS,
	renderPDFText,
} from '@orkestrel/pdf'

const document = await createPDFDocument(bytes)
const analyzer = createPDFPageAnalyzer(await document.page(0))
const text = await analyzer.text()
renderPDFText(text) // 'HELLO-PDF'
text.unmapped // 0

const profile = await analyzer.profile()
profile.glyphs // 9
inferPDFPageCategory(profile) // 'blank', fewer visible glyphs than the default 16
inferPDFPageCategory(profile, { ...PDF_PAGE_THRESHOLDS, glyphs: 8 }) // 'digital'
```

`collectPDFTextBlocks` orders runs with a geometric XY cut: a heading that spans the columns stays
above them, and each column reads to its end before the next begins. Invisible OCR text (rendering
mode `3`) counts in `hidden`, so a scan under an OCR layer profiles as `'scanned'`; clipping text
(mode `7`) stays visible:

```ts
import { collectPDFTextBlocks, inferPDFPageCategory } from '@orkestrel/pdf'

const blocks = collectPDFTextBlocks([
	{ box: [300, 40, 340, 50], text: 'Right', size: 10, hidden: false },
	{ box: [0, 40, 30, 50], text: 'Left', size: 10, hidden: false },
	{ box: [0, 0, 340, 14], text: 'Heading', size: 14, hidden: false },
])
blocks.map((block) => block.lines[0]) // ['Heading', 'Left', 'Right']

inferPDFPageCategory({ glyphs: 120, unmapped: 0, hidden: 120, images: 1, paths: 0, coverage: 1 }) // 'scanned'
```

### Read over HTTP, from a Blob, or from a local file

`createPDFHTTPSource` probes the server for `206` byte ranges before it returns. The browser face
reads a `Blob` or `File`, and the server face reads a local file by position and releases its
descriptor on `destroy`:

```ts
import { createPDFDocument, createPDFHTTPSource } from '@orkestrel/pdf'

const source = await createPDFHTTPSource('https://example.com/document.pdf')
const document = await createPDFDocument(source)
document.count // 1
```

```ts
import { createPDFDocument } from '@orkestrel/pdf'
import { createPDFBlobSource, PDFBlobSource } from '@orkestrel/pdf/browser'

const blob = new PDFBlobSource(new Blob([bytes]))
new TextDecoder().decode(await blob.read(0, 5)) // '%PDF-'
const document = await createPDFDocument(createPDFBlobSource(new Blob([bytes])))
document.count // 1
```

```ts
import { createPDFDocument } from '@orkestrel/pdf'
import { createPDFFileSource } from '@orkestrel/pdf/server'

const source = await createPDFFileSource('document.pdf')
const document = await createPDFDocument(source)
new TextDecoder().decode(await source.read(0, 5)) // '%PDF-'
await source.destroy()
source.destroyed // true
```

### Decode streams, images, and glyph outlines

The decoders behind the renderer are public: `PDFInflater` applies a stream's filters under byte
and expansion caps, `PDFJPEGDecoder` decodes JPEG bytes to RGB24, and `PDFFontProgram` extracts a
glyph outline from an embedded font program:

```ts
import { PDF_DEFAULT_LIMITS, PDFFontProgram, PDFInflater, PDFJPEGDecoder } from '@orkestrel/pdf'

const inflater = new PDFInflater(PDF_DEFAULT_LIMITS.stream)
new TextDecoder().decode(inflater.decode(flateStream)) // 'hello pdf'

const decoded = new PDFJPEGDecoder(jpegBytes).decode()
decoded.rgb.length === decoded.width * decoded.height * 3 // true

const program = new PDFFontProgram(fontBytes)
const outline = program.outline(font, 65)
outline[0]?.command // 'M'
```

### Branch on a refusal

Every refusal is a `PDFError`. Narrow with `isPDFError` and branch on `code`, never on the message.
A render refuses with `LIMIT` once saved graphics states nest past `PDF_MAX_GRAPHICS_DEPTH`, and a
`/ToUnicode` CMap refuses with `LIMIT` once it maps more than `PDF_MAX_CMAP_ENTRIES` codes:

```ts
import { createPDFDocument, createPDFPageRenderer, isPDFError, PDFError } from '@orkestrel/pdf'

try {
	await createPDFDocument(new Uint8Array([1, 2, 3]))
} catch (error) {
	if (isPDFError(error)) error.code // 'FORMAT', the bytes carry no %PDF- header
}

try {
	await createPDFPageRenderer(page).scan(AbortSignal.abort())
} catch (error) {
	if (isPDFError(error)) error.code // 'ABORT'
}

const refusal = new PDFError('Encrypted PDF.', { code: 'ENCRYPTED' })
isPDFError(refusal) // true
isPDFError(new Error('Encrypted PDF.')) // false
```

## Tests

These tests pin the behaviour this guide documents:

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ source barrel bijection
  (value and type exports across `src/core`, `src/browser`, and `src/server`), the `## Methods` ↔
  interface and class method bijection, the equality gate (every `Summary` and `Signature` cell
  against its declaration, and the README pitch against this guide's tagline), and the Patterns
  fences, transcribed and run against the real exports so that every trailing comment naming a
  returned value is checked against that value.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — the grid, limit,
  range, and PNG helpers, the matrix and page-transform helpers, the page scan step, and the
  deflate, font, JPEG, and dash leaves, the PNG and TIFF predictors, the page-box and rotation
  leaves, and the operand, contour, curve-flattening, and scanline-coverage leaves the renderer
  calls; the `/Differences` lister and the page-extent and form-matrix helpers; the text walk and
  the page analysis step; and the reading-order cut, line, coverage, and page-category helpers.
- [`tests/src/core/shapers.test.ts`](../tests/src/core/shapers.test.ts) — the object, font
  encoding, font, color-space, and resource readers.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) — the token, string,
  value, name, hex-digit, box, range-response, header, cross-reference, object-stream, `/ToUnicode`, CFF,
  `/DecodeParms`, content-stream, glyph-name, and `/W` width parsers, including their
  long-container cases.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — the PDF value
  guards.
- [`tests/src/core/errors.test.ts`](../tests/src/core/errors.test.ts) — `PDFError` and the
  `isPDFError` brand check.
- [`tests/src/core/sources/PDFMemorySource.test.ts`](../tests/src/core/sources/PDFMemorySource.test.ts),
  [`tests/src/core/sources/PDFHTTPSource.test.ts`](../tests/src/core/sources/PDFHTTPSource.test.ts),
  and
  [`tests/src/core/sources/PDFMeteredSource.test.ts`](../tests/src/core/sources/PDFMeteredSource.test.ts)
  — the core byte sources.
- [`tests/src/core/documents/PDFDocument.test.ts`](../tests/src/core/documents/PDFDocument.test.ts)
  and [`tests/src/core/documents/PDFPage.test.ts`](../tests/src/core/documents/PDFPage.test.ts) —
  the document, its cross-reference chains, and the page handle.
- [`tests/src/core/filters/PDFInflater.test.ts`](../tests/src/core/filters/PDFInflater.test.ts),
  [`tests/src/core/fonts/PDFFontProgram.test.ts`](../tests/src/core/fonts/PDFFontProgram.test.ts),
  and
  [`tests/src/core/images/PDFJPEGDecoder.test.ts`](../tests/src/core/images/PDFJPEGDecoder.test.ts)
  — the stream, font, and JPEG decoders.
- [`tests/src/core/renderers/PDFPageRenderer.test.ts`](../tests/src/core/renderers/PDFPageRenderer.test.ts)
  — the renderer's `strips`, `render`, and `scan`, including the JPEG fast path, the
  non-scanned `undefined` answer, and abort handling.
- [`tests/src/core/analyzers/PDFPageAnalyzer.test.ts`](../tests/src/core/analyzers/PDFPageAnalyzer.test.ts)
  — the analyzer's `text` and `profile`, including rotated pages with an offset crop box, a
  heading above two columns, an invisible OCR layer over a scan, form XObjects, the shared pass,
  and abort handling.
- [`tests/src/browser/sources/PDFBlobSource.test.ts`](../tests/src/browser/sources/PDFBlobSource.test.ts)
  — the `Blob` source in a real browser.
- [`tests/src/server/sources/PDFFileSource.test.ts`](../tests/src/server/sources/PDFFileSource.test.ts)
  — the local-file source.

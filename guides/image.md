# Image

> Bounded-memory image codecs and RGB24 raster operations: PNG, JPEG, GIF, and WebP header inspection, pure-TypeScript deflate, PNG, and JPEG codecs, bicubic and area resampling, browser canvas and ImageBitmap routines, and Node zlib and file codecs.

Every raster exchanged across `@orkestrel/image` uses one compact layout: an 8-bit RGB24 `Raster`
carrying `width`, `height`, and row-major `samples` of `width * height * 3` bytes. Pure-TypeScript
codecs in `src/core` inspect PNG, JPEG, GIF, and WebP headers without allocating pixel buffers,
decode and encode RFC 1950/1951 deflate streams, decode all W3C PNG colour types and Adam7 passes
plus `stb_image`-compatible `CgBI` streams, decode baseline, extended, and progressive JPEGs, and
resample, crop, or composite rasters under explicit `ImageLimits` caps. Browser routines in
`src/browser` bridge `Raster` values to `ImageData`, `OffscreenCanvas`, `HTMLCanvasElement`, and
`ImageBitmap` with explicit cleanup and cancellation checks. Node routines in `src/server` route
PNG CRC-32 and zlib work through `node:zlib` and read local image files through descriptor-pinned
limits. Every refusal throws an `ImageError` carrying a machine-readable `code`. Source:
[`src/core`](../src/core) (codecs, header inspection, transforms), [`src/browser`](../src/browser)
(canvas and `ImageBitmap` codecs), and [`src/server`](../src/server) (native `node:zlib` and file
codecs). Surfaced through `@orkestrel/image`, `@orkestrel/image/browser`, and
`@orkestrel/image/server`.

## Surface

Encode an RGB24 raster, inspect its header, and decode it back under an explicit side cap:

```ts
import { createPNGEncoder, createRasterDecoder, readImageDimensions } from '@orkestrel/image'

const raster = { width: 2, height: 1, samples: Uint8Array.of(255, 0, 0, 0, 128, 255) }
const png = createPNGEncoder(raster).encode()
readImageDimensions(png) // { width: 2, height: 1, format: 'png' }
createRasterDecoder(png, { limits: { side: 4096 } }).decode().samples // Uint8Array(6) [255, 0, 0, 0, 128, 255]
```

### Factories

`createInflateDecoder`, `createDeflateEncoder`, `createPNGDecoder`, `createPNGEncoder`,
`createJPEGDecoder`, and `createRasterDecoder` are the `@orkestrel/image` exports;
`createNativePNGDecoder`, `createNativePNGEncoder`, and `createNativeRasterDecoder` are the
`@orkestrel/image/server` exports.

| Name                        | Kind     | Signature                                                                                   | Summary                                                                                           |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `createInflateDecoder`      | function | `(bytes: Uint8Array, options?: InflateDecoderOptions) => InflateDecoderInterface`           | Creates a pure-TypeScript `InflateDecoder` bound to compressed zlib or raw deflate bytes.         |
| `createDeflateEncoder`      | function | `(bytes: Uint8Array) => DeflateEncoderInterface`                                            | Creates a pure-TypeScript `DeflateEncoder` bound to uncompressed bytes.                           |
| `createPNGDecoder`          | function | `(bytes: Uint8Array, options?: PNGDecoderOptions) => PNGDecoderInterface`                   | Creates a pure-TypeScript `PNGDecoder` bound to a PNG byte sequence.                              |
| `createPNGEncoder`          | function | `(raster: Raster) => PNGEncoderInterface`                                                   | Creates a pure-TypeScript `PNGEncoder` bound to an 8-bit RGB24 `Raster`.                          |
| `createJPEGDecoder`         | function | `(bytes: Uint8Array, options?: JPEGDecoderOptions) => JPEGDecoderInterface`                 | Creates a pure-TypeScript `JPEGDecoder` bound to a JPEG byte sequence.                            |
| `createRasterDecoder`       | function | `(bytes: Uint8Array, options?: RasterDecoderOptions) => RasterDecoderInterface`             | Creates a multi-format `RasterDecoder` bound to an encoded image byte sequence.                   |
| `createNativePNGDecoder`    | function | `(bytes: Uint8Array, options?: NativePNGDecoderOptions) => NativePNGDecoderInterface`       | Creates a Node-native `NativePNGDecoder` bound to a PNG byte sequence.                            |
| `createNativePNGEncoder`    | function | `(raster: Raster, options?: NativePNGEncoderOptions) => NativePNGEncoderInterface`          | Creates a Node-native `NativePNGEncoder` bound to an 8-bit RGB24 `Raster`.                        |
| `createNativeRasterDecoder` | function | `(bytes: Uint8Array, options?: NativeRasterDecoderOptions) => NativeRasterDecoderInterface` | Creates a Node-native multi-format `NativeRasterDecoder` bound to an encoded image byte sequence. |

### Classes

The core and server faces export ten classes implementing the error and codec contracts:

| Name                  | Kind  | Signature                                                                                       | Summary                                                                                                           |
| --------------------- | ----- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ImageError`          | class | `new (message: string, options: ImageErrorOptions) => ImageError`                               | Reports one image codec, transform, or I/O failure under a machine-readable condition code.                       |
| `InflateDecoder`      | class | `new (bytes: Uint8Array, options?: InflateDecoderOptions) => InflateDecoderInterface`           | Decodes RFC 1950 zlib and RFC 1951 raw deflate byte streams in pure TypeScript.                                   |
| `DeflateEncoder`      | class | `new (bytes: Uint8Array) => DeflateEncoderInterface`                                            | Encodes uncompressed byte sequences into RFC 1950 zlib and RFC 1951 deflate streams in pure TypeScript.           |
| `PNGDecoder`          | class | `new (bytes: Uint8Array, options?: PNGDecoderOptions) => PNGDecoderInterface`                   | Decodes PNG byte streams into 8-bit RGB24 `Raster` images in pure TypeScript.                                     |
| `PNGEncoder`          | class | `new (raster: Raster) => PNGEncoderInterface`                                                   | Encodes 8-bit RGB24 `Raster` images into PNG byte streams in pure TypeScript.                                     |
| `JPEGDecoder`         | class | `new (bytes: Uint8Array, options?: JPEGDecoderOptions) => JPEGDecoderInterface`                 | Decodes baseline, extended sequential, and progressive JPEG byte streams into RGB24 `Raster` images.              |
| `RasterDecoder`       | class | `new (bytes: Uint8Array, options?: RasterDecoderOptions) => RasterDecoderInterface`             | Inspects and decodes multi-format image byte streams in pure TypeScript without shadowing browser `ImageDecoder`. |
| `NativePNGDecoder`    | class | `new (bytes: Uint8Array, options?: NativePNGDecoderOptions) => NativePNGDecoderInterface`       | Decodes PNG byte streams into 8-bit RGB24 `Raster` images using native `node:zlib` routines.                      |
| `NativePNGEncoder`    | class | `new (raster: Raster, options?: NativePNGEncoderOptions) => NativePNGEncoderInterface`          | Encodes 8-bit RGB24 `Raster` images into PNG byte streams using native `node:zlib` routines.                      |
| `NativeRasterDecoder` | class | `new (bytes: Uint8Array, options?: NativeRasterDecoderOptions) => NativeRasterDecoderInterface` | Inspects and decodes multi-format image byte streams on Node, routing PNG through native `node:zlib`.             |

### Validators

Total runtime guards for error, domain, and option shapes across `@orkestrel/image`,
`@orkestrel/image/browser`, and `@orkestrel/image/server`:

| Name                           | Kind     | Signature                                                 | Summary                                                                                                             |
| ------------------------------ | -------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `isImageError`                 | function | `(value: unknown) => value is ImageError`                 | Checks whether an unknown value is an `ImageError`.                                                                 |
| `isImageErrorCode`             | function | `(value: unknown) => value is ImageErrorCode`             | Checks whether an unknown value is a declared `ImageErrorCode`.                                                     |
| `isImageFormat`                | function | `(value: unknown) => value is ImageFormat`                | Checks whether an unknown value is a supported `ImageFormat`.                                                       |
| `isImageMIME`                  | function | `(value: unknown) => value is ImageMIME`                  | Checks whether an unknown value is a supported `ImageMIME` media type.                                              |
| `isImageDimensions`            | function | `(value: unknown) => value is ImageDimensions`            | Checks whether an unknown value satisfies the `ImageDimensions` shape with no extra own keys.                       |
| `isImageLimits`                | function | `(value: unknown) => value is ImageLimits`                | Checks whether an unknown value satisfies the `ImageLimits` option shape with no extra own keys.                    |
| `isImageRegion`                | function | `(value: unknown) => value is ImageRegion`                | Checks whether an unknown value satisfies the `ImageRegion` rectangle shape with no extra own keys.                 |
| `isRGBColor`                   | function | `(value: unknown) => value is RGBColor`                   | Checks whether an unknown value is an 8-bit `RGBColor` triple.                                                      |
| `isRaster`                     | function | `(value: unknown) => value is Raster`                     | Checks whether an unknown value is a valid RGB24 `Raster` with matching sample length and no extra own keys.        |
| `isRasterLayer`                | function | `(value: unknown) => value is RasterLayer`                | Checks whether an unknown value satisfies the `RasterLayer` shape with no extra own keys.                           |
| `isRasterComposeOptions`       | function | `(value: unknown) => value is RasterComposeOptions`       | Checks whether an unknown value satisfies the `RasterComposeOptions` shape with no extra own keys.                  |
| `isPNGFilter`                  | function | `(value: unknown) => value is PNGFilter`                  | Checks whether an unknown value is a W3C `PNGFilter` code (`0` through `4`).                                        |
| `isPNGHeader`                  | function | `(value: unknown) => value is PNGHeader`                  | Checks whether an unknown value satisfies the `PNGHeader` shape with no extra own keys.                             |
| `isPNGChunk`                   | function | `(value: unknown) => value is PNGChunk`                   | Checks whether an unknown value satisfies the `PNGChunk` shape with no extra own keys.                              |
| `isPNGFile`                    | function | `(value: unknown) => value is PNGFile`                    | Checks whether an unknown value satisfies the `PNGFile` shape with no extra own keys.                               |
| `isJPEGRaster`                 | function | `(value: unknown) => value is JPEGRaster`                 | Checks whether an unknown value satisfies the `JPEGRaster` shape with matching sample length and no extra own keys. |
| `isJPEGColorFallback`          | function | `(value: unknown) => value is JPEGColorFallback`          | Checks whether an unknown value is a declared `JPEGColorFallback`.                                                  |
| `isJPEGComponent`              | function | `(value: unknown) => value is JPEGComponent`              | Checks whether an unknown value satisfies the `JPEGComponent` shape with no extra own keys.                         |
| `isJPEGFrame`                  | function | `(value: unknown) => value is JPEGFrame`                  | Checks whether an unknown value satisfies the `JPEGFrame` shape with no extra own keys.                             |
| `isInflateDecoderOptions`      | function | `(value: unknown) => value is InflateDecoderOptions`      | Checks whether an unknown value satisfies the `InflateDecoderOptions` shape with no extra own keys.                 |
| `isPNGRasterOptions`           | function | `(value: unknown) => value is PNGRasterOptions`           | Checks whether an unknown value satisfies the `PNGRasterOptions` shape with no extra own keys.                      |
| `isPNGDecoderOptions`          | function | `(value: unknown) => value is PNGDecoderOptions`          | Checks whether an unknown value satisfies the `PNGDecoderOptions` shape with no extra own keys.                     |
| `isJPEGDecoderOptions`         | function | `(value: unknown) => value is JPEGDecoderOptions`         | Checks whether an unknown value satisfies the `JPEGDecoderOptions` shape with no extra own keys.                    |
| `isRasterDecoderOptions`       | function | `(value: unknown) => value is RasterDecoderOptions`       | Checks whether an unknown value satisfies the `RasterDecoderOptions` shape with no extra own keys.                  |
| `isBrowserBitmapDecodeOptions` | function | `(value: unknown) => value is BrowserBitmapDecodeOptions` | Checks whether an unknown value satisfies the `BrowserBitmapDecodeOptions` shape with no extra own keys.            |
| `isBrowserImageDecodeOptions`  | function | `(value: unknown) => value is BrowserImageDecodeOptions`  | Checks whether an unknown value satisfies the `BrowserImageDecodeOptions` shape with no extra own keys.             |
| `isBrowserResizeOptions`       | function | `(value: unknown) => value is BrowserResizeOptions`       | Checks whether an unknown value satisfies the `BrowserResizeOptions` shape with no extra own keys.                  |
| `isNativeInflateOptions`       | function | `(value: unknown) => value is NativeInflateOptions`       | Checks whether an unknown value satisfies the `NativeInflateOptions` shape with no extra own keys.                  |
| `isNativeDeflateOptions`       | function | `(value: unknown) => value is NativeDeflateOptions`       | Checks whether an unknown value satisfies the `NativeDeflateOptions` shape with no extra own keys.                  |
| `isNativePNGDecoderOptions`    | function | `(value: unknown) => value is NativePNGDecoderOptions`    | Checks whether an unknown value satisfies the `NativePNGDecoderOptions` shape with no extra own keys.               |
| `isNativePNGEncoderOptions`    | function | `(value: unknown) => value is NativePNGEncoderOptions`    | Checks whether an unknown value satisfies the `NativePNGEncoderOptions` shape with no extra own keys.               |
| `isNativeRasterDecoderOptions` | function | `(value: unknown) => value is NativeRasterDecoderOptions` | Checks whether an unknown value satisfies the `NativeRasterDecoderOptions` shape with no extra own keys.            |
| `isImageFileReadOptions`       | function | `(value: unknown) => value is ImageFileReadOptions`       | Checks whether an unknown value satisfies the `ImageFileReadOptions` shape with no extra own keys.                  |

### Core helpers

Pure-TypeScript format detection, header inspection, checksums, PNG framing and filters, JPEG IDCT,
and raster transforms exported from `@orkestrel/image`:

| Name                      | Kind     | Signature                                                                                                                                                                       | Summary                                                                                                                                |
| ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `matchesPNG`              | function | `(bytes: Uint8Array) => boolean`                                                                                                                                                | Checks whether a byte sequence opens with the eight-byte PNG file signature.                                                           |
| `matchesJPEG`             | function | `(bytes: Uint8Array) => boolean`                                                                                                                                                | Checks whether a byte sequence opens with the three-byte JPEG start-of-image signature.                                                |
| `matchesGIF`              | function | `(bytes: Uint8Array) => boolean`                                                                                                                                                | Checks whether a byte sequence opens with a GIF87a or GIF89a header signature.                                                         |
| `matchesWebP`             | function | `(bytes: Uint8Array) => boolean`                                                                                                                                                | Checks whether a byte sequence opens with a RIFF/WEBP container signature.                                                             |
| `detectImageFormat`       | function | `(bytes: Uint8Array) => ImageFormat \| undefined`                                                                                                                               | Detects the container format of an image byte sequence from its magic bytes.                                                           |
| `detectImageMIME`         | function | `(bytes: Uint8Array) => ImageMIME \| undefined`                                                                                                                                 | Detects the canonical MIME media type of an image byte sequence from its magic bytes.                                                  |
| `readPNGHeader`           | function | `(bytes: Uint8Array, limits?: ImageLimits) => PNGHeader`                                                                                                                        | Reads a PNG file's `IHDR` image header without decompressing scanlines.                                                                |
| `readGIFHeader`           | function | `(bytes: Uint8Array, limits?: ImageLimits) => ImageDimensions`                                                                                                                  | Reads a GIF file's logical screen width and height from its header.                                                                    |
| `readWebPHeader`          | function | `(bytes: Uint8Array, limits?: ImageLimits) => ImageDimensions`                                                                                                                  | Reads a WebP file's canvas width and height from its `VP8`, `VP8L`, or `VP8X` header chunk.                                            |
| `readJPEGHeader`          | function | `(bytes: Uint8Array, limits?: ImageLimits) => JPEGFrame`                                                                                                                        | Reads a JPEG stream's start-of-frame header without decoding entropy scans.                                                            |
| `readImageDimensions`     | function | `(bytes: Uint8Array, limits?: ImageLimits) => ImageDimensions`                                                                                                                  | Reads width, height, and format from any supported PNG, JPEG, GIF, or WebP header without decoding pixels.                             |
| `computeCRC32`            | function | `(bytes: Uint8Array, seed?: number) => number`                                                                                                                                  | Computes the unsigned 32-bit IEEE 802.3 CRC-32 checksum over a byte sequence.                                                          |
| `computeAdler32`          | function | `(bytes: Uint8Array) => number`                                                                                                                                                 | Computes the unsigned 32-bit RFC 1950 Adler-32 checksum over a byte sequence.                                                          |
| `buildPNGChunk`           | function | `(tag: string, body: Uint8Array, crc?: CRC32Handler) => Uint8Array<ArrayBuffer>`                                                                                                | Assembles one length-prefixed, CRC-32-terminated PNG chunk from its four-character tag and body bytes.                                 |
| `scanPNGChunks`           | function | `(bytes: Uint8Array, crc?: CRC32Handler) => readonly PNGChunk[]`                                                                                                                | Walks every chunk of a PNG byte sequence, verifying framing, CRC-32 checksums, and `IEND` termination.                                 |
| `readPNGFile`             | function | `(bytes: Uint8Array, options?: PNGDecoderOptions, crc?: CRC32Handler) => PNGFile`                                                                                               | Parses a PNG byte sequence into its header, RGB palette, optional `tRNS` transparency bytes, joined `IDAT` stream, and zlib wrap flag. |
| `predictPNGPaeth`         | function | `(left: number, up: number, corner: number) => number`                                                                                                                          | Computes the W3C PNG Paeth predictor byte from the left, upper, and upper-left neighbor samples.                                       |
| `encodePNGRow`            | function | `(filter: PNGFilter, row: Uint8Array, previous: Uint8Array \| undefined, step: number) => Uint8Array<ArrayBuffer>`                                                              | Encodes one unfiltered PNG scanline using a W3C PNG scanline filter code.                                                              |
| `unfilterPNGRow`          | function | `(filter: PNGFilter, encoded: Uint8Array, previous: Uint8Array \| undefined, step: number) => Uint8Array<ArrayBuffer>`                                                          | Reverses one W3C PNG scanline filter over a single filtered row.                                                                       |
| `unfilterPNG`             | function | `(bytes: Uint8Array, offset: number, rows: number, stride: number, step: number) => Uint8Array<ArrayBuffer>`                                                                    | Reconstructs contiguous filtered PNG scanlines starting at a byte offset into raw unfiltered rows.                                     |
| `readPNGSample`           | function | `(row: Uint8Array, offset: number, index: number, depth: number) => number`                                                                                                     | Reads one sample from an unfiltered PNG scanline as an 8-bit or sub-8-bit value.                                                       |
| `computePNGScanlineBytes` | function | `(header: PNGHeader) => number`                                                                                                                                                 | Computes the expected total inflated scanline byte length for a parsed PNG `IHDR` header.                                              |
| `readPNGPixels`           | function | `(rows: Uint8Array, columns: number, height: number, stride: number, file: PNGFile, background?: RGBColor) => Uint8Array<ArrayBuffer>`                                          | Converts unfiltered PNG scanlines of an image or interlace pass into interleaved RGB24 samples.                                        |
| `readPNGRaster`           | function | `(inflated: Uint8Array, file: PNGFile, options?: PNGRasterOptions) => Raster<ArrayBuffer>`                                                                                      | Reconstructs an 8-bit RGB24 `Raster` from inflated PNG scanlines and parsed `PNGFile` metadata.                                        |
| `encodePNGScanlines`      | function | `(raster: Raster, filter?: PNGFilter) => Uint8Array<ArrayBuffer>`                                                                                                               | Encodes an 8-bit RGB24 `Raster` into filtered PNG scanline bytes using fixed or adaptive filtering.                                    |
| `buildPNGImage`           | function | `(width: number, height: number, idat: Uint8Array, crc?: CRC32Handler) => Uint8Array<ArrayBuffer>`                                                                              | Assembles a complete RGB24 PNG byte sequence from dimensions and a compressed `IDAT` payload.                                          |
| `encodePNGStream`         | function | `(width: number, height: number, strips: Iterable<Raster> \| AsyncIterable<Raster>, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                  | Encodes a synchronous or asynchronous sequence of RGB24 `Raster` strips into a compressed PNG byte stream.                             |
| `computeJPEGIDCTPass`     | function | `(s0: number, s1: number, s2: number, s3: number, s4: number, s5: number, s6: number, s7: number) => readonly [number, number, number, number, number, number, number, number]` | Computes one eight-sample 1D pass of the `stb_image` 2.32 12-bit fixed-point Loeffler IDCT.                                            |
| `computeJPEGIDCT`         | function | `(coefficients: Int16Array, quantizer: Uint16Array \| Int32Array) => Uint8Array<ArrayBuffer>`                                                                                   | Computes one 8x8 JPEG block's level-shifted `[0..255]` samples through the overflow-safe integer IDCT.                                 |
| `checkRaster`             | function | `(raster: Raster) => void`                                                                                                                                                      | Validates that a `Raster` carries positive integer dimensions and matching RGB24 sample length.                                        |
| `computeBicubicWeights`   | function | `(input: number, output: number) => ResampleKernel`                                                                                                                             | Computes the fixed-point Catmull-Rom bicubic resampling kernel along one axis.                                                         |
| `computeResampleValue`    | function | `(samples: Uint8Array, start: number, step: number, weights: Int32Array, offset: number, count: number) => number`                                                              | Computes one clamped 8-bit resampled value from source samples and fixed-point kernel weights.                                         |
| `resizeRasterBicubic`     | function | `(raster: Raster, width: number, height: number) => Raster<ArrayBuffer>`                                                                                                        | Resizes a `Raster` using separable 22-bit fixed-point Catmull-Rom bicubic resampling.                                                  |
| `resizeRasterArea`        | function | `(raster: Raster, width: number, height: number) => Raster<ArrayBuffer>`                                                                                                        | Resizes a `Raster` using a continuous box-area average filter.                                                                         |
| `shrinkRaster`            | function | `(raster: Raster, factor: number) => Raster<ArrayBuffer>`                                                                                                                       | Downscales a `Raster` by an exact integer block factor, averaging partial edge blocks by their true area.                              |
| `cropRaster`              | function | `(raster: Raster, region: ImageRegion) => Raster<ArrayBuffer>`                                                                                                                  | Extracts a rectangular sub-region from a `Raster` without mutating the source buffer.                                                  |
| `composeRasters`          | function | `(options: RasterComposeOptions) => Raster<ArrayBuffer>`                                                                                                                        | Composites one or more positioned `RasterLayer` entries onto a fresh RGB24 canvas.                                                     |

### Browser helpers

Canvas, `ImageData`, `ImageBitmap`, and native browser encoding routines exported from
`@orkestrel/image/browser`:

| Name                  | Kind     | Signature                                                                                                                                            | Summary                                                                                                                        |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `rasterToImageData`   | function | `(raster: Raster) => ImageData`                                                                                                                      | Expands an 8-bit RGB24 `Raster` into an opaque RGBA32 browser `ImageData` buffer.                                              |
| `imageDataToRaster`   | function | `(image: ImageData, background?: RGBColor) => Raster<ArrayBuffer>`                                                                                   | Converts a browser RGBA32 `ImageData` buffer into an 8-bit RGB24 `Raster`, optionally compositing over a background color.     |
| `drawRasterToCanvas`  | function | `((raster: Raster) => OffscreenCanvas) & (<TCanvas extends BrowserCanvasTarget>(raster: Raster, target: TCanvas) => TCanvas)`                        | Draws an 8-bit RGB24 `Raster` onto a supplied canvas or a fresh `OffscreenCanvas`.                                             |
| `readCanvasRaster`    | function | `(source: BrowserCanvasTarget, region?: ImageRegion, background?: RGBColor, limits?: ImageLimits) => Raster<ArrayBuffer>`                            | Reads pixels from a 2D canvas target into an 8-bit RGB24 `Raster`.                                                             |
| `rasterToBitmap`      | function | `(raster: Raster, signal?: AbortSignal) => Promise<ImageBitmap>`                                                                                     | Converts an 8-bit RGB24 `Raster` into a hardware-ready browser `ImageBitmap`.                                                  |
| `readBitmapRaster`    | function | `(bitmap: ImageBitmap, background?: RGBColor, limits?: ImageLimits) => Raster<ArrayBuffer>`                                                          | Reads pixels from a browser `ImageBitmap` into an 8-bit RGB24 `Raster`.                                                        |
| `decodeBrowserBitmap` | function | `(source: Blob \| Uint8Array, options?: BrowserBitmapDecodeOptions) => Promise<ImageBitmap>`                                                         | Decodes an encoded image `Blob` or byte array into a browser `ImageBitmap` with limit checks.                                  |
| `decodeBrowserImage`  | function | `(source: Blob \| Uint8Array, options?: BrowserImageDecodeOptions) => Promise<Raster<ArrayBuffer>>`                                                  | Decodes an encoded image `Blob` or byte array into an 8-bit RGB24 `Raster` through native browser codecs.                      |
| `encodeCanvasPNG`     | function | `(source: BrowserCanvasTarget, signal?: AbortSignal) => Promise<Blob>`                                                                               | Encodes a browser canvas target as a PNG `Blob`.                                                                               |
| `encodeCanvasJPEG`    | function | `(source: BrowserCanvasTarget, quality?: number, signal?: AbortSignal) => Promise<Blob>`                                                             | Encodes a browser canvas target as a JPEG `Blob`, refusing silent browser fallback to PNG.                                     |
| `encodeCanvasWebP`    | function | `(source: BrowserCanvasTarget, quality?: number, signal?: AbortSignal) => Promise<Blob>`                                                             | Encodes a browser canvas target as a WebP `Blob`, refusing silent browser fallback to PNG.                                     |
| `encodeBrowserRaster` | function | `(raster: Raster, encoder: (canvas: BrowserCanvasTarget) => Promise<Blob>, label: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>` | Draws an 8-bit RGB24 `Raster` onto a temporary `OffscreenCanvas`, encodes it through `encoder`, and returns the encoded bytes. |
| `encodeBrowserPNG`    | function | `(raster: Raster, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                                                         | Encodes an 8-bit RGB24 `Raster` directly to PNG bytes using native browser canvas encoding.                                    |
| `encodeBrowserJPEG`   | function | `(raster: Raster, quality?: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                                       | Encodes an 8-bit RGB24 `Raster` directly to JPEG bytes using native browser canvas encoding.                                   |
| `encodeBrowserWebP`   | function | `(raster: Raster, quality?: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>`                                                       | Encodes an 8-bit RGB24 `Raster` directly to WebP bytes using native browser canvas encoding.                                   |
| `resizeBrowserRaster` | function | `(raster: Raster, width: number, height: number, options?: BrowserResizeOptions) => Raster<ArrayBuffer>`                                             | Resizes an 8-bit RGB24 `Raster` through hardware-accelerated browser `OffscreenCanvas` 2D drawing.                             |

### Server helpers

Native `node:zlib` checksum, inflate, deflate, PNG chunk, and local file routines exported from
`@orkestrel/image/server`:

| Name                  | Kind     | Signature                                                                               | Summary                                                                                                            |
| --------------------- | -------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `computeNativeCRC32`  | function | `(bytes: Uint8Array, seed?: number) => number`                                          | Computes the unsigned 32-bit IEEE 802.3 CRC-32 checksum through `node:zlib` `crc32`.                               |
| `inflateNative`       | function | `(bytes: Uint8Array, options?: NativeInflateOptions) => Uint8Array<ArrayBuffer>`        | Inflates an RFC 1950 zlib byte stream synchronously through `node:zlib` `inflateSync`.                             |
| `inflateNativeRaw`    | function | `(bytes: Uint8Array, options?: NativeInflateOptions) => Uint8Array<ArrayBuffer>`        | Inflates an RFC 1951 raw deflate byte stream synchronously through `node:zlib` `inflateRawSync`.                   |
| `deflateNative`       | function | `(bytes: Uint8Array, options?: NativeDeflateOptions) => Uint8Array<ArrayBuffer>`        | Compresses a byte sequence into an RFC 1950 zlib stream synchronously through `node:zlib` `deflateSync`.           |
| `deflateNativeRaw`    | function | `(bytes: Uint8Array, options?: NativeDeflateOptions) => Uint8Array<ArrayBuffer>`        | Compresses a byte sequence into an RFC 1951 raw deflate stream synchronously through `node:zlib` `deflateRawSync`. |
| `buildNativePNGChunk` | function | `(tag: string, body: Uint8Array) => Uint8Array<ArrayBuffer>`                            | Assembles one length-prefixed PNG chunk using native `node:zlib` CRC-32 calculation.                               |
| `scanNativePNGChunks` | function | `(bytes: Uint8Array) => readonly PNGChunk[]`                                            | Walks every chunk of a PNG byte sequence, verifying framing, `IEND` termination, and native CRC-32 checksums.      |
| `readDescriptorFull`  | function | `(descriptor: number, output: Uint8Array, size: number, chunkLimit?: number) => number` | Reads up to `size` bytes from an open file descriptor into `output` across short reads until filled or EOF.        |
| `readImageFile`       | function | `(path: string, options?: ImageFileReadOptions) => Uint8Array<ArrayBuffer>`             | Reads an image file from disk using a descriptor-pinned size check before allocating the byte buffer.              |
| `writeImageFile`      | function | `(path: string, bytes: Uint8Array) => void`                                             | Writes encoded image bytes to disk synchronously, raising `ImageError('WRITE')` on filesystem failure.             |

### Constants

Frozen lookup tables, format signatures, codec parameters, and safety ceilings exported from
`@orkestrel/image`:

| Name                             | Kind  | Signature                                                                                                                                                                                                                                                                                                                     | Summary                                                                                                   |
| -------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `IMAGE_ERROR_BRAND`              | const | `unique symbol`                                                                                                                                                                                                                                                                                                               | Stamps every `ImageError` instance for cross-realm and multi-copy recognition.                            |
| `IMAGE_ERROR_CODES`              | const | `readonly ImageErrorCode[]`                                                                                                                                                                                                                                                                                                   | Lists every machine-readable failure code admitted by `ImageError`.                                       |
| `IMAGE_FORMATS`                  | const | `readonly ImageFormat[]`                                                                                                                                                                                                                                                                                                      | Lists every image container format detected by magic-byte inspection.                                     |
| `IMAGE_MIMES`                    | const | `Readonly<Record<ImageFormat, ImageMIME>>`                                                                                                                                                                                                                                                                                    | Maps each detected `ImageFormat` to its canonical `ImageMIME` media type.                                 |
| `CRC32_TABLE`                    | const | `readonly number[]`                                                                                                                                                                                                                                                                                                           | Holds the precomputed 256-entry IEEE 802.3 CRC-32 lookup table used by PNG framing.                       |
| `CRC32_TABLES`                   | const | `readonly number[]`                                                                                                                                                                                                                                                                                                           | Holds the precomputed 1024-entry slicing-by-4 IEEE 802.3 CRC-32 lookup table used by PNG framing.         |
| `ZLIB_ADLER_BASE`                | const | `65521`                                                                                                                                                                                                                                                                                                                       | Holds the prime modulus `65521` used by the RFC 1950 Adler-32 checksum.                                   |
| `DEFLATE_CODE_ORDER`             | const | `readonly [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]`                                                                                                                                                                                                                                                 | Lists the order in which a dynamic deflate block stores its code-length alphabet lengths per RFC 1951.    |
| `DEFLATE_LENGTH_CODES`           | const | `ReadonlyArray<readonly [base: number, extra: number]>`                                                                                                                                                                                                                                                                       | Lists each RFC 1951 deflate length symbol's base length and extra bit count for symbols 257 through 285.  |
| `DEFLATE_DISTANCE_CODES`         | const | `ReadonlyArray<readonly [base: number, extra: number]>`                                                                                                                                                                                                                                                                       | Lists each RFC 1951 deflate distance symbol's base distance and extra bit count for symbols 0 through 29. |
| `DEFLATE_FIXED_LITERAL_LENGTHS`  | const | `readonly number[]`                                                                                                                                                                                                                                                                                                           | Holds the 288 RFC 1951 fixed Huffman literal and length bit lengths.                                      |
| `DEFLATE_FIXED_DISTANCE_LENGTHS` | const | `readonly number[]`                                                                                                                                                                                                                                                                                                           | Holds the 32 RFC 1951 fixed Huffman distance bit lengths.                                                 |
| `DEFLATE_WINDOW`                 | const | `32768`                                                                                                                                                                                                                                                                                                                       | Bounds the LZ77 sliding window for pure-TypeScript deflate compression at 32 KiB.                         |
| `DEFLATE_BLOCK`                  | const | `65535`                                                                                                                                                                                                                                                                                                                       | Bounds the byte size of one uncompressed or chunked deflate block at 65,535 bytes.                        |
| `DEFLATE_CHAIN_LIMIT`            | const | `8`                                                                                                                                                                                                                                                                                                                           | Bounds the hash-chain probe depth per byte position during LZ77 deflate matching.                         |
| `DEFLATE_HASH_MULTIPLIER`        | const | `2654435761`                                                                                                                                                                                                                                                                                                                  | Holds the 32-bit Fibonacci hash multiplier mixing 3-byte LZ77 prefixes during deflate matching.           |
| `DEFLATE_HASH_SHIFT`             | const | `number`                                                                                                                                                                                                                                                                                                                      | Holds the right-shift count reducing 32-bit LZ77 hashes into the deflate block index width.               |
| `DEFLATE_TOO_FAR`                | const | `4096`                                                                                                                                                                                                                                                                                                                        | Bounds the maximum backward distance accepted for a 3-byte LZ77 match during deflate compression.         |
| `DEFLATE_NICE_LENGTH`            | const | `32`                                                                                                                                                                                                                                                                                                                          | Holds the LZ77 match length at which hash-chain probing terminates early during deflate compression.      |
| `DEFLATE_MATCH_LIMIT`            | const | `258`                                                                                                                                                                                                                                                                                                                         | Bounds the longest LZ77 match length permitted by RFC 1951 deflate compression.                           |
| `PNG_SIGNATURE`                  | const | `readonly [137, 80, 78, 71, 13, 10, 26, 10]`                                                                                                                                                                                                                                                                                  | Lists the eight signature bytes that open every PNG file.                                                 |
| `PNG_DIMENSION_LIMIT`            | const | `number`                                                                                                                                                                                                                                                                                                                      | Caps each side of a PNG image at `2 ** 24` pixels.                                                        |
| `PNG_SAMPLE_LIMIT`               | const | `number`                                                                                                                                                                                                                                                                                                                      | Caps the total stored sample count of a PNG image at `2 ** 30`.                                           |
| `PNG_CHANNELS`                   | const | `readonly [1, 0, 3, 1, 2, 0, 4]`                                                                                                                                                                                                                                                                                              | Lists the channel count per stored PNG pixel indexed by PNG colour type, with 0 for undefined codes.      |
| `PNG_DEPTH_SCALES`               | const | `readonly [0, 255, 85, 0, 17, 0, 0, 0, 1]`                                                                                                                                                                                                                                                                                    | Lists the scaling factor applied to sub-8-bit grayscale PNG samples indexed by bit depth.                 |
| `PNG_ADAM7`                      | const | `readonly [readonly [0, 0, 8, 8], readonly [4, 0, 8, 8], readonly [0, 4, 4, 8], readonly [2, 0, 4, 4], readonly [0, 2, 2, 4], readonly [1, 0, 2, 2], readonly [0, 1, 1, 2]]`                                                                                                                                                  | Lists the seven Adam7 interlace passes as `[left, top, columnStep, rowStep]` tuples.                      |
| `PNG_FILTERS`                    | const | `readonly PNGFilter[]`                                                                                                                                                                                                                                                                                                        | Lists the five W3C PNG scanline filter codes.                                                             |
| `JPEG_SIGNATURE`                 | const | `readonly [255, 216, 255]`                                                                                                                                                                                                                                                                                                    | Lists the three leading bytes that open a JPEG stream (`FF D8 FF`).                                       |
| `JPEG_DIMENSION_LIMIT`           | const | `65535`                                                                                                                                                                                                                                                                                                                       | Caps each side of a JPEG frame at the 16-bit SOF header ceiling (`65535`).                                |
| `JPEG_SAMPLE_LIMIT`              | const | `2147483647`                                                                                                                                                                                                                                                                                                                  | Caps the total sample budget of a JPEG image at `2 ** 31 - 1`.                                            |
| `JPEG_FAST_BITS`                 | const | `9`                                                                                                                                                                                                                                                                                                                           | Holds the bit width of a JPEG Huffman table's fast lookup array.                                          |
| `JPEG_ZIGZAG`                    | const | `readonly [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63]` | Maps each JPEG 8x8 zigzag index to its natural row-major position, padded with 15 trailing 63s.           |
| `JPEG_IDCT`                      | const | `readonly [2217, -7567, 3135, 4816, 1223, 8410, 12586, 6149, -3685, -10497, -8034, -1597]`                                                                                                                                                                                                                                    | Holds the 12-bit fixed-point cosine constants used by the `stb_image` 2.32 integer 8x8 IDCT.              |
| `JPEG_YCBCR`                     | const | `Readonly<{ red: 1470208; green: 748800; blue: 1858048; mixed: 360960; }>`                                                                                                                                                                                                                                                    | Holds the fixed-point factors converting YCbCr chroma deltas into RGB channels.                           |
| `JPEG_MARKERS`                   | const | `Readonly<{ start: 216; end: 217; scan: 218; quantization: 219; lines: 220; interval: 221; huffman: 196; baseline: 192; extended: 193; progressive: 194; restart: 208; comment: 254; }>`                                                                                                                                      | Maps JPEG marker names to their second-byte marker codes following `0xff`.                                |
| `JPEG_ARITHMETIC`                | const | `readonly [201, 202, 203, 204, 205, 206, 207]`                                                                                                                                                                                                                                                                                | Lists the JPEG start-of-frame and conditioning markers reserved for unsupported arithmetic coding.        |
| `JPEG_LOSSLESS`                  | const | `readonly [195, 197, 198, 199]`                                                                                                                                                                                                                                                                                               | Lists the JPEG start-of-frame markers reserved for unsupported lossless and hierarchical coding.          |
| `JPEG_TAGS`                      | const | `Readonly<{ jfif: readonly [74, 70, 73, 70, 0]; adobe: readonly [65, 100, 111, 98, 101, 0]; rgb: readonly [82, 71, 66]; }>`                                                                                                                                                                                                   | Holds the ASCII signature bytes identifying `JFIF`, `Adobe`, and `RGB` markers in JPEG streams.           |
| `GIF87A_SIGNATURE`               | const | `readonly [71, 73, 70, 56, 55, 97]`                                                                                                                                                                                                                                                                                           | Lists the six ASCII signature bytes opening a GIF87a header.                                              |
| `GIF89A_SIGNATURE`               | const | `readonly [71, 73, 70, 56, 57, 97]`                                                                                                                                                                                                                                                                                           | Lists the six ASCII signature bytes opening a GIF89a header.                                              |
| `WEBP_RIFF_SIGNATURE`            | const | `readonly [82, 73, 70, 70]`                                                                                                                                                                                                                                                                                                   | Lists the four ASCII signature bytes opening a RIFF container (`RIFF`).                                   |
| `WEBP_FORMAT_SIGNATURE`          | const | `readonly [87, 69, 66, 80]`                                                                                                                                                                                                                                                                                                   | Lists the four ASCII signature bytes identifying a WebP payload inside a RIFF header (`WEBP`).            |
| `RESAMPLE_PRECISION`             | const | `22`                                                                                                                                                                                                                                                                                                                          | Holds the fractional bit precision used for fixed-point bicubic resampling weights.                       |
| `RESAMPLE_LIMIT`                 | const | `65536`                                                                                                                                                                                                                                                                                                                       | Caps each target side accepted by pure-TypeScript raster resampling at `65536` pixels.                    |
| `BROWSER_IMAGE_LIMITS`           | const | `Required<ImageLimits>`                                                                                                                                                                                                                                                                                                       | Holds the default safety limits enforced when decoding browser bitmaps or reading browser canvases.       |

### Types and interfaces

Domain data records, option shapes, and codec interfaces across `@orkestrel/image`,
`@orkestrel/image/browser`, and `@orkestrel/image/server`:

| Name                           | Kind      | Signature                                                                            | Summary                                                                                                                                   |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ImageErrorCode`               | type      | `'ARGUMENT' \| 'FORMAT' \| 'UNSUPPORTED' \| 'LIMIT' \| 'ABORT' \| 'READ' \| 'WRITE'` | Names every machine-readable failure code raised by `ImageError`.                                                                         |
| `ImageErrorContext`            | type      | `Readonly<Record<string, unknown>>`                                                  | Carries structured diagnostic fields attached to an `ImageError`.                                                                         |
| `ImageErrorOptions`            | interface | `{ code, context?, cause? }`                                                         | Configures one `ImageError` instance with its code, optional context, and optional cause.                                                 |
| `ImageFormat`                  | type      | `'png' \| 'jpeg' \| 'gif' \| 'webp'`                                                 | Names every image container format detected by magic-byte inspection.                                                                     |
| `ImageMIME`                    | type      | `'image/png' \| 'image/jpeg' \| 'image/gif' \| 'image/webp'`                         | Names every MIME media type corresponding to a supported `ImageFormat`.                                                                   |
| `ImageDimensions`              | interface | `{ width, height, format }`                                                          | Describes an image's width, height, and container format read from its header without decoding pixels.                                    |
| `ImageLimits`                  | interface | `{ side?, pixels?, bytes? }`                                                         | Caps image dimensions, pixel area, and byte allocations before decoding or compositing allocates buffers.                                 |
| `ImageRegion`                  | interface | `{ x, y, width, height }`                                                            | Describes a rectangular sub-region within a raster or canvas in pixel coordinates.                                                        |
| `RGBColor`                     | type      | `readonly [red: number, green: number, blue: number]`                                | Represents one 8-bit red, green, and blue color triple with channel values from 0 through 255.                                            |
| `Raster`                       | interface | `{ width, height, samples }`                                                         | Carries an 8-bit RGB24 raster image as width, height, and row-major interleaved byte samples.                                             |
| `RasterLayer`                  | interface | `{ raster, x, y }`                                                                   | Places one source `Raster` at a 2D pixel offset for compositing.                                                                          |
| `RasterComposeOptions`         | interface | `{ width, height, layers, background?, limits? }`                                    | Configures a 2D raster composition operation with output dimensions, placed layers, background color, and limits.                         |
| `ResampleKernel`               | interface | `{ size, bounds, weights }`                                                          | Carries the fixed-point weights of one separable resampling pass along one axis.                                                          |
| `PNGFilter`                    | type      | `0 \| 1 \| 2 \| 3 \| 4`                                                              | Names the five W3C PNG scanline filter codes: None (0), Sub (1), Up (2), Average (3), and Paeth (4).                                      |
| `PNGHeader`                    | interface | `{ width, height, depth, color, interlaced }`                                        | Describes a PNG file's `IHDR` image header fields.                                                                                        |
| `PNGChunk`                     | interface | `{ tag, offset, length, crc }`                                                       | Describes one chunk parsed from a PNG byte stream by its four-character tag, payload location, and checksum.                              |
| `PNGFile`                      | interface | `{ header, palette, stream, wrapped, transparency? }`                                | Carries the parsed header, RGB palette table, optional `tRNS` transparency bytes, and joined `IDAT` compressed byte stream of a PNG file. |
| `CRC32Handler`                 | type      | `(bytes: Uint8Array) => number`                                                      | Computes an unsigned 32-bit IEEE 802.3 CRC-32 checksum over a byte sequence.                                                              |
| `PNGRasterOptions`             | interface | `{ strict?, background? }`                                                           | Configures `readPNGRaster` with strict scanline-length checking and optional background compositing.                                      |
| `JPEGRaster`                   | interface | `{ width, height, channels, inverted, samples }`                                     | Carries upsampled 8-bit component samples decoded from a JPEG stream prior to CMYK ink blending.                                          |
| `JPEGColorFallback`            | type      | `'ycbcr' \| 'cmyk'`                                                                  | Names the color-space interpretation applied to four-component JPEG images that omit an Adobe `APP14` segment.                            |
| `JPEGHuffman`                  | interface | `{ fast, codes, lengths, values, limits, offsets, combined }`                        | Carries one decoded JPEG Huffman table with fast-lookup and canonical range arrays.                                                       |
| `JPEGComponent`                | interface | `{ id, horizontal, vertical, quantizer, width, height, stride, rows }`               | Describes one color component of a JPEG frame and its padded sample plane dimensions.                                                     |
| `JPEGFrame`                    | interface | `{ width, height, progressive, components, horizontal, vertical, columns, rows }`    | Describes a JPEG file's start-of-frame header, component layout, and MCU grid.                                                            |
| `JPEGScan`                     | interface | `{ components, dc, ac, start, end, high, low }`                                      | Describes one entropy-coded scan of a JPEG image.                                                                                         |
| `JPEGBits`                     | interface | `{ offset, buffer, count, marker, ended }`                                           | Carries a JPEG entropy decoder's bit reservoir and byte stream cursor.                                                                    |
| `JPEGTables`                   | interface | `{ quantizers, dc, ac, interval, jfif, transform }`                                  | Carries the quantization tables, Huffman tables, restart interval, and color markers active in a JPEG stream.                             |
| `InflateDecoderOptions`        | interface | `{ limit?, checksum? }`                                                              | Configures an `InflateDecoder` with an optional output byte limit and Adler-32 trailer check.                                             |
| `InflateDecoderInterface`      | interface | `{ decompress(), raw(), prefix(), rawPrefix() }`                                     | Describes an RFC 1950/1951 inflate decoder over one compressed byte sequence.                                                             |
| `DeflateEncoderInterface`      | interface | `{ compress(), raw(), stored() }`                                                    | Describes an RFC 1950/1951 deflate encoder over one uncompressed byte sequence.                                                           |
| `PNGDecoderOptions`            | interface | `{ checksum?, strict?, background?, limits? }`                                       | Configures a `PNGDecoder` with checksum checks, strict framing enforcement, background compositing, and allocation limits.                |
| `PNGDecoderInterface`          | interface | `{ header(), chunks(), decode() }`                                                   | Describes a pure-TypeScript PNG decoder over one PNG byte sequence.                                                                       |
| `PNGEncoderInterface`          | interface | `{ encode(), stored() }`                                                             | Describes a pure-TypeScript PNG encoder over one 8-bit RGB24 `Raster`.                                                                    |
| `JPEGDecoderOptions`           | interface | `{ complete?, fallback?, limits? }`                                                  | Configures a `JPEGDecoder` with EOI termination handling, four-channel color fallback, and allocation limits.                             |
| `JPEGDecoderInterface`         | interface | `{ header(), decode(), raster() }`                                                   | Describes a pure-TypeScript JPEG decoder over one JPEG byte sequence.                                                                     |
| `RasterDecoderOptions`         | interface | `{ png?, jpeg?, limits? }`                                                           | Configures a `RasterDecoder` with grouped format-specific options and top-level allocation limits.                                        |
| `RasterDecoderInterface`       | interface | `{ format(), dimensions(), decode() }`                                               | Describes a multi-format image decoder inspecting and decoding PNG, JPEG, GIF, and WebP byte streams.                                     |
| `BrowserCanvasTarget`          | type      | `HTMLCanvasElement \| OffscreenCanvas`                                               | Unites browser 2D drawing surfaces supported in both window and worker contexts.                                                          |
| `BrowserBitmapDecodeOptions`   | interface | `{ raw?, limits?, signal? }`                                                         | Configures native browser bitmap decoding through `createImageBitmap`.                                                                    |
| `BrowserImageDecodeOptions`    | interface | `{ raw?, background?, limits?, signal? }`                                            | Configures native browser image decoding into an 8-bit RGB24 `Raster`.                                                                    |
| `BrowserResizeOptions`         | interface | `{ smooth?, quality?, limits? }`                                                     | Configures hardware-accelerated 2D canvas resampling of a `Raster`.                                                                       |
| `NativeInflateOptions`         | interface | `{ limit? }`                                                                         | Configures native `node:zlib` synchronous decompression with an optional output byte cap.                                                 |
| `NativeDeflateOptions`         | interface | `{ level? }`                                                                         | Configures native `node:zlib` synchronous compression with an optional compression effort level.                                          |
| `NativePNGDecoderOptions`      | interface | `{ checksum?, strict?, background?, limits? }`                                       | Configures a `NativePNGDecoder` with checksum verification, strict framing, background compositing, and allocation limits.                |
| `NativePNGDecoderInterface`    | interface | `{ header(), chunks(), decode() }`                                                   | Describes a Node-native PNG decoder backed by `node:zlib` CRC-32 and inflate routines.                                                    |
| `NativePNGEncoderOptions`      | interface | `{ level?, filter? }`                                                                | Configures a `NativePNGEncoder` with optional zlib compression level and fixed scanline filter code.                                      |
| `NativePNGEncoderInterface`    | interface | `{ encode(), stored() }`                                                             | Describes a Node-native PNG encoder backed by `node:zlib` CRC-32 and deflate routines.                                                    |
| `NativeRasterDecoderOptions`   | interface | `{ png?, jpeg?, limits? }`                                                           | Configures a `NativeRasterDecoder` with grouped format-specific options and top-level allocation limits.                                  |
| `NativeRasterDecoderInterface` | interface | `{ format(), dimensions(), decode() }`                                               | Describes a Node-native multi-format image decoder routing PNG through `node:zlib` and JPEG through core.                                 |
| `ImageFileReadOptions`         | interface | `{ limits? }`                                                                        | Configures descriptor-pinned image file reads with optional byte limits checked before allocation.                                        |

## Methods

Every codec class publishes its methods through a matching `*Interface` contract.

#### `InflateDecoderInterface`

| Name         | Signature                                     | Summary                                                                        |
| ------------ | --------------------------------------------- | ------------------------------------------------------------------------------ |
| `decompress` | `() => Uint8Array<ArrayBuffer>`               | Decompresses the full RFC 1950 zlib stream.                                    |
| `raw`        | `() => Uint8Array<ArrayBuffer>`               | Decompresses the full RFC 1951 raw deflate stream.                             |
| `prefix`     | `(length: number) => Uint8Array<ArrayBuffer>` | Decompresses up to `length` leading bytes from an RFC 1950 zlib stream.        |
| `rawPrefix`  | `(length: number) => Uint8Array<ArrayBuffer>` | Decompresses up to `length` leading bytes from an RFC 1951 raw deflate stream. |

#### `DeflateEncoderInterface`

| Name       | Signature                                      | Summary                                                                              |
| ---------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `compress` | `() => Uint8Array<ArrayBuffer>`                | Compresses the bytes as an RFC 1950 zlib stream with LZ77 and Huffman coding.        |
| `raw`      | `() => Uint8Array<ArrayBuffer>`                | Compresses the bytes as an RFC 1951 raw deflate stream with LZ77 and Huffman coding. |
| `stored`   | `(final?: boolean) => Uint8Array<ArrayBuffer>` | Emits the bytes as RFC 1951 uncompressed stored deflate blocks.                      |

#### `PNGDecoderInterface`

| Name     | Signature                   | Summary                                                                                    |
| -------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| `header` | `() => PNGHeader`           | Reads the PNG `IHDR` header without decompressing scanlines.                               |
| `chunks` | `() => readonly PNGChunk[]` | Scans all PNG chunks and verifies chunk framing, CRC-32 checksums, and `IEND` termination. |
| `decode` | `() => Raster<ArrayBuffer>` | Decodes the PNG byte stream into an 8-bit RGB24 `Raster`.                                  |

#### `PNGEncoderInterface`

| Name     | Signature                       | Summary                                                                               |
| -------- | ------------------------------- | ------------------------------------------------------------------------------------- |
| `encode` | `() => Uint8Array<ArrayBuffer>` | Encodes the raster into a compressed PNG byte stream using adaptive scanline filters. |
| `stored` | `() => Uint8Array<ArrayBuffer>` | Encodes the raster into an uncompressed stored-block PNG byte stream.                 |

#### `JPEGDecoderInterface`

| Name     | Signature                   | Summary                                                                          |
| -------- | --------------------------- | -------------------------------------------------------------------------------- |
| `header` | `() => JPEGFrame`           | Reads the JPEG start-of-frame header without decoding entropy scans.             |
| `decode` | `() => Raster<ArrayBuffer>` | Decodes the JPEG byte stream into an 8-bit RGB24 `Raster`.                       |
| `raster` | `() => JPEGRaster`          | Decodes upsampled component samples without blending four-channel CMYK into RGB. |

#### `RasterDecoderInterface`

| Name         | Signature                        | Summary                                                                                        |
| ------------ | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `format`     | `() => ImageFormat \| undefined` | Detects the image container format from leading magic bytes, or `undefined` when unrecognized. |
| `dimensions` | `() => ImageDimensions`          | Reads the image width, height, and format from its header without decoding pixels.             |
| `decode`     | `() => Raster<ArrayBuffer>`      | Decodes PNG or JPEG bytes into an 8-bit RGB24 `Raster`, refusing unsupported formats.          |

#### `NativePNGDecoderInterface`

| Name     | Signature                   | Summary                                                                                           |
| -------- | --------------------------- | ------------------------------------------------------------------------------------------------- |
| `header` | `() => PNGHeader`           | Reads the PNG `IHDR` header without decompressing scanlines.                                      |
| `chunks` | `() => readonly PNGChunk[]` | Scans all PNG chunks and verifies chunk framing, native CRC-32 checksums, and `IEND` termination. |
| `decode` | `() => Raster<ArrayBuffer>` | Decodes the PNG byte stream into an 8-bit RGB24 `Raster` using native `node:zlib` inflate.        |

#### `NativePNGEncoderInterface`

| Name     | Signature                       | Summary                                                                                |
| -------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| `encode` | `() => Uint8Array<ArrayBuffer>` | Encodes the raster into a compressed PNG byte stream using native `node:zlib` deflate. |
| `stored` | `() => Uint8Array<ArrayBuffer>` | Encodes the raster into an uncompressed stored-block PNG byte stream (`level: 0`).     |

#### `NativeRasterDecoderInterface`

| Name         | Signature                        | Summary                                                                                        |
| ------------ | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `format`     | `() => ImageFormat \| undefined` | Detects the image container format from leading magic bytes, or `undefined` when unrecognized. |
| `dimensions` | `() => ImageDimensions`          | Reads the image width, height, and format from its header without decoding pixels.             |
| `decode`     | `() => Raster<ArrayBuffer>`      | Decodes PNG through native `node:zlib` or JPEG through core into an 8-bit RGB24 `Raster`.      |

## Patterns

### Deflate and inflate round-trip

Compress and decompress RFC 1950 zlib and RFC 1951 raw deflate streams with output caps and prefix
reads:

```ts
import { createDeflateEncoder, createInflateDecoder } from '@orkestrel/image'

const payload = new TextEncoder().encode('orkestrel image deflate')
const encoder = createDeflateEncoder(payload)
const zlib = encoder.compress()
const raw = encoder.raw()
const stored = encoder.stored()

createInflateDecoder(zlib, { limit: 1024 }).decompress().length // 23
createInflateDecoder(zlib).prefix(9).length // 9
createInflateDecoder(raw).raw().length // 23
createInflateDecoder(stored).rawPrefix(9).length // 9
```

### PNG, JPEG, and multi-format decoding

Inspect headers, list chunks, and decode PNG and JPEG streams through the dedicated or multi-format
decoders:

```ts
import {
	createJPEGDecoder,
	createPNGDecoder,
	createPNGEncoder,
	createRasterDecoder,
} from '@orkestrel/image'

const raster = { width: 2, height: 1, samples: Uint8Array.of(10, 20, 30, 40, 50, 60) }
const encoder = createPNGEncoder(raster)
const png = encoder.encode()
const storedPNG = encoder.stored()

const pngDecoder = createPNGDecoder(png)
pngDecoder.header().width // 2
pngDecoder.chunks().map((chunk) => chunk.tag) // ['IHDR', 'IDAT', 'IEND']
pngDecoder.decode().samples // Uint8Array(6) [10, 20, 30, 40, 50, 60]
createPNGDecoder(storedPNG).decode().samples.length // 6

const jpegDecoder = createJPEGDecoder(jpegBytes, { complete: false })
jpegDecoder.header().width // 8
jpegDecoder.decode().samples.length // 192
jpegDecoder.raster().channels // 1

const multi = createRasterDecoder(png)
multi.format() // 'png'
multi.dimensions().height // 1
multi.decode().width // 2
```

### Raster resampling, cropping, and compositing

Resize, shrink, crop, and composite RGB24 rasters in pure TypeScript:

```ts
import {
	composeRasters,
	cropRaster,
	resizeRasterArea,
	resizeRasterBicubic,
	shrinkRaster,
} from '@orkestrel/image'

const source = {
	width: 3,
	height: 1,
	samples: Uint8Array.of(100, 0, 0, 200, 0, 0, 60, 0, 0),
}
shrinkRaster(source, 2).samples // Uint8Array(6) [150, 0, 0, 60, 0, 0]
resizeRasterBicubic(source, 2, 1).width // 2
resizeRasterArea(source, 2, 1).width // 2
cropRaster(source, { x: 1, y: 0, width: 2, height: 1 }).width // 2
composeRasters({
	width: 2,
	height: 1,
	background: [200, 200, 200],
	layers: [{ raster: { width: 1, height: 1, samples: Uint8Array.of(10, 20, 30) }, x: 1, y: 0 }],
}).samples // Uint8Array(6) [200, 200, 200, 10, 20, 30]
```

### Native Node codecs and file I/O

Use `node:zlib` CRC-32 and deflate acceleration alongside descriptor-pinned file reads on Node:

```ts
import {
	createNativePNGDecoder,
	createNativePNGEncoder,
	createNativeRasterDecoder,
	readImageFile,
	writeImageFile,
} from '@orkestrel/image/server'

const raster = { width: 2, height: 1, samples: Uint8Array.of(5, 10, 15, 20, 25, 30) }
const nativeEncoder = createNativePNGEncoder(raster, { level: 6 })
const encoded = nativeEncoder.encode()
nativeEncoder.stored().length > encoded.length // true

const nativePNG = createNativePNGDecoder(encoded)
nativePNG.header().width // 2
nativePNG.chunks().length // 3
nativePNG.decode().samples // Uint8Array(6) [5, 10, 15, 20, 25, 30]

const nativeMulti = createNativeRasterDecoder(encoded)
nativeMulti.format() // 'png'
nativeMulti.dimensions().width // 2
nativeMulti.decode().height // 1

writeImageFile(filePath, encoded)
readImageFile(filePath, { limits: { bytes: 1024 } }).length === encoded.length // true
```

## Limits and codec scope

- **`ImageLimits.bytes` allocation stages:** `limits.bytes` caps each individual buffer a call reads or allocates across four stages: (1) encoded file or source length in `readImageFile` and `decodeBrowserBitmap`; (2) decoded RGB24 output (`width * height * 3`) in header inspection, `composeRasters`, and browser decode/resize, decoded component samples (`width * height * channels`) in `JPEGDecoder.raster()`, and `4 * pixels` RGBA `getImageData` / canvas backing allocations in `readCanvasRaster` and `readBitmapRaster` (defaulting to `BROWSER_IMAGE_LIMITS`: `side: 16_384`, `pixels: 67_108_864`, `bytes: 268_435_456`); (3) concatenated compressed `IDAT` stream length in `readPNGFile`; and (4) inflated scanline byte length `need` in `PNGDecoder` and `NativePNGDecoder` (for 16-bit RGBA images, `need` exceeds `width * height * 3` and is refused when above `limits.bytes`), plus JPEG coefficient buffers capped at `2 * limits.bytes`.
- **Non-strict PNG (`strict: false`) scope:** Non-strict decoding admits Apple `CgBI` raw-deflate streams without converting BGR channels or alpha premultiplication, matching `stb_image` 2.32 default output; when `background` is supplied on a `CgBI` stream, straight-alpha blending is applied directly to those raw channel values. Because non-strict inflation reads only the required scanline prefix, the trailing RFC 1950 Adler-32 checksum is not verified on that path.
- **EXIF orientation boundary:** `JPEGDecoder` outputs pixels in the raw coded JPEG frame orientation. EXIF `APP1` orientation metadata is outside the scope of this package and is not parsed or applied.

## Tests

The test suite covers every exported codec, helper, validator, browser routine, and Node routine:

- [Core barrel exports](../tests/src/core/index.test.ts)
- [Branded image errors](../tests/src/core/errors.test.ts)
- [Core runtime validators](../tests/src/core/validators.test.ts)
- [Core header, checksum, filter, IDCT, and transform helpers](../tests/src/core/helpers.test.ts)
- [Inflate decoder](../tests/src/core/InflateDecoder.test.ts)
- [Deflate encoder](../tests/src/core/DeflateEncoder.test.ts)
- [PNG decoder](../tests/src/core/PNGDecoder.test.ts)
- [PNG encoder](../tests/src/core/PNGEncoder.test.ts)
- [JPEG decoder](../tests/src/core/JPEGDecoder.test.ts)
- [Multi-format raster decoder](../tests/src/core/RasterDecoder.test.ts)
- [Browser canvas and ImageBitmap routines](../tests/src/browser/index.test.ts)
- [Node native zlib and file routines](../tests/src/server/index.test.ts)
- [Test fixtures](../tests/setup.test.ts)
- [Distribution proof](../tests/distribution.test.ts)
- [Policy proof](../tests/policy.test.ts)
- [Workspace config proof](../tests/config.test.ts)
- [Guides parity proof](../tests/guides.test.ts)

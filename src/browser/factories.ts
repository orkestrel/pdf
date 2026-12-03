import type { PDFBlobSourceOptions } from './types.js'
import { PDFBlobSource } from './sources/PDFBlobSource.js'

/**
 * Creates a {@link PDFBlobSource} over a browser `Blob`, `File`, or OPFS file object.
 *
 * @param blob - Backing `Blob` or `File`
 * @param options - Optional slice piece size configuration
 * @returns Random-access browser PDF byte source
 *
 * @example
 * ```ts
 * const source = createPDFBlobSource(new Blob([bytes]))
 * source.size // bytes.length
 * ```
 */
export function createPDFBlobSource(blob: Blob, options?: PDFBlobSourceOptions): PDFBlobSource {
	return new PDFBlobSource(blob, options)
}

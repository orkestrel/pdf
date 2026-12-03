/**
 * Configures a {@link PDFBlobSource} over a browser `Blob`, `File`, or OPFS file handle blob.
 *
 * @example
 * ```ts
 * const options: PDFBlobSourceOptions = { piece: 1_048_576 }
 * ```
 */
export interface PDFBlobSourceOptions {
	/** Limits the maximum bytes read per `blob.slice()` call. */
	readonly piece?: number
}

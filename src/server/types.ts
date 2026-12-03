import type { PDFSourceInterface } from '@src/core'
import type { FileHandle, open } from 'node:fs/promises'

/**
 * Defines a local-file byte source that holds an open descriptor until destroyed.
 *
 * @example
 * ```ts
 * const source: PDFFileSourceInterface = await createPDFFileSource('document.pdf')
 * await source.destroy()
 * ```
 */
export interface PDFFileSourceInterface extends PDFSourceInterface {
	/** Indicates whether {@link PDFFileSourceInterface.destroy} released the file handle. */
	readonly destroyed: boolean
	/** Releases the file handle; repeated calls do nothing. */
	destroy(): Promise<void>
}

/**
 * Defines the minimal Node `FileHandle` operations required by {@link PDFFileSource}.
 *
 * @example
 * ```ts
 * const handle: PDFFileHandleInterface = await import('node:fs/promises').then((fs) => fs.open('doc.pdf', 'r'))
 * ```
 */
export type PDFFileHandleInterface = Pick<FileHandle, 'read' | 'close'>

/**
 * Configures a {@link PDFFileSource} over an already-opened Node `FileHandle`.
 *
 * @example
 * ```ts
 * const options: PDFFileSourceOptions = { size: 4096 }
 * ```
 */
export interface PDFFileSourceOptions {
	/** Holds the known byte length of the opened regular file. */
	readonly size: number
	/** Limits the maximum bytes read per positioned `FileHandle.read` call. */
	readonly piece?: number
}

/**
 * Configures opening a local file through {@link createPDFFileSource}.
 *
 * @example
 * ```ts
 * const input: PDFFileSourceInput = { piece: 65_536 }
 * ```
 */
export interface PDFFileSourceInput {
	/** Limits the maximum bytes read per positioned `FileHandle.read` call. */
	readonly piece?: number
	/** Supplies a custom `node:fs/promises` `open` implementation. */
	readonly open?: typeof open
	/** Cancels opening the file handle when aborted. */
	readonly signal?: AbortSignal
}

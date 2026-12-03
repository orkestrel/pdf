import type { PDFJob, PDFJobOutcome, PDFJobSource, PDFSourceInterface } from '@src/core'
import type { NodeWorkerOptions } from '@orkestrel/worker/server'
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

/**
 * Names where a Node job reads its PDF: a core {@link PDFJobSource}, or a local file read by position.
 *
 * @example
 * ```ts
 * const source: PDFNodeJobSource = { via: 'path', path: 'document.pdf', piece: 65_536 }
 * ```
 */
export type PDFNodeJobSource =
	| PDFJobSource
	| { readonly via: 'path'; readonly path: string; readonly piece?: number }

/**
 * Describes one PDF job a Node worker thread runs, its source a {@link PDFNodeJobSource}.
 *
 * @example
 * ```ts
 * const job: PDFNodeJob = { operation: 'text', source: { via: 'path', path: 'document.pdf' }, index: 0 }
 * ```
 */
export type PDFNodeJob = PDFJob<PDFNodeJobSource>

/**
 * Configures {@link createPDFNodeWorker}: every `createNodeWorker` option but the guards it fixes.
 *
 * @remarks
 * `script` names a module that calls {@link servePDFNodeWorker}. `grace` defaults to
 * {@link PDF_NODE_WORKER_GRACE}.
 *
 * @example
 * ```ts
 * const options: PDFNodeWorkerOptions = { script: new URL('./pdf.worker.js', import.meta.url), concurrency: 4 }
 * ```
 */
export type PDFNodeWorkerOptions = Omit<
	NodeWorkerOptions<PDFNodeJob, PDFJobOutcome>,
	'input' | 'result'
>

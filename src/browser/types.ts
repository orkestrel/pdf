import type { PDFJob, PDFJobOutcome, PDFJobSource } from '@src/core'
import type { WebWorkerOptions } from '@orkestrel/worker/browser'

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

/**
 * Names where a browser job reads its PDF: a core {@link PDFJobSource}, or a `Blob` or `File` read by slices.
 *
 * @example
 * ```ts
 * const source: PDFWebJobSource = { via: 'blob', blob: file, piece: 1_048_576 }
 * ```
 */
export type PDFWebJobSource =
	| PDFJobSource
	| { readonly via: 'blob'; readonly blob: Blob; readonly piece?: number }

/**
 * Describes one PDF job a browser Web Worker runs, its source a {@link PDFWebJobSource}.
 *
 * @example
 * ```ts
 * const job: PDFWebJob = { operation: 'text', source: { via: 'blob', blob: file }, index: 0 }
 * ```
 */
export type PDFWebJob = PDFJob<PDFWebJobSource>

/**
 * Configures {@link createPDFWebWorker}: every `createWebWorker` option but the guards and the input transfer it fixes.
 *
 * @remarks
 * `script` names a module that calls {@link servePDFWebWorker}. `grace` defaults to
 * {@link PDF_WEB_WORKER_GRACE}.
 *
 * @example
 * ```ts
 * const options: PDFWebWorkerOptions = { script: new URL('./pdf.worker.js', import.meta.url), concurrency: 2 }
 * ```
 */
export type PDFWebWorkerOptions = Omit<
	WebWorkerOptions<PDFWebJob, PDFJobOutcome>,
	'input' | 'result' | 'transfer'
>

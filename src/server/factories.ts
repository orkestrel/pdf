import type { PDFFileSourceInput } from './types.js'
import { buildPDFSourceError, checkPDFSignal, PDFError, quotePDFFaultText } from '@src/core'
import { open } from 'node:fs/promises'
import { PDFFileSource } from './sources/PDFFileSource.js'

/**
 * Opens a local PDF file handle for random-access positioned reads without loading the file into memory.
 *
 * @param path - Local filesystem path or `file:` URL
 * @param options - Optional piece size, custom `open` function, and abort signal
 * @returns Opened {@link PDFFileSource} whose {@link PDFFileSource.destroy} releases the descriptor
 * @throws {@link PDFError} With `SOURCE` when the path is unreadable or not a regular file, or `ABORT` when aborted
 *
 * @example
 * ```ts
 * const source = await createPDFFileSource('document.pdf')
 * const document = await createPDFDocument(source)
 * await source.destroy()
 * ```
 */
export async function createPDFFileSource(
	path: string | URL,
	options?: PDFFileSourceInput,
): Promise<PDFFileSource> {
	const signal = options?.signal
	checkPDFSignal(signal, 'Opening the file source')
	const opener = options?.open ?? open
	const handle = await opener(path, 'r').catch((error: unknown) => {
		throw buildPDFSourceError(
			error,
			`The file ${quotePDFFaultText(String(path))} cannot be opened.`,
			signal,
		)
	})
	try {
		checkPDFSignal(signal, 'Opening the file source')
		const stats = await handle.stat().catch((error: unknown) => {
			throw buildPDFSourceError(
				error,
				`The file ${quotePDFFaultText(String(path))} cannot be inspected.`,
				signal,
			)
		})
		checkPDFSignal(signal, 'Opening the file source')
		if (!stats.isFile()) {
			throw new PDFError(`The path ${quotePDFFaultText(String(path))} is not a regular file.`, {
				code: 'SOURCE',
				context: { path: String(path) },
			})
		}
		return new PDFFileSource(handle, {
			size: stats.size,
			...(options?.piece !== undefined ? { piece: options.piece } : {}),
		})
	} catch (error) {
		await handle.close().catch(() => undefined)
		throw error
	}
}

import * as entry from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('src browser entry', () => {
	it('exports the Blob source and the Web Worker job surface', () => {
		expect(Object.keys(entry).sort()).toStrictEqual([
			'PDFBlobSource',
			'PDF_WEB_WORKER_GRACE',
			'createPDFBlobSource',
			'createPDFWebWorker',
			'executePDFWebJob',
			'isPDFWebJob',
			'isPDFWebJobSource',
			'servePDFWebWorker',
		])
	})
})

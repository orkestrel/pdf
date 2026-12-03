import * as entry from '@src/server'
import { describe, expect, it } from 'vitest'

describe('src server entry', () => {
	it('exports the local-file source and the worker-thread job surface', () => {
		expect(Object.keys(entry).sort()).toStrictEqual([
			'PDFFileSource',
			'PDF_NODE_WORKER_GRACE',
			'createPDFFileSource',
			'createPDFNodeWorker',
			'executePDFNodeJob',
			'isPDFNodeJob',
			'isPDFNodeJobSource',
			'servePDFNodeWorker',
		])
	})
})

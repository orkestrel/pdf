import { openPDF, PDFDocument } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildSimpleBlankPDF, buildXRefStreamPDF, encodeASCIIBytes } from '../../../setup.js'

describe('PDFDocument', () => {
	it('exposes version, count, trailer, catalog, reads, and caches LRU indirect lookups', async () => {
		const doc = await openPDF(buildSimpleBlankPDF())
		expect(doc).toBeInstanceOf(PDFDocument)
		expect(doc.version).toBe('1.4')
		expect(doc.count).toBe(1)
		expect(doc.catalog.get('Type')).toStrictEqual({ category: 'name', value: 'Catalog' })
		const callsBefore = doc.reads.calls
		await doc.resolve({ category: 'ref', id: 4, generation: 0 })
		const callsAfterFirst = doc.reads.calls
		await doc.resolve({ category: 'ref', id: 4, generation: 0 })
		expect(callsAfterFirst).toBeGreaterThan(callsBefore)
		expect(doc.reads.calls).toBe(callsAfterFirst)
	})

	it('rejects out-of-range page indices and malformed indirect object cycles', async () => {
		const doc = await openPDF(buildSimpleBlankPDF())
		await expect(doc.page(-1)).rejects.toMatchObject({ code: 'FORMAT' })
		await expect(doc.page(1)).rejects.toMatchObject({ code: 'FORMAT' })

		const selfCycleLen = buildXRefStreamPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
					),
				},
				{ id: 4, body: encodeASCIIBytes('<< /Length 4 0 R >>\nstream\nabc\nendstream') },
			],
			1,
		)
		const cycleDoc = await openPDF(selfCycleLen)
		const page = await cycleDoc.page(0)
		await expect(page.contents()).rejects.toMatchObject({ code: 'CYCLE' })
	})
})

import { createPDFBlobSource, PDFBlobSource } from '@src/browser'
import { createPDFDocument } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildObjStmPDF, buildSimpleBlankPDF } from '../../../setup.js'

describe('PDFBlobSource', () => {
	it('reads bounded Blob and File slices and opens PDFs in Chromium', async () => {
		const pdf = buildSimpleBlankPDF()
		const file = new File([pdf], 'sample.pdf', { type: 'application/pdf' })
		const source = createPDFBlobSource(file, { piece: 128 })
		expect(source).toBeInstanceOf(PDFBlobSource)
		expect(source.size).toBe(pdf.length)
		expect(new TextDecoder().decode(await source.read(0, 8))).toBe('%PDF-1.4')

		const doc = await createPDFDocument(source)
		expect(doc.count).toBe(1)
		const page = await doc.page(0)
		expect(new TextDecoder().decode(await page.contents())).toContain('HELLO-PDF')

		const objStmBlob = new Blob([buildObjStmPDF()])
		const objStmDoc = await createPDFDocument(createPDFBlobSource(objStmBlob))
		const objStmPage = await objStmDoc.page(0)
		expect(objStmPage.width).toBe(400)
		expect(objStmPage.height).toBe(500)
	})

	it('rejects out-of-bounds reads with SOURCE and aborted reads with ABORT', async () => {
		const source = new PDFBlobSource(new Blob([new Uint8Array([1, 2, 3, 4])]))
		await expect(source.read(2, 5)).rejects.toMatchObject({ code: 'SOURCE' })
		await expect(source.read(0, 2, AbortSignal.abort('cancel'))).rejects.toMatchObject({
			code: 'ABORT',
		})
	})
})

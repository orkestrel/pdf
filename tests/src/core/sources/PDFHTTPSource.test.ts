import { createPDFHTTPSource, openPDF, PDFHTTPSource } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildSimpleBlankPDF, createRangeFetchStub } from '../../../setup.js'

describe('PDFHTTPSource', () => {
	it('probes bytes=0-0 for 206 Content-Range and reads PDF pages via bounded range requests', async () => {
		const pdf = buildSimpleBlankPDF()
		const source = await createPDFHTTPSource('https://example.com/sample.pdf', {
			fetch: createRangeFetchStub({ bytes: pdf }),
			piece: 128,
		})
		expect(source).toBeInstanceOf(PDFHTTPSource)
		expect(source.size).toBe(pdf.length)
		const doc = await openPDF(source)
		expect(doc.count).toBe(1)
		const page = await doc.page(0)
		expect(new TextDecoder().decode(await page.contents())).toContain('HELLO-PDF')
	})

	it('rejects 200 responses, mismatched Content-Range, short bodies, and aborted signals', async () => {
		const pdf = buildSimpleBlankPDF()
		await expect(
			createPDFHTTPSource('https://example.com/full.pdf', {
				fetch: createRangeFetchStub({ bytes: pdf, mode: 'ignore-range' }),
			}),
		).rejects.toMatchObject({ code: 'SOURCE' })

		const badRange = new PDFHTTPSource('https://example.com/bad.pdf', {
			size: pdf.length,
			fetch: createRangeFetchStub({ bytes: pdf, mode: 'bad-content-range' }),
		})
		await expect(badRange.read(0, 16)).rejects.toMatchObject({ code: 'SOURCE' })

		const shortBody = new PDFHTTPSource('https://example.com/short.pdf', {
			size: pdf.length,
			fetch: createRangeFetchStub({ bytes: pdf, mode: 'short-body' }),
		})
		await expect(shortBody.read(0, 16)).rejects.toMatchObject({ code: 'SOURCE' })

		const ok = new PDFHTTPSource('https://example.com/ok.pdf', {
			size: pdf.length,
			fetch: createRangeFetchStub({ bytes: pdf }),
		})
		await expect(ok.read(0, 8, AbortSignal.abort())).rejects.toMatchObject({ code: 'ABORT' })
	})
})

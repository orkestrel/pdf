import { createPDFDocument, createPDFHTTPSource } from '@src/core'
import { createPDFFileSource, PDFFileSource } from '@src/server'
import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildLargeMultiPagePDF, startRangeFixtureServer } from '../../../setupServer.js'

describe('PDFFileSource', () => {
	it('reads positioned ranges selectively under 10% of a large multi-page PDF and destroys cleanly', async () => {
		const scratch = createScratch({ prefix: 'pdf-file-source-' })
		const pdfPath = join(scratch.path, 'large.pdf')
		const bytes = buildLargeMultiPagePDF(50, 98_304)
		writeFileSync(pdfPath, bytes)
		const source = await createPDFFileSource(pdfPath, { piece: 8192 })
		try {
			expect(source).toBeInstanceOf(PDFFileSource)
			expect(source.size).toBe(bytes.length)
			expect(source.destroyed).toBe(false)
			const doc = await createPDFDocument(source)
			expect(doc.count).toBe(50)
			const p1 = await doc.page(0)
			const p1Text = new TextDecoder().decode(await p1.contents())
			expect(p1Text).toContain('PAGE-1-OF-50')
			const p50 = await doc.page(49)
			expect(p50.width).toBe(2400)
			expect(p50.height).toBe(3200)
			const p50Text = new TextDecoder().decode(await p50.contents())
			expect(p50Text).toContain('PAGE-50-OF-50')
			expect(doc.reads.fraction).toBeLessThanOrEqual(0.1)
		} finally {
			await source.destroy()
			expect(source.destroyed).toBe(true)
			await source.destroy()
			await expect(source.read(0, 4)).rejects.toMatchObject({ code: 'STATE' })
			scratch.destroy()
		}
	})

	it('rejects missing paths, directories, out-of-range reads, and aborted signals', async () => {
		const scratch = createScratch({ prefix: 'pdf-file-errors-' })
		try {
			await expect(createPDFFileSource(join(scratch.path, 'missing.pdf'))).rejects.toMatchObject({
				code: 'SOURCE',
			})
			await expect(createPDFFileSource(scratch.path)).rejects.toMatchObject({
				code: 'SOURCE',
			})
			const filePath = join(scratch.path, 'small.pdf')
			writeFileSync(filePath, new Uint8Array([1, 2, 3, 4]))
			const source = await createPDFFileSource(filePath)
			try {
				await expect(source.read(2, 10)).rejects.toMatchObject({ code: 'SOURCE' })
				await expect(source.read(0, 2, AbortSignal.abort())).rejects.toMatchObject({
					code: 'ABORT',
				})
			} finally {
				await source.destroy()
			}
		} finally {
			scratch.destroy()
		}
	})

	it('streams selective PDF pages over a real localhost HTTP range server', async () => {
		const pdf = buildLargeMultiPagePDF(30, 65_536)
		const server = await startRangeFixtureServer(pdf)
		try {
			const source = await createPDFHTTPSource(server.url)
			const doc = await createPDFDocument(source)
			const last = await doc.page(29)
			expect(new TextDecoder().decode(await last.contents())).toContain('PAGE-30-OF-30')
			expect(doc.reads.fraction).toBeLessThanOrEqual(0.1)
			expect(server.requests[0]).toBe('bytes=0-0')
		} finally {
			await server.close()
		}
	})
})

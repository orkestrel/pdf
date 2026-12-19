import { createPDFDocument, createPDFHTTPSource, PDFHTTPSource } from '@src/core'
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
		const doc = await createPDFDocument(source)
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

	it('refuses non-string headers and a non-function fetch, and owns a copy of the headers', async () => {
		const pdf = buildSimpleBlankPDF()
		expect(
			() =>
				new PDFHTTPSource('https://example.com/a.pdf', {
					size: pdf.length,
					headers: JSON.parse('{"retries":3}'),
				}),
		).toThrow(/headers/)
		expect(
			() =>
				new PDFHTTPSource('https://example.com/a.pdf', {
					size: pdf.length,
					fetch: JSON.parse('"not a function"'),
				}),
		).toThrow(/fetch/)
		const headers: Record<string, string> = { authorization: 'Bearer one' }
		const seen: string[] = []
		const stub = createRangeFetchStub({ bytes: pdf })
		const source = new PDFHTTPSource('https://example.com/a.pdf', {
			size: pdf.length,
			headers,
			fetch: (input, init) => {
				seen.push(new Headers(init?.headers).get('authorization') ?? '')
				return stub(input, init)
			},
		})
		headers.authorization = 'Bearer two'
		await source.read(0, 4)
		expect(seen).toStrictEqual(['Bearer one'])
	})

	it('rejects with ABORT when signal aborts before response.arrayBuffer resolves', async () => {
		const controller = new AbortController()
		const payload = new Uint8Array([37, 80, 68, 70])
		const source = new PDFHTTPSource('https://example.com/abort-body.pdf', {
			size: payload.length,
			fetch: async () => {
				const response = new Response(payload, {
					status: 206,
					headers: { 'content-range': `bytes 0-${payload.length - 1}/${payload.length}` },
				})
				Object.defineProperty(response, 'arrayBuffer', {
					value: async () => {
						controller.abort(new Error('aborted mid-body'))
						return payload.slice().buffer
					},
				})
				return response
			},
		})
		await expect(source.read(0, payload.length, controller.signal)).rejects.toMatchObject({
			code: 'ABORT',
		})
	})
})

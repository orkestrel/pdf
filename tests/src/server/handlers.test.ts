import { isPDFJobRefusal, renderPDFText } from '@src/core'
import { executePDFNodeJob, servePDFNodeWorker } from '@src/server'
import { createScratch } from '@orkestrel/test/server'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildEncryptedPDF,
	buildPDFStreamObject,
	buildSimpleBlankPDF,
	deflateZlibWeb,
	encodeASCIIBytes,
} from '../../setup.js'
import { startRangeFixtureServer } from '../../setupServer.js'

describe('executePDFNodeJob', () => {
	const bytes = buildSimpleBlankPDF()
	const scratch = createScratch({ prefix: 'pdf-node-job-' })
	const path = join(scratch.path, 'document.pdf')

	beforeEach(() => writeFileSync(path, bytes))
	afterEach(() => rmSync(path, { force: true }))
	afterAll(() => scratch.destroy())

	it('reads a local file and closes its descriptor so the file unlinks', async () => {
		const outcome = await executePDFNodeJob({
			operation: 'text',
			source: { via: 'path', path, piece: 64 },
			index: 0,
		})
		if (outcome.operation !== 'text' || 'code' in outcome) throw new Error('expected text')
		expect(renderPDFText(outcome.text)).toBe('HELLO-PDF')
		rmSync(path)
		expect(existsSync(path)).toBe(false)
	})

	it('closes the descriptor of a file it refuses and resolves the refusal', async () => {
		writeFileSync(path, buildEncryptedPDF())
		const outcome = await executePDFNodeJob({ operation: 'count', source: { via: 'path', path } })
		expect(isPDFJobRefusal(outcome)).toBe(true)
		expect(outcome).toMatchObject({ operation: 'count', code: 'ENCRYPTED' })
		rmSync(path)
		expect(existsSync(path)).toBe(false)
	})

	it('closes the descriptor of a job aborted after opening the file and rejects with ABORT', async () => {
		const controller = new AbortController()
		await expect(
			executePDFNodeJob(
				{
					operation: 'render',
					source: { via: 'path', path },
					index: 0,
					render: {
						get width(): number {
							controller.abort(new Error('stop'))
							return 64
						},
						height: 64,
					},
				},
				controller.signal,
			),
		).rejects.toMatchObject({ code: 'ABORT' })
		rmSync(path)
		expect(existsSync(path)).toBe(false)
	})

	it('rejects with ABORT before opening when the signal has already aborted', async () => {
		await expect(
			executePDFNodeJob({ operation: 'count', source: { via: 'path', path } }, AbortSignal.abort()),
		).rejects.toMatchObject({ code: 'ABORT' })
	})

	it('rejects a missing file with SOURCE rather than refusing it', async () => {
		await expect(
			executePDFNodeJob({
				operation: 'count',
				source: { via: 'path', path: join(scratch.path, 'missing.pdf') },
			}),
		).rejects.toMatchObject({ code: 'SOURCE' })
	})

	it('answers bytes and url sources through the core job source', async () => {
		await expect(
			executePDFNodeJob({ operation: 'count', source: { via: 'bytes', bytes } }),
		).resolves.toEqual({ operation: 'count', count: 1, version: '1.4' })
		const server = await startRangeFixtureServer(bytes)
		try {
			await expect(
				executePDFNodeJob({
					operation: 'profile',
					source: { via: 'url', url: server.url },
					index: 0,
				}),
			).resolves.toMatchObject({ operation: 'profile', index: 0, profile: { glyphs: 9 } })
			expect(server.requests[0]).toBe('bytes=0-0')
		} finally {
			await server.close()
		}
	})

	it('decodes FlateDecode streams via native inflate in executePDFNodeJob', async () => {
		const compressed = await deflateZlibWeb(
			encodeASCIIBytes('BT /F1 18 Tf 72 700 Td (NATIVE-NODE-JOB) Tj ET'),
		)
		const flatePdf = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '/Filter /FlateDecode', compressed),
				{ id: 5, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
			],
			1,
		)
		const outcome = await executePDFNodeJob({
			operation: 'text',
			source: { via: 'bytes', bytes: flatePdf },
			index: 0,
		})
		expect(outcome).toMatchObject({
			operation: 'text',
			index: 0,
			text: { blocks: [{ lines: ['NATIVE-NODE-JOB'] }] },
		})
	})
})

describe('servePDFNodeWorker', () => {
	it('registers nothing on the main thread', () => {
		expect(servePDFNodeWorker()).toBeUndefined()
	})
})

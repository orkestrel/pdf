import { isPDFJobOutcome, isPDFJobRefusal, renderPDFText } from '@src/core'
import { executePDFWebJob, servePDFWebWorker } from '@src/browser'
import { isRecord } from '@orkestrel/contract'
import { waitForEvent } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import {
	buildClassicPDF,
	buildEncryptedPDF,
	buildPDFStreamObject,
	buildScannedPDF,
	buildSimpleBlankPDF,
	encodeASCIIBytes,
} from '../../setup.js'
import { createInMemoryWorkerPortPair } from '../../setupBrowser.js'

describe('executePDFWebJob', () => {
	const bytes = buildSimpleBlankPDF()

	it('counts the pages of a Blob read in bounded slices', async () => {
		await expect(
			executePDFWebJob({
				operation: 'count',
				source: { via: 'blob', blob: new Blob([bytes]), piece: 32 },
			}),
		).resolves.toEqual({ operation: 'count', count: 1, version: '1.4' })
	})

	it('extracts text from a bytes source through the core job source', async () => {
		const outcome = await executePDFWebJob({
			operation: 'text',
			source: { via: 'bytes', bytes },
			index: 0,
		})
		if (outcome.operation !== 'text' || 'code' in outcome) throw new Error('expected text')
		expect(renderPDFText(outcome.text)).toBe('HELLO-PDF')
	})

	it('resolves an encrypted Blob as an ENCRYPTED refusal value', async () => {
		const outcome = await executePDFWebJob({
			operation: 'profile',
			source: { via: 'blob', blob: new Blob([buildEncryptedPDF()]) },
			index: 0,
		})
		expect(isPDFJobRefusal(outcome)).toBe(true)
		expect(outcome).toMatchObject({ operation: 'profile', code: 'ENCRYPTED' })
	})

	it('rejects with ABORT when the signal has already aborted', async () => {
		await expect(
			executePDFWebJob(
				{ operation: 'count', source: { via: 'blob', blob: new Blob([bytes]) } },
				AbortSignal.abort(),
			),
		).rejects.toMatchObject({ code: 'ABORT' })
	})

	it('rejects with the SOURCE error a source refuses at creation', async () => {
		await expect(
			executePDFWebJob({
				operation: 'count',
				source: { via: 'blob', blob: new Blob([bytes]), piece: 0 },
			}),
		).rejects.toMatchObject({ code: 'SOURCE' })
	})
})

describe('servePDFWebWorker', () => {
	it('registers nothing on the main thread when no port is given', () => {
		expect(servePDFWebWorker()).toBeUndefined()
	})

	it('answers run envelopes over a MessageChannel port with outcomes and guard failures', async () => {
		const channel = new MessageChannel()
		channel.port1.start()
		servePDFWebWorker(channel.port2)
		try {
			const rendered = waitForEvent<readonly [MessageEvent]>(
				(listener) => {
					channel.port1.addEventListener('message', listener)
					return () => channel.port1.removeEventListener('message', listener)
				},
				'the render reply',
				{ budget: 10_000 },
			)
			channel.port1.postMessage({
				id: 'reply-1',
				job: 'job-1',
				command: 'run',
				input: {
					operation: 'render',
					source: { via: 'bytes', bytes: buildSimpleBlankPDF() },
					index: 0,
					render: { width: 8, height: 8 },
				},
			})
			const [first] = await rendered
			const reply: unknown = first.data
			if (!isRecord(reply)) throw new Error('expected a reply envelope')
			expect(reply).toMatchObject({ id: 'reply-1', ok: true })
			expect(isPDFJobOutcome(reply.value)).toBe(true)
			expect(reply.value).toMatchObject({ operation: 'render', width: 8, height: 8, channels: 3 })
			const pixels: unknown = isRecord(reply.value) ? reply.value.pixels : undefined
			if (!(pixels instanceof Uint8Array)) throw new Error('expected transferred pixels')
			expect(pixels.buffer.byteLength).toBe(pixels.byteLength)

			const refused = waitForEvent<readonly [MessageEvent]>(
				(listener) => {
					channel.port1.addEventListener('message', listener)
					return () => channel.port1.removeEventListener('message', listener)
				},
				'the guard reply',
				{ budget: 10_000 },
			)
			channel.port1.postMessage({
				id: 'reply-2',
				job: 'job-2',
				command: 'run',
				input: { operation: 'merge', source: { via: 'bytes', bytes: new Uint8Array(0) } },
			})
			const [second] = await refused
			expect(second.data).toEqual({
				id: 'reply-2',
				ok: false,
				error: 'input did not satisfy input guard',
			})
		} finally {
			channel.port1.close()
			channel.port2.close()
		}
	})

	it('serves consecutive multi-page bytes and blob jobs and distinguishes distinct documents of identical length', async () => {
		const docA = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('BT /F1 12 Tf 10 100 Td (PAGE-A0) Tj ET')),
				{
					id: 5,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
					),
				},
				buildPDFStreamObject(6, '', encodeASCIIBytes('BT /F1 12 Tf 10 100 Td (PAGE-A1) Tj ET')),
				{ id: 7, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
			],
			1,
		)
		const docB = buildClassicPDF(
			[
				{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
				{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>') },
				{
					id: 3,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
					),
				},
				buildPDFStreamObject(4, '', encodeASCIIBytes('BT /F1 12 Tf 10 100 Td (PAGE-B0) Tj ET')),
				{
					id: 5,
					body: encodeASCIIBytes(
						'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
					),
				},
				buildPDFStreamObject(6, '', encodeASCIIBytes('BT /F1 12 Tf 10 100 Td (PAGE-B1) Tj ET')),
				{ id: 7, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
			],
			1,
		)
		const channel = new MessageChannel()
		channel.port1.start()
		servePDFWebWorker(channel.port2)
		try {
			const blobA = new Blob([docA])
			const blobB = new Blob([docB])
			const cases = [
				{
					id: 'a0',
					input: { operation: 'text', source: { via: 'bytes', bytes: docA }, index: 0 },
					expected: 'PAGE-A0',
				},
				{
					id: 'a1',
					input: { operation: 'text', source: { via: 'bytes', bytes: docA }, index: 1 },
					expected: 'PAGE-A1',
				},
				{
					id: 'b0',
					input: { operation: 'text', source: { via: 'bytes', bytes: docB }, index: 0 },
					expected: 'PAGE-B0',
				},
				{
					id: 'ba0',
					input: { operation: 'text', source: { via: 'blob', blob: blobA }, index: 0 },
					expected: 'PAGE-A0',
				},
				{
					id: 'bb1',
					input: { operation: 'text', source: { via: 'blob', blob: blobB }, index: 1 },
					expected: 'PAGE-B1',
				},
				{
					id: 'a0-again',
					input: { operation: 'text', source: { via: 'bytes', bytes: docA }, index: 0 },
					expected: 'PAGE-A0',
				},
			] as const
			for (const entry of cases) {
				const replyPromise = waitForEvent<readonly [MessageEvent]>(
					(listener) => {
						channel.port1.addEventListener('message', listener)
						return () => channel.port1.removeEventListener('message', listener)
					},
					entry.id,
					{ budget: 10_000 },
				)
				channel.port1.postMessage({
					id: entry.id,
					job: entry.id,
					command: 'run',
					input: entry.input,
				})
				const [event] = await replyPromise
				const reply: unknown = event.data
				if (!isRecord(reply) || reply.ok !== true || !isPDFJobOutcome(reply.value)) {
					throw new Error(`Expected successful outcome for ${entry.id}`)
				}
				if (reply.value.operation !== 'text' || 'code' in reply.value) {
					throw new Error(`Expected text outcome for ${entry.id}`)
				}
				expect(renderPDFText(reply.value.text)).toBe(entry.expected)
			}

			const scanReply = waitForEvent<readonly [MessageEvent]>(
				(listener) => {
					channel.port1.addEventListener('message', listener)
					return () => channel.port1.removeEventListener('message', listener)
				},
				'the scan reply',
				{ budget: 10_000 },
			)
			channel.port1.postMessage({
				id: 'scan-skip',
				job: 'scan-skip',
				command: 'run',
				input: {
					operation: 'scan',
					source: { via: 'bytes', bytes: buildScannedPDF() },
					index: 0,
					scan: { decoded: false },
				},
			})
			const [scanEvent] = await scanReply
			const scanEnvelope: unknown = scanEvent.data
			if (
				!isRecord(scanEnvelope) ||
				scanEnvelope.ok !== true ||
				!isPDFJobOutcome(scanEnvelope.value)
			) {
				throw new Error('Expected successful scan outcome')
			}
			if (scanEnvelope.value.operation !== 'scan' || 'code' in scanEnvelope.value) {
				throw new Error('Expected scan result')
			}
			expect(scanEnvelope.value.image?.format).toBe('jpeg')
			expect(scanEnvelope.value.image !== undefined && 'pixels' in scanEnvelope.value.image).toBe(
				false,
			)
		} finally {
			channel.port1.close()
			channel.port2.close()
		}
	})

	it('distinguishes two same-size ~20 KiB Blobs differing only around offset 5000', async () => {
		const headPad = encodeASCIIBytes(`<< /Head (${' '.repeat(4200)}) >>`)
		const tailPad = encodeASCIIBytes(`<< /Tail (${' '.repeat(16_000)}) >>`)
		const [bytesOne, bytesTwo] = ['BLOB-MID-ONE', 'BLOB-MID-TWO'].map((label) =>
			buildClassicPDF(
				[
					{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
					{ id: 2, body: encodeASCIIBytes('<< /Type /Pages /Kids [3 0 R] /Count 1 >>') },
					{
						id: 3,
						body: encodeASCIIBytes(
							'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
						),
					},
					{
						id: 4,
						body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
					},
					{ id: 5, body: headPad },
					buildPDFStreamObject(6, '', encodeASCIIBytes(`BT /F1 18 Tf 72 700 Td (${label}) Tj ET`)),
					{ id: 7, body: tailPad },
				],
				1,
			),
		)
		const firstBytes = bytesOne ?? new Uint8Array(0)
		const secondBytes = bytesTwo ?? new Uint8Array(0)
		expect(firstBytes.length).toBe(secondBytes.length)
		expect(firstBytes.subarray(0, 4096)).toStrictEqual(secondBytes.subarray(0, 4096))
		expect(firstBytes.subarray(firstBytes.length - 4096)).toStrictEqual(
			secondBytes.subarray(secondBytes.length - 4096),
		)

		const channel = new MessageChannel()
		channel.port1.start()
		channel.port2.start()
		servePDFWebWorker(channel.port2)

		try {
			const cases = [
				{
					id: 'mid-one',
					blob: new Blob([firstBytes], { type: 'application/pdf' }),
					expected: 'BLOB-MID-ONE',
				},
				{
					id: 'mid-two',
					blob: new Blob([secondBytes], { type: 'application/pdf' }),
					expected: 'BLOB-MID-TWO',
				},
			] as const
			for (const entry of cases) {
				const replyPromise = waitForEvent<readonly [MessageEvent]>(
					(listener) => {
						channel.port1.addEventListener('message', listener)
						return () => channel.port1.removeEventListener('message', listener)
					},
					entry.id,
					{ budget: 10_000 },
				)
				channel.port1.postMessage({
					id: entry.id,
					job: entry.id,
					command: 'run',
					input: { operation: 'text', source: { via: 'blob', blob: entry.blob }, index: 0 },
				})
				const [event] = await replyPromise
				expect(event.data).toMatchObject({
					ok: true,
					value: {
						operation: 'text',
						index: 0,
						text: { blocks: [{ lines: [entry.expected] }] },
					},
				})
			}
		} finally {
			channel.port1.close()
			channel.port2.close()
		}
	})

	it('stops before keying or hashing a Blob when aborted mid-arrayBuffer', async () => {
		const { client, server } = createInMemoryWorkerPortPair()
		servePDFWebWorker(server)
		const pdfBytes = buildSimpleBlankPDF()
		const blob = new Blob([pdfBytes], { type: 'application/pdf' })
		const stats = { typeReads: 0 }
		Object.defineProperty(blob, 'type', {
			get() {
				stats.typeReads += 1
				return 'application/pdf'
			},
		})
		Object.defineProperty(blob, 'arrayBuffer', {
			value: async () => {
				client.postMessage({ id: 'abort-blob-1', command: 'abort' })
				await new Promise((resolve) => setTimeout(resolve, 0))
				return pdfBytes.slice().buffer
			},
		})
		const replyPromise = waitForEvent<readonly [MessageEvent]>(
			(listener) => {
				client.addEventListener('message', listener)
				return () => client.removeEventListener('message', listener)
			},
			'the aborted blob reply',
			{ budget: 10_000 },
		)
		client.postMessage({
			id: 'abort-blob-1',
			job: 'job-abort-blob-1',
			command: 'run',
			input: { operation: 'count', source: { via: 'blob', blob } },
		})
		const [event] = await replyPromise
		expect(event.data).toMatchObject({ id: 'abort-blob-1', ok: false })
		expect(stats.typeReads).toBe(0)
	})
})

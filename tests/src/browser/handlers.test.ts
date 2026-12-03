import { isPDFJobOutcome, isPDFJobRefusal, renderPDFText } from '@src/core'
import { executePDFWebJob, servePDFWebWorker } from '@src/browser'
import { isRecord } from '@orkestrel/contract'
import { waitForEvent } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { buildEncryptedPDF, buildSimpleBlankPDF } from '../../setup.js'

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
})

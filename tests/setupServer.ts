import type { Server } from 'node:http'
import type { TLACase } from '@orkestrel/test'
import type { PDFFileHandleInterface } from '@src/server'
import type { PDFFixtureObject } from './setup.js'
import { resolveRoot } from '@orkestrel/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { buildClassicPDF, buildPDFStreamObject, encodeASCIIBytes } from './setup.js'

/** Resolves the repository root from this setup module. */
export const PDF_WORKSPACE_ROOT = fileURLToPath(resolveRoot(import.meta))

/** Locates the directory holding tracked bounded TLA-ts concurrency specifications. */
export const PDF_TLA_DIRECTORY = join(PDF_WORKSPACE_ROOT, 'tests', 'fixtures', 'tla')

/** Lists every tracked TLA-ts specification with its invariants, state budget, and negative controls. */
export const PDF_TLA_CASES: readonly TLACase[] = Object.freeze([
	Object.freeze({
		name: 'pdfDocumentCache',
		subjects: Object.freeze(['src/core/documents/PDFDocumentCache.ts']),
		deadlock: false,
		invariants: Object.freeze(['noInsertAfterConcurrentEvict', 'noDuplicateOpenerAfterFailure']),
		states: 48,
		controls: Object.freeze([
			Object.freeze({
				target: 'noInsertAfterConcurrentEvict',
				from: "if (state.evicted === 'yes') {\n\t\tstate.opener = 'skipped'\n\t\tstate.active = 'none'\n\t\treturn\n\t}",
				to: '',
			}),
			Object.freeze({
				target: 'noDuplicateOpenerAfterFailure',
				from: "if (state.opener !== 'failed' || state.waiter3 !== 'waiting') return\n\tif (state.active !== 'none') {\n\t\tstate.waiter3 = 'joined'\n\t\treturn\n\t}",
				to: "if (state.opener !== 'failed' || state.waiter3 !== 'waiting') return\n\tif (state.active === 'w1') {\n\t\tstate.waiter3 = 'joined'\n\t\treturn\n\t}",
			}),
		]),
	}),
	Object.freeze({
		name: 'pdfFileSourceLifecycle',
		subjects: Object.freeze(['src/server/sources/PDFFileSource.ts']),
		deadlock: false,
		invariants: Object.freeze(['noCacheInsertAfterDestroy', 'noHandleReadAfterDestroy']),
		states: 12,
		controls: Object.freeze([
			Object.freeze({
				target: 'noCacheInsertAfterDestroy',
				from: "if (state.phase !== 'reading') return\n\tif (state.destroyed === 'yes') return\n\tstate.phase = 'cached'",
				to: "if (state.phase !== 'reading') return\n\tstate.phase = 'cached'",
			}),
			Object.freeze({
				target: 'noHandleReadAfterDestroy',
				from: "if (state.phase !== 'reading') return\n\tif (state.destroyed === 'yes') return\n\tstate.phase = 'piece2'",
				to: "if (state.phase !== 'reading') return\n\tstate.phase = 'piece2'",
			}),
		]),
	}),
	Object.freeze({
		name: 'pdfReadAbort',
		subjects: Object.freeze(['src/core/helpers.ts', 'src/browser/handlers.ts']),
		deadlock: false,
		invariants: Object.freeze(['noHashAfterAbort', 'noReturnAfterAbort']),
		states: 12,
		controls: Object.freeze([
			Object.freeze({
				target: 'noHashAfterAbort',
				from: "if (state.phase !== 'reading') return\n\tif (state.aborted === 'yes') return\n\tstate.phase = 'hashed'",
				to: "if (state.phase !== 'reading') return\n\tstate.phase = 'hashed'",
			}),
			Object.freeze({
				target: 'noReturnAfterAbort',
				from: "if (state.phase !== 'reading') return\n\tif (state.aborted === 'yes') return\n\tstate.phase = 'returned'",
				to: "if (state.phase !== 'reading') return\n\tstate.phase = 'returned'",
			}),
		]),
	}),
])

export interface RangeFixtureServer {
	readonly url: string
	readonly requests: readonly string[]
	close(): Promise<void>
}

export function buildLargeMultiPagePDF(
	pageCount = 40,
	payloadBytes = 32_768,
): Uint8Array<ArrayBuffer> {
	const filler = new Uint8Array(payloadBytes)
	const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+/'
	let rng = 0x13572468
	for (let i = 0; i < filler.length; i += 1) {
		rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
		filler[i] = alphabet.charCodeAt((rng >>> 26) & 63)
	}
	const fillerText = new TextDecoder().decode(filler)
	const objects: PDFFixtureObject[] = [
		{ id: 1, body: encodeASCIIBytes('<< /Type /Catalog /Pages 2 0 R >>') },
		{ id: 3, body: encodeASCIIBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') },
	]
	const kids: string[] = []
	let nextId = 4
	for (let page = 1; page <= pageCount; page += 1) {
		const pageId = nextId
		const contentId = nextId + 1
		nextId += 2
		kids.push(`${pageId} 0 R`)
		const w = page === pageCount ? 2400 : 612
		const h = page === pageCount ? 3200 : 792
		const compressed = deflateSync(
			encodeASCIIBytes(
				`BT\n/F1 18 Tf\n72 700 Td\n(PAGE-${page}-OF-${pageCount}) Tj\nET\n% ${fillerText}\n`,
			),
		)
		objects.push({
			id: pageId,
			body: encodeASCIIBytes(
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
			),
		})
		objects.push(buildPDFStreamObject(contentId, '/Filter /FlateDecode', compressed))
	}
	objects.splice(1, 0, {
		id: 2,
		body: encodeASCIIBytes(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`),
	})
	objects.sort((a, b) => a.id - b.id)
	return buildClassicPDF(objects, 1)
}

export async function startRangeFixtureServer(bytes: Uint8Array): Promise<RangeFixtureServer> {
	const requests: string[] = []
	const server: Server = createServer((req, res) => {
		const rangeHeader = req.headers.range
		requests.push(typeof rangeHeader === 'string' ? rangeHeader : 'NO_RANGE')
		if (typeof rangeHeader !== 'string') {
			res.writeHead(200, { 'content-length': String(bytes.length) })
			res.end(bytes)
			return
		}
		const match = /^bytes=(\d+)-(\d+)$/iu.exec(rangeHeader)
		if (match === null) {
			res.writeHead(416)
			res.end()
			return
		}
		const first = Number(match[1])
		const last = Math.min(bytes.length - 1, Number(match[2]))
		if (first > last || first >= bytes.length) {
			res.writeHead(416)
			res.end()
			return
		}
		const slice = bytes.subarray(first, last + 1)
		res.writeHead(206, {
			'content-range': `bytes ${first}-${last}/${bytes.length}`,
			'content-length': String(slice.length),
		})
		res.end(slice)
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const address = server.address()
	if (address === null || typeof address === 'string') {
		server.close()
		throw new Error('Failed to bind local range fixture server.')
	}
	return {
		url: `http://127.0.0.1:${address.port}/fixture.pdf`,
		requests,
		async close(): Promise<void> {
			await new Promise<void>((resolve, reject) => {
				server.close((err) => (err ? reject(err) : resolve()))
			})
		},
	}
}

function createShortReader(
	target: PDFFileHandleInterface,
	maxBytes: number,
	onRead?: (position: number) => void,
) {
	return (
		buffer: NodeJS.ArrayBufferView,
		offset?: number | null,
		length?: number | null,
		position?: number | null,
	) => {
		if (typeof position === 'number') onRead?.(position)
		const capped = typeof length === 'number' ? Math.min(length, maxBytes) : length
		return target.read(buffer, offset, capped, position)
	}
}

export function wrapShortReadHandle(
	handle: PDFFileHandleInterface,
	maxBytes: number,
	onRead?: (position: number) => void,
): PDFFileHandleInterface {
	const reader = createShortReader(handle, maxBytes, onRead)
	return new Proxy(handle, {
		get(target, property, receiver): unknown {
			return property === 'read' ? reader : Reflect.get(target, property, receiver)
		},
	})
}

export interface FileHandleHooks {
	readonly beforeRead?: (position: number, callIndex: number) => void | Promise<void>
	readonly afterRead?: (position: number, callIndex: number) => void | Promise<void>
	readonly beforeClose?: () => void | Promise<void>
}

function createHookedReader(
	target: PDFFileHandleInterface,
	hooks: FileHandleHooks,
	counter: { reads: number },
) {
	return async (
		buffer: NodeJS.ArrayBufferView,
		offset?: number | null,
		length?: number | null,
		position?: number | null,
	) => {
		counter.reads += 1
		const callIndex = counter.reads
		const pos = typeof position === 'number' ? position : 0
		await hooks.beforeRead?.(pos, callIndex)
		const result = await target.read(buffer, offset, length, position)
		await hooks.afterRead?.(pos, callIndex)
		return result
	}
}

function createHookedCloser(target: PDFFileHandleInterface, hooks: FileHandleHooks) {
	return async () => {
		await hooks.beforeClose?.()
		return target.close()
	}
}

export function createHookedFileHandle(
	handle: PDFFileHandleInterface,
	hooks: FileHandleHooks,
): PDFFileHandleInterface {
	const counter = { reads: 0 }
	const read = createHookedReader(handle, hooks, counter)
	const close = createHookedCloser(handle, hooks)
	return new Proxy(handle, {
		get(target, property, receiver): unknown {
			if (property === 'read') return read
			if (property === 'close') return close
			return Reflect.get(target, property, receiver)
		},
	})
}

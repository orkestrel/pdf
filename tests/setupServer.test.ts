import type { TLACase } from '@orkestrel/test'
import * as tla from 'tla'
import { renderTLAFindings } from '@orkestrel/test'
import { listTLASpecs, readTLASpec, scanTLA, scanTLACitations } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import {
	buildLargeMultiPagePDF,
	PDF_TLA_CASES,
	PDF_TLA_DIRECTORY,
	PDF_WORKSPACE_ROOT,
	startRangeFixtureServer,
} from './setupServer.js'

describe('server test setup helpers', () => {
	it('builds a multi-page large PDF and serves byte ranges over localhost', async () => {
		const pdf = buildLargeMultiPagePDF(5, 4096)
		const server = await startRangeFixtureServer(pdf)
		try {
			const response = await fetch(server.url, { headers: { range: 'bytes=0-7' } })
			expect(response.status).toBe(206)
			expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('%PDF-1.4')
			expect(server.requests).toStrictEqual(['bytes=0-7'])
		} finally {
			await server.close()
		}
	})
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with PDF_TLA_CASES', () => {
		const names = PDF_TLA_CASES.map((entry: TLACase) => entry.name)
		expect(listTLASpecs(PDF_TLA_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(PDF_TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(PDF_TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(PDF_WORKSPACE_ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
			expect(result.tier).toBe('native')
		},
	)
})

import {
	createPDFMemorySource,
	isPDFNonNegativeInteger,
	isPDFArray,
	isPDFBox,
	isPDFByteArray,
	isPDFDict,
	isPDFHeaderRecord,
	isPDFJob,
	isPDFJobOutcome,
	isPDFJobRefusal,
	isPDFJobResult,
	isPDFJobSource,
	isPDFName,
	isPDFObject,
	isPDFPageProfile,
	isPDFPositiveNumber,
	isPDFScannedImage,
	isPDFTextPage,
	isPDFRef,
	isPDFSource,
	isPDFStream,
	isPDFPositiveInteger,
} from '@src/core'
import { isString } from '@orkestrel/contract'
import { describe, expect, it } from 'vitest'

describe('core PDF validators', () => {
	it('validates positive finite numbers and refuses zero, negatives, infinities, and non-numbers', () => {
		expect(isPDFPositiveNumber(0.5)).toBe(true)
		expect(isPDFPositiveNumber(0)).toBe(false)
		expect(isPDFPositiveNumber(-2)).toBe(false)
		expect(isPDFPositiveNumber(Number.POSITIVE_INFINITY)).toBe(false)
		expect(isPDFPositiveNumber(Number.NaN)).toBe(false)
		expect(isPDFPositiveNumber('1')).toBe(false)
	})

	it('validates a header record of string values and refuses non-string values and non-records', () => {
		expect(isPDFHeaderRecord({})).toBe(true)
		expect(isPDFHeaderRecord({ authorization: 'Bearer token' })).toBe(true)
		expect(isPDFHeaderRecord({ retries: 3 })).toBe(false)
		expect(isPDFHeaderRecord(['a'])).toBe(false)
		expect(isPDFHeaderRecord(null)).toBe(false)
		expect(isPDFHeaderRecord('authorization')).toBe(false)
	})

	it('validates integer bounds cleanly', () => {
		expect(isPDFNonNegativeInteger(0)).toBe(true)
		expect(isPDFNonNegativeInteger(-1)).toBe(false)
		expect(isPDFNonNegativeInteger(1.5)).toBe(false)
		expect(isPDFPositiveInteger(1)).toBe(true)
		expect(isPDFPositiveInteger(0)).toBe(false)
	})

	it('validates PDF sources, names, refs, dicts, streams, boxes, and objects', () => {
		const mem = createPDFMemorySource(new Uint8Array([1, 2, 3]))
		expect(isPDFSource(mem)).toBe(true)
		expect(isPDFSource(new Uint8Array(3))).toBe(false)
		expect(isPDFName({ category: 'name', value: 'Page' })).toBe(true)
		expect(isPDFName('Page')).toBe(false)
		expect(isPDFRef({ category: 'ref', id: 2, generation: 0 })).toBe(true)
		expect(isPDFRef({ category: 'ref', id: -1, generation: 0 })).toBe(false)
		const dict = new Map([['Count', 1]])
		expect(isPDFDict(dict)).toBe(true)
		expect(isPDFDict({})).toBe(false)
		const stream = { category: 'stream', dictionary: dict, raw: new Uint8Array(2) }
		expect(isPDFStream(stream)).toBe(true)
		expect(isPDFArray([1, 2])).toBe(true)
		expect(isPDFBox([0, 0, 612, 792])).toBe(true)
		expect(isPDFBox([0, 0, Number.NaN, 792])).toBe(false)
		expect(isPDFObject(stream)).toBe(true)
		expect(isPDFObject(undefined)).toBe(false)
	})
})

describe('core PDF job validators', () => {
	const bytes = new Uint8Array(4)
	const text = { index: 0, width: 612, height: 792, blocks: [], glyphs: 0, unmapped: 0 }
	const profile = { glyphs: 9, unmapped: 0, hidden: 0, images: 0, paths: 0, coverage: 0 }

	it('accepts byte arrays over an ArrayBuffer and refuses shared buffers and other views', () => {
		expect(isPDFByteArray(bytes)).toBe(true)
		expect(isPDFByteArray(bytes.subarray(1))).toBe(true)
		expect(isPDFByteArray(new Uint8Array(new SharedArrayBuffer(4)))).toBe(false)
		expect(isPDFByteArray(new Int8Array(4))).toBe(false)
		expect(isPDFByteArray([1, 2])).toBe(false)
	})

	it('accepts both scanned image encodings and refuses a JPEG image without its bytes', () => {
		const pixels = new Uint8Array(3)
		expect(isPDFScannedImage({ encoding: 'decoded', width: 1, height: 1, pixels })).toBe(true)
		expect(isPDFScannedImage({ encoding: 'jpeg', width: 1, height: 1, pixels, jpeg: bytes })).toBe(
			true,
		)
		expect(isPDFScannedImage({ encoding: 'jpeg', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ encoding: 'png', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ encoding: 'decoded', width: 0, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ encoding: 'decoded', width: 1, height: 1, pixels: [0] })).toBe(false)
	})

	it('accepts a text page and refuses malformed blocks and counts', () => {
		expect(isPDFTextPage(text)).toBe(true)
		expect(
			isPDFTextPage({ ...text, blocks: [{ box: [0, 0, 10, 10], lines: ['Invoice', 'Total'] }] }),
		).toBe(true)
		expect(isPDFTextPage({ ...text, blocks: [{ lines: [] }] })).toBe(false)
		expect(isPDFTextPage({ ...text, blocks: [{ box: [0, 0, 10, 10], lines: [1] }] })).toBe(false)
		expect(isPDFTextPage({ ...text, glyphs: -1 })).toBe(false)
		expect(isPDFTextPage({ ...text, width: 0 })).toBe(false)
	})

	it('accepts a page profile and refuses a coverage outside 0 through 1', () => {
		expect(isPDFPageProfile(profile)).toBe(true)
		expect(isPDFPageProfile({ ...profile, coverage: 1 })).toBe(true)
		expect(isPDFPageProfile({ ...profile, coverage: 1.5 })).toBe(false)
		expect(isPDFPageProfile({ ...profile, coverage: -0.1 })).toBe(false)
		expect(isPDFPageProfile({ ...profile, coverage: Number.NaN })).toBe(false)
		expect(isPDFPageProfile({ ...profile, images: 0.5 })).toBe(false)
	})

	it('accepts bytes and url job sources and refuses malformed options', () => {
		expect(isPDFJobSource({ via: 'bytes', bytes })).toBe(true)
		expect(isPDFJobSource({ via: 'url', url: 'https://example.com/a.pdf' })).toBe(true)
		expect(
			isPDFJobSource({
				via: 'url',
				url: 'https://example.com/a.pdf',
				headers: { authorization: 'Bearer token' },
				piece: 4096,
			}),
		).toBe(true)
		expect(isPDFJobSource({ via: 'bytes', bytes: [1, 2] })).toBe(false)
		expect(isPDFJobSource({ via: 'bytes', bytes: new Uint8Array(new SharedArrayBuffer(4)) })).toBe(
			false,
		)
		expect(isPDFJobSource({ via: 'url', url: '' })).toBe(false)
		expect(isPDFJobSource({ via: 'url', url: 'https://a', headers: { retries: 3 } })).toBe(false)
		expect(isPDFJobSource({ via: 'url', url: 'https://a', piece: 0 })).toBe(false)
		expect(isPDFJobSource({ via: 'path', path: 'document.pdf' })).toBe(false)
		expect(isPDFJobSource(null)).toBe(false)
	})

	it('accepts every operation with its fields and refuses a missing index or a bad option', () => {
		const source = { via: 'bytes', bytes }
		expect(isPDFJob({ operation: 'count', source })).toBe(true)
		expect(isPDFJob({ operation: 'render', source, index: 0, render: { width: 64 } })).toBe(true)
		expect(isPDFJob({ operation: 'png', source, index: 2 })).toBe(true)
		expect(isPDFJob({ operation: 'scan', source, index: 0, limits: { extent: 100 } })).toBe(true)
		expect(isPDFJob({ operation: 'profile', source, index: 0 })).toBe(true)
		expect(isPDFJob({ operation: 'text', source, index: 0, layout: { gutter: 2 } })).toBe(true)
		expect(isPDFJob({ operation: 'text', source })).toBe(false)
		expect(isPDFJob({ operation: 'png', source, index: -1 })).toBe(false)
		expect(isPDFJob({ operation: 'png', source, index: 0, render: 'dense' })).toBe(false)
		expect(isPDFJob({ operation: 'text', source, index: 0, layout: [] })).toBe(false)
		expect(isPDFJob({ operation: 'count', source, limits: 5 })).toBe(false)
		expect(isPDFJob({ operation: 'merge', source, index: 0 })).toBe(false)
		expect(isPDFJob({ operation: 'count', source: { via: 'path', path: 'a.pdf' } })).toBe(false)
	})

	it('applies a source guard in place of the default and contains a throwing guard', () => {
		expect(isPDFJob({ operation: 'count', source: 'document.pdf' }, isString)).toBe(true)
		expect(isPDFJob({ operation: 'count', source: { via: 'bytes', bytes } }, isString)).toBe(false)
		expect(
			isPDFJob({ operation: 'count', source: {} }, (value: unknown): value is never => {
				throw new Error(`hostile guard over ${String(value)}`)
			}),
		).toBe(false)
	})

	it('accepts a refusal value and refuses an ABORT or SOURCE code', () => {
		expect(isPDFJobRefusal({ operation: 'text', code: 'ENCRYPTED', message: 'Encrypted.' })).toBe(
			true,
		)
		expect(isPDFJobRefusal({ operation: 'text', code: 'ABORT', message: 'Aborted.' })).toBe(false)
		expect(isPDFJobRefusal({ operation: 'text', code: 'SOURCE', message: 'Gone.' })).toBe(false)
		expect(isPDFJobRefusal({ operation: 'merge', code: 'FORMAT', message: 'Bad.' })).toBe(false)
		expect(isPDFJobRefusal({ operation: 'text', code: 'FORMAT' })).toBe(false)
	})

	it('accepts every result shape and refuses a record that carries a code', () => {
		const pixels = new Uint8Array(2 * 2 * 3)
		expect(isPDFJobResult({ operation: 'count', count: 1, version: '1.4' })).toBe(true)
		expect(
			isPDFJobResult({
				operation: 'render',
				index: 0,
				width: 2,
				height: 2,
				channels: 3,
				pixels,
				peak: 12,
			}),
		).toBe(true)
		expect(isPDFJobResult({ operation: 'png', index: 0, width: 2, height: 2, png: bytes })).toBe(
			true,
		)
		expect(isPDFJobResult({ operation: 'scan', index: 0, image: undefined })).toBe(true)
		expect(
			isPDFJobResult({
				operation: 'scan',
				index: 0,
				image: { encoding: 'decoded', width: 2, height: 2, pixels },
			}),
		).toBe(true)
		expect(isPDFJobResult({ operation: 'text', text })).toBe(true)
		expect(isPDFJobResult({ operation: 'profile', index: 0, profile })).toBe(true)
		expect(isPDFJobResult({ operation: 'count', count: 1, version: '1.4', code: 'FORMAT' })).toBe(
			false,
		)
		expect(
			isPDFJobResult({
				operation: 'render',
				index: 0,
				width: 2,
				height: 2,
				channels: 3,
				pixels: new Uint8Array(5),
				peak: 12,
			}),
		).toBe(false)
		expect(isPDFJobResult({ operation: 'scan', index: 0, image: { encoding: 'jpeg' } })).toBe(false)
		expect(isPDFJobResult({ operation: 'profile', index: 0, profile: {} })).toBe(false)
		expect(isPDFJobResult({ operation: 'png', width: 2, height: 2, png: bytes })).toBe(false)
		expect(isPDFJobResult({ operation: 'text', text: {} })).toBe(false)
	})

	it('accepts a result or a refusal as an outcome and nothing else', () => {
		expect(isPDFJobOutcome({ operation: 'count', count: 1, version: '1.4' })).toBe(true)
		expect(isPDFJobOutcome({ operation: 'count', code: 'CYCLE', message: 'Cycle.' })).toBe(true)
		expect(isPDFJobOutcome({ operation: 'count' })).toBe(false)
		expect(isPDFJobOutcome('count')).toBe(false)
	})

	it.for([
		['isPDFByteArray', isPDFByteArray],
		['isPDFScannedImage', isPDFScannedImage],
		['isPDFTextPage', isPDFTextPage],
		['isPDFPageProfile', isPDFPageProfile],
		['isPDFJobSource', isPDFJobSource],
		['isPDFJob', isPDFJob],
		['isPDFJobRefusal', isPDFJobRefusal],
		['isPDFJobResult', isPDFJobResult],
		['isPDFJobOutcome', isPDFJobOutcome],
	] as const)('returns false for hostile getters and revoked proxies in %s', ([, guard]) => {
		const revoked = Proxy.revocable({}, {})
		revoked.revoke()
		const hostile = new Proxy(
			{},
			{
				get: () => {
					throw new Error('hostile getter')
				},
				has: () => {
					throw new Error('hostile has')
				},
			},
		)
		expect(guard(hostile)).toBe(false)
		expect(guard(revoked.proxy)).toBe(false)
		expect(
			guard({
				operation: 'count',
				get source(): unknown {
					throw new Error('hostile source')
				},
			}),
		).toBe(false)
	})
})

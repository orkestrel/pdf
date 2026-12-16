import {
	createPDFInMemorySource,
	PDF_OBJECT_DEPTH_LIMIT,
	isPDFBox,
	isPDFByteArray,
	isPDFDictionary,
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
	isPDFScanResult,
	isPDFScannedImage,
	isPDFScannedJPEG,
	isPDFTextPage,
	isPDFReference,
	isPDFSource,
	isPDFStream,
	isPDFPositiveInteger,
	isPDFStreamLimits,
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

	it('validates positive integers cleanly', () => {
		expect(isPDFPositiveInteger(1)).toBe(true)
		expect(isPDFPositiveInteger(0)).toBe(false)
		expect(isPDFPositiveInteger(1.5)).toBe(false)
	})

	it('validates PDF sources, names, references, dictionaries, streams, boxes, and objects', () => {
		const mem = createPDFInMemorySource(new Uint8Array([1, 2, 3]))
		expect(isPDFSource(mem)).toBe(true)
		expect(isPDFSource(new Uint8Array(3))).toBe(false)
		expect(isPDFSource({ size: -1, read: () => undefined })).toBe(false)
		expect(isPDFName({ category: 'name', value: 'Page' })).toBe(true)
		expect(isPDFName('Page')).toBe(false)
		expect(isPDFReference({ category: 'reference', id: 2, generation: 0 })).toBe(true)
		expect(isPDFReference({ category: 'reference', id: -1, generation: 0 })).toBe(false)
		expect(isPDFReference({ category: 'ref', id: 2, generation: 0 })).toBe(false)
		const dictionary = new Map([['Count', 1]])
		expect(isPDFDictionary(dictionary)).toBe(true)
		expect(isPDFDictionary({})).toBe(false)
		expect(isPDFDictionary(new Map([[1, 1]]))).toBe(false)
		const stream = { category: 'stream', dictionary, raw: new Uint8Array(2) }
		expect(isPDFStream(stream)).toBe(true)
		expect(isPDFBox([0, 0, 612, 792])).toBe(true)
		expect(isPDFBox([0, 0, Number.NaN, 792])).toBe(false)
		expect(isPDFObject(stream)).toBe(true)
		expect(isPDFObject(undefined)).toBe(false)
	})

	it('accepts nesting up to the object depth limit and refuses one level past it', () => {
		const deepest = Array.from({ length: PDF_OBJECT_DEPTH_LIMIT }).reduce<unknown>(
			(inner) => [inner],
			1,
		)
		expect(isPDFObject(deepest)).toBe(true)
		expect(isPDFObject([deepest])).toBe(false)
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

	it('accepts both scanned image formats, un-decoded JPEGs, and scan results strictly', () => {
		const pixels = new Uint8Array(3)
		expect(isPDFScannedImage({ format: 'raw', width: 1, height: 1, pixels })).toBe(true)
		expect(isPDFScannedImage({ format: 'jpeg', width: 1, height: 1, pixels, jpeg: bytes })).toBe(
			true,
		)
		expect(isPDFScannedImage({ format: 'jpeg', width: 1, height: 1, jpeg: bytes })).toBe(false)
		expect(isPDFScannedImage({ format: 'jpeg', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ format: 'png', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ encoding: 'raw', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ format: 'raw', width: 0, height: 1, pixels })).toBe(false)
		expect(isPDFScannedImage({ format: 'raw', width: 1, height: 1, pixels: [0] })).toBe(false)

		expect(isPDFScannedJPEG({ format: 'jpeg', width: 1, height: 1, jpeg: bytes })).toBe(true)
		expect(isPDFScannedJPEG({ format: 'raw', width: 1, height: 1, pixels })).toBe(false)
		expect(isPDFScannedJPEG({ format: 'jpeg', width: 0, height: 1, jpeg: bytes })).toBe(false)
		expect(isPDFScannedJPEG({ format: 'jpeg', width: 1, height: 1, jpeg: [1] })).toBe(false)

		expect(isPDFScanResult({ format: 'jpeg', width: 1, height: 1, jpeg: bytes })).toBe(true)
		expect(isPDFScanResult({ format: 'jpeg', width: 1, height: 1, pixels, jpeg: bytes })).toBe(true)
		expect(isPDFScanResult({ format: 'raw', width: 1, height: 1, pixels })).toBe(true)
		expect(isPDFScanResult({ format: 'jpeg', width: 1, height: 1, pixels })).toBe(false)
		expect(
			isPDFScanResult({ format: 'jpeg', width: 1, height: 1, jpeg: bytes, pixels: 'bad' }),
		).toBe(false)
	})

	it('accepts a text page and refuses malformed blocks and counts', () => {
		expect(isPDFTextPage(text)).toBe(true)
		expect(
			isPDFTextPage({ ...text, blocks: [{ box: [0, 0, 10, 10], lines: ['Invoice', 'Total'] }] }),
		).toBe(true)
		const structured = structuredClone({
			...text,
			blocks: [
				{
					box: [0, 0, 100, 40],
					lines: ['Item  Qty', 'Pen   2'],
					rows: [
						['Item', 'Qty'],
						['Pen', '2'],
					],
				},
				{ box: [5, 10, 15, 90], lines: ['Banner'], rotate: 90 },
			],
		})
		expect(isPDFTextPage(structured)).toBe(true)
		expect(isPDFTextPage({ ...text, blocks: [{ lines: [] }] })).toBe(false)
		expect(isPDFTextPage({ ...text, blocks: [{ box: [0, 0, 10, 10], lines: [1] }] })).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [{ box: [0, 0, 10, 10], lines: ['Banner'], rotate: 45 }],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [{ box: [0, 0, 10, 10], lines: ['Banner'], rotate: 0 }],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [{ box: [0, 0, 10, 10], lines: ['Banner'], rotate: '90' }],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [{ box: [0, 0, 10, 10], lines: ['A  B'], rows: [['A', 'B']] }],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [{ box: [0, 0, 10, 10], lines: ['A', '1'], rows: [['A'], ['1']] }],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [
					{
						box: [0, 0, 10, 10],
						lines: ['A  B', '1'],
						rows: [['A', 'B'], ['1']],
					},
				],
			}),
		).toBe(false)
		expect(
			isPDFTextPage({
				...text,
				blocks: [
					{
						box: [0, 0, 10, 10],
						lines: ['A  1', '2  3'],
						rows: [
							['A', 1],
							['2', '3'],
						],
					},
				],
			}),
		).toBe(false)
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
		expect(isPDFJob({ operation: 'scan', source, index: 0, scan: {} })).toBe(true)
		expect(isPDFJob({ operation: 'scan', source, index: 0, scan: { decoded: false } })).toBe(true)
		expect(isPDFJob({ operation: 'scan', source, index: 0, scan: { decoded: true } })).toBe(true)
		expect(isPDFJob({ operation: 'profile', source, index: 0 })).toBe(true)
		expect(isPDFJob({ operation: 'text', source, index: 0, layout: { gutter: 2 } })).toBe(true)
		expect(isPDFJob({ operation: 'text', source })).toBe(false)
		expect(isPDFJob({ operation: 'png', source, index: -1 })).toBe(false)
		expect(isPDFJob({ operation: 'png', source, index: 0, render: 'dense' })).toBe(false)
		expect(isPDFJob({ operation: 'scan', source, index: 0, scan: 'fast' })).toBe(false)
		expect(isPDFJob({ operation: 'scan', source, index: 0, scan: { decoded: 'no' } })).toBe(false)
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
				throw new Error(`throwing guard over ${String(value)}`)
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
				image: { format: 'jpeg', width: 2, height: 2, jpeg: bytes },
			}),
		).toBe(true)
		expect(
			isPDFJobResult({
				operation: 'scan',
				index: 0,
				image: { format: 'raw', width: 2, height: 2, pixels },
			}),
		).toBe(true)
		expect(isPDFJobResult({ operation: 'text', index: 0, text })).toBe(true)
		expect(isPDFJobResult({ operation: 'text', text })).toBe(false)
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
		expect(isPDFJobResult({ operation: 'scan', index: 0, image: { format: 'jpeg' } })).toBe(false)
		expect(isPDFJobResult({ operation: 'profile', index: 0, profile: {} })).toBe(false)
		expect(isPDFJobResult({ operation: 'png', width: 2, height: 2, png: bytes })).toBe(false)
		expect(isPDFJobResult({ operation: 'text', index: 0, text: {} })).toBe(false)
	})

	it('accepts a result or a refusal as an outcome and nothing else', () => {
		expect(isPDFJobOutcome({ operation: 'count', count: 1, version: '1.4' })).toBe(true)
		expect(isPDFJobOutcome({ operation: 'count', code: 'CYCLE', message: 'Cycle.' })).toBe(true)
		expect(isPDFJobOutcome({ operation: 'count' })).toBe(false)
		expect(isPDFJobOutcome('count')).toBe(false)
	})

	it.for([
		['isPDFPositiveInteger', isPDFPositiveInteger],
		['isPDFPositiveNumber', isPDFPositiveNumber],
		['isPDFHeaderRecord', isPDFHeaderRecord],
		['isPDFSource', isPDFSource],
		['isPDFName', isPDFName],
		['isPDFReference', isPDFReference],
		['isPDFDictionary', isPDFDictionary],
		['isPDFStream', isPDFStream],
		['isPDFBox', isPDFBox],
		['isPDFObject', isPDFObject],
		['isPDFByteArray', isPDFByteArray],
		['isPDFScannedImage', isPDFScannedImage],
		['isPDFScannedJPEG', isPDFScannedJPEG],
		['isPDFScanResult', isPDFScanResult],
		['isPDFTextPage', isPDFTextPage],
		['isPDFPageProfile', isPDFPageProfile],
		['isPDFJobSource', isPDFJobSource],
		['isPDFJob', isPDFJob],
		['isPDFJobRefusal', isPDFJobRefusal],
		['isPDFJobResult', isPDFJobResult],
		['isPDFJobOutcome', isPDFJobOutcome],
		['isPDFStreamLimits', isPDFStreamLimits],
	] as const)('returns false for throwing getters and revoked proxies in %s', ([, guard]) => {
		const revoked = Proxy.revocable({}, {})
		revoked.revoke()
		const throwing = new Proxy(
			{ a: 1 },
			{
				get: () => {
					throw new Error('throwing getter')
				},
				has: () => {
					throw new Error('throwing has')
				},
				ownKeys: () => {
					throw new Error('throwing ownKeys')
				},
			},
		)
		expect(guard(throwing)).toBe(false)
		expect(guard(revoked.proxy)).toBe(false)
		expect(
			guard({
				operation: 'count',
				get source(): unknown {
					throw new Error('throwing source')
				},
			}),
		).toBe(false)
	})

	it('refuses invalid depth values and multi-read render buffer length mismatches cleanly', () => {
		expect(isPDFObject(1, Number.NaN)).toBe(false)
		expect(isPDFObject(1, -1)).toBe(false)
		expect(isPDFObject(1, 1.5)).toBe(false)
		const reads: number[] = []
		const shiftingWidth = Object.defineProperty(
			{ operation: 'render', index: 0, height: 1, channels: 3, peak: 3, pixels: new Uint8Array(3) },
			'width',
			{
				enumerable: true,
				get(): number {
					reads.push(1)
					return reads.length === 1 ? 1 : 9
				},
			},
		)
		expect(isPDFJobResult(shiftingWidth)).toBe(true)
		expect(reads).toHaveLength(1)
		expect(
			isPDFScanResult({
				format: 'jpeg',
				width: 1,
				height: 1,
				jpeg: new Uint8Array(4),
				pixels: undefined,
			}),
		).toBe(false)
		expect(isPDFStreamLimits({ bytes: 1024, ratio: 10, floor: 0 })).toBe(true)
		expect(isPDFStreamLimits({ bytes: 1024, ratio: 10, floor: -1 })).toBe(false)
		expect(isPDFStreamLimits({})).toBe(false)
	})
})

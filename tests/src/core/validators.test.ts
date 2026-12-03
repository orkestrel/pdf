import {
	createPDFMemorySource,
	isPDFNonNegativeInteger,
	isPDFArray,
	isPDFBox,
	isPDFDict,
	isPDFHeaderRecord,
	isPDFName,
	isPDFObject,
	isPDFPositiveNumber,
	isPDFRef,
	isPDFSource,
	isPDFStream,
	isPDFPositiveInteger,
} from '@src/core'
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

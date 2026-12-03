import * as entry from '@src/server'
import { describe, expect, it } from 'vitest'

describe('src server entry', () => {
	it('exports PDFFileSource and createPDFFileSource', () => {
		expect(Object.keys(entry).sort()).toStrictEqual(['PDFFileSource', 'createPDFFileSource'])
	})
})

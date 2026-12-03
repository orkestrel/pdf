import * as entry from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('src browser entry', () => {
	it('exports PDFBlobSource and createPDFBlobSource', () => {
		expect(Object.keys(entry).sort()).toStrictEqual(['PDFBlobSource', 'createPDFBlobSource'])
	})
})

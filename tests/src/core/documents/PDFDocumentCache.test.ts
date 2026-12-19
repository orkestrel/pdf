import { createPDFDocument, isPDFError, PDFDocumentCache } from '@src/core'
import { describe, expect, it } from 'vitest'
import { buildSimpleBlankPDF, captureThrown } from '../../../setup.js'

describe('PDFDocumentCache', () => {
	const pdfBytes = buildSimpleBlankPDF()

	it('refuses invalid capacity limits with FORMAT', () => {
		for (const bad of [0, -1, 1.5, Number.NaN]) {
			const err = captureThrown(() => new PDFDocumentCache(bad))
			expect(isPDFError(err)).toBe(true)
			expect(err).toMatchObject({ code: 'FORMAT' })
		}
	})

	it('evicts the least-recently-used idle entry when acquiring past capacity and invokes destroy', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(4)
		const opened: string[] = []
		const destroyed: string[] = []

		for (const id of ['k1', 'k2', 'k3', 'k4']) {
			const lease = await cache.acquire(id, {
				open: async () => {
					opened.push(id)
					return {
						document: doc,
						destroy: async () => {
							destroyed.push(id)
						},
					}
				},
			})
			await lease.release()
		}
		expect(cache.size).toBe(4)
		expect(opened).toEqual(['k1', 'k2', 'k3', 'k4'])
		expect(destroyed).toEqual([])

		// Touch k1 so k2 becomes the oldest idle entry before k5 evicts one entry.
		const hit = await cache.acquire('k1', {
			open: async () => {
				opened.push('k1-reopen')
				return {
					document: doc,
					destroy: async () => {
						destroyed.push('k1-reopen')
					},
				}
			},
		})
		await hit.release()
		expect(opened).toEqual(['k1', 'k2', 'k3', 'k4'])

		const fifth = await cache.acquire('k5', {
			open: async () => {
				opened.push('k5')
				return {
					document: doc,
					destroy: async () => {
						destroyed.push('k5')
					},
				}
			},
		})
		await fifth.release()
		expect(cache.size).toBe(4)
		expect(opened).toEqual(['k1', 'k2', 'k3', 'k4', 'k5'])
		expect(destroyed).toEqual(['k2'])

		await cache.destroy()
		expect(cache.size).toBe(0)
		expect(destroyed).toEqual(['k2', 'k3', 'k4', 'k1', 'k5'])
	})

	it('defers entry destruction until the last active lease releases', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(1)
		const destroyed: string[] = []

		const first = await cache.acquire('first', {
			open: async () => ({
				document: doc,
				destroy: async () => {
					destroyed.push('first')
				},
			}),
		})
		const second = await cache.acquire('second', {
			open: async () => ({
				document: doc,
				destroy: async () => {
					destroyed.push('second')
				},
			}),
		})

		expect(destroyed).toEqual([])
		await first.release()
		expect(destroyed).toEqual(['first'])

		await cache.destroy()
		expect(destroyed).toEqual(['first'])
		await second.release()
		expect(destroyed).toEqual(['first', 'second'])
	})

	it('deduplicates concurrent cache misses and propagates clean retries after failed opens', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(4)
		const opened: number[] = []
		const destroyed: number[] = []

		const shared = await Promise.all([
			cache.acquire('same', {
				open: async () => {
					opened.push(1)
					await new Promise((resolve) => setTimeout(resolve, 15))
					return {
						document: doc,
						destroy: async () => {
							destroyed.push(1)
						},
					}
				},
			}),
			cache.acquire('same', {
				open: async () => {
					opened.push(2)
					return { document: doc }
				},
			}),
		])

		expect(opened).toEqual([1])
		expect(cache.size).toBe(1)
		expect(shared[0].document).toBe(doc)
		expect(shared[1].document).toBe(doc)

		await cache.destroy()
		expect(destroyed).toEqual([])
		await shared[0].release()
		expect(destroyed).toEqual([])
		await shared[1].release()
		expect(destroyed).toEqual([1])

		// A failed open cleans pending state so a concurrent waiter opens cleanly instead of hanging.
		const failingCache = new PDFDocumentCache(4)
		const attempts: number[] = []
		const results = await Promise.allSettled([
			failingCache.acquire('flaky', {
				open: async () => {
					attempts.push(1)
					await new Promise((resolve) => setTimeout(resolve, 15))
					throw new Error('open failed')
				},
			}),
			failingCache.acquire('flaky', {
				open: async () => {
					attempts.push(2)
					return { document: doc }
				},
			}),
		])

		expect(results[0].status).toBe('rejected')
		expect(results[1].status).toBe('fulfilled')
		expect(attempts).toEqual([1, 2])
		await failingCache.destroy()
	})

	it('evicts stale entries by path and clears them safely', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(4)
		const destroyed: string[] = []

		const leased = await cache.acquire('doc-a-v1', {
			open: async () => ({
				document: doc,
				path: '/tmp/a.pdf',
				destroy: async () => {
					destroyed.push('a-v1')
				},
			}),
		})
		const idle = await cache.acquire('doc-b-v1', {
			open: async () => ({
				document: doc,
				path: '/tmp/b.pdf',
				destroy: async () => {
					destroyed.push('b-v1')
				},
			}),
		})
		await idle.release()

		await cache.evict('/tmp/b.pdf')
		expect(destroyed).toEqual(['b-v1'])
		expect(cache.size).toBe(1)

		await cache.evict('/tmp/a.pdf')
		expect(cache.size).toBe(0)
		expect(destroyed).toEqual(['b-v1'])

		await leased.release()
		expect(destroyed).toEqual(['b-v1', 'a-v1'])
	})

	it('deduplicates concurrent misses at limit 1 while evicting an entry with async destroy', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(1)
		const evicted: string[] = []
		const openedNext: number[] = []
		const destroyedNext: number[] = []

		const prior = await cache.acquire('prior', {
			open: async () => ({
				document: doc,
				destroy: async () => {
					await new Promise((resolve) => setTimeout(resolve, 20))
					evicted.push('prior')
				},
			}),
		})
		await prior.release()

		const shared = await Promise.all([
			cache.acquire('next', {
				open: async () => {
					openedNext.push(1)
					await new Promise((resolve) => setTimeout(resolve, 10))
					return {
						document: doc,
						destroy: async () => {
							destroyedNext.push(1)
						},
					}
				},
			}),
			cache.acquire('next', {
				open: async () => {
					openedNext.push(2)
					return {
						document: doc,
						destroy: async () => {
							destroyedNext.push(2)
						},
					}
				},
			}),
		])

		expect(openedNext).toEqual([1])
		expect(evicted).toEqual(['prior'])
		expect(cache.size).toBe(1)
		expect(shared[0].document).toBe(doc)
		expect(shared[1].document).toBe(doc)

		await cache.destroy()
		expect(destroyedNext).toEqual([])
		await shared[0].release()
		await shared[1].release()
		expect(destroyedNext).toEqual([1])
	})

	it('prevents waiter stampede when three callers contend on a failing opener', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(4)
		const opened: number[] = []
		const gate1 = Promise.withResolvers<void>()
		const gate2 = Promise.withResolvers<void>()
		const open1Started = Promise.withResolvers<void>()
		const open2Started = Promise.withResolvers<void>()

		const c1 = cache.acquire('stampede', {
			open: async () => {
				opened.push(1)
				open1Started.resolve()
				await gate1.promise
				return { document: doc }
			},
		})
		await open1Started.promise
		const c2 = cache.acquire('stampede', {
			open: async () => {
				opened.push(2)
				open2Started.resolve()
				await gate2.promise
				return { document: doc }
			},
		})
		const c3 = cache.acquire('stampede', {
			open: async () => {
				opened.push(3)
				return { document: doc }
			},
		})

		gate1.reject(new Error('first opener failed'))
		await open2Started.promise
		gate2.resolve()
		const results = await Promise.allSettled([c1, c2, c3])

		expect(results[0]?.status).toBe('rejected')
		expect(results[1]?.status).toBe('fulfilled')
		expect(results[2]?.status).toBe('fulfilled')
		expect(opened).toEqual([1, 2])
		await cache.destroy()
	})

	it('skips inserting an entry whose path was evicted while open was pending', async () => {
		const doc = await createPDFDocument(pdfBytes)
		const cache = new PDFDocumentCache(4)
		const destroyed: string[] = []
		const openStarted = Promise.withResolvers<void>()
		const openGate = Promise.withResolvers<void>()

		const pending = cache.acquire('race', {
			open: async () => {
				openStarted.resolve()
				await openGate.promise
				return {
					document: doc,
					path: '/tmp/race.pdf',
					destroy: async () => {
						destroyed.push('race')
					},
				}
			},
		})
		await openStarted.promise
		await cache.evict('/tmp/race.pdf')
		openGate.resolve()
		const lease = await pending

		expect(cache.size).toBe(0)
		expect(destroyed).toEqual([])
		await lease.release()
		expect(destroyed).toEqual(['race'])
	})
})

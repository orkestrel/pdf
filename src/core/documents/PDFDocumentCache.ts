import type {
	PDFDocumentCacheAcquireOptions,
	PDFDocumentCacheInterface,
	PDFDocumentCacheLease,
	PDFDocumentCacheSlot,
} from '../types.js'
import { PDF_WORKER_CACHE_LIMIT } from '../constants.js'
import { PDFError } from '../errors.js'
import { describePDFReceivedValue } from '../helpers.js'
import { isPDFPositiveInteger } from '../validators.js'

/**
 * Maintains a bounded LRU cache of opened {@link PDFDocumentInterface} instances with concurrent
 * miss deduplication and lease-guarded destruction.
 *
 * @remarks
 * Used by Node and Web Worker handlers to reuse parsed trailers, cross-reference tables, and
 * object-stream caches across sequential jobs while safely deferring source destruction until the
 * last active job lease settles.
 *
 * @example
 * ```ts
 * const cache = new PDFDocumentCache(4)
 * const lease = await cache.acquire('doc-1', { open: async () => ({ document }) })
 * await lease.release()
 * await cache.destroy()
 * ```
 */
export class PDFDocumentCache implements PDFDocumentCacheInterface {
	readonly #limit: number
	readonly #entries = new Map<string, PDFDocumentCacheSlot>()
	readonly #pending = new Map<string, Promise<PDFDocumentCacheLease>>()
	readonly #leases = new WeakMap<PDFDocumentCacheSlot, Set<symbol>>()
	readonly #retired = new WeakSet<PDFDocumentCacheSlot>()
	readonly #evictedPathEpoch = new Map<string, number>()
	#evictionEpoch = 0
	#destroyed = false

	/**
	 * Creates one bounded LRU document cache.
	 *
	 * @param limit - Maximum number of resident document entries. Default: `PDF_WORKER_CACHE_LIMIT`
	 * @throws {@link PDFError} With `FORMAT` when `limit` is not a positive safe integer
	 */
	constructor(limit = PDF_WORKER_CACHE_LIMIT) {
		if (!isPDFPositiveInteger(limit)) {
			throw new PDFError(
				`A PDF document cache requires a positive integer capacity limit; it received ${describePDFReceivedValue(limit)}.`,
				{ code: 'FORMAT', context: { limit } },
			)
		}
		this.#limit = limit
	}

	/** Holds the current number of cached document entries. */
	get size(): number {
		return this.#entries.size
	}

	/**
	 * Acquires a leased document for `key`, deduplicating concurrent misses and evicting idle
	 * oldest entries past capacity.
	 *
	 * @param key - Cache lookup key
	 * @param options - Opener callback, optional exact-match guard, and optional stale path to evict
	 * @returns A leased document handle whose `release()` must run in a `finally` block
	 *
	 * @example
	 * ```ts
	 * const lease = await cache.acquire('doc-1', { open: async () => ({ document }) })
	 * await lease.release()
	 * ```
	 */
	async acquire(
		key: string,
		options: PDFDocumentCacheAcquireOptions,
	): Promise<PDFDocumentCacheLease> {
		const hit = this.#entries.get(key)
		if (
			hit !== undefined &&
			!this.#retired.has(hit) &&
			(options.match === undefined || options.match(hit.entry))
		) {
			this.#entries.delete(key)
			this.#entries.set(key, hit)
			return this.#issueLease(key, hit)
		}
		if (hit !== undefined) {
			this.#entries.delete(key)
			if (hit.leases.size === 0) {
				await this.#destroySlot(hit)
			}
		}

		const awaited = new Set<Promise<PDFDocumentCacheLease>>()
		for (;;) {
			const inflight = this.#pending.get(key)
			if (inflight === undefined || awaited.has(inflight)) break
			awaited.add(inflight)
			try {
				await inflight
			} catch {
				// Fall through so this caller re-checks the cache or joins the next inflight opener.
			}
			const settled = this.#entries.get(key)
			if (
				settled !== undefined &&
				!this.#retired.has(settled) &&
				(options.match === undefined || options.match(settled.entry))
			) {
				this.#entries.delete(key)
				this.#entries.set(key, settled)
				return this.#issueLease(key, settled)
			}
		}

		const pending = this.#openAndInsert(key, options)
		this.#pending.set(key, pending)
		try {
			return await pending
		} finally {
			if (this.#pending.get(key) === pending) {
				this.#pending.delete(key)
			}
			if (this.#pending.size === 0) {
				this.#evictedPathEpoch.clear()
			}
		}
	}

	/**
	 * Removes all cached entries matching `path` and destroys idle entries immediately.
	 *
	 * @param path - File path to evict from the cache
	 *
	 * @example
	 * ```ts
	 * await cache.evict('/tmp/document.pdf')
	 * ```
	 */
	async evict(path: string): Promise<void> {
		this.#evictionEpoch += 1
		this.#evictedPathEpoch.set(path, this.#evictionEpoch)
		for (const [entryKey, slot] of [...this.#entries.entries()]) {
			if (slot.entry.path === path) {
				this.#entries.delete(entryKey)
				if (slot.leases.size === 0) {
					await this.#destroySlot(slot)
				}
			}
		}
	}

	/**
	 * Destroys the cache and all idle entries immediately, deferring leased entries to their `release()`.
	 *
	 * @remarks
	 * Entries held by an active lease stay alive until their last `release()` settles.
	 *
	 * @example
	 * ```ts
	 * await cache.destroy()
	 * ```
	 */
	async destroy(): Promise<void> {
		this.#destroyed = true
		this.#evictedPathEpoch.clear()
		const entries = [...this.#entries.values()]
		this.#entries.clear()
		for (const slot of entries) {
			if (slot.leases.size === 0) {
				await this.#destroySlot(slot)
			}
		}
	}

	// Opens, leases, and installs a fresh entry synchronously before awaiting evicted-slot destruction.
	async #openAndInsert(
		key: string,
		options: PDFDocumentCacheAcquireOptions,
	): Promise<PDFDocumentCacheLease> {
		if (options.stale !== undefined) {
			await this.evict(options.stale)
		}
		const openEpoch = this.#evictionEpoch
		const entry = await options.open()
		const leases = new Set<symbol>()
		const slot: PDFDocumentCacheSlot = { entry, leases }
		this.#leases.set(slot, leases)
		const lease = this.#issueLease(key, slot)
		const evictedDuringOpen =
			entry.path !== undefined && (this.#evictedPathEpoch.get(entry.path) ?? 0) > openEpoch
		const toDestroy: PDFDocumentCacheSlot[] = []
		if (!this.#destroyed && !evictedDuringOpen) {
			const raced = this.#entries.get(key)
			if (raced !== undefined) {
				this.#entries.delete(key)
				if (raced.leases.size === 0) {
					toDestroy.push(raced)
				}
			} else {
				const evictionBound = this.#entries.size
				for (let step = 0; step < evictionBound && this.#entries.size >= this.#limit; step += 1) {
					const oldest = this.#entries.entries().next().value
					if (oldest === undefined) break
					this.#entries.delete(oldest[0])
					if (oldest[1].leases.size === 0) {
						toDestroy.push(oldest[1])
					}
				}
			}
			this.#entries.set(key, slot)
		}
		for (const stale of toDestroy) {
			await this.#destroySlot(stale)
		}
		return lease
	}

	// Issues one tracked lease symbol that destroys evicted or destroyed idle entries on release.
	#issueLease(key: string, slot: PDFDocumentCacheSlot): PDFDocumentCacheLease {
		const token = Symbol('pdf-cache-lease')
		this.#leases.get(slot)?.add(token)
		return {
			document: slot.entry.document,
			release: async () => {
				this.#leases.get(slot)?.delete(token)
				if ((this.#entries.get(key) !== slot || this.#destroyed) && slot.leases.size === 0) {
					await this.#destroySlot(slot)
				}
			},
		}
	}

	// Idempotently invokes the entry's resource destroyer, suppressing cleanup errors.
	async #destroySlot(slot: PDFDocumentCacheSlot): Promise<void> {
		if (this.#retired.has(slot)) return
		this.#retired.add(slot)
		const destroy = slot.entry.destroy
		if (destroy !== undefined) {
			await destroy().catch(() => undefined)
		}
	}
}

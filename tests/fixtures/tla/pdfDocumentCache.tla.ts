// Traces: src/core/documents/PDFDocumentCache.ts:95-128
// Traces: src/core/documents/PDFDocumentCache.ts:141-175
// Traces: src/core/documents/PDFDocumentCache.ts:182-218

interface PDFDocumentCacheState {
	opener: 'idle' | 'opening' | 'failed' | 'inserted' | 'skipped'
	active: 'none' | 'w1' | 'w2' | 'w3'
	waiter2: 'waiting' | 'opened' | 'joined' | 'done'
	waiter3: 'waiting' | 'opened' | 'joined' | 'done'
	evicted: 'no' | 'yes'
	evictedFlag: 'no' | 'yes'
	insertedAfterEvict: 'no' | 'yes'
}

const state: PDFDocumentCacheState = {
	opener: 'idle',
	active: 'none',
	waiter2: 'waiting',
	waiter3: 'waiting',
	evicted: 'no',
	evictedFlag: 'no',
	insertedAfterEvict: 'no',
}

export function startOpen(): void {
	if (state.opener !== 'idle') return
	state.opener = 'opening'
	state.active = 'w1'
}

export function evictDuringOpen(): void {
	if (state.opener !== 'opening' || state.evicted === 'yes') return
	state.evicted = 'yes'
	state.evictedFlag = 'yes'
}

export function failOpen(): void {
	if (state.opener !== 'opening') return
	state.opener = 'failed'
	state.active = 'none'
}

export function insertOpen(): void {
	if (state.opener !== 'opening') return
	if (state.evicted === 'yes') {
		state.opener = 'skipped'
		state.active = 'none'
		return
	}
	state.opener = 'inserted'
	state.active = 'none'
	state.insertedAfterEvict = state.evictedFlag
}

export function retryWaiter2(): void {
	if (state.opener !== 'failed' || state.waiter2 !== 'waiting') return
	if (state.active !== 'none') {
		state.waiter2 = 'joined'
		return
	}
	state.active = 'w2'
	state.waiter2 = 'opened'
}

export function retryWaiter3(): void {
	if (state.opener !== 'failed' || state.waiter3 !== 'waiting') return
	if (state.active !== 'none') {
		state.waiter3 = 'joined'
		return
	}
	state.active = 'w3'
	state.waiter3 = 'opened'
}

export function completeRetry(): void {
	if (state.active !== 'w2' && state.active !== 'w3') return
	state.active = 'none'
	if (state.waiter2 === 'opened' || state.waiter2 === 'joined') {
		state.waiter2 = 'done'
	}
	if (state.waiter3 === 'opened' || state.waiter3 === 'joined') {
		state.waiter3 = 'done'
	}
}

export function noInsertAfterConcurrentEvict(): boolean {
	return state.insertedAfterEvict !== 'yes'
}

export function noDuplicateOpenerAfterFailure(): boolean {
	return !(state.waiter2 === 'opened' && state.waiter3 === 'opened')
}

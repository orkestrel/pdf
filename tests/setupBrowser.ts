import type { WebWorkerPort } from '@orkestrel/worker/browser'

export interface InMemoryWorkerPortPair {
	readonly client: WebWorkerPort & {
		removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
	}
	readonly server: WebWorkerPort
}

function createMessageListener(listener: (event: MessageEvent) => void): EventListener {
	return (event) => {
		if (event instanceof MessageEvent) listener(event)
	}
}

class MemoryWorkerEndpoint implements WebWorkerPort {
	#peer: MemoryWorkerEndpoint | undefined
	readonly #target = new EventTarget()
	readonly #wrappers = new WeakMap<(event: MessageEvent) => void, EventListener>()

	connect(peer: MemoryWorkerEndpoint): void {
		this.#peer = peer
	}

	dispatch(event: MessageEvent): void {
		this.#target.dispatchEvent(event)
	}

	postMessage(message: unknown, _transfer?: Transferable[]): void {
		const target = this.#peer
		if (target === undefined) return
		queueMicrotask(() => {
			target.dispatch(new MessageEvent('message', { data: message }))
		})
	}

	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void {
		const existing = this.#wrappers.get(listener)
		if (existing !== undefined) {
			this.#target.addEventListener(type, existing)
			return
		}
		const wrapped = createMessageListener(listener)
		this.#wrappers.set(listener, wrapped)
		this.#target.addEventListener(type, wrapped)
	}

	removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void {
		const existing = this.#wrappers.get(listener)
		if (existing === undefined) return
		this.#target.removeEventListener(type, existing)
	}

	start(): void {
		// In-memory EventTarget endpoints deliver immediately without a start latch.
	}
}

export function createInMemoryWorkerPortPair(): InMemoryWorkerPortPair {
	const client = new MemoryWorkerEndpoint()
	const server = new MemoryWorkerEndpoint()
	client.connect(server)
	server.connect(client)
	return { client, server }
}

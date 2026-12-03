// A real worker-thread entry the server worker tests spawn, loaded natively by Node's type
// stripping. A raw thread resolves neither the `@src/*` aliases nor the `.js` specifiers the source
// writes for its `.ts` modules, so this entry imports only `node:` modules, registers a resolve hook
// that maps both onto the source tree, and then loads the server handlers through that hook.
import { registerHooks } from 'node:module'

registerHooks({
	resolve: (specifier, context, nextResolve) =>
		specifier === '@src/core' || specifier === '@src/server'
			? nextResolve(
					new URL(`../../../../src/${specifier.slice('@src/'.length)}/index.ts`, import.meta.url)
						.href,
					context,
				)
			: specifier.startsWith('.') &&
				  specifier.endsWith('.js') &&
				  context.parentURL?.endsWith('.ts') === true
				? nextResolve(`${specifier.slice(0, -'.js'.length)}.ts`, context)
				: nextResolve(specifier, context),
})

const { servePDFNodeWorker } = await import('../../../../src/server/handlers.js')

servePDFNodeWorker()

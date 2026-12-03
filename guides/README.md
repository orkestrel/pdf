# Guides

A dual-axis index into this repository's guides — by concept, and by directory.

## By concept

Each concept this repository documents, with its spec, source, and tests:

| Concept | Spec               | Source                                                                                    | Tests                                                                                                                         |
| ------- | ------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| PDF     | [`pdf.md`](pdf.md) | [`src/core`](../src/core), [`src/browser`](../src/browser), [`src/server`](../src/server) | [`tests/src/core`](../tests/src/core), [`tests/src/browser`](../tests/src/browser), [`tests/src/server`](../tests/src/server) |

## By directory

Each source directory and the guide that documents it:

| Directory     | Guide              |
| ------------- | ------------------ |
| `src/core`    | [`pdf.md`](pdf.md) |
| `src/browser` | [`pdf.md`](pdf.md) |
| `src/server`  | [`pdf.md`](pdf.md) |

## Dependency reference

[`codec.md`](codec.md) is a byte-identical mirror of the guide for `@orkestrel/codec` — a
runtime dependency, the encoding primitives this package builds on. It documents **that
package's** surface, not anything sourced in this repo; it is kept here so a reader of this
package can see the primitive it is built from without leaving this guide set.

[`contract.md`](contract.md) is a byte-identical mirror of the guide for
`@orkestrel/contract` — a runtime dependency, the guard and shape vocabulary behind the
validators and refusals this package publishes. It documents **that package's** surface, not
anything sourced in this repo; it is kept here for the same reason.

[`browser.md`](browser.md) is a byte-identical mirror of the guide for `@orkestrel/browser` —
a development dependency, the browser test host that runs this package's browser project. It
documents **that package's** surface, not anything sourced in this repo.

[`guide.md`](guide.md) is a byte-identical mirror of the guide for `@orkestrel/guide` — the
development dependency powering this repo's guides-parity suite (`tests/guides.test.ts`). It
documents **that package's** surface (`Guide` / `Source`, the manifest and comparison helpers),
not anything sourced in this repo; it is kept here so a reader of the parity suite can see the
primitives it is built from without leaving this guide set.

[`probe.md`](probe.md) is a byte-identical mirror of the guide for `@orkestrel/probe` — a
development dependency, the claim-proving instrument. It documents **that package's** surface,
not anything sourced in this repo.

[`scaffold.md`](scaffold.md) is a byte-identical mirror of the guide for `@orkestrel/scaffold`
— a development dependency, the workspace contract this repository follows. It documents
**that package's** surface, not anything sourced in this repo.

[`test.md`](test.md) is a byte-identical mirror of the guide for `@orkestrel/test` — a
development dependency, the test helpers and runner configuration behind this package's test
projects. It documents **that package's** surface, not anything sourced in this repo.

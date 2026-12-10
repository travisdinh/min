// Node worker_thread that runs Harper for grammar and spelling checks.
// harper.js WASM (via wasm-bindgen) already returns UTF-16 code-unit offsets,
// matching JS String.prototype.slice — no additional offset conversion needed.
// This is verified by the test with an astral emoji before the error span.

import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { parentPort } from 'node:worker_threads'

const __dir = dirname(fileURLToPath(import.meta.url))
// resolve harper.js two levels up from js/grammar/ — works from both the
// development repo and from an installed app tree with the same directory layout
const harperDist = resolve(__dir, '../../node_modules/harper.js/dist')
const toURL = p => pathToFileURL(p).href

const { LocalLinter, Dialect } = await import(toURL(resolve(harperDist, 'index.js')))
const { slimBinaryInlined } = await import(toURL(resolve(harperDist, 'slimBinaryInlined.js')))

const linter = new LocalLinter({ binary: slimBinaryInlined, dialect: Dialect.American })
await linter.setup()

const MAX_CHARS = 20000
// SuggestionKind enum values from harper.js
const SuggestionKind = ['replace', 'remove', 'insertAfter']

parentPort.on('message', async function ({ id, text }) {
  if (!text || text.length === 0) {
    parentPort.postMessage({ id, lints: [] })
    return
  }
  const src = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text
  const rawLints = await linter.lint(src, { language: 'plaintext' })
  const lints = rawLints.map(function (lint) {
    const span = lint.span()
    const suggestions = lint.suggestions().map(function (s) {
      return { kind: SuggestionKind[s.kind()], text: s.get_replacement_text() }
    })
    return {
      start: span.start,
      end: span.end,
      kind: lint.lint_kind(),
      message: lint.message(),
      suggestions
    }
  })
  parentPort.postMessage({ id, lints })
})

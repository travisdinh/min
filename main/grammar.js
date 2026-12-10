/* global ipc, settings */
// Grammar-lint IPC handler: lazily manages a worker_thread running Harper.
// main.build.js concatenates all main/ files in a shared scope, so all names
// here are intentionally prefixed with _grammar to avoid collisions.

var _grammarWorker = null
var _grammarPending = new Map() // id -> { resolve, timer }
var _grammarReqId = 0
var _grammarIdleTimer = null

var _grammarWorkerPath = (function () {
  var path = require('path')
  return path.join(__dirname, 'js', 'grammar', 'grammarWorker.mjs')
})()

function _grammarSpawn () {
  if (_grammarWorker) return _grammarWorker
  var workerThreads = require('worker_threads')
  var w = new workerThreads.Worker(_grammarWorkerPath)
  w.on('message', function (msg) {
    var p = _grammarPending.get(msg.id)
    if (!p) return
    _grammarPending.delete(msg.id)
    clearTimeout(p.timer)
    p.resolve(msg.lints)
  })
  w.on('error', _grammarTeardown)
  // exit fires after error too; just clear the reference if still set
  w.on('exit', function () { if (_grammarWorker === w) _grammarWorker = null })
  _grammarWorker = w
  return w
}

function _grammarTeardown () {
  var w = _grammarWorker
  if (!w) return
  _grammarWorker = null
  w.terminate()
  clearTimeout(_grammarIdleTimer)
  _grammarPending.forEach(function (p) {
    clearTimeout(p.timer)
    p.resolve(null)
  })
  _grammarPending.clear()
}

function _grammarTouch () {
  clearTimeout(_grammarIdleTimer)
  // drop the worker 60 s after the last request to free the WASM heap
  _grammarIdleTimer = setTimeout(_grammarTeardown, 60000)
}

// terminate immediately when the user turns the feature off
settings.listen(function (key) {
  if (key === 'grammarCheck' && !settings.get('grammarCheck')) _grammarTeardown()
})

ipc.handle('grammar-lint', async function (e, text) {
  if (settings.get('grammarCheck') !== true) return null
  if (typeof text !== 'string') return null
  var w = _grammarSpawn()
  var id = ++_grammarReqId
  return new Promise(function (resolve) {
    var timer = setTimeout(function () {
      _grammarPending.delete(id)
      resolve(null)
    }, 20000) // the first request also waits for the ~5s WASM start-up
    _grammarPending.set(id, { resolve: resolve, timer: timer })
    w.postMessage({ id: id, text: text })
    _grammarTouch()
  })
})

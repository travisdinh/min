/* global ipc */
/* exported editingSettings */
/* Shared by the vim and grammar preload modules: which of the opt-in editing features are on. */

var editingSettings = (function () {
  var current = { vimNavigation: false, vimEditing: false, grammarCheck: false }
  var listeners = []

  function update (value) {
    current = value
    listeners.forEach(function (fn) { fn(current) })
  }

  function refresh () {
    ipc.invoke('getEditingSettings').then(update)
  }

  ipc.on('editingSettingsChanged', function (e, value) {
    update(value)
  })

  refresh()
  // a sub-frame isn't reached by the broadcast above
  window.addEventListener('focus', refresh)

  return {
    get: function () { return current },
    listen: function (fn) { listeners.push(fn) }
  }
})()

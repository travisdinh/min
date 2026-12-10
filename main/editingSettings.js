/* Page preloads (vim keys, grammar checking) can't read the settings file, so they ask for these. */

const EDITING_SETTING_KEYS = ['vimNavigation', 'vimEditing', 'grammarCheck']

function getEditingSettings () {
  const result = {}
  EDITING_SETTING_KEYS.forEach(function (key) {
    result[key] = settings.get(key) === true
  })
  return result
}

ipc.handle('getEditingSettings', function () {
  return getEditingSettings()
})

settings.listen(function (key) {
  if (!EDITING_SETTING_KEYS.includes(key)) {
    return
  }
  // sub-frames keep the value they fetched when they last gained focus
  Object.values(viewMap).forEach(function (view) {
    if (!view.webContents.isDestroyed()) {
      view.webContents.send('editingSettingsChanged', getEditingSettings())
    }
  })
})

var webviews = require('webviews.js')

var indicator = document.getElementById('vim-mode-indicator')

function set (text) {
  indicator.textContent = text || ''
  indicator.hidden = !text
}

const vimModeIndicator = {
  initialize: function () {
    webviews.bindIPC('vim-mode', function (tabId, args) {
      // pages in background tabs can't have a focused field the user is editing
      if (tabId === tabs.getSelected()) {
        set(typeof args[0] === 'string' ? args[0] : null)
      }
    })

    // the previous tab's mode says nothing about the one switched to
    tasks.on('tab-selected', function (tabId) {
      set(null)
      webviews.callAsync(tabId, 'send', ['vim-mode-request'])
    })
  }
}

module.exports = vimModeIndicator

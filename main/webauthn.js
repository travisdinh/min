/*
Electron cancels navigator.credentials.get() with a NotAllowedError whenever the authenticator returns
discoverable credentials and nothing answers `select-webauthn-account`, so passkey sign-in
(for example on accounts.google.com) fails unless we ask the user which account to use.
*/

const webAuthnSessions = new WeakSet()

async function chooseWebAuthnAccount (event, details, callback) {
  const accounts = details.accounts

  // the authenticator already required user presence/verification, so there is nothing to disambiguate
  if (accounts.length === 1) {
    callback(accounts[0].credentialId)
    return
  }

  let chosenId = null
  try {
    const cancelId = accounts.length
    const { response } = await dialog.showMessageBox(windows.getCurrent(), {
      type: 'question',
      message: l('passkeyChooseAccount'),
      detail: details.relyingPartyId,
      buttons: accounts.map(a => a.displayName || a.name || a.credentialId.slice(0, 8)).concat(l('dialogSkipButton')),
      cancelId
    })
    if (response !== cancelId) {
      chosenId = accounts[response].credentialId
    }
  } finally {
    // Chromium keeps the request pending until this is called exactly once
    callback(chosenId)
  }
}

function enableWebAuthnAccountChooser (ses) {
  if (!webAuthnSessions.has(ses)) {
    webAuthnSessions.add(ses)
    ses.on('select-webauthn-account', chooseWebAuthnAccount)
  }
}

app.once('ready', function () {
  enableWebAuthnAccountChooser(session.defaultSession)
})

app.on('session-created', enableWebAuthnAccountChooser)

import { useEffect, useId, useRef, useState } from 'react'
import { getAuthStatus, startAzureLogin, logoutAzure, getSettings, saveSettings, testConnection, browseFolder, getOllamaModels } from '../api'
import type { AuthStatus, DeviceCodeInfo, EnvSettings, ConnectionTestResult, OllamaModelsResult } from '../types'
import { focusFirstElement, trapTabKey } from './focusUtils'
import { logAction, logUserAction, logWarn } from '../utils/logger'

export type Theme = 'midnight' | 'ivory'

const THEMES: { id: Theme; label: string; colors: [string, string, string] }[] = [
  { id: 'midnight', label: 'Midnight',      colors: ['#f0f0f0', '#1e1e2e', '#7c3aed'] },
  { id: 'ivory',    label: 'Sand Beach', colors: ['#F2EBD9', '#E0D4BA', '#9E7A00'] },
]

interface Props {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  onAuthChange: () => void
  onConnectionChange: () => void
}

export default function SettingsMenu({ theme, onThemeChange, open, onOpenChange, onAuthChange, onConnectionChange }: Props) {
  const setOpen = onOpenChange
  const btnRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const titleId = useId()

  // Security section
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null)
  const [authLoading, setAuthLoading] = useState(false)
  const [loginInProgress, setLoginInProgress] = useState(false)
  const [deviceCode, setDeviceCode] = useState<DeviceCodeInfo | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [connStrDraft, setConnStrDraft] = useState('')
  const [connStrSaving, setConnStrSaving] = useState(false)
  const [connStrSaved, setConnStrSaved] = useState(false)
  const [connStrError, setConnStrError] = useState<string | null>(null)
  const [connTestResult, setConnTestResult] = useState<ConnectionTestResult | null>(null)
  const [connTesting, setConnTesting] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)

  // Logging section
  const [logDraft, setLogDraft] = useState<Pick<EnvSettings, 'LOG_LEVEL' | 'LOG_PATH'> | null>(null)
  const [settingsLoading, setSettingsLoading] = useState(false)
  const [logSaving, setLogSaving] = useState(false)
  const [logSaved, setLogSaved] = useState(false)
  const [logError, setLogError] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState(false)

  // AI (Ollama) section
  const [aiDraft, setAiDraft] = useState<Pick<EnvSettings, 'OLLAMA_BASE_URL' | 'OLLAMA_MODEL'> | null>(null)
  const [aiModels, setAiModels] = useState<string[]>([])
  const [aiTestResult, setAiTestResult] = useState<OllamaModelsResult | null>(null)
  const [aiTesting, setAiTesting] = useState(false)
  const [aiSaving, setAiSaving] = useState(false)
  const [aiSaved, setAiSaved] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  function closeSettings() {
    setOpen(false)
  }

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      restoreFocusRef.current = document.activeElement as HTMLElement | null
      requestAnimationFrame(() => focusFirstElement(panelRef.current))
    }

    if (!open && wasOpenRef.current) {
      requestAnimationFrame(() => {
        const target = restoreFocusRef.current
        if (target && document.contains(target)) target.focus()
        else btnRef.current?.focus()
      })
    }

    wasOpenRef.current = open
  }, [open])

  useEffect(() => {
    if (!open) return

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeSettings()
        return
      }
      trapTabKey(e, panelRef.current)
    }

    function onFocusIn(e: FocusEvent) {
      const target = e.target as Node
      if (!panelRef.current?.contains(target) && !btnRef.current?.contains(target)) {
        focusFirstElement(panelRef.current)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open])

  // Poll auth status while device code is pending, stop when logged in or panel closes
  useEffect(() => {
    if (!deviceCode || !open) return
    const INTERVAL_MS = 10_000
    const TIMEOUT_MS = 5 * 60_000
    const started = Date.now()

    const id = setInterval(async () => {
      if (Date.now() - started > TIMEOUT_MS) {
        clearInterval(id)
        setAuthError('Sign-in timed out. Please try again.')
        setDeviceCode(null)
        return
      }
      try {
        const s = await getAuthStatus()
        if (s.loggedIn) {
          clearInterval(id)
          logUserAction('SettingsMenu', 'auth.deviceCodeCompleted')
          setAuthStatus(s)
          setDeviceCode(null)
          onAuthChange()
        }
      } catch {
        // ignore transient errors, keep polling
      }
    }, INTERVAL_MS)

    return () => clearInterval(id)
  }, [deviceCode, open])

  const [refreshing, setRefreshing] = useState(false)

  function loadAll() {
    setAuthLoading(true)
    setAuthError(null)
    setDeviceCode(null)
    getAuthStatus()
      .then(s => setAuthStatus(s))
      .catch(err => setAuthError((err as Error).message))
      .finally(() => setAuthLoading(false))

    setSettingsLoading(true)
    setLogError(null)
    getSettings()
      .then(s => {
        setConnStrDraft(s.TELEMETRY_CONNECTION_STRING)
        setLogDraft({ LOG_LEVEL: s.LOG_LEVEL, LOG_PATH: s.LOG_PATH })
        setAiDraft({ OLLAMA_BASE_URL: s.OLLAMA_BASE_URL, OLLAMA_MODEL: s.OLLAMA_MODEL })
      })
      .catch(err => setLogError((err as Error).message))
      .finally(() => setSettingsLoading(false))

    // Silently pre-populate the model dropdown from the saved base URL; the
    // Test button surfaces failures explicitly when the user asks for them.
    getOllamaModels()
      .then(r => { if (r.ok && r.models) setAiModels(r.models) })
      .catch(() => {})
  }

  useEffect(() => { if (open) loadAll() }, [open])

  async function handleRefresh() {
    logAction('SettingsMenu', 'settings.refreshed')
    setRefreshing(true)
    loadAll()
    setTimeout(() => setRefreshing(false), 800)
  }

  async function handleLogin() {
    logUserAction('SettingsMenu', 'auth.loginInitiated')
    setLoginInProgress(true)
    setAuthError(null)
    setDeviceCode(null)
    try {
      const info = await startAzureLogin()
      setDeviceCode(info)
      if (info.loggedIn) {
        logUserAction('SettingsMenu', 'auth.loginSucceeded')
        setAuthStatus({ loggedIn: true })
        onAuthChange()
      }
    } catch (err) {
      logWarn('SettingsMenu', 'auth.loginFailed', { message: (err as Error).message })
      setAuthError((err as Error).message)
    } finally {
      setLoginInProgress(false)
    }
  }

  async function handleCheckStatus() {
    setAuthLoading(true)
    setAuthError(null)
    try {
      const s = await getAuthStatus()
      logAction('SettingsMenu', 'auth.statusChecked', { loggedIn: s.loggedIn })
      setAuthStatus(s)
      if (s.loggedIn) setDeviceCode(null)
    } catch (err) {
      setAuthError((err as Error).message)
    } finally {
      setAuthLoading(false)
    }
  }

  async function handleSwitchAccount() {
    logUserAction('SettingsMenu', 'auth.switchAccountInitiated')
    setSwitchingAccount(true)
    setAuthError(null)
    setDeviceCode(null)
    try {
      await logoutAzure()
      setAuthStatus({ loggedIn: false })
      onAuthChange()
      const info = await startAzureLogin()
      setDeviceCode(info)
      if (info.loggedIn) {
        logUserAction('SettingsMenu', 'auth.switchAccountCompleted')
        const s = await getAuthStatus()
        setAuthStatus(s)
        setDeviceCode(null)
        onAuthChange()
      }
    } catch (err) {
      logWarn('SettingsMenu', 'auth.switchAccountFailed', { message: (err as Error).message })
      setAuthError((err as Error).message)
    } finally {
      setSwitchingAccount(false)
    }
  }

  async function handleTestConnection() {
    logAction('SettingsMenu', 'connStr.testInitiated')
    setConnTesting(true)
    setConnTestResult(null)
    try {
      const result = await testConnection(connStrDraft)
      logUserAction('SettingsMenu', 'connStr.testResult', { ok: result.ok })
      setConnTestResult(result)
    } catch (err) {
      setConnTestResult({ ok: false, message: (err as Error).message })
    } finally {
      setConnTesting(false)
    }
  }

  async function handleSaveConnStr() {
    setConnStrSaving(true)
    setConnStrError(null)
    setConnStrSaved(false)
    try {
      await saveSettings({ TELEMETRY_CONNECTION_STRING: connStrDraft })
      logUserAction('SettingsMenu', 'connStr.saved')
      setConnStrSaved(true)
      setTimeout(() => setConnStrSaved(false), 3000)
      onConnectionChange()
    } catch (err) {
      logWarn('SettingsMenu', 'connStr.saveFailed', { message: (err as Error).message })
      setConnStrError((err as Error).message)
    } finally {
      setConnStrSaving(false)
    }
  }

  async function handleBrowseFolder() {
    setBrowsing(true)
    try {
      const result = await browseFolder()
      if (!result.cancelled && result.path) {
        setLogDraft(d => d ? { ...d, LOG_PATH: result.path! } : d)
      }
    } catch (err) {
      setLogError((err as Error).message)
    } finally {
      setBrowsing(false)
    }
  }

  async function handleSaveLogging() {
    if (!logDraft) return
    setLogSaving(true)
    setLogError(null)
    setLogSaved(false)
    try {
      await saveSettings({ LOG_LEVEL: logDraft.LOG_LEVEL, LOG_PATH: logDraft.LOG_PATH })
      logUserAction('SettingsMenu', 'logging.saved', { LOG_LEVEL: logDraft.LOG_LEVEL })
      setLogSaved(true)
      setTimeout(() => setLogSaved(false), 3000)
    } catch (err) {
      logWarn('SettingsMenu', 'logging.saveFailed', { message: (err as Error).message })
      setLogError((err as Error).message)
    } finally {
      setLogSaving(false)
    }
  }

  async function handleTestOllama() {
    if (!aiDraft) return
    logAction('SettingsMenu', 'ollama.testInitiated')
    setAiTesting(true)
    setAiTestResult(null)
    try {
      const result = await getOllamaModels(aiDraft.OLLAMA_BASE_URL || undefined)
      logUserAction('SettingsMenu', 'ollama.testResult', { ok: result.ok, modelCount: result.models?.length ?? 0 })
      setAiTestResult(result)
      if (result.ok && result.models) setAiModels(result.models)
    } catch (err) {
      setAiTestResult({ ok: false, message: (err as Error).message })
    } finally {
      setAiTesting(false)
    }
  }

  async function handleSaveAi() {
    if (!aiDraft) return
    setAiSaving(true)
    setAiError(null)
    setAiSaved(false)
    try {
      await saveSettings({ OLLAMA_BASE_URL: aiDraft.OLLAMA_BASE_URL, OLLAMA_MODEL: aiDraft.OLLAMA_MODEL })
      logUserAction('SettingsMenu', 'ollama.saved', { model: aiDraft.OLLAMA_MODEL })
      setAiSaved(true)
      setTimeout(() => setAiSaved(false), 3000)
    } catch (err) {
      logWarn('SettingsMenu', 'ollama.saveFailed', { message: (err as Error).message })
      setAiError((err as Error).message)
    } finally {
      setAiSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        ref={btnRef}
        className={`settings-btn${open ? ' open' : ''}`}
        onClick={() => { if (!open) logUserAction('SettingsMenu', 'settings.opened'); else logAction('SettingsMenu', 'settings.closed'); setOpen(!open) }}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Settings"
      >
        <span aria-hidden="true">⚙</span>
        <span>Settings</span>
      </button>

      {open && (
        <>
          <div className="settings-overlay" onMouseDown={closeSettings} aria-hidden="true" />
          <div
            ref={panelRef}
            className="settings-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
          >
            <h2 id={titleId} className="sr-only">Settings</h2>
            <div className="settings-breadcrumb">
              <span className="settings-icon">⚙</span>
              <span className="breadcrumb-seg active">Settings</span>
              <button
                type="button"
                className="settings-refresh-btn"
                onClick={handleRefresh}
                disabled={refreshing || authLoading || settingsLoading}
                aria-label="Refresh settings"
                title="Refresh"
              >
                ↻
              </button>
              <button
                type="button"
                className="settings-close-btn"
                onClick={closeSettings}
                aria-label="Close settings"
              >
                ✕
              </button>
            </div>

            <div className="settings-body">
              <div className="settings-section-label">Theme</div>
              <div className="theme-grid">
                {THEMES.map(t => (
                  <button
                    type="button"
                    key={t.id}
                    className={`theme-card${theme === t.id ? ' selected' : ''}`}
                    onClick={() => { logUserAction('SettingsMenu', 'theme.changed', { theme: t.id }); onThemeChange(t.id); closeSettings() }}
                  >
                    <div className="theme-swatch">
                      <div className="swatch-sidebar" style={{ background: t.colors[1] }} />
                      <div className="swatch-main" style={{ background: t.colors[0] }}>
                        <div className="swatch-dot" style={{ background: t.colors[2] }} />
                      </div>
                    </div>
                    <div className="theme-card-footer">
                      <span className="theme-card-name">{t.label}</span>
                      {theme === t.id && <span className="theme-card-tick">✓</span>}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-divider" />

            <div className="settings-body">
              <div className="settings-section-label">Security</div>

              {authLoading && <div className="config-loading">Checking Azure login…</div>}

              {!authLoading && authStatus && (
                <div className={`auth-status${authStatus.loggedIn ? ' logged-in' : ' logged-out'}`}>
                  <span className="auth-dot" />
                  <span className="auth-status-text">
                    {authStatus.loggedIn
                      ? <>{authStatus.name}{authStatus.subscription && <span className="auth-sub"> — {authStatus.subscription}</span>}</>
                      : 'Not authenticated'
                    }
                  </span>
                </div>
              )}

              {authError && <div className="config-error">{authError}</div>}

              {!authLoading && authStatus && !authStatus.loggedIn && !deviceCode && (
                <button type="button" className="auth-btn" onClick={handleLogin} disabled={loginInProgress}>
                  {loginInProgress ? 'Starting login…' : 'Login with Azure'}
                </button>
              )}

              {!authLoading && authStatus?.loggedIn && (
                <div className="auth-action-row">
                  <button type="button" className="auth-btn secondary" onClick={handleCheckStatus} disabled={authLoading}>
                    Refresh
                  </button>
                  <button type="button" className="auth-btn secondary" onClick={handleSwitchAccount} disabled={switchingAccount}>
                    {switchingAccount ? 'Switching…' : 'Switch Account'}
                  </button>
                </div>
              )}

              {deviceCode?.deviceCodeUrl && (
                <div className="auth-device-code">
                  <div className="auth-device-label">Open in your browser:</div>
                  <a href={deviceCode.deviceCodeUrl} target="_blank" rel="noreferrer" className="auth-device-url">
                    {deviceCode.deviceCodeUrl}
                  </a>
                  <div className="auth-device-label">Enter this code:</div>
                  <div className="auth-code-row">
                    <span className="auth-code">{deviceCode.userCode}</span>
                    <button type="button" className="auth-copy-btn" onClick={() => navigator.clipboard.writeText(deviceCode.userCode ?? '')}>
                      Copy
                    </button>
                  </div>
                  <div className="auth-polling-status">
                    <span className="auth-polling-dot" />
                    Waiting for sign-in…
                  </div>
                </div>
              )}

              <div className="config-field" style={{ marginTop: 14 }}>
                <label className="config-label" htmlFor="cfg-connstr">Connection String</label>
                {settingsLoading
                  ? <div className="config-loading">Loading…</div>
                  : <textarea
                      id="cfg-connstr"
                      className="config-textarea"
                      rows={5}
                      value={connStrDraft}
                      onChange={e => { setConnStrDraft(e.target.value); setConnTestResult(null) }}
                      spellCheck={false}
                    />
                }
              </div>
              {connStrError && <div className="config-error">{connStrError}</div>}
              {connStrSaved && <div className="config-success">Saved.</div>}
              {connTestResult && (
                <div className={connTestResult.ok ? 'config-success' : 'config-error'}>
                  {connTestResult.ok ? '✓ Connection verified — this identity has access.' : `✗ ${connTestResult.message}`}
                </div>
              )}
              <div className="conn-btn-row">
                <button
                  type="button"
                  className="auth-btn secondary"
                  onClick={handleTestConnection}
                  disabled={connTesting || settingsLoading || !connStrDraft.trim()}
                >
                  {connTesting ? 'Testing…' : 'Test Connection'}
                </button>
                <button
                  type="button"
                  className="config-save-btn conn-save"
                  onClick={handleSaveConnStr}
                  disabled={connStrSaving || settingsLoading}
                >
                  {connStrSaving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>

            <div className="settings-divider" />

            <div className="settings-body">
              <div className="settings-section-label">Logging</div>

              {settingsLoading && <div className="config-loading">Loading…</div>}

              {!settingsLoading && logDraft && (
                <>
                  <div className="config-field">
                    <label className="config-label" htmlFor="cfg-loglevel">Log Level</label>
                    <select
                      id="cfg-loglevel"
                      className="config-select"
                      value={logDraft.LOG_LEVEL}
                      onChange={e => setLogDraft(d => d ? { ...d, LOG_LEVEL: e.target.value } : d)}
                    >
                      <option value="debug">debug</option>
                      <option value="info">info</option>
                      <option value="warn">warn</option>
                      <option value="error">error</option>
                    </select>
                  </div>

                  <div className="config-field">
                    <label className="config-label">Log Path</label>
                    <div className="folder-picker-row">
                      <span className="folder-picker-display" title={logDraft.LOG_PATH || 'Not set'}>
                        {logDraft.LOG_PATH || 'Not set'}
                      </span>
                      <button
                        type="button"
                        className="auth-btn secondary folder-browse-btn"
                        onClick={handleBrowseFolder}
                        disabled={browsing}
                      >
                        {browsing ? 'Opening…' : 'Browse…'}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {!settingsLoading && logError && <div className="config-error">{logError}</div>}
              {logSaved && <div className="config-success">Saved.</div>}
              <div className="config-hint" style={{ marginBottom: 8 }}>Requires server restart to take effect.</div>
              <button
                type="button"
                className="config-save-btn"
                onClick={handleSaveLogging}
                disabled={logSaving || settingsLoading || !logDraft}
              >
                {logSaving ? 'Saving…' : 'Save'}
              </button>
            </div>

            <div className="settings-divider" />

            <div className="settings-body">
              <div className="settings-section-label">AI (Ollama)</div>

              {settingsLoading && <div className="config-loading">Loading…</div>}

              {!settingsLoading && aiDraft && (
                <>
                  <div className="config-field">
                    <label className="config-label" htmlFor="cfg-ollama-url">Ollama Base URL</label>
                    <input
                      id="cfg-ollama-url"
                      className="config-input"
                      type="text"
                      value={aiDraft.OLLAMA_BASE_URL}
                      placeholder="http://localhost:11434"
                      spellCheck={false}
                      onChange={e => {
                        const value = e.target.value
                        setAiDraft(d => d ? { ...d, OLLAMA_BASE_URL: value } : d)
                        setAiTestResult(null)
                        setAiModels([])
                      }}
                    />
                  </div>

                  <div className="config-field">
                    <label className="config-label" htmlFor="cfg-ollama-model">Model</label>
                    <select
                      id="cfg-ollama-model"
                      className="config-select"
                      value={aiDraft.OLLAMA_MODEL}
                      onChange={e => setAiDraft(d => d ? { ...d, OLLAMA_MODEL: e.target.value } : d)}
                    >
                      <option value="">— select a model —</option>
                      {aiDraft.OLLAMA_MODEL && !aiModels.includes(aiDraft.OLLAMA_MODEL) && (
                        <option value={aiDraft.OLLAMA_MODEL}>{aiDraft.OLLAMA_MODEL} (saved)</option>
                      )}
                      {aiModels.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                    <div className="config-hint">
                      Models come from <code>ollama list</code>. Pull more with <code>ollama pull &lt;name&gt;</code>.
                    </div>
                  </div>
                </>
              )}

              {aiError && <div className="config-error">{aiError}</div>}
              {aiSaved && <div className="config-success">Saved.</div>}
              {aiTestResult && (
                <div className={aiTestResult.ok ? 'config-success' : 'config-error'}>
                  {aiTestResult.ok
                    ? `✓ Ollama reachable — ${aiTestResult.models?.length ?? 0} model${(aiTestResult.models?.length ?? 0) !== 1 ? 's' : ''} installed.`
                    : `✗ ${aiTestResult.message}`}
                </div>
              )}
              <div className="config-hint" style={{ marginBottom: 8 }}>
                Conversation content is sent only to your local Ollama instance.
              </div>
              <div className="conn-btn-row">
                <button
                  type="button"
                  className="auth-btn secondary"
                  onClick={handleTestOllama}
                  disabled={aiTesting || settingsLoading || !aiDraft}
                >
                  {aiTesting ? 'Testing…' : 'Test Ollama'}
                </button>
                <button
                  type="button"
                  className="config-save-btn conn-save"
                  onClick={handleSaveAi}
                  disabled={aiSaving || settingsLoading || !aiDraft}
                >
                  {aiSaving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  )
}

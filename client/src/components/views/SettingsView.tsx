import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Bluetooth,
  HardDrive,
  Lock,
  Monitor,
  Printer,
  ShieldCheck,
  Smartphone,
  Tv,
  Wifi,
} from 'lucide-react';
import { NavItem } from '../layout/Sidebar.tsx';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { getOfflineQueueState, syncQueuedMutations } from '../../services/api.ts';
import { printerService } from '../../services/printerService.ts';

interface SettingsViewProps {
  onNavigate: (view: NavItem) => void;
  systemStatus: SystemStatusState;
}

function formatSyncTimestamp(value: string | null | undefined): string {
  if (!value) return 'Not synced yet';
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return 'Waiting for a valid event';
  return timestamp.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
  });
}

export function SettingsView({ onNavigate, systemStatus }: SettingsViewProps) {
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const [queuedChanges, setQueuedChanges] = useState(0);
  const database = systemStatus.health?.data?.database;
  const googleSheets = systemStatus.health?.data?.googleSheets;
  const origin = useMemo(() => window.location.origin.replace(/\/$/, ''), []);
  const staffUrl = `${origin}/`;
  const displayUrl = `${origin}/display`;

  const refreshOfflineQueue = async () => {
    const records = await getOfflineQueueState();
    setQueuedChanges(records.filter((record) => record.status === 'queued' || record.status === 'syncing').length);
  };

  useEffect(() => {
    void refreshOfflineQueue();
    const timer = window.setInterval(() => void refreshOfflineQueue(), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const copyToClipboard = async (value: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const temporaryInput = document.createElement('textarea');
        temporaryInput.value = value;
        temporaryInput.setAttribute('readonly', '');
        temporaryInput.style.position = 'fixed';
        temporaryInput.style.opacity = '0';
        document.body.appendChild(temporaryInput);
        temporaryInput.select();
        document.execCommand('copy');
        temporaryInput.remove();
      }
      setCopiedValue(value);
      window.setTimeout(() => setCopiedValue(null), 1800);
    } catch {
      setCopiedValue(null);
    }
  };

  const [printerStatus, setPrinterStatus] = useState(printerService.getStatus());
  const [printerFeedback, setPrinterFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [connectionType, setConnectionType] = useState(printerService.getConnectionType());
  const [networkIp, setNetworkIp] = useState(printerService.getNetworkConfig().ip);
  const [networkPort, setNetworkPort] = useState(printerService.getNetworkConfig().port);
  const [isTestingNetwork, setIsTestingNetwork] = useState(false);
  const [networkReachability, setNetworkReachability] = useState<'IDLE' | 'CONNECTED' | 'UNREACHABLE'>('IDLE');

  const handleConnectionTypeChange = (newType: typeof connectionType) => {
    setConnectionType(newType);
    printerService.setConnectionType(newType);
    setPrinterStatus(printerService.getStatus());
    setPrinterFeedback({
      type: 'info',
      text: `Switched active print engine to ${newType}.`,
    });
    setTimeout(() => setPrinterFeedback(null), 3000);
  };

  const handleConnectBluetooth = async () => {
    setPrinterFeedback({ type: 'info', text: 'Requesting Bluetooth device...' });
    const res = await printerService.connectBluetooth();
    setPrinterStatus(printerService.getStatus());
    if (res.success) {
      setPrinterFeedback({ type: 'success', text: 'KP206B-UB Bluetooth connected successfully.' });
    } else {
      setPrinterFeedback({ type: 'error', text: res.error || 'Connection failed.' });
    }
    setTimeout(() => setPrinterFeedback(null), 4000);
  };

  const handleTestNetworkConnection = async () => {
    setIsTestingNetwork(true);
    setPrinterFeedback({ type: 'info', text: `Probing printer at ${networkIp}:${networkPort}...` });
    try {
      const res = await printerService.testNetworkConnection(networkIp, networkPort);
      setPrinterStatus(printerService.getStatus());
      if (res.success) {
        setNetworkReachability('CONNECTED');
        setPrinterFeedback({
          type: 'success',
          text: `● Connected: Network printer reachable at ${networkIp}:${networkPort}.`,
        });
      } else {
        setNetworkReachability('UNREACHABLE');
        setPrinterFeedback({
          type: 'error',
          text: `● Not reachable: ${res.error || 'Check printer IP and Wi-Fi connection.'}`,
        });
      }
    } catch (err: any) {
      setNetworkReachability('UNREACHABLE');
      setPrinterFeedback({
        type: 'error',
        text: `● Not reachable: ${err?.message || 'Connection test failed.'}`,
      });
    } finally {
      setIsTestingNetwork(false);
    }
  };

  const handleSaveNetworkSettings = () => {
    printerService.saveNetworkConfig(networkIp, networkPort);
    printerService.setConnectionType(connectionType);
    setPrinterStatus(printerService.getStatus());
    setPrinterFeedback({
      type: 'success',
      text: `Printer network settings saved (${networkIp}:${networkPort}).`,
    });
    setTimeout(() => setPrinterFeedback(null), 3000);
  };

  const handleTestPrint = () => {
    const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const connLabel = connectionType === 'NETWORK'
      ? `Network Wi-Fi (${networkIp}:${networkPort})`
      : connectionType === 'BLUETOOTH'
      ? (printerStatus.isConnected ? 'Bluetooth Connected' : 'Bluetooth (Not Connected)')
      : connectionType === 'USB'
      ? 'USB ESC/POS'
      : 'Browser Universal 58mm';

    const html = `
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center">PRINTER HARDWARE TEST</div>
      <div class="center">KP206B-UB 58mm ESC/POS</div>
      <div class="double-divider"></div>
      <div>Device: KP206B-UB</div>
      <div>Paper: 58mm (32 chars)</div>
      <div>Speed: 90mm/s</div>
      <div>Connection: ${connLabel}</div>
      ${connectionType === 'NETWORK' ? `<div>Network Target: ${networkIp}:${networkPort}</div>` : ''}
      <div>Timestamp: ${timestamp}</div>
      <div class="divider"></div>
      <div class="center bold">TEST PRINT OK</div>
    `;
    printerService.printHtml58mm('KP206B-UB Hardware Test', html);
    setPrinterFeedback({ type: 'success', text: 'Test print sent to printer.' });
    setTimeout(() => setPrinterFeedback(null), 3000);
  };

  const retryQueuedChanges = async () => {
    await syncQueuedMutations();
    await refreshOfflineQueue();
    await systemStatus.refreshHealth();
  };

  return (
    <div className="settings-page view-container">
      <section className="settings-hero">
        <div className="settings-hero-copy">
          <button type="button" className="settings-back-link" onClick={() => onNavigate('dashboard')}>
            <ArrowLeft size={15} />
            Back to dashboard
          </button>
          <span className="settings-eyebrow">CLOUD &amp; DEVICE SETTINGS</span>
          <h1>One shared workspace, every device.</h1>
          <p>
            Staff devices, the TV board, offline cache, and live data all stay in sync without a shop PC.
          </p>
        </div>

        <div className="settings-status-row" aria-label="System connection status">
          <div className={`settings-health-pill ${systemStatus.isOnline ? 'is-online' : 'is-offline'}`}>
            <span className="settings-status-dot" />
            <span>{systemStatus.isOnline ? 'Cloud online' : 'Offline cache active'}</span>
          </div>
          <div className="settings-health-pill">
            <Wifi size={14} />
            <span>{queuedChanges === 0 ? 'Changes synchronized' : `${queuedChanges} change${queuedChanges === 1 ? '' : 's'} waiting`}</span>
          </div>
          <div className="settings-health-pill">
            <ShieldCheck size={14} />
            <span>Encrypted HTTPS</span>
          </div>
        </div>
      </section>

      <section className="settings-topology" aria-label="Cloud system topology">
        <div className="settings-topology-copy">
          <span className="settings-panel-kicker">SHARED CLOUD DATA</span>
          <h2>Every screen has its own session. The data remains authoritative.</h2>
          <p>
            Firebase protects staff access, Supabase stores operational data and sends live updates, and each browser keeps a device cache for temporary internet loss.
          </p>
        </div>
        <div className="settings-topology-nodes" aria-hidden="true">
          <div className="settings-node settings-node-host"><Cloud size={19} /><span>Cloud</span></div>
          <span className="settings-node-line" />
          <div className="settings-node"><Smartphone size={18} /><span>Staff</span></div>
          <div className="settings-node"><Tv size={18} /><span>TV</span></div>
        </div>
      </section>

      <section className="settings-redesign-grid">
        <article className="settings-panel settings-panel-host">
          <header className="settings-panel-header">
            <div className="settings-panel-icon"><Monitor size={19} /></div>
            <div>
              <span className="settings-panel-kicker">DEVICE LINKS</span>
              <h2>Open the right screen on each device</h2>
            </div>
          </header>
          <p className="settings-panel-description">
            Use the staff link for phones and tablets. Keep the display link open on the TV; it remains public and never requests a staff login.
          </p>

          <div className="settings-host-list">
            <div className="settings-host-address">
              <div className="settings-address-heading">
                <Cloud size={15} />
                <span>Current secure deployment</span>
              </div>
              <div className="settings-endpoints">
                <div className="settings-endpoint">
                  <div className="settings-endpoint-copy">
                    <span><Smartphone size={14} /> Staff, tablet or mobile</span>
                    <code className="settings-url">{staffUrl}</code>
                  </div>
                  <button type="button" className="settings-copy-button" onClick={() => void copyToClipboard(staffUrl)} aria-label="Copy staff dashboard link">
                    {copiedValue === staffUrl ? <Check size={16} /> : <Copy size={16} />}
                    <span>{copiedValue === staffUrl ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div className="settings-endpoint">
                  <div className="settings-endpoint-copy">
                    <span><Tv size={14} /> Customer TV display</span>
                    <code className="settings-url">{displayUrl}</code>
                  </div>
                  <button type="button" className="settings-copy-button" onClick={() => void copyToClipboard(displayUrl)} aria-label="Copy TV display link">
                    {copiedValue === displayUrl ? <Check size={16} /> : <Copy size={16} />}
                    <span>{copiedValue === displayUrl ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="settings-connection-note">
            <ShieldCheck size={16} />
            <span>Use the same HTTPS link on every device. Nothing needs to remain running at the shop.</span>
          </div>
        </article>

        <article className="settings-panel">
          <header className="settings-panel-header">
            <div className="settings-panel-icon"><HardDrive size={19} /></div>
            <div>
              <span className="settings-panel-kicker">DATA &amp; OFFLINE SAFETY</span>
              <h2>Cloud source of truth with local resilience</h2>
            </div>
          </header>
          <dl className="settings-data-list">
            <div className="settings-data-row">
              <dt>Database</dt>
              <dd>{database?.engine || 'Supabase PostgreSQL'} <span className="settings-inline-status">{database?.status || 'checking'}</span></dd>
            </div>
            <div className="settings-data-row">
              <dt>Browser cache</dt>
              <dd>IndexedDB enabled</dd>
            </div>
            <div className="settings-data-row">
              <dt>Queued changes</dt>
              <dd>{queuedChanges}</dd>
            </div>
            <div className="settings-data-row">
              <dt>Realtime</dt>
              <dd>{systemStatus.socketConnected ? 'Connected' : 'Reconnecting automatically'}</dd>
            </div>
          </dl>
          {queuedChanges > 0 && (
            <button type="button" className="btn btn-secondary compact" style={{ marginTop: '0.9rem' }} onClick={() => void retryQueuedChanges()}>
              Try cloud sync now
            </button>
          )}
        </article>

        <article className="settings-panel settings-panel-printer">
          <header className="settings-panel-header">
            <div className="settings-panel-icon"><Printer size={19} /></div>
            <div>
              <span className="settings-panel-kicker">HARDWARE INTEGRATION</span>
              <h2>KP206B-UB 58mm Printer</h2>
            </div>
          </header>
          <p className="settings-panel-description">
            Thermal ESC/POS receipt printer for live operational sheets, group receipts, and advance booking timings (58mm, 90mm/s).
          </p>

          {/* Connection Type Selection Tabs */}
          <div style={{ marginTop: '0.75rem', marginBottom: '0.9rem' }}>
            <label style={{ fontSize: '0.78rem', color: '#94a3b8', fontWeight: 600, display: 'block', marginBottom: '0.35rem' }}>
              Connection Method
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.4rem' }}>
              {[
                { id: 'BROWSER', label: 'Universal 58mm' },
                { id: 'BLUETOOTH', label: 'Bluetooth' },
                { id: 'NETWORK', label: 'Wi-Fi / Network' },
                { id: 'USB', label: 'USB Direct' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleConnectionTypeChange(m.id as any)}
                  className={`btn compact ${connectionType === m.id ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ fontSize: '0.76rem', padding: '0.35rem 0.6rem', textAlign: 'center' }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <dl className="settings-data-list">
            <div className="settings-data-row">
              <dt>Active Connection</dt>
              <dd>
                <strong>
                  {connectionType === 'NETWORK'
                    ? 'Wi-Fi / Network IP'
                    : connectionType === 'BLUETOOTH'
                    ? 'Web Bluetooth'
                    : connectionType === 'USB'
                    ? 'USB ESC/POS'
                    : 'Universal Browser Print'}
                </strong>
              </dd>
            </div>
            <div className="settings-data-row">
              <dt>Hardware Status</dt>
              <dd>
                {connectionType === 'NETWORK' ? (
                  networkReachability === 'CONNECTED' ? (
                    <span className="settings-inline-status is-online">● Connected ({networkIp}:{networkPort})</span>
                  ) : networkReachability === 'UNREACHABLE' ? (
                    <span className="settings-inline-status" style={{ color: '#f87171' }}>● Not reachable</span>
                  ) : (
                    <span className="settings-inline-status" style={{ color: '#fbbf24' }}>● Configured ({networkIp}:{networkPort})</span>
                  )
                ) : connectionType === 'BLUETOOTH' ? (
                  printerStatus.isConnected ? (
                    <span className="settings-inline-status is-online">● Connected ({printerStatus.deviceName})</span>
                  ) : printerStatus.isSupported ? (
                    <span className="settings-inline-status" style={{ color: '#94a3b8' }}>● Disconnected</span>
                  ) : (
                    <span className="settings-inline-status" style={{ color: '#64748b' }}>Not supported in this browser</span>
                  )
                ) : connectionType === 'USB' ? (
                  <span className="settings-inline-status" style={{ color: '#94a3b8' }}>Ready (via WebUSB)</span>
                ) : (
                  <span className="settings-inline-status is-online">● Always Ready (System 58mm)</span>
                )}
              </dd>
            </div>
          </dl>

          {/* Network IP / Port Fields when Network is active */}
          {connectionType === 'NETWORK' && (
            <div style={{
              marginTop: '0.85rem',
              padding: '0.85rem',
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: '8px',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '0.65rem' }}>
                <div>
                  <label style={{ fontSize: '0.75rem', color: '#94a3b8', display: 'block', marginBottom: '0.25rem' }}>
                    Printer IP Address
                  </label>
                  <input
                    type="text"
                    value={networkIp}
                    onChange={(e) => setNetworkIp(e.target.value)}
                    placeholder="192.168.1.100"
                    style={{
                      width: '100%',
                      padding: '0.4rem 0.6rem',
                      background: 'rgba(11, 14, 20, 0.8)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      borderRadius: '6px',
                      color: '#fff',
                      fontSize: '0.82rem',
                      fontFamily: 'monospace',
                    }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.75rem', color: '#94a3b8', display: 'block', marginBottom: '0.25rem' }}>
                    Port
                  </label>
                  <input
                    type="number"
                    value={networkPort}
                    onChange={(e) => setNetworkPort(parseInt(e.target.value, 10) || 9100)}
                    placeholder="9100"
                    style={{
                      width: '100%',
                      padding: '0.4rem 0.6rem',
                      background: 'rgba(11, 14, 20, 0.8)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      borderRadius: '6px',
                      color: '#fff',
                      fontSize: '0.82rem',
                      fontFamily: 'monospace',
                    }}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={handleTestNetworkConnection}
                  disabled={isTestingNetwork}
                >
                  <span>{isTestingNetwork ? 'Testing...' : 'Test Connection'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary compact"
                  onClick={handleSaveNetworkSettings}
                >
                  <span>Save Settings</span>
                </button>
              </div>
            </div>
          )}

          {printerFeedback && (
            <div
              style={{
                marginTop: '0.75rem',
                fontSize: '0.78rem',
                padding: '0.45rem 0.75rem',
                borderRadius: '6px',
                background: printerFeedback.type === 'error'
                  ? 'rgba(248, 113, 113, 0.15)'
                  : printerFeedback.type === 'success'
                  ? 'rgba(52, 211, 153, 0.15)'
                  : 'rgba(56, 189, 248, 0.15)',
                color: printerFeedback.type === 'error'
                  ? '#f87171'
                  : printerFeedback.type === 'success'
                  ? '#34d399'
                  : '#38bdf8',
                border: `1px solid ${
                  printerFeedback.type === 'error'
                    ? 'rgba(248, 113, 113, 0.3)'
                    : printerFeedback.type === 'success'
                    ? 'rgba(52, 211, 153, 0.3)'
                    : 'rgba(56, 189, 248, 0.3)'
                }`,
              }}
            >
              {printerFeedback.text}
            </div>
          )}

          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem', flexWrap: 'wrap' }}>
            {connectionType === 'BLUETOOTH' && printerStatus.isSupported && !printerStatus.isConnected && (
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={handleConnectBluetooth}
              >
                <Bluetooth size={14} />
                <span>Connect Bluetooth</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary compact"
              onClick={handleTestPrint}
            >
              <Printer size={14} />
              <span>Test Print (58mm)</span>
            </button>
          </div>

          <div className="settings-connection-note" style={{ marginTop: '0.85rem' }}>
            <span>Supports direct ESC/POS via Network Wi-Fi (IP/Port 9100) or Web Bluetooth, with automatic 58mm system print roll fallback.</span>
          </div>
        </article>

        <article className="settings-panel settings-panel-install">
          <header className="settings-panel-header">
            <div className="settings-panel-icon"><Smartphone size={19} /></div>
            <div>
              <span className="settings-panel-kicker">DEVICE EXPERIENCE</span>
              <h2>Install it like an app</h2>
            </div>
          </header>
          <ol className="settings-steps">
            <li><span>1</span><p>Open the staff or TV link from this screen.</p></li>
            <li><span>2</span><p>Use “Add to Home Screen” or “Install app” in the browser menu.</p></li>
            <li><span>3</span><p>When internet drops, continue on a device that has already opened the app; its queued work syncs automatically later.</p></li>
          </ol>
        </article>

        <article className="settings-panel settings-panel-security">
          <header className="settings-panel-header">
            <div className="settings-panel-icon"><Lock size={19} /></div>
            <div>
              <span className="settings-panel-kicker">ACCESS &amp; PRIVACY</span>
              <h2>Protected staff workspace</h2>
            </div>
          </header>
          <p className="settings-panel-description">
            Staff areas require Firebase email/password sign-in. The TV route exposes only live setup status and timers—never customer phones, booking details, or staff data.
          </p>
        </article>

        <article className="settings-panel settings-panel-mirror">
          <header className="settings-panel-header">
            <div className="settings-panel-icon">
              {googleSheets?.configured ? <Cloud size={19} /> : <CloudOff size={19} />}
            </div>
            <div>
              <span className="settings-panel-kicker">AUTOMATIC CLOUD BACKUP</span>
              <h2>Google Sheets event mirror</h2>
            </div>
          </header>
          <p className="settings-panel-description">
            Every meaningful booking or session event enters a durable cloud queue automatically. Google Sheets never blocks the dashboard; unavailable backups retry when the secure connection returns.
          </p>
          <dl className="settings-data-list settings-mirror-list">
            <div className="settings-data-row">
              <dt>Sync mode</dt>
              <dd><span className="settings-inline-status">automatic queue</span></dd>
            </div>
            <div className="settings-data-row">
              <dt>Last backup</dt>
              <dd>{formatSyncTimestamp(googleSheets?.lastSyncedAt)}</dd>
            </div>
            <div className="settings-data-row">
              <dt>Backup events waiting</dt>
              <dd>{googleSheets?.pendingCount || 0}</dd>
            </div>
            <div className="settings-data-row">
              <dt>Customer phones</dt>
              <dd>{googleSheets?.includeCustomerPhone ? 'Included by secure configuration' : 'Hidden by default'}</dd>
            </div>
          </dl>
        </article>
      </section>
    </div>
  );
}

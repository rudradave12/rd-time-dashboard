import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bluetooth,
  CheckCircle2,
  Globe,
  Printer,
  RefreshCw,
  Usb,
  Wifi,
} from 'lucide-react';
import { printerService, type DirectPrinterKind } from '../../services/printerService.ts';
import { EmptyStateIllustration } from '../common/RdIllustrations.tsx';
import type { FullAppRoute } from '../../utils/navigationModel.ts';

interface HardwareSettingsViewProps {
  onNavigate: (view: FullAppRoute) => void;
}

const CONNECTION_METHODS = [
  {
    id: 'BROWSER' as const,
    label: 'Universal 58mm',
    detail: 'Works on every device via system print sheet',
    icon: Globe,
  },
  {
    id: 'BLUETOOTH' as const,
    label: 'Bluetooth Direct',
    detail: 'BLE or paired Bluetooth Classic thermal printer',
    icon: Bluetooth,
  },
  {
    id: 'NETWORK' as const,
    label: 'Wi-Fi / LAN IP',
    detail: 'Direct network ESC/POS socket (port 9100)',
    icon: Wifi,
  },
  {
    id: 'USB' as const,
    label: 'USB Direct',
    detail: 'WebUSB or USB Serial COM port connection',
    icon: Usb,
  },
];

export const HardwareSettingsView: React.FC<HardwareSettingsViewProps> = ({ onNavigate }) => {
  const [printerStatus, setPrinterStatus] = useState(printerService.getStatus());
  const [printerFeedback, setPrinterFeedback] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [connectionType, setConnectionType] = useState(printerService.getConnectionType());
  const [networkIp, setNetworkIp] = useState(printerService.getNetworkConfig().ip);
  const [networkPort, setNetworkPort] = useState(printerService.getNetworkConfig().port);
  const [isTestingNetwork, setIsTestingNetwork] = useState(false);
  const [networkReachability, setNetworkReachability] = useState<'IDLE' | 'CONNECTED' | 'UNREACHABLE'>('IDLE');

  const printerCaps = printerService.getCapabilities();

  useEffect(() => {
    void printerService.reconnect().then(() => setPrinterStatus(printerService.getStatus()));
  }, []);

  const handleConnectionTypeChange = (newType: typeof connectionType) => {
    setConnectionType(newType);
    printerService.setConnectionType(newType);
    setPrinterStatus(printerService.getStatus());
    setPrinterFeedback({
      type: 'info',
      text: `Switched active print mode to ${newType}.`,
    });
    window.setTimeout(() => setPrinterFeedback(null), 3200);
  };

  const handleConnectPrinter = async (kind: DirectPrinterKind) => {
    setPrinterFeedback({ type: 'info', text: 'Select your KP206B-UB printer in the browser chooser…' });
    const res =
      kind === 'ble'
        ? await printerService.connectBluetooth()
        : kind === 'serial'
          ? await printerService.connectSerial()
          : await printerService.connectUsb();
    const status = printerService.getStatus();
    setPrinterStatus(status);
    if (res.success) {
      setPrinterFeedback({
        type: 'success',
        text: `Printer connected: ${status.deviceName}. Tap "Test Print (58mm)" to verify paper feed.`,
      });
      window.setTimeout(() => setPrinterFeedback(null), 5000);
    } else {
      setPrinterFeedback({ type: 'error', text: res.error || 'Unable to connect to printer.' });
    }
  };

  const handleDisconnectPrinter = async () => {
    await printerService.disconnect();
    setPrinterStatus(printerService.getStatus());
    setPrinterFeedback({ type: 'info', text: 'Printer disconnected.' });
    window.setTimeout(() => setPrinterFeedback(null), 3000);
  };

  const handleTestNetworkConnection = async () => {
    setIsTestingNetwork(true);
    setPrinterFeedback({ type: 'info', text: `Testing printer connection at ${networkIp}:${networkPort}…` });
    try {
      const res = await printerService.testNetworkConnection(networkIp, networkPort);
      setPrinterStatus(printerService.getStatus());
      if (res.success) {
        setNetworkReachability('CONNECTED');
        setPrinterFeedback({
          type: 'success',
          text: `Connected: Network printer reachable at ${networkIp}:${networkPort}.`,
        });
      } else {
        setNetworkReachability('UNREACHABLE');
        setPrinterFeedback({
          type: 'error',
          text: `Not reachable: ${res.error || 'Check printer IP and lounge Wi-Fi.'}`,
        });
      }
    } catch (err: any) {
      setNetworkReachability('UNREACHABLE');
      setPrinterFeedback({
        type: 'error',
        text: `Not reachable: ${err?.message || 'Connection test failed.'}`,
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
      text: `Saved printer address (${networkIp}:${networkPort}).`,
    });
    window.setTimeout(() => setPrinterFeedback(null), 3000);
  };

  const handleTestPrint = async () => {
    const isDirect = connectionType === 'BLUETOOTH' || connectionType === 'USB';
    if (isDirect) setPrinterFeedback({ type: 'info', text: 'Sending 58mm test receipt to printer…' });
    const printedDirectly = await printerService.printTestPage();
    setPrinterStatus(printerService.getStatus());
    if (!isDirect) {
      setPrinterFeedback({ type: 'success', text: 'Test receipt sent to the system print sheet.' });
      window.setTimeout(() => setPrinterFeedback(null), 3000);
    } else if (printedDirectly) {
      setPrinterFeedback({ type: 'success', text: 'Test receipt printed directly on the 58mm printer.' });
      window.setTimeout(() => setPrinterFeedback(null), 4000);
    } else {
      setPrinterFeedback({
        type: 'error',
        text: `Direct print failed: ${printerService.getLastError() || 'unknown error'} — opened the system print sheet instead.`,
      });
    }
  };

  const statusTone =
    connectionType === 'BROWSER'
      ? 'success'
      : connectionType === 'NETWORK'
        ? networkReachability === 'CONNECTED'
          ? 'success'
          : networkReachability === 'UNREACHABLE'
            ? 'error'
            : 'warning'
        : printerStatus.isConnected
          ? 'success'
          : !printerCaps.secureContext
            ? 'error'
            : 'muted';

  const statusText =
    connectionType === 'BROWSER'
      ? 'Always Ready · System 58mm Sheet'
      : connectionType === 'NETWORK'
        ? networkReachability === 'CONNECTED'
          ? `Connected (${networkIp}:${networkPort})`
          : networkReachability === 'UNREACHABLE'
            ? `Not reachable (${networkIp}:${networkPort})`
            : `Configured (${networkIp}:${networkPort})`
        : printerStatus.isConnected
          ? `Connected (${printerStatus.deviceName})`
          : !printerCaps.secureContext
            ? 'Requires HTTPS or localhost'
            : printerStatus.isSupported
              ? 'Ready to pair — Disconnected'
              : 'Direct mode requires Chrome or Edge';

  return (
    <div className="rd-hardware-page view-container" data-testid="hardware-settings-view">
      {/* Hero Banner */}
      <section className="rd-hero-card rd-subpage-hero">
        <div className="rd-subpage-hero-copy">
          <div style={{ marginBottom: '0.45rem' }}>
            <button
              type="button"
              className="rd-hero-btn-glass"
              onClick={() => onNavigate('settings')}
              style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
            >
              <ArrowLeft size={15} />
              <span>Back to Settings</span>
            </button>
          </div>
          <span className="rd-hero-eyebrow">Receipt Printer &amp; Hardware</span>
          <h1 className="rd-dash-hero-title">KP206B-UB 58mm Thermal Printer</h1>
          <p className="rd-dash-hero-sub">
            Configure ESC/POS receipt output for live session sheets, group receipts, POS bills, and advance booking tickets.
          </p>
        </div>
        <div className="rd-dash-hero-actions">
          <button
            type="button"
            className="rd-hero-btn-primary"
            onClick={() => void handleTestPrint()}
          >
            <Printer size={16} />
            <span>Test Print (58mm)</span>
          </button>
        </div>
      </section>

      {/* Hardware Overview + Connection Cards */}
      <div className="rd-hardware-grid">
        <article className="rd-glass-panel rd-hardware-status-card">
          <div className="rd-hardware-visual-row">
            <div className="rd-hardware-diagram">
              <EmptyStateIllustration variant="printer" />
            </div>
            <div className="rd-hardware-visual-copy">
              <span className="rd-kicker">ACTIVE RECEIPT ENGINE</span>
              <h2>58mm ESC/POS · 90mm/s</h2>
              <div className={`rd-hardware-status-chip tone-${statusTone}`}>
                <CheckCircle2 size={14} />
                <span>{statusText}</span>
              </div>
            </div>
          </div>

          <div className="rd-hardware-method-section">
            <span className="rd-kicker" style={{ display: 'block', marginBottom: '0.55rem' }}>
              CHOOSE CONNECTION METHOD
            </span>
            <div className="rd-hardware-methods-grid">
              {CONNECTION_METHODS.map((method) => {
                const Icon = method.icon;
                const active = connectionType === method.id;
                return (
                  <button
                    key={method.id}
                    type="button"
                    className={`rd-hardware-method-card ${active ? 'is-active' : ''}`}
                    onClick={() => handleConnectionTypeChange(method.id)}
                    aria-pressed={active}
                  >
                    <span className="rd-hardware-method-icon">
                      <Icon size={18} />
                    </span>
                    <span className="rd-hardware-method-copy">
                      <strong>{method.label}</strong>
                      <span>{method.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {printerFeedback && (
            <div
              role={printerFeedback.type === 'error' ? 'alert' : 'status'}
              className={
                printerFeedback.type === 'error'
                  ? 'apple-error-banner'
                  : printerFeedback.type === 'success'
                    ? 'pos-info-banner'
                    : 'pos-sync-banner'
              }
              style={{ marginTop: '0.85rem', padding: '0.7rem 0.9rem', fontSize: '0.82rem', fontWeight: 700 }}
            >
              {printerFeedback.text}
            </div>
          )}
        </article>

        {/* Contextual Connection Configuration Panel */}
        <article className="rd-glass-panel rd-hardware-config-card">
          <div className="rd-card-head">
            <div>
              <span className="rd-kicker">DEVICE PAIRING &amp; CONTROLS</span>
              <h2>
                {connectionType === 'NETWORK'
                  ? 'Wi-Fi / Network Configuration'
                  : connectionType === 'BLUETOOTH'
                    ? 'Bluetooth Pairing Controls'
                    : connectionType === 'USB'
                      ? 'USB Direct / COM Port'
                      : 'Universal 58mm Browser Print'}
              </h2>
            </div>
          </div>

          {connectionType === 'NETWORK' && (
            <div className="rd-hardware-net-form">
              <div className="rd-hardware-net-inputs">
                <label className="rd-field-stack">
                  <span>Printer IP Address</span>
                  <input
                    type="text"
                    className="apple-input rd-mono"
                    value={networkIp}
                    onChange={(e) => setNetworkIp(e.target.value)}
                    placeholder="192.168.1.100"
                  />
                </label>
                <label className="rd-field-stack">
                  <span>Port</span>
                  <input
                    type="number"
                    className="apple-input rd-mono"
                    value={networkPort}
                    onChange={(e) => setNetworkPort(parseInt(e.target.value, 10) || 9100)}
                    placeholder="9100"
                  />
                </label>
              </div>
              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleTestNetworkConnection()}
                  disabled={isTestingNetwork}
                  style={{ minHeight: '44px' }}
                >
                  <RefreshCw size={15} />
                  <span>{isTestingNetwork ? 'Probing…' : 'Test Connection'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSaveNetworkSettings}
                  style={{ minHeight: '44px' }}
                >
                  <span>Save Network Settings</span>
                </button>
              </div>
            </div>
          )}

          {(connectionType === 'BLUETOOTH' || connectionType === 'USB') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--rd-ink-muted)', lineHeight: 1.5 }}>
                {connectionType === 'BLUETOOTH'
                  ? 'For Bluetooth Classic, pair the printer in your phone or PC Bluetooth settings first (PIN is usually 0000 or 1234), then connect below. Bluetooth LE printers pair directly.'
                  : 'Connect your 58mm printer via USB cable using Chrome or Edge. On Windows with the printer driver installed, Universal 58mm also works without re-pairing.'}
              </p>

              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                {printerStatus.isConnected && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleDisconnectPrinter()}
                    style={{ minHeight: '44px' }}
                  >
                    <span>Disconnect Printer</span>
                  </button>
                )}

                {connectionType === 'BLUETOOTH' && !printerStatus.isConnected && printerCaps.serial && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleConnectPrinter('serial')}
                    style={{ minHeight: '44px' }}
                  >
                    <Bluetooth size={15} />
                    <span>Paired Bluetooth (Classic)</span>
                  </button>
                )}

                {connectionType === 'BLUETOOTH' && !printerStatus.isConnected && printerCaps.ble && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void handleConnectPrinter('ble')}
                    style={{ minHeight: '44px' }}
                  >
                    <Bluetooth size={15} />
                    <span>Bluetooth LE</span>
                  </button>
                )}

                {connectionType === 'USB' && !printerStatus.isConnected && printerCaps.usb && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleConnectPrinter('usb')}
                    style={{ minHeight: '44px' }}
                  >
                    <Usb size={15} />
                    <span>Connect USB</span>
                  </button>
                )}

                {connectionType === 'USB' && !printerStatus.isConnected && printerCaps.serial && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void handleConnectPrinter('serial')}
                    style={{ minHeight: '44px' }}
                  >
                    <Usb size={15} />
                    <span>USB Serial (COM Port)</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {connectionType === 'BROWSER' && (
            <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--rd-ink-muted)', lineHeight: 1.55 }}>
              Universal 58mm formats receipts cleanly for any installed OS thermal printer driver on Windows, macOS, Android, or iOS. If direct USB or Bluetooth printing ever fails, RD Time falls back here automatically.
            </p>
          )}

          <div className="rd-hardware-footer-bar">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleTestPrint()}
              style={{ minHeight: '46px', width: '100%' }}
            >
              <Printer size={16} />
              <span>Run 58mm Test Print</span>
            </button>
          </div>
        </article>
      </div>
    </div>
  );
};

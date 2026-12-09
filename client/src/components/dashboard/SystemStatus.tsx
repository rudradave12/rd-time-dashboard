import { Server, Database, Radio, Wifi, RefreshCw } from 'lucide-react';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';

interface SystemStatusProps {
  status: SystemStatusState;
}

export function SystemStatus({ status }: SystemStatusProps) {
  const { health, isOnline, socketConnected, pingLatency, refreshHealth, testPing, isLoading } = status;
  const dbHealth = health?.data?.database;
  const networkInfo = health?.data?.network;

  return (
    <div className="card system-status-panel">
      <div className="section-header" style={{ marginBottom: '1rem' }}>
        <span style={{ fontSize: '0.8125rem', fontWeight: 800, letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
          SYSTEM HEALTH & LOCAL NETWORK
        </span>
        <button 
          id="btn-refresh-status"
          className="btn-icon" 
          onClick={refreshHealth} 
          title="Refresh health check"
          disabled={isLoading}
        >
          <RefreshCw size={14} className={isLoading ? 'pulse-dot' : ''} />
        </button>
      </div>

      <div className="system-status-grid">
        {/* Server Indicator */}
        <div className="system-status-item">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Server size={15} color="var(--accent-cyan)" />
            <span className="status-label">Server</span>
          </div>
          <span className={`badge ${isOnline ? 'badge-success' : 'badge-danger'}`}>
            {isOnline ? <span className="pulse-dot" /> : null}
            {isOnline ? 'Online' : 'Offline'}
          </span>
        </div>

        {/* Database Indicator */}
        <div className="system-status-item">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Database size={15} color="var(--accent-emerald)" />
            <span className="status-label">Database</span>
          </div>
          <span className={`badge ${dbHealth?.status === 'connected' ? 'badge-success' : 'badge-danger'}`}>
            {dbHealth?.status === 'connected' ? 'Connected' : 'Offline'}
          </span>
        </div>

        {/* Realtime WebSocket Indicator */}
        <div className="system-status-item">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Radio size={15} color="var(--accent-purple)" />
            <span className="status-label">Realtime</span>
          </div>
          <button 
            className={`badge ${socketConnected ? 'badge-success' : 'badge-warning'}`}
            style={{ cursor: 'pointer' }}
            onClick={testPing}
            title="Click to test ping"
          >
            {socketConnected ? <span className="pulse-dot" /> : null}
            {socketConnected ? (pingLatency ? `${pingLatency}ms` : 'Connected') : 'Disconnected'}
          </button>
        </div>

        {/* Network Indicator */}
        <div className="system-status-item">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Wifi size={15} color="var(--accent-amber)" />
            <span className="status-label">Network</span>
          </div>
          <span className="badge badge-neutral">
            {networkInfo?.localIps?.[0] ? networkInfo.localIps[0] : 'Local LAN'}
          </span>
        </div>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  STAFF_OPERATIONAL_MODE_CATALOG,
  STAFF_OPERATIONAL_PAGE_CATALOG,
  STAFF_RESTRICTED_AREA_CATALOG,
  type DeploymentSessionStateSnapshot,
  type ManagedStaffAccountRecord,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import {
  createAdminManagedStaffAccount,
  fetchAdminStaffAccessList,
  saveAdminStaffPermissions,
} from '../../services/staffAccessApi.ts';
import { NoPermissionView } from './NoPermissionView.tsx';
import { NO_PERMISSION_LABEL } from '../../utils/staffAccessModel.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import '../../styles/staff-access.css';

interface StaffAccessManagementViewProps {
  readonly onNavigate: (view: FullAppRoute) => void;
}

function formatIstStamp(iso: string | null | undefined): string {
  if (!iso) return 'Not available';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Not available';
  try {
    return dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return dt.toLocaleString();
  }
}

function setsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const bSet = new Set(b);
  return a.every((v) => bSet.has(v));
}

export const StaffAccessManagementView: React.FC<StaffAccessManagementViewProps> = ({
  onNavigate,
}) => {
  const { isAdmin } = useVerifiedAccountRole();
  const [accounts, setAccounts] = useState<readonly ManagedStaffAccountRecord[]>([]);
  const [deployState, setDeployState] = useState<DeploymentSessionStateSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [draftModes, setDraftModes] = useState<StaffOperationalModeKey[]>([]);
  const [draftPages, setDraftPages] = useState<StaffOperationalPageKey[]>([]);
  const [draftActive, setDraftActive] = useState<boolean>(true);
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newModes, setNewModes] = useState<StaffOperationalModeKey[]>([
    ...DEFAULT_NEW_STAFF_PERMISSIONS.allowedModes,
  ]);
  const [newPages, setNewPages] = useState<StaffOperationalPageKey[]>([
    ...DEFAULT_NEW_STAFF_PERMISSIONS.allowedPages,
  ]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useModalScrollLock(confirmSaveOpen || createOpen);

  const loadAccounts = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminStaffAccessList();
      setAccounts(res.accounts);
      setDeployState(res.deploymentSessionState);
      setSelectedUid((prev) => {
        if (prev && res.accounts.some((a) => a.firebaseUid === prev)) {
          return prev;
        }
        const firstStaff = res.accounts.find((a) => a.accountRole === 'staff');
        return firstStaff?.firebaseUid ?? res.accounts[0]?.firebaseUid ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load staff access settings.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.firebaseUid === selectedUid) ?? null,
    [accounts, selectedUid],
  );

  useEffect(() => {
    if (!selectedAccount) return;
    setDraftModes([...selectedAccount.allowedModes]);
    setDraftPages([...selectedAccount.allowedPages]);
    setDraftActive(selectedAccount.active);
    setConfirmSaveOpen(false);
  }, [selectedAccount]);

  const isDirty = useMemo(() => {
    if (!selectedAccount || selectedAccount.accountRole !== 'staff') return false;
    return (
      !setsEqual(draftModes, selectedAccount.allowedModes) ||
      !setsEqual(draftPages, selectedAccount.allowedPages) ||
      draftActive !== selectedAccount.active
    );
  }, [selectedAccount, draftModes, draftPages, draftActive]);

  const toggleMode = (mode: StaffOperationalModeKey) => {
    if (!selectedAccount || selectedAccount.accountRole !== 'staff') return;
    setDraftModes((prev) =>
      prev.includes(mode) ? prev.filter((item) => item !== mode) : [...prev, mode],
    );
    setNotice(null);
    setError(null);
  };

  const togglePage = (page: StaffOperationalPageKey) => {
    if (!selectedAccount || selectedAccount.accountRole !== 'staff') return;
    setDraftPages((prev) =>
      prev.includes(page) ? prev.filter((item) => item !== page) : [...prev, page],
    );
    setNotice(null);
    setError(null);
  };

  const handleConfirmSavePermissions = async () => {
    if (!selectedAccount || selectedAccount.accountRole !== 'staff' || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await saveAdminStaffPermissions({
        firebaseUid: selectedAccount.firebaseUid,
        allowedModes: draftModes,
        allowedPages: draftPages,
        active: draftActive,
      });
      setAccounts((prev) =>
        prev.map((row) => (row.firebaseUid === updated.firebaseUid ? updated : row)),
      );
      setConfirmSaveOpen(false);
      setNotice(
        `Saved access permissions for ${updated.displayName || updated.email || 'Staff account'}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save permissions.');
      setConfirmSaveOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscardDraft = () => {
    if (!selectedAccount) return;
    setDraftModes([...selectedAccount.allowedModes]);
    setDraftPages([...selectedAccount.allowedPages]);
    setDraftActive(selectedAccount.active);
    setError(null);
  };

  const handleOpenCreateModal = () => {
    setNewName('');
    setNewEmail('');
    setNewPassword('');
    setShowNewPassword(false);
    setNewModes([...DEFAULT_NEW_STAFF_PERMISSIONS.allowedModes]);
    setNewPages([...DEFAULT_NEW_STAFF_PERMISSIONS.allowedPages]);
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleCreateStaffSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreateError(null);

    const cleanName = newName.trim();
    const cleanEmail = newEmail.trim();
    if (!cleanName) {
      setCreateError('Staff display name is required.');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setCreateError('Enter a valid email address for the staff account.');
      return;
    }
    if (newPassword.length < 8) {
      setCreateError('Initial password must be at least 8 characters long.');
      return;
    }

    setCreating(true);
    try {
      const result = await createAdminManagedStaffAccount({
        displayName: cleanName,
        email: cleanEmail,
        password: newPassword,
        allowedModes: newModes,
        allowedPages: newPages,
      });
      await loadAccounts();
      setSelectedUid(result.account.firebaseUid);
      setCreateOpen(false);
      setNewPassword('');
      setNotice(
        result.createdNewFirebaseUser
          ? `Registered new Staff account ${cleanEmail} with allowlisted operational permissions.`
          : `Linked existing Firebase Staff account ${cleanEmail} with allowlisted operational permissions.`,
      );
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to register staff account.');
    } finally {
      setCreating(false);
    }
  };

  if (!isAdmin) {
    return (
      <NoPermissionView
        areaTitle="Staff Access Management"
        reason="Only verified Administrators can view or modify Staff account permissions."
        onNavigate={onNavigate}
      />
    );
  }

  const staffCount = accounts.filter((a) => a.accountRole === 'staff').length;
  const adminCount = accounts.filter((a) => a.accountRole === 'admin').length;

  return (
    <div className="rd-sa-page view-container" data-testid="staff-access-management-page">
      <header className="rd-sa-header">
        <div>
          <span className="rd-sa-kicker">Administrator Security Control</span>
          <h1 className="rd-sa-title">Staff Access Management</h1>
          <p className="rd-sa-subtitle">
            Register Staff accounts and assign granular permissions across the 5 approved operational
            modes and 3 operational pages. Financial, collection, history, wallet, menu, and Admin
            controls stay locked (`{NO_PERMISSION_LABEL}`).
          </p>
        </div>

        <div className="rd-sa-header-actions">
          <button
            type="button"
            className="rd-sa-ghost-hero-btn"
            onClick={() => void loadAccounts()}
            disabled={loading}
          >
            <RefreshCw size={15} />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            className="rd-sa-primary-hero-btn"
            onClick={handleOpenCreateModal}
            data-testid="open-create-staff-btn"
          >
            <UserPlus size={16} />
            <span>Register Staff Account</span>
          </button>
        </div>
      </header>

      <section className="rd-sa-kpi-row" aria-label="Access Summary">
        <div className="rd-sa-kpi-card">
          <span className="rd-sa-kpi-label">Admin Accounts</span>
          <strong className="rd-sa-kpi-val">{adminCount}</strong>
          <span className="rd-sa-kpi-sub">Full unrestricted dashboard access</span>
        </div>
        <div className="rd-sa-kpi-card">
          <span className="rd-sa-kpi-label">Staff Accounts</span>
          <strong className="rd-sa-kpi-val">{staffCount}</strong>
          <span className="rd-sa-kpi-sub">Granular allowlist enforced by DB</span>
        </div>
        <div className="rd-sa-kpi-card">
          <span className="rd-sa-kpi-label">Deploy Session Epoch</span>
          <strong className="rd-sa-kpi-val">
            Gen {deployState?.generation ?? 0}
          </strong>
          <span className="rd-sa-kpi-sub">
            {deployState?.invalidatedAtIso
              ? `Last logout cutoff: ${formatIstStamp(deployState.invalidatedAtIso)}`
              : 'Auto-logout active on production deploys'}
          </span>
        </div>
      </section>

      {notice && (
        <div className="rd-sa-banner is-success" role="status" data-testid="staff-access-success">
          <span>
            <CheckCircle2 size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            {notice}
          </span>
          <button
            type="button"
            className="rd-sa-btn-secondary"
            style={{ minHeight: 30, padding: '0 0.7rem' }}
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="rd-sa-banner is-error" role="alert" data-testid="staff-access-error">
          <span>
            <AlertTriangle size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            {error}
          </span>
        </div>
      )}

      <div className="rd-sa-workspace">
        <aside className="rd-sa-panel" aria-label="Registered Staff and Admin Accounts">
          <div className="rd-sa-panel-head">
            <h2 className="rd-sa-panel-title">Registered Accounts</h2>
            <span className="rd-sa-account-meta">{accounts.length} total</span>
          </div>

          {loading ? (
            <p className="rd-sa-section-sub">Loading registered accounts…</p>
          ) : accounts.length === 0 ? (
            <p className="rd-sa-section-sub">No accounts found.</p>
          ) : (
            <div className="rd-sa-account-list">
              {accounts.map((account) => {
                const isSelected = account.firebaseUid === selectedAccount?.firebaseUid;
                const label =
                  account.displayName ||
                  account.email ||
                  (account.accountRole === 'admin' ? 'Administrator Account' : 'Staff Counter Account');

                return (
                  <button
                    key={account.firebaseUid}
                    type="button"
                    data-testid={`staff-account-item-${account.firebaseUid}`}
                    className={`rd-sa-account-item ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setSelectedUid(account.firebaseUid)}
                  >
                    <div className="rd-sa-account-top">
                      <span className="rd-sa-account-name">{label}</span>
                      <span
                        className={`rd-sa-role-badge ${
                          account.accountRole === 'admin' ? 'is-admin' : 'is-staff'
                        }`}
                      >
                        {account.accountRole}
                      </span>
                    </div>
                    <div className="rd-sa-account-meta">
                      <span>{account.email || (account.active ? 'Active' : 'Inactive')}</span>
                      <span>
                        {account.accountRole === 'admin'
                          ? 'Unrestricted'
                          : `${account.allowedModes.length} modes · ${account.allowedPages.length} pages`}
                      </span>
                    </div>
                    {account.activeSessionDeviceLabel && (
                      <div className="rd-sa-account-meta">
                        <span>Signed in: {account.activeSessionDeviceLabel}</span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <section className="rd-sa-panel" aria-label="Account Permission Editor">
          {!selectedAccount ? (
            <p className="rd-sa-section-sub">Select an account to review permissions.</p>
          ) : selectedAccount.accountRole === 'admin' ? (
            <>
              <div className="rd-sa-panel-head">
                <div>
                  <h2 className="rd-sa-panel-title">
                    {selectedAccount.displayName || selectedAccount.email || 'Administrator Account'}
                  </h2>
                  <p className="rd-sa-section-sub">
                    Fixed Administrator account — retains full access to all modes, operational pages,
                    financial reporting, history, wallet operations, and system configuration.
                  </p>
                </div>
                <span className="rd-sa-role-badge is-admin">Admin</span>
              </div>

              <div className="rd-sa-section-block">
                <div className="rd-sa-section-head">
                  <h3 className="rd-sa-section-title">
                    <ShieldCheck size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                    Administrator Privileges Locked Open
                  </h3>
                </div>
                <p className="rd-sa-section-sub">
                  Admin accounts cannot be downgraded or locked out from Staff Access Management.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="rd-sa-panel-head">
                <div>
                  <h2 className="rd-sa-panel-title">
                    {selectedAccount.displayName || selectedAccount.email || 'Staff Account'}
                  </h2>
                  <p className="rd-sa-section-sub">
                    {selectedAccount.email || 'Counter operator account'} · Last updated:{' '}
                    {formatIstStamp(selectedAccount.updatedAtIso)}
                  </p>
                </div>
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={draftActive}
                    onChange={(e) => setDraftActive(e.target.checked)}
                    data-testid="staff-account-active-checkbox"
                  />
                  <span>{draftActive ? 'Account Active' : 'Account Disabled'}</span>
                </label>
              </div>

              {/* Group A: Operating Modes */}
              <div className="rd-sa-section-block" data-testid="staff-group-operating-modes">
                <div className="rd-sa-section-head">
                  <div>
                    <h3 className="rd-sa-section-title">Group A — Operating Modes</h3>
                    <p className="rd-sa-section-sub">
                      Control which operational workflows this Staff account may execute.
                    </p>
                  </div>
                  <span className="rd-sa-account-meta">{draftModes.length} / 5 enabled</span>
                </div>
                <div className="rd-sa-perm-grid">
                  {STAFF_OPERATIONAL_MODE_CATALOG.map((item) => {
                    const enabled = draftModes.includes(item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        data-testid={`perm-mode-${item.key}`}
                        className={`rd-sa-perm-card ${enabled ? 'is-enabled' : ''}`}
                        onClick={() => toggleMode(item.key)}
                      >
                        <div className="rd-sa-perm-top">
                          <span className="rd-sa-perm-title">{item.label}</span>
                          <span className={`rd-sa-toggle-pill ${enabled ? 'is-on' : 'is-off'}`}>
                            {enabled ? 'Allowed' : 'Blocked'}
                          </span>
                        </div>
                        <span className="rd-sa-perm-code">{item.codeLabel}</span>
                        <span className="rd-sa-perm-desc">{item.description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Group B: Operational Pages */}
              <div className="rd-sa-section-block" data-testid="staff-group-operational-pages">
                <div className="rd-sa-section-head">
                  <div>
                    <h3 className="rd-sa-section-title">Group B — Operational Pages</h3>
                    <p className="rd-sa-section-sub">
                      Control visibility and navigation to operational screens for this Staff account.
                    </p>
                  </div>
                  <span className="rd-sa-account-meta">{draftPages.length} / 3 enabled</span>
                </div>
                <div className="rd-sa-perm-grid">
                  {STAFF_OPERATIONAL_PAGE_CATALOG.map((item) => {
                    const enabled = draftPages.includes(item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        data-testid={`perm-page-${item.key}`}
                        className={`rd-sa-perm-card ${enabled ? 'is-enabled' : ''}`}
                        onClick={() => togglePage(item.key)}
                      >
                        <div className="rd-sa-perm-top">
                          <span className="rd-sa-perm-title">{item.label}</span>
                          <span className={`rd-sa-toggle-pill ${enabled ? 'is-on' : 'is-off'}`}>
                            {enabled ? 'Allowed' : 'Blocked'}
                          </span>
                        </div>
                        <span className="rd-sa-perm-desc">{item.description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Group C: Restricted Pages */}
              <div
                className="rd-sa-section-block is-restricted"
                data-testid="staff-group-restricted-pages"
              >
                <div className="rd-sa-section-head">
                  <div>
                    <h3 className="rd-sa-section-title">
                      <LockKeyhole size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                      Group C — Restricted Pages (Always Locked)
                    </h3>
                    <p className="rd-sa-section-sub">
                      Protected financial, billing collection, history, digital wallet, and admin
                      areas cannot be granted to Staff accounts.
                    </p>
                  </div>
                  <span className="rd-sa-toggle-pill is-locked">{NO_PERMISSION_LABEL}</span>
                </div>
                <div className="rd-sa-perm-grid">
                  {STAFF_RESTRICTED_AREA_CATALOG.map((area) => (
                    <div key={area.label} className="rd-sa-perm-card is-locked">
                      <div className="rd-sa-perm-top">
                        <span className="rd-sa-perm-title">{area.label}</span>
                        <span className="rd-sa-toggle-pill is-locked">{NO_PERMISSION_LABEL}</span>
                      </div>
                      <span className="rd-sa-perm-desc">{area.description}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rd-sa-editor-footer">
                <span className="rd-sa-section-sub">
                  {isDirty
                    ? 'You have unsaved permission changes.'
                    : 'All permissions match saved server configuration.'}
                </span>
                <div className="rd-sa-btn-row">
                  <button
                    type="button"
                    className="rd-sa-btn-secondary"
                    disabled={!isDirty || saving}
                    onClick={handleDiscardDraft}
                  >
                    Discard Changes
                  </button>
                  <button
                    type="button"
                    className="rd-sa-btn-primary"
                    disabled={!isDirty || saving}
                    onClick={() => setConfirmSaveOpen(true)}
                    data-testid="save-staff-permissions-btn"
                  >
                    <UserCheck size={16} />
                    <span>Save Permissions</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Confirmation Dialog before saving Staff permissions */}
      {confirmSaveOpen &&
        selectedAccount &&
        createPortal(
          <div className="rd-sa-modal-backdrop" role="presentation" onClick={() => !saving && setConfirmSaveOpen(false)}>
            <div
              className="rd-sa-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Confirm Staff Permission Changes"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="rd-sa-panel-head">
                <h3 className="rd-sa-panel-title">Confirm Staff Permission Update</h3>
                <button
                  type="button"
                  className="rd-sa-btn-secondary"
                  style={{ minHeight: 34, padding: '0 0.65rem' }}
                  disabled={saving}
                  onClick={() => setConfirmSaveOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="rd-sa-section-sub">
                Update access policy for{' '}
                <strong>{selectedAccount.displayName || selectedAccount.email || 'Staff account'}</strong>?
                Changes enforce immediately across both UI navigation and backend checks.
              </p>
              <div className="rd-sa-section-block">
                <span className="rd-sa-perm-title">
                  Operating Modes: {draftModes.length > 0 ? draftModes.join(', ') : 'None'}
                </span>
                <span className="rd-sa-perm-title">
                  Operational Pages: {draftPages.length > 0 ? draftPages.join(', ') : 'None'}
                </span>
                <span className="rd-sa-section-sub">
                  Account Status: {draftActive ? 'Active' : 'Disabled'}
                </span>
              </div>
              <div className="rd-sa-btn-row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="rd-sa-btn-secondary"
                  disabled={saving}
                  onClick={() => setConfirmSaveOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="rd-sa-btn-primary"
                  disabled={saving}
                  onClick={() => void handleConfirmSavePermissions()}
                  data-testid="confirm-save-staff-permissions-btn"
                >
                  {saving ? 'Saving…' : 'Confirm & Save'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Register / Create New Staff Account Modal */}
      {createOpen &&
        createPortal(
          <div className="rd-sa-modal-backdrop" role="presentation" onClick={() => !creating && setCreateOpen(false)}>
            <div
              className="rd-sa-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Register Staff Account"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="rd-sa-panel-head">
                <div>
                  <h3 className="rd-sa-panel-title">Register New Staff Account</h3>
                  <p className="rd-sa-section-sub">
                    Creates a Firebase Staff login with minimum default permissions (Fixed Timer +
                    Live page) unless customized below.
                  </p>
                </div>
                <button
                  type="button"
                  className="rd-sa-btn-secondary"
                  style={{ minHeight: 34, padding: '0 0.65rem' }}
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>

              <form
                onSubmit={(e) => void handleCreateStaffSubmit(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
              >
                <div className="rd-sa-field">
                  <label htmlFor="rd-sa-new-name">Staff Display Name</label>
                  <input
                    id="rd-sa-new-name"
                    type="text"
                    className="rd-sa-input"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Evening Desk Staff"
                    maxLength={80}
                    required
                  />
                </div>

                <div className="rd-sa-field">
                  <label htmlFor="rd-sa-new-email">Login Email</label>
                  <input
                    id="rd-sa-new-email"
                    type="email"
                    className="rd-sa-input"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="staff@rdgamezone.in"
                    required
                  />
                </div>

                <div className="rd-sa-field">
                  <label htmlFor="rd-sa-new-password">Temporary Password (min 8 characters)</label>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <input
                      id="rd-sa-new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      className="rd-sa-input"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Set initial sign-in password"
                      minLength={8}
                      required
                    />
                    <button
                      type="button"
                      className="rd-sa-btn-secondary"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    >
                      {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <div className="rd-sa-section-block">
                  <h4 className="rd-sa-section-title">Initial Operating Modes</h4>
                  <div className="rd-sa-perm-grid">
                    {STAFF_OPERATIONAL_MODE_CATALOG.map((item) => {
                      const checked = newModes.includes(item.key);
                      return (
                        <label
                          key={item.key}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewModes((prev) =>
                                prev.includes(item.key)
                                  ? prev.filter((k) => k !== item.key)
                                  : [...prev, item.key],
                              )
                            }
                          />
                          <span>{item.label}</span>
                        </label>
                      );
                    })}
                  </div>
                  <h4 className="rd-sa-section-title" style={{ marginTop: '0.35rem' }}>
                    Initial Operational Pages
                  </h4>
                  <div className="rd-sa-perm-grid">
                    {STAFF_OPERATIONAL_PAGE_CATALOG.map((item) => {
                      const checked = newPages.includes(item.key);
                      return (
                        <label
                          key={item.key}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewPages((prev) =>
                                prev.includes(item.key)
                                  ? prev.filter((k) => k !== item.key)
                                  : [...prev, item.key],
                              )
                            }
                          />
                          <span>{item.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {createError && (
                  <div className="rd-sa-banner is-error" role="alert">
                    <span>{createError}</span>
                  </div>
                )}

                <div className="rd-sa-btn-row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="rd-sa-btn-secondary"
                    disabled={creating}
                    onClick={() => setCreateOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rd-sa-btn-primary"
                    disabled={creating}
                    data-testid="submit-create-staff-btn"
                  >
                    {creating ? 'Creating Account…' : 'Create Staff Account'}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

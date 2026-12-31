import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Users } from 'lucide-react';
import type {
  DigitalWalletSubScreen,
  DigitalWalletTab,
  WalletMemberFilterStatus,
  WalletMemberPass,
  WalletMemberProfileResponse,
} from '@rd-dashboard/shared';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { CURATED_GAMER_AVATARS } from '../../utils/avatarLibrary.ts';
import {
  createInitialRegistrationDraft,
  formatWalletCurrencyParts,
  getDigitalWalletTabTitle,
  getTransactionSignedDisplay,
  type RegistrationDraftState,
} from '../../utils/digitalWalletModel.ts';
import {
  useDigitalWalletHome,
  type DigitalWalletPreviewAdapter,
} from '../../hooks/useDigitalWalletHome.ts';
import { CompactEmptyState } from '../wallet/CompactEmptyState.tsx';
import { DigitalWalletBottomNavigation } from '../wallet/DigitalWalletBottomNavigation.tsx';
import { DigitalWalletEditMemberView } from '../wallet/DigitalWalletEditMemberView.tsx';
import { DigitalWalletErrorBanner } from '../wallet/DigitalWalletErrorBanner.tsx';
import { DigitalWalletExpiryTab } from '../wallet/DigitalWalletExpiryTab.tsx';
import { DigitalWalletMemberBillsView } from '../wallet/DigitalWalletMemberBillsView.tsx';
import { DigitalWalletMemberProfileView } from '../wallet/DigitalWalletMemberProfileView.tsx';
import { DigitalWalletMemberTransactionsView } from '../wallet/DigitalWalletMemberTransactionsView.tsx';
import { DigitalWalletMembersTab } from '../wallet/DigitalWalletMembersTab.tsx';
import { DigitalWalletRegistrationTab } from '../wallet/DigitalWalletRegistrationTab.tsx';
import { DigitalWalletSearchTab } from '../wallet/DigitalWalletSearchTab.tsx';
import { MemberAvatar } from '../wallet/MemberAvatar.tsx';
import { MemberCard } from '../wallet/MemberCard.tsx';
import { MemberStatusBadge } from '../wallet/MemberStatusBadge.tsx';
import { WalletDedicatedNumpadScreen } from '../wallet/WalletDedicatedNumpadScreen.tsx';
import '../../styles/digital-wallet-home.css';

interface DigitalWalletHomeViewProps {
  readonly onNavigate: (view: FullAppRoute) => void;
  readonly onBack?: () => void;
  readonly previewAdapter?: DigitalWalletPreviewAdapter;
  readonly staffUid?: string | null;
  readonly initialTab?: DigitalWalletTab;
  readonly initialMemberId?: string | null;
}

export function DigitalWalletHomeView({
  onNavigate,
  onBack,
  previewAdapter,
  staffUid,
  initialTab = 'home',
  initialMemberId = null,
}: DigitalWalletHomeViewProps) {
  const {
    overview,
    membersList,
    membersHasMore,
    loadingMoreMembers,
    expiryQueue,
    blockedMembers: liveBlockedMembers,
    searchResults,
    searchLoading,
    searchError,
    memberProfile,
    profileLoading,
    profileError,
    loading,
    membersLoading,
    expiryLoading,
    refreshing,
    error,
    membersError,
    expiryError,
    submittingRegistration,
    reactivatingMemberId,
    updatingAvatarMemberId,
    toppingUpMemberId,
    deductingMemberId,
    updatingProfileMemberId,
    updatingStatusMemberId,
    isPreviewMode,
    refresh,
    loadMembers,
    loadMoreMembers,
    searchMembers,
    loadExpiryQueue,
    loadMemberProfile,
    clearMemberProfile,
    lookupPhoneMatches,
    registerMember,
    reactivateMember,
    updateMemberAvatar,
    topupMember,
    manualDebitMember,
    updateMemberProfile,
    updateMemberStatus,
  } = useDigitalWalletHome(previewAdapter);

  const [activeTab, setActiveTab] = useState<DigitalWalletTab>(initialTab);
  const [subScreen, setSubScreen] = useState<DigitalWalletSubScreen>(() =>
    initialMemberId ? 'profile' : 'none',
  );
  const [profileMemberId, setProfileMemberId] = useState<string | null>(initialMemberId);
  const [pendingProfileMember, setPendingProfileMember] = useState<WalletMemberPass | null>(null);
  const [profileOriginTab, setProfileOriginTab] = useState<DigitalWalletTab>('members');
  const [memberSearch, setMemberSearch] = useState<string>('');
  const [memberFilterStatus, setMemberFilterStatus] = useState<WalletMemberFilterStatus>('ALL');
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(initialMemberId);
  const [focusedExpiryMemberId, setFocusedExpiryMemberId] = useState<string | null>(null);
  const [profileFlash, setProfileFlash] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [registrationDraft, setRegistrationDraft] = useState<RegistrationDraftState>(() =>
    createInitialRegistrationDraft(CURATED_GAMER_AVATARS[0].imageUrl),
  );

  const poolCurrency = formatWalletCurrencyParts(overview.pool.totalWalletPoolInr);
  const expiryBadgeCount = expiryQueue.totalCount;
  const isNumpadFullScreen =
    subScreen === 'reg_initial_numpad' ||
    subScreen === 'add_amount_numpad' ||
    subScreen === 'deduct_amount_numpad';
  const isSubScreenActive = subScreen !== 'none';

  useEffect(() => {
    if (initialMemberId) {
      setSelectedMemberId(initialMemberId);
      setProfileMemberId(initialMemberId);
      setProfileOriginTab(initialTab);
      setSubScreen('profile');
      void loadMemberProfile(initialMemberId);
    }
  }, [initialMemberId, initialTab, loadMemberProfile]);

  useEffect(() => {
    if (activeTab === 'members' && subScreen === 'none') {
      void loadMembers({ search: memberSearch, status: memberFilterStatus });
    }
  }, [activeTab, subScreen, memberSearch, memberFilterStatus, loadMembers]);

  useEffect(() => {
    if (activeTab === 'expiry' && subScreen === 'none') {
      void loadExpiryQueue();
    }
  }, [activeTab, subScreen, loadExpiryQueue]);

  const handlePatchRegistrationDraft = useCallback((patch: Partial<RegistrationDraftState>) => {
    setRegistrationDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetRegistrationDraft = useCallback(() => {
    setRegistrationDraft(createInitialRegistrationDraft(CURATED_GAMER_AVATARS[0].imageUrl));
  }, []);

  const handleBack = () => {
    if (subScreen === 'reg_initial_numpad') {
      setSubScreen('none');
      setActiveTab('registration');
      return;
    }
    if (
      subScreen === 'add_amount_numpad' ||
      subScreen === 'deduct_amount_numpad' ||
      subScreen === 'edit_member' ||
      subScreen === 'member_bills' ||
      subScreen === 'member_transactions'
    ) {
      setSubScreen('profile');
      return;
    }
    if (subScreen === 'profile') {
      setSubScreen('none');
      setProfileMemberId(null);
      setPendingProfileMember(null);
      setProfileFlash(null);
      clearMemberProfile();
      setActiveTab(profileOriginTab);
      return;
    }
    if (activeTab !== 'home') {
      setActiveTab('home');
      return;
    }
    if (onBack) {
      onBack();
      return;
    }
    onNavigate('settings');
  };

  const switchTab = (nextTab: DigitalWalletTab) => {
    if (subScreen !== 'none') {
      setSubScreen('none');
      setProfileFlash(null);
      if (subScreen !== 'reg_initial_numpad') {
        setProfileMemberId(null);
        setPendingProfileMember(null);
        clearMemberProfile();
      }
    }
    setActiveTab(nextTab);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleOpenMemberProfile = (
    member: WalletMemberPass,
    originTab: DigitalWalletTab = activeTab,
  ) => {
    setProfileFlash(null);
    setProfileOriginTab(originTab);
    setSelectedMemberId(member.id);
    setProfileMemberId(member.id);
    setPendingProfileMember(member);
    setSubScreen('profile');
    void loadMemberProfile(member.id);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleOpenMembers = (memberId?: string) => {
    if (memberId) {
      setSelectedMemberId(memberId);
      setMemberSearch('');
      setMemberFilterStatus('ALL');
    }
    switchTab('members');
  };

  const handleOpenExpiryForMember = (memberId: string) => {
    setFocusedExpiryMemberId(memberId);
    switchTab('expiry');
  };

  const blockedMembers = liveBlockedMembers;
  const effectiveMemberProfile: WalletMemberProfileResponse | null =
    memberProfile && memberProfile.member.id === profileMemberId
      ? memberProfile
      : pendingProfileMember && pendingProfileMember.id === profileMemberId
        ? {
            member: pendingProfileMember,
            transactions: [],
            audits: [],
            bills: [],
            historyItems: [],
            linkedActivity: {
              posBillsCount: 0,
              sessionsCount: 0,
              bookingsCount: 0,
              gameMinutesTotal: 0,
              todayGameMinutes: 0,
              lastStationLabel: null,
              foodOrdersCount: 0,
              foodSpentInr: 0,
            },
          }
        : memberProfile;
  const activeProfileMember = effectiveMemberProfile?.member ?? null;

  return (
    <div
      className="rd-dw-root view-container"
      data-testid="digital-wallet-home-view"
      data-active-tab={activeTab}
      data-sub-screen={subScreen}
      data-selected-member-id={selectedMemberId ?? undefined}
    >
      <div className="rd-dw-main">
        {/* Top Hero / Header Shell (Hidden during full-screen swipe numpad screens which render their own top bar) */}
        {!isNumpadFullScreen ? (
          <section
            className={`rd-dw-hero ${activeTab !== 'home' || isSubScreenActive ? 'rd-dw-hero-compact' : ''}`}
            aria-label="Digital Wallet Header"
          >
            <header className="rd-dw-header">
              <div className="rd-dw-header-brand">
                <button
                  type="button"
                  id="dw-back-btn"
                  className="rd-dw-icon-btn"
                  onClick={handleBack}
                  aria-label="Back to previous screen"
                  title="Back"
                >
                  <ArrowLeft size={18} />
                </button>
                <div className="rd-dw-header-title-wrap">
                  <h1 className="rd-dw-title" data-testid="dw-header-title">
                    {getDigitalWalletTabTitle(activeTab, subScreen)}
                  </h1>
                  {activeTab === 'registration' && subScreen === 'none' ? (
                    <p className="rd-dw-header-sub">RD GAME ZONE · Player Profile Setup</p>
                  ) : subScreen === 'profile' && activeProfileMember ? (
                    <p className="rd-dw-header-sub rd-dw-mono">
                      {activeProfileMember.memberCode} · {activeProfileMember.fullName}
                    </p>
                  ) : null}
                </div>
              </div>
              {subScreen === 'profile' && activeProfileMember ? (
                <MemberStatusBadge status={activeProfileMember.status} />
              ) : null}
            </header>

            {activeTab === 'home' && subScreen === 'none' ? (
              <>
                {/* Authoritative Server-Computed Total Wallet Pool */}
                <div className="rd-dw-pool-block">
                  <p className="rd-dw-pool-label">Total Wallet Pool</p>
                  <p
                    className="rd-dw-pool-value"
                    data-testid="dw-total-wallet-pool"
                    aria-label={`Total Wallet Pool ${poolCurrency.fullText}`}
                  >
                    {poolCurrency.wholeText}
                    <span className="rd-dw-pool-fraction">{poolCurrency.fractionText}</span>
                  </p>

                  {/* Compact Member Statistics */}
                  <div className="rd-dw-stats-strip" data-testid="dw-pool-summary-meta">
                    <div className="rd-dw-stat-chip">
                      <span className="rd-dw-stat-label">Registered</span>
                      <strong className="rd-dw-stat-val">
                        {overview.pool.registeredMemberCount}
                      </strong>
                    </div>
                    <div className="rd-dw-stat-chip">
                      <span className="rd-dw-stat-label">Active</span>
                      <strong className="rd-dw-stat-val">{overview.pool.activeMemberCount}</strong>
                    </div>
                    <div className="rd-dw-stat-chip">
                      <span className="rd-dw-stat-label">Expiring Soon</span>
                      <strong className="rd-dw-stat-val">
                        {overview.pool.expiringSoonMemberCount}
                      </strong>
                    </div>
                    <div className="rd-dw-stat-chip">
                      <span className="rd-dw-stat-label">Expired</span>
                      <strong className="rd-dw-stat-val">{overview.pool.expiredMemberCount}</strong>
                    </div>
                  </div>
                </div>

                {/* Member Passes Carousel (Always Rendered Independently) */}
                <div className="rd-dw-passes-wrap" id="rd-dw-member-passes">
                  <div className="rd-dw-section-head">
                    <h2 className="rd-dw-section-title">Member Passes</h2>
                    <button
                      type="button"
                      id="dw-view-all-members-btn"
                      className="rd-dw-primary-btn"
                      onClick={() => handleOpenMembers()}
                    >
                      <span>View All Members</span>
                      <ChevronRight size={15} strokeWidth={2.4} />
                    </button>
                  </div>

                  {error && activeTab === 'home' && subScreen === 'none' ? (
                    <DigitalWalletErrorBanner
                      message={error}
                      onRetry={() => void refresh()}
                      retrying={refreshing}
                      testId="dw-home-error-banner"
                    />
                  ) : null}

                  {loading ? (
                    <div className="rd-dw-carousel" aria-busy="true" aria-label="Loading member passes">
                      <div className="rd-dw-skeleton-card" />
                      <div className="rd-dw-skeleton-card" />
                      <div className="rd-dw-skeleton-card" />
                    </div>
                  ) : overview.members.length === 0 && !error ? (
                    <CompactEmptyState
                      icon={<Users size={20} />}
                      title="No members registered yet"
                      description="Create your first RD GAME ZONE membership to get started."
                      actionLabel="Open Registration"
                      actionTestId="dw-empty-register-cta"
                      onAction={() => switchTab('registration')}
                      testId="dw-members-empty"
                    />
                  ) : (
                    <div id="cardsCarousel" className="rd-dw-carousel" aria-label="Member Passes">
                      {overview.members.map((member) => (
                        <MemberCard
                          key={member.id}
                          member={member}
                          variant="carousel"
                          onClick={() => handleOpenMemberProfile(member, 'home')}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </section>
        ) : null}

        {/* SUB-SCREEN 1: MEMBER PROFILE */}
        {subScreen === 'profile' ? (
          <DigitalWalletMemberProfileView
            profile={effectiveMemberProfile}
            loading={profileLoading && !effectiveMemberProfile}
            error={profileError}
            reactivating={reactivatingMemberId === profileMemberId}
            updatingAvatar={updatingAvatarMemberId === profileMemberId}
            toppingUp={toppingUpMemberId === profileMemberId}
            deducting={deductingMemberId === profileMemberId}
            updatingStatus={updatingStatusMemberId === profileMemberId}
            staffUid={staffUid}
            isPreviewMode={isPreviewMode}
            externalFeedback={profileFlash}
            onClearExternalFeedback={() => setProfileFlash(null)}
            onRetry={() => {
              if (profileMemberId) void loadMemberProfile(profileMemberId);
            }}
            onUpdateAvatar={updateMemberAvatar}
            onReactivate={reactivateMember}
            onUpdateStatus={updateMemberStatus}
            onOpenAddAmount={() => {
              setProfileFlash(null);
              setSubScreen('add_amount_numpad');
            }}
            onOpenDeductAmount={() => {
              setProfileFlash(null);
              setSubScreen('deduct_amount_numpad');
            }}
            onOpenEditMember={() => setSubScreen('edit_member')}
            onOpenBills={() => setSubScreen('member_bills')}
            onOpenTransactions={() => setSubScreen('member_transactions')}
          />
        ) : null}

        {/* SUB-SCREEN 2: EDIT MEMBER */}
        {subScreen === 'edit_member' && activeProfileMember ? (
          <DigitalWalletEditMemberView
            member={activeProfileMember}
            saving={updatingProfileMemberId === activeProfileMember.id}
            staffUid={staffUid}
            isPreviewMode={isPreviewMode}
            onCancel={() => setSubScreen('profile')}
            onSave={async (input) => {
              const result = await updateMemberProfile(input);
              setProfileFlash({
                kind: 'success',
                text: `Updated profile details for ${result.member.fullName} (${result.member.memberCode}).`,
              });
              setSubScreen('profile');
              return result;
            }}
          />
        ) : null}

        {/* SUB-SCREEN 3: DEDICATED REGISTRATION INITIAL AMOUNT NUMPAD */}
        {subScreen === 'reg_initial_numpad' ? (
          <WalletDedicatedNumpadScreen
            mode="initial"
            initialAmountInr={registrationDraft.openingBalanceInr}
            initialPaymentMethod={registrationDraft.openingPaymentMethod}
            onClose={() => {
              setSubScreen('none');
              setActiveTab('registration');
            }}
            onApplyInitialAmount={({ amountInr, paymentMethod }) => {
              handlePatchRegistrationDraft({
                openingBalanceInr: amountInr,
                openingPaymentMethod: paymentMethod,
              });
            }}
          />
        ) : null}

        {/* SUB-SCREEN 4: DEDICATED ADD AMOUNT NUMPAD (Live: Cash / UPI; Preview: Cash / UPI / Split) */}
        {subScreen === 'add_amount_numpad' && activeProfileMember ? (
          <WalletDedicatedNumpadScreen
            mode="add"
            member={activeProfileMember}
            initialAmountInr={500}
            initialPaymentMethod="CASH"
            submitting={toppingUpMemberId === activeProfileMember.id}
            isPreviewMode={isPreviewMode}
            onClose={() => setSubScreen('profile')}
            onConfirmTopup={async ({
              amountInr,
              paymentMethod,
              paymentReference,
              idempotencyKey,
              notes,
              cashAmountInr,
              upiAmountInr,
            }) => {
              const res = await topupMember({
                memberId: activeProfileMember.memberUuid || activeProfileMember.id,
                amountInr,
                paymentMethod,
                paymentReference,
                idempotencyKey,
                cashAmountInr,
                upiAmountInr,
                notes:
                  notes ||
                  (paymentMethod === 'SPLIT'
                    ? `Counter Split Top-Up (Cash ₹${cashAmountInr} + UPI ₹${upiAmountInr})`
                    : `Counter ${paymentMethod} Top-Up`),
              });
              return res;
            }}
            onCompleted={({ message }) => {
              setProfileFlash({ kind: 'success', text: message });
            }}
          />
        ) : null}

        {/* SUB-SCREEN 5: DEDICATED STANDALONE MANUAL DEDUCTION NUMPAD */}
        {subScreen === 'deduct_amount_numpad' && activeProfileMember ? (
          <WalletDedicatedNumpadScreen
            mode="deduct"
            member={activeProfileMember}
            initialAmountInr={0}
            submitting={deductingMemberId === activeProfileMember.id}
            onClose={() => setSubScreen('profile')}
            onConfirmManualDebit={async ({ amountInr, reason, idempotencyKey, notes }) => {
              const res = await manualDebitMember({
                memberId: activeProfileMember.id,
                amountInr,
                reason,
                idempotencyKey,
                notes,
              });
              return res;
            }}
            onCompleted={({ message }) => {
              setProfileFlash({ kind: 'success', text: message });
            }}
          />
        ) : null}

        {/* SUB-SCREEN 6: MEMBER BILLS HISTORY */}
        {subScreen === 'member_bills' && activeProfileMember ? (
          <DigitalWalletMemberBillsView
            member={activeProfileMember}
            bills={memberProfile?.bills ?? []}
            sessionBills={memberProfile?.sessionBills ?? []}
            voidedBills={memberProfile?.voidedBills ?? []}
            foodItems={memberProfile?.foodItems ?? []}
            foodOrderEvents={memberProfile?.foodOrderEvents ?? []}
            linkedActivity={memberProfile?.linkedActivity}
            historyItems={memberProfile?.historyItems ?? []}
            onBackToProfile={() => setSubScreen('profile')}
          />
        ) : null}

        {/* SUB-SCREEN 7: MEMBER TRANSACTIONS ANALYTICS & LEDGER */}
        {subScreen === 'member_transactions' && activeProfileMember ? (
          <DigitalWalletMemberTransactionsView
            member={activeProfileMember}
            transactions={memberProfile?.transactions ?? []}
            onOpenAddAmount={() => setSubScreen('add_amount_numpad')}
            onOpenDeductAmount={() => setSubScreen('deduct_amount_numpad')}
            onOpenBills={() => setSubScreen('member_bills')}
          />
        ) : null}

        {/* TAB 1: HOME — Recent Transactions (Always Rendered Independently of Backend Errors) */}
        {subScreen === 'none' && activeTab === 'home' ? (
          <section
            id="dw-recent-transactions"
            className="rd-dw-section"
            aria-label="Recent Transactions"
          >
            <div className="rd-dw-section-head">
              <h2 className="rd-dw-section-title">Recent Transactions</h2>
            </div>

            {loading ? (
              <div
                className="rd-dw-tx-list"
                aria-busy="true"
                aria-label="Loading recent transactions"
              >
                <div className="rd-dw-skeleton-row" />
                <div className="rd-dw-skeleton-row" />
                <div className="rd-dw-skeleton-row" />
              </div>
            ) : overview.recentTransactions.length === 0 ? (
              <CompactEmptyState
                title="No member wallet transactions yet"
                description="Completed member top-ups and bill payments will appear here."
                testId="dw-transactions-empty"
              />
            ) : (
              <div className="rd-dw-tx-list" data-testid="dw-transactions-list">
                {overview.recentTransactions.map((tx) => {
                  const display = getTransactionSignedDisplay(tx, true);
                  return (
                    <article
                      key={tx.id}
                      className="rd-dw-tx-row"
                      data-testid={`dw-tx-row-${tx.id}`}
                    >
                      <div className="rd-dw-tx-left">
                        <MemberAvatar
                          name={tx.memberName}
                          avatarUrl={tx.memberAvatarUrl}
                          size="md"
                        />
                        <div className="rd-dw-tx-copy">
                          <p className="rd-dw-tx-name">{tx.memberName}</p>
                          <p className="rd-dw-tx-sub">{display.subtitle}</p>
                        </div>
                      </div>

                      <div className="rd-dw-tx-right">
                        <span
                          className={`rd-dw-tx-amount ${display.isCredit ? 'is-credit' : ''}`}
                        >
                          {display.amountText}
                        </span>
                        {display.statusNote ? (
                          <span className="rd-dw-tx-status">{display.statusNote}</span>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {/* TAB 2: SEARCH */}
        {subScreen === 'none' && activeTab === 'search' ? (
          <DigitalWalletSearchTab
            searchResults={searchResults}
            loading={searchLoading}
            error={searchError}
            onSearch={searchMembers}
            onSelectMember={(member) => handleOpenMemberProfile(member, 'search')}
            onOpenRegistration={() => switchTab('registration')}
          />
        ) : null}

        {/* TAB 3: MEMBERS */}
        {subScreen === 'none' && activeTab === 'members' ? (
          <DigitalWalletMembersTab
            data={membersList}
            totalWalletPoolInr={overview.pool.totalWalletPoolInr}
            loading={membersLoading}
            loadingMore={loadingMoreMembers}
            hasMore={membersHasMore}
            error={membersError}
            search={memberSearch}
            statusFilter={memberFilterStatus}
            highlightedMemberId={selectedMemberId}
            onSearchChange={setMemberSearch}
            onStatusFilterChange={setMemberFilterStatus}
            onRetry={() => void loadMembers({ search: memberSearch, status: memberFilterStatus })}
            onLoadMore={() => void loadMoreMembers()}
            onOpenRegistration={() => switchTab('registration')}
            onSelectMember={(member) => handleOpenMemberProfile(member, 'members')}
            onOpenExpiryForMember={handleOpenExpiryForMember}
          />
        ) : null}

        {/* TAB 4: REGISTRATION (Kept Mounted Across Initial Numpad Round-Trip) */}
        {activeTab === 'registration' && (subScreen === 'none' || subScreen === 'reg_initial_numpad') ? (
          <div
            hidden={subScreen === 'reg_initial_numpad'}
            style={subScreen === 'reg_initial_numpad' ? { display: 'none' } : undefined}
          >
            <DigitalWalletRegistrationTab
              existingMembers={overview.members}
              draft={registrationDraft}
              onChangeDraft={handlePatchRegistrationDraft}
              onResetDraft={handleResetRegistrationDraft}
              onOpenInitialNumpad={() => setSubScreen('reg_initial_numpad')}
              submitting={submittingRegistration}
              staffUid={staffUid}
              isPreviewMode={isPreviewMode}
              onLookupPhoneMatches={lookupPhoneMatches}
              onRegister={async (input) => {
                const result = await registerMember(input);
                handleResetRegistrationDraft();
                handleOpenMemberProfile(result.member, 'members');
                setProfileFlash({
                  kind: 'success',
                  text:
                    result.member.balanceInr > 0
                      ? `Registered ${result.member.fullName} (${result.member.memberCode}) with ₹${result.member.balanceInr.toLocaleString('en-IN')} opening balance.`
                      : `Registered ${result.member.fullName} (${result.member.memberCode}).`,
                });
                return result;
              }}
              onViewProfile={(createdMember) => handleOpenMemberProfile(createdMember, 'members')}
              onViewMembers={(createdMemberId) => handleOpenMembers(createdMemberId)}
            />
          </div>
        ) : null}

        {/* TAB 5: EXPIRY */}
        {subScreen === 'none' && activeTab === 'expiry' ? (
          <DigitalWalletExpiryTab
            queue={expiryQueue}
            blockedMembers={blockedMembers}
            loading={expiryLoading}
            error={expiryError}
            reactivatingMemberId={reactivatingMemberId}
            focusedMemberId={focusedExpiryMemberId}
            onRetry={() => void loadExpiryQueue()}
            onSelectMember={(member) => handleOpenMemberProfile(member, 'expiry')}
            onReactivate={reactivateMember}
          />
        ) : null}
      </div>

      {/* Strictly 5-Tab Capsule Bottom Navigation (Hidden during full-screen swipe numpads) */}
      {!isNumpadFullScreen ? (
        <DigitalWalletBottomNavigation
          activeTab={activeTab}
          expiryBadgeCount={expiryBadgeCount}
          onSelectTab={switchTab}
        />
      ) : null}
    </div>
  );
}

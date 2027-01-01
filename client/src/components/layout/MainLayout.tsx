import React, { useEffect } from 'react';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';
import { MobileNavigation } from './MobileNavigation.tsx';
import {
  FullAppRoute,
  isPosDarkRoute,
  shouldHideGlobalMobileNav,
  shouldHideGlobalTopBar,
} from '../../utils/navigationModel.ts';
import type { PreviewUserSeed } from '../../hooks/useStaffProfile.ts';

interface MainLayoutProps {
  currentView: FullAppRoute;
  onSelectView: (view: FullAppRoute) => void;
  isOnline: boolean;
  socketConnected: boolean;
  activeSessionsCount: number;
  conflictsCount?: number;
  onSignOut?: () => Promise<void> | void;
  previewUser?: PreviewUserSeed;
  forceHideMobileNav?: boolean;
  children: React.ReactNode;
}

export function MainLayout({
  currentView,
  onSelectView,
  isOnline,
  socketConnected,
  activeSessionsCount,
  conflictsCount = 0,
  onSignOut,
  previewUser,
  forceHideMobileNav = false,
  children,
}: MainLayoutProps) {
  const hideMobileNav = forceHideMobileNav || shouldHideGlobalMobileNav(currentView);
  const hideTopBar = shouldHideGlobalTopBar(currentView);
  const isPosDark = isPosDarkRoute(currentView);
  const isDigitalWalletShell = currentView === 'settings-digital-wallet';
  const previewRole = previewUser ? ('admin' as const) : undefined;

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.classList.toggle('rd-pos-dark-body', isPosDark);
    document.documentElement.classList.toggle('rd-pos-dark-html', isPosDark);
    return () => {
      document.body.classList.remove('rd-pos-dark-body');
      document.documentElement.classList.remove('rd-pos-dark-html');
    };
  }, [isPosDark]);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return;
    document.body.classList.toggle('rd-dw-dark-body', isDigitalWalletShell);
    document.documentElement.classList.toggle('rd-dw-dark-html', isDigitalWalletShell);
    return () => {
      document.body.classList.remove('rd-dw-dark-body');
      document.documentElement.classList.remove('rd-dw-dark-html');
    };
  }, [isDigitalWalletShell]);

  return (
    <div
      className={`layout-root ${hideMobileNav ? 'has-hidden-mobile-nav' : ''} ${
        isPosDark ? 'is-pos-dark-shell' : ''
      } ${isDigitalWalletShell ? 'is-digital-wallet-shell' : ''}`}
      data-pos-dark={isPosDark ? 'true' : 'false'}
    >
      <Sidebar
        currentView={currentView}
        onSelectView={onSelectView}
        activeSessionsCount={activeSessionsCount}
        conflictsCount={conflictsCount}
        previewRole={previewRole}
      />

      <div className="layout-main">
        {!hideTopBar && (
          <TopBar
            currentView={currentView}
            isOnline={isOnline}
            socketConnected={socketConnected}
            onSelectView={onSelectView}
            onSignOut={onSignOut}
            previewUser={previewUser}
          />
        )}
        <main className="content-container">{children}</main>
      </div>

      {!hideMobileNav && (
        <MobileNavigation
          currentView={currentView}
          onSelectView={onSelectView}
          activeSessionsCount={activeSessionsCount}
          conflictsCount={conflictsCount}
          previewRole={previewRole}
        />
      )}
    </div>
  );
}

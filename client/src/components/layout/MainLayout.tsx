import React from 'react';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';
import { MobileNavigation } from './MobileNavigation.tsx';
import { FullAppRoute, shouldHideGlobalMobileNav } from '../../utils/navigationModel.ts';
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

  return (
    <div className={`layout-root ${hideMobileNav ? 'has-hidden-mobile-nav' : ''}`}>
      <Sidebar
        currentView={currentView}
        onSelectView={onSelectView}
        activeSessionsCount={activeSessionsCount}
        conflictsCount={conflictsCount}
      />

      <div className="layout-main">
        <TopBar
          currentView={currentView}
          isOnline={isOnline}
          socketConnected={socketConnected}
          onSelectView={onSelectView}
          onSignOut={onSignOut}
          previewUser={previewUser}
        />
        <main className="content-container">{children}</main>
      </div>

      {!hideMobileNav && (
        <MobileNavigation
          currentView={currentView}
          onSelectView={onSelectView}
          activeSessionsCount={activeSessionsCount}
          conflictsCount={conflictsCount}
        />
      )}
    </div>
  );
}

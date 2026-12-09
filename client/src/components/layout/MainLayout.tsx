import React from 'react';
import { Sidebar, NavItem } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';
import { MobileNavigation } from './MobileNavigation.tsx';

interface MainLayoutProps {
  currentView: NavItem;
  onSelectView: (view: NavItem) => void;
  isOnline: boolean;
  socketConnected: boolean;
  activeSessionsCount: number;
  conflictsCount?: number;
  onSignOut?: () => Promise<void> | void;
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
  children,
}: MainLayoutProps) {
  return (
    <div className="layout-root">
      {/* Desktop & Tablet Sidebar */}
      <Sidebar
        currentView={currentView}
        onSelectView={onSelectView}
        activeSessionsCount={activeSessionsCount}
        conflictsCount={conflictsCount}
      />

      {/* Main Content Area */}
      <div className="layout-main">
        <TopBar
          currentView={currentView}
          isOnline={isOnline}
          socketConnected={socketConnected}
          onSignOut={onSignOut}
        />
        <main className="content-container">
          {children}
        </main>
      </div>

      {/* Mobile Sticky Bottom Bar */}
      <MobileNavigation
        currentView={currentView}
        onSelectView={onSelectView}
        activeSessionsCount={activeSessionsCount}
        conflictsCount={conflictsCount}
      />
    </div>
  );
}

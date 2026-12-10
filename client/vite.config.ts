import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  // Vite reads the root environment file used by the Cloudflare Pages build.
  envDir: path.resolve(__dirname, '..'),
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    host: '0.0.0.0',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@rd-dashboard/shared': path.resolve(__dirname, '../shared/src'),
    },
  },
  build: {
    sourcemap: false,
    target: 'es2020',
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normId = id.replace(/\\/g, '/');
          if (normId.includes('node_modules')) {
            if (normId.includes('firebase')) {
              return 'vendor-firebase';
            }
            if (normId.includes('@supabase')) {
              return 'vendor-supabase';
            }
            if (normId.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (normId.includes('react') || normId.includes('scheduler')) {
              return 'vendor-react';
            }
            if (normId.includes('idb')) {
              return 'vendor-idb';
            }
            return;
          }
          if (
            normId.includes('/shared/src/') ||
            normId.includes('/client/src/utils/timeFormat') ||
            normId.includes('/client/src/utils/sessionTiming')
          ) {
            return 'app-core';
          }
          if (
            normId.includes('/client/src/utils/availabilityEngine') ||
            normId.includes('/client/src/utils/liveSetupCard') ||
            normId.includes('/client/src/utils/transferEligibility')
          ) {
            return 'app-availability';
          }
          if (
            normId.includes('/client/src/services/firebase') ||
            normId.includes('/client/src/services/supabase') ||
            normId.includes('/client/src/services/offlineStore')
          ) {
            return 'app-backends';
          }
          if (normId.includes('/client/src/services/api')) {
            return 'app-api';
          }
          if (normId.includes('/client/src/services/printerService')) {
            return 'app-printer';
          }
          if (normId.includes('/client/src/services/socket') || normId.includes('/client/src/hooks/')) {
            return 'app-hooks';
          }
          if (
            normId.includes('/client/src/components/auth/') ||
            normId.includes('/client/src/components/layout/') ||
            normId.includes('/client/src/components/common/')
          ) {
            return 'app-chrome';
          }
          if (
            normId.includes('/client/src/components/views/DashboardView') ||
            normId.includes('/client/src/components/dashboard/')
          ) {
            return 'app-dashboard';
          }
          if (normId.includes('/client/src/components/views/NewSessionView')) {
            return 'app-new-session';
          }
        },
      },
    },
  },
});

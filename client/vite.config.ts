import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { createDevAuthRolePlugin } from './devAuthRolePlugin';

export default defineConfig(({ mode }) => {
  // Vite reads the root environment file used by the Cloudflare Pages build.
  const envDir = path.resolve(__dirname, '..');
  const rawEnv = loadEnv(mode, envDir, '');
  const devApiProxy = process.env.RD_DEV_API_PROXY?.trim() || rawEnv.RD_DEV_API_PROXY?.trim() || '';

  return {
    envDir,
    plugins: [
      react(),
      ...(devApiProxy ? [] : [createDevAuthRolePlugin(rawEnv)]),
    ],
    server: {
      port: 3000,
      strictPort: true,
      host: '0.0.0.0',
      allowedHosts: true,
      hmr: process.env.DISABLE_HMR !== 'true',
      ...(devApiProxy
        ? {
            proxy: {
              '/api': {
                target: devApiProxy,
                changeOrigin: false,
              },
            },
          }
        : {}),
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
            if (id.includes('node_modules')) {
              if (id.includes('firebase')) {
                return 'vendor-firebase';
              }
              if (id.includes('@supabase')) {
                return 'vendor-supabase';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              if (id.includes('react') || id.includes('scheduler')) {
                return 'vendor-react';
              }
              if (id.includes('idb')) {
                return 'vendor-idb';
              }
              if (id.includes('jspdf')) {
                return 'vendor-pdf';
              }
              if (id.includes('exceljs')) {
                return 'vendor-excel';
              }
            }
          },
        },
      },
    },
  };
});

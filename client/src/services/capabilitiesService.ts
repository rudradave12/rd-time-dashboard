export interface CapabilitiesEvaluation {
  readonly walletSplitSupported: boolean;
  readonly deviceSessionsPersistent: boolean;
  readonly firebaseAdminRevocationConfigured: boolean;
  readonly source: 'BACKEND_HEALTH' | 'PROTOTYPE_PREVIEW' | 'FALLBACK_DISABLED';
}

export const DEFAULT_CAPABILITIES_EVALUATION: CapabilitiesEvaluation = {
  walletSplitSupported: false,
  deviceSessionsPersistent: false,
  firebaseAdminRevocationConfigured: false,
  source: 'FALLBACK_DISABLED',
};

/**
 * Parses `/api/health` payload safely. Always fails closed to `false` when
 * the backend is unreachable (for example static hosting) or omits explicit
 * capability flags.
 */
export function evaluateHealthCapabilitiesPayload(raw: unknown): CapabilitiesEvaluation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_CAPABILITIES_EVALUATION;
  }

  const rec = raw as Record<string, unknown>;
  const capRaw = rec.capabilities;
  if (!capRaw || typeof capRaw !== 'object' || Array.isArray(capRaw)) {
    return DEFAULT_CAPABILITIES_EVALUATION;
  }

  const cap = capRaw as Record<string, unknown>;
  return {
    walletSplitSupported: cap.walletSplitSupported === true,
    deviceSessionsPersistent: cap.deviceSessionsPersistent === true,
    firebaseAdminRevocationConfigured: cap.firebaseAdminRevocationConfigured === true,
    source: 'BACKEND_HEALTH',
  };
}

/**
 * Determines whether POS Wallet + Split bill settlement should be enabled in UI.
 * Never infers wallet support from preview member lists or client heuristics;
 * requires either explicit backend migration confirmation or explicit prototype
 * preview opt-in.
 */
export function resolvePosWalletSplitCapability(options: {
  readonly backendCapabilities?: CapabilitiesEvaluation | null;
  readonly allowPrototypeWalletSplit?: boolean;
}): boolean {
  if (options.allowPrototypeWalletSplit === true) {
    return true;
  }
  return options.backendCapabilities?.walletSplitSupported === true;
}

let cachedEvaluation: CapabilitiesEvaluation | null = null;
let inFlightPromise: Promise<CapabilitiesEvaluation> | null = null;

export async function fetchBackendCapabilities(options?: {
  readonly forceRefresh?: boolean;
  readonly fetchFn?: typeof fetch;
}): Promise<CapabilitiesEvaluation> {
  if (!options?.forceRefresh && cachedEvaluation) {
    return cachedEvaluation;
  }
  if (!options?.forceRefresh && inFlightPromise) {
    return inFlightPromise;
  }

  const fetchImpl = options?.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    return DEFAULT_CAPABILITIES_EVALUATION;
  }

  const run = async (): Promise<CapabilitiesEvaluation> => {
    try {
      const response = await fetchImpl('/api/health', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        return DEFAULT_CAPABILITIES_EVALUATION;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return DEFAULT_CAPABILITIES_EVALUATION;
      }
      const payload = await response.json();
      const evaluated = evaluateHealthCapabilitiesPayload(payload);
      cachedEvaluation = evaluated;
      return evaluated;
    } catch {
      return DEFAULT_CAPABILITIES_EVALUATION;
    } finally {
      inFlightPromise = null;
    }
  };

  inFlightPromise = run();
  return inFlightPromise;
}

export function resetBackendCapabilitiesCacheForTest(): void {
  cachedEvaluation = null;
  inFlightPromise = null;
}

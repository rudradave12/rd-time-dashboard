export type AvatarCategory = 'geometric' | 'gaming' | 'abstract' | 'initials';

export interface RdAvatarPreset {
  id: string;
  label: string;
  category: AvatarCategory;
  subtitle: string;
  /** Pure SVG markup builder (uses initials for initials-category presets) */
  buildSvg: (initials?: string) => string;
}

export interface AvatarCropState {
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export interface StaffProfileRecord {
  uid: string;
  displayName: string;
  username: string;
  statusTag: string;
  avatarKind: 'preset' | 'custom' | 'initials';
  avatarPresetId: string;
  avatarDataUrl: string;
  avatarCrop: AvatarCropState;
  notificationsEnabled: boolean;
  compactMotion: boolean;
  defaultPaymentView: 'CASH_UPI' | 'UPI_FIRST' | 'CASH_FIRST';
  updatedAtIso?: string;
}

export const DEFAULT_AVATAR_CROP: AvatarCropState = {
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
};

export const MAX_RASTER_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_SVG_UPLOAD_BYTES = 150 * 1024; // 150 KB
export const MAX_STORED_AVATAR_DATA_URL_LEN = 128000;

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
]);

function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeInitials(raw?: string): string {
  const cleaned = String(raw || 'RD')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 2)
    .toUpperCase();
  return cleaned || 'RD';
}

export const RD_AVATAR_PRESETS: readonly RdAvatarPreset[] = [
  // ─── GEOMETRIC ────────────────────────────────────────────────────────────
  {
    id: 'geo-apex-prism',
    label: 'Apex Prism',
    category: 'geometric',
    subtitle: 'Faceted solar geometry',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FFAA65"/>
          <stop offset="100%" stop-color="#D94E18"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g1)"/>
      <polygon points="60,20 96,86 24,86" fill="#FFF6EE" fill-opacity="0.92"/>
      <polygon points="60,20 96,86 60,72" fill="#FFD5B6" fill-opacity="0.72"/>
      <polygon points="60,44 76,76 44,76" fill="#F16B36"/>
    </svg>`,
  },
  {
    id: 'geo-solar-hex',
    label: 'Solar Hex',
    category: 'geometric',
    subtitle: 'Honeycomb lounge emblem',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g2" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FFF0E3"/>
          <stop offset="100%" stop-color="#FFD5B6"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g2)"/>
      <polygon points="60,20 94,40 94,80 60,100 26,80 26,40" fill="#F16B36"/>
      <polygon points="60,34 82,47 82,73 60,86 38,73 38,47" fill="#FFF6EE"/>
      <circle cx="60" cy="60" r="14" fill="#A93800"/>
    </svg>`,
  },
  {
    id: 'geo-pulse-rings',
    label: 'Pulse Rings',
    category: 'geometric',
    subtitle: 'Precision timer arcs',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <rect width="120" height="120" rx="60" fill="#24232B"/>
      <circle cx="60" cy="60" r="44" fill="none" stroke="#F16B36" stroke-width="8" stroke-dasharray="190 90" stroke-linecap="round"/>
      <circle cx="60" cy="60" r="30" fill="none" stroke="#FFAA65" stroke-width="6" stroke-dasharray="120 70" stroke-linecap="round"/>
      <circle cx="60" cy="60" r="15" fill="#FFF6EE"/>
      <circle cx="60" cy="60" r="6" fill="#F16B36"/>
    </svg>`,
  },

  // ─── GAMING ───────────────────────────────────────────────────────────────
  {
    id: 'game-arena-visor',
    label: 'Arena Visor',
    category: 'gaming',
    subtitle: 'Pro esports helmet',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g4" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#F16B36"/>
          <stop offset="100%" stop-color="#8A2B05"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g4)"/>
      <path d="M28 68 C28 40 42 28 60 28 C78 28 92 40 92 68 L84 88 C74 94 46 94 36 88 Z" fill="#FFF6EE"/>
      <path d="M36 58 C48 52 72 52 84 58 L78 72 C68 75 52 75 42 72 Z" fill="#24232B"/>
      <path d="M44 61 L76 61" stroke="#FFAA65" stroke-width="4" stroke-linecap="round"/>
      <circle cx="60" cy="40" r="4.5" fill="#F16B36"/>
    </svg>`,
  },
  {
    id: 'game-controller-crest',
    label: 'Controller Crest',
    category: 'gaming',
    subtitle: 'Console floor captain',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g5" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#FFE4CC"/>
          <stop offset="100%" stop-color="#FFAA65"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g5)"/>
      <path d="M32 52 C34 42 44 40 52 44 L68 44 C76 40 86 42 88 52 L93 74 C94 82 86 88 80 83 L71 74 L49 74 L40 83 C34 88 26 82 27 74 Z" fill="#24232B"/>
      <rect x="41" y="54" width="12" height="4" rx="2" fill="#FFF6EE"/>
      <rect x="45" y="50" width="4" height="12" rx="2" fill="#FFF6EE"/>
      <circle cx="74" cy="54" r="3.5" fill="#FFAA65"/>
      <circle cx="80" cy="60" r="3.5" fill="#F16B36"/>
      <circle cx="74" cy="66" r="3.5" fill="#FFF6EE"/>
    </svg>`,
  },
  {
    id: 'game-esports-shield',
    label: 'Lounge Captain',
    category: 'gaming',
    subtitle: 'Headset operator mark',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <rect width="120" height="120" rx="60" fill="#2B1810"/>
      <path d="M32 62 A28 28 0 0 1 88 62" fill="none" stroke="#FFAA65" stroke-width="7" stroke-linecap="round"/>
      <rect x="25" y="56" width="12" height="24" rx="6" fill="#F16B36"/>
      <rect x="83" y="56" width="12" height="24" rx="6" fill="#F16B36"/>
      <circle cx="60" cy="64" r="18" fill="#FFF6EE"/>
      <circle cx="54" cy="62" r="2.8" fill="#24232B"/>
      <circle cx="66" cy="62" r="2.8" fill="#24232B"/>
      <path d="M53 71 Q60 76 67 71" fill="none" stroke="#A93800" stroke-width="2.8" stroke-linecap="round"/>
    </svg>`,
  },

  // ─── ABSTRACT ─────────────────────────────────────────────────────────────
  {
    id: 'abs-sunset-wave',
    label: 'Sunset Wave',
    category: 'abstract',
    subtitle: 'Layered apricot dunes',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <linearGradient id="g7" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#FFF6EE"/>
          <stop offset="100%" stop-color="#FFD5B6"/>
        </linearGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g7)"/>
      <circle cx="68" cy="40" r="16" fill="#F16B36"/>
      <path d="M0 72 Q35 52 70 68 T120 64 L120 120 L0 120 Z" fill="#FFAA65"/>
      <path d="M0 88 Q42 70 84 86 T120 82 L120 120 L0 120 Z" fill="#D94E18"/>
    </svg>`,
  },
  {
    id: 'abs-ember-orbit',
    label: 'Ember Orbit',
    category: 'abstract',
    subtitle: 'Orbital light paths',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <defs>
        <radialGradient id="g8" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stop-color="#FFAA65"/>
          <stop offset="100%" stop-color="#9A2E07"/>
        </radialGradient>
      </defs>
      <rect width="120" height="120" rx="60" fill="url(#g8)"/>
      <ellipse cx="60" cy="60" rx="42" ry="18" transform="rotate(-28 60 60)" fill="none" stroke="#FFF6EE" stroke-width="3.5" stroke-opacity="0.85"/>
      <ellipse cx="60" cy="60" rx="42" ry="18" transform="rotate(32 60 60)" fill="none" stroke="#FFD5B6" stroke-width="3" stroke-opacity="0.7"/>
      <circle cx="60" cy="60" r="14" fill="#FFF6EE"/>
    </svg>`,
  },
  {
    id: 'abs-prism-flow',
    label: 'Glass Ribbon',
    category: 'abstract',
    subtitle: 'Translucent silk curves',
    buildSvg: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
      <rect width="120" height="120" rx="60" fill="#FFF1E6"/>
      <circle cx="42" cy="46" r="32" fill="#F16B36" fill-opacity="0.82"/>
      <circle cx="78" cy="68" r="30" fill="#FFAA65" fill-opacity="0.85"/>
      <circle cx="62" cy="40" r="18" fill="#FFF6EE" fill-opacity="0.72"/>
    </svg>`,
  },

  // ─── INITIALS ─────────────────────────────────────────────────────────────
  {
    id: 'init-warm-emblem',
    label: 'Warm Emblem',
    category: 'initials',
    subtitle: 'RD orange monogram',
    buildSvg: (initials) => {
      const safe = escapeSvgText(normalizeInitials(initials));
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <defs>
          <linearGradient id="g10" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#F16B36"/>
            <stop offset="100%" stop-color="#A93800"/>
          </linearGradient>
        </defs>
        <rect width="120" height="120" rx="60" fill="url(#g10)"/>
        <circle cx="60" cy="60" r="49" fill="none" stroke="#FFD5B6" stroke-opacity="0.45" stroke-width="2.5"/>
        <text x="60" y="62" text-anchor="middle" dominant-baseline="central" fill="#FFFFFF" font-family="system-ui, -apple-system, sans-serif" font-size="40" font-weight="800" letter-spacing="1">${safe}</text>
      </svg>`;
    },
  },
  {
    id: 'init-frost-mono',
    label: 'Apricot Glass',
    category: 'initials',
    subtitle: 'Light frosted badge',
    buildSvg: (initials) => {
      const safe = escapeSvgText(normalizeInitials(initials));
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <defs>
          <linearGradient id="g11" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#FFF8F2"/>
            <stop offset="100%" stop-color="#FFD5B6"/>
          </linearGradient>
        </defs>
        <rect width="120" height="120" rx="60" fill="url(#g11)"/>
        <circle cx="60" cy="60" r="50" fill="none" stroke="#F16B36" stroke-opacity="0.35" stroke-width="3"/>
        <text x="60" y="62" text-anchor="middle" dominant-baseline="central" fill="#A93800" font-family="system-ui, -apple-system, sans-serif" font-size="40" font-weight="900" letter-spacing="1">${safe}</text>
      </svg>`;
    },
  },
  {
    id: 'init-obsidian-crest',
    label: 'Obsidian Crest',
    category: 'initials',
    subtitle: 'Executive dark monogram',
    buildSvg: (initials) => {
      const safe = escapeSvgText(normalizeInitials(initials));
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
        <rect width="120" height="120" rx="60" fill="#24232B"/>
        <circle cx="60" cy="60" r="48" fill="none" stroke="#FFAA65" stroke-width="3"/>
        <text x="60" y="62" text-anchor="middle" dominant-baseline="central" fill="#FFF6EE" font-family="system-ui, -apple-system, sans-serif" font-size="40" font-weight="800" letter-spacing="1">${safe}</text>
      </svg>`;
    },
  },
];

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === 'function') {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return globalThis.btoa(binary);
  }
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    output += BASE64_CHARS[(triplet >> 18) & 63];
    output += BASE64_CHARS[(triplet >> 12) & 63];
    output += i + 1 < bytes.length ? BASE64_CHARS[(triplet >> 6) & 63] : '=';
    output += i + 2 < bytes.length ? BASE64_CHARS[triplet & 63] : '=';
  }
  return output;
}

export function encodeSvgToDataUrl(svgMarkup: string): string {
  const bytes = new TextEncoder().encode(svgMarkup);
  return `data:image/svg+xml;base64,${bytesToBase64(bytes)}`;
}

export function getPresetAvatarDataUrl(presetId: string, initials?: string): string {
  const preset =
    RD_AVATAR_PRESETS.find((item) => item.id === presetId) ?? RD_AVATAR_PRESETS[0];
  return encodeSvgToDataUrl(preset.buildSvg(initials));
}

export interface SvgSanitizeResult {
  ok: boolean;
  sanitizedSvg?: string;
  dataUrl?: string;
  error?: string;
}

const DANGEROUS_SVG_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /<!(?:doctype|entity)/i, reason: 'XML DOCTYPE and ENTITY declarations are not permitted in uploaded SVGs.' },
  { pattern: /<\s*script\b/i, reason: 'Script tags are blocked in SVG uploads.' },
  { pattern: /<\s*foreignobject\b/i, reason: 'Embedded HTML foreignObject blocks are not permitted.' },
  { pattern: /<\s*(?:iframe|object|embed|audio|video|link|meta|style)\b/i, reason: 'Active or external resource tags are not permitted in SVG uploads.' },
  { pattern: /\bon[a-z]+\s*=/i, reason: 'Inline event handlers are blocked in SVG uploads.' },
  { pattern: /(?:javascript|vbscript)\s*:/i, reason: 'Executable URI schemes are blocked in SVG uploads.' },
  { pattern: /data\s*:\s*text\/html/i, reason: 'Embedded HTML data URIs are blocked.' },
  { pattern: /<\s*(?:image|feimage)\b/i, reason: 'External or nested raster image elements inside SVG are not permitted.' },
  { pattern: /\b(?:xlink:)?href\s*=\s*["']\s*(?!#)/i, reason: 'External references in SVG attributes are blocked for security.' },
  { pattern: /url\s*\(\s*["']?\s*(?!#)/i, reason: 'External CSS url() references are blocked in SVG uploads.' },
  { pattern: /@import/i, reason: 'External stylesheets are not permitted in SVG uploads.' },
];

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'title',
  'text',
  'tspan',
]);

/**
 * Validates and sanitizes an uploaded SVG string strictly before allowing preview or storage.
 * Rejects scripts, event handlers, foreignObject, external resources, DOCTYPE/ENTITY, and unknown active tags.
 */
export function validateAndSanitizeSvg(rawSvg: string): SvgSanitizeResult {
  const trimmed = String(rawSvg || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'SVG file is empty.' };
  }
  if (trimmed.length > MAX_SVG_UPLOAD_BYTES) {
    return { ok: false, error: 'SVG file exceeds the 150 KB safety limit.' };
  }
  if (!/<svg\b[^>]*>/i.test(trimmed) || !/<\/svg\s*>$/i.test(trimmed)) {
    return { ok: false, error: 'File must contain a valid root <svg> graphic.' };
  }

  // Strip XML declarations and HTML comments iteratively to prevent nested-marker bypasses
  let withoutComments = trimmed;
  let previous = '';
  while (withoutComments !== previous) {
    previous = withoutComments;
    withoutComments = withoutComments
      .replace(/<\?xml[\s\S]*?\?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '');
  }
  withoutComments = withoutComments.trim();

  if (withoutComments.includes('<!--') || withoutComments.includes('-->') || withoutComments.includes('<?')) {
    return { ok: false, error: 'Malformed XML processing instruction or comment blocked in SVG.' };
  }

  for (const rule of DANGEROUS_SVG_PATTERNS) {
    if (rule.pattern.test(withoutComments)) {
      return { ok: false, error: rule.reason };
    }
  }

  // Verify every opening element tag belongs strictly to the safe static-vector allowlist
  const tagRegex = /<\s*\/?\s*([a-zA-Z][a-zA-Z0-9:-]*)\b/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(withoutComments)) !== null) {
    const tagName = match[1].toLowerCase();
    if (!ALLOWED_SVG_TAGS.has(tagName)) {
      return {
        ok: false,
        error: `Unsupported or unsafe SVG element <${match[1]}> was blocked.`,
      };
    }
  }

  // Ensure xmlns is present on root <svg> so it renders cleanly inside <img>
  const normalizedSvg = /xmlns\s*=/i.test(withoutComments)
    ? withoutComments
    : withoutComments.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');

  const dataUrl = encodeSvgToDataUrl(normalizedSvg);
  if (dataUrl.length > MAX_STORED_AVATAR_DATA_URL_LEN) {
    return { ok: false, error: 'Encoded SVG avatar is too large to persist safely.' };
  }

  return {
    ok: true,
    sanitizedSvg: normalizedSvg,
    dataUrl,
  };
}

export interface FileValidationResult {
  ok: boolean;
  isSvg: boolean;
  error?: string;
}

export function validateAvatarFileMeta(file: {
  name: string;
  type: string;
  size: number;
}): FileValidationResult {
  const lowerName = String(file.name || '').toLowerCase();
  const mime = String(file.type || '').toLowerCase();
  const isSvg = mime === 'image/svg+xml' || lowerName.endsWith('.svg');

  const isAllowedRaster =
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/webp' ||
    /\.(png|jpe?g|webp)$/i.test(lowerName);

  if (!isSvg && !isAllowedRaster) {
    return {
      ok: false,
      isSvg: false,
      error: 'Please upload a PNG, JPG, WebP, or sanitized SVG image.',
    };
  }

  if (file.size <= 0) {
    return { ok: false, isSvg, error: 'The selected image file is empty.' };
  }

  if (isSvg && file.size > MAX_SVG_UPLOAD_BYTES) {
    return {
      ok: false,
      isSvg: true,
      error: 'SVG files must be 150 KB or smaller.',
    };
  }

  if (!isSvg && file.size > MAX_RASTER_UPLOAD_BYTES) {
    return {
      ok: false,
      isSvg: false,
      error: 'Image files must be 2 MB or smaller.',
    };
  }

  return { ok: true, isSvg };
}

export interface ProfileFieldErrors {
  displayName?: string;
  username?: string;
  statusTag?: string;
}

export function validateProfileFields(input: {
  displayName: string;
  username: string;
  statusTag: string;
}): ProfileFieldErrors {
  const errors: ProfileFieldErrors = {};
  const name = input.displayName.trim();
  const handle = input.username.trim().replace(/^@+/, '');
  const status = input.statusTag.trim();

  if (!name) {
    errors.displayName = 'Display name is required.';
  } else if (name.length < 2) {
    errors.displayName = 'Display name must be at least 2 characters.';
  } else if (name.length > 80) {
    errors.displayName = 'Display name must be 80 characters or fewer.';
  }

  if (handle.length > 0) {
    if (handle.length < 3 || handle.length > 32) {
      errors.username = 'Username must be between 3 and 32 characters.';
    } else if (!/^[a-zA-Z0-9._-]+$/.test(handle)) {
      errors.username = 'Use only letters, numbers, dots, underscores, or hyphens.';
    }
  }

  if (status.length > 40) {
    errors.statusTag = 'Status must be 40 characters or fewer.';
  }

  return errors;
}

export function normalizeUsername(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').slice(0, 32);
}

export function clampAvatarCrop(crop: Partial<AvatarCropState> | undefined): AvatarCropState {
  const zoom = Number(crop?.zoom);
  const offsetX = Number(crop?.offsetX);
  const offsetY = Number(crop?.offsetY);
  return {
    zoom: Number.isFinite(zoom) ? Math.min(2.2, Math.max(1, Number(zoom.toFixed(2)))) : 1,
    offsetX: Number.isFinite(offsetX) ? Math.min(40, Math.max(-40, Math.round(offsetX))) : 0,
    offsetY: Number.isFinite(offsetY) ? Math.min(40, Math.max(-40, Math.round(offsetY))) : 0,
  };
}

/**
 * Resolves the safe image URL to render inside an <img> tag for a staff profile.
 * Returns null only when no avatar image is selected (caller renders initials).
 */
export function resolveProfileAvatarSrc(
  profile: Pick<StaffProfileRecord, 'avatarKind' | 'avatarPresetId' | 'avatarDataUrl'> | null | undefined,
  fallbackPhotoUrl?: string | null,
  initials?: string,
): string | null {
  if (profile) {
    if (profile.avatarKind === 'custom' && profile.avatarDataUrl) {
      const url = profile.avatarDataUrl.trim();
      if (
        url.startsWith('data:image/png;base64,') ||
        url.startsWith('data:image/jpeg;base64,') ||
        url.startsWith('data:image/webp;base64,') ||
        url.startsWith('data:image/svg+xml;base64,')
      ) {
        return url;
      }
    }
    if (profile.avatarKind === 'preset' && profile.avatarPresetId) {
      return getPresetAvatarDataUrl(profile.avatarPresetId, initials);
    }
    if (profile.avatarKind === 'initials') {
      return null;
    }
  }

  if (fallbackPhotoUrl) {
    if (fallbackPhotoUrl.startsWith('rd-avatar:')) {
      const presetId = fallbackPhotoUrl.slice('rd-avatar:'.length);
      return getPresetAvatarDataUrl(presetId, initials);
    }
    if (/^https:\/\//i.test(fallbackPhotoUrl)) {
      return fallbackPhotoUrl;
    }
  }

  return null;
}

/**
 * Re-encodes an uploaded raster image (PNG/JPG/WebP) onto a clean 256x256 cropped canvas
 * to strip EXIF metadata and keep persisted avatar payloads crisp and compact.
 */
export async function renderCroppedRasterAvatar(
  sourceDataUrl: string,
  crop: AvatarCropState,
  size = 256,
): Promise<string> {
  if (typeof document === 'undefined') return sourceDataUrl;
  const clamped = clampAvatarCrop(crop);

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode the selected image file.'));
    el.src = sourceDataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is unavailable in this browser.');

  ctx.clearRect(0, 0, size, size);
  const baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
  const drawW = img.naturalWidth * baseScale * clamped.zoom;
  const drawH = img.naturalHeight * baseScale * clamped.zoom;
  const dx = (size - drawW) / 2 + (clamped.offsetX / 100) * size;
  const dy = (size - drawH) / 2 + (clamped.offsetY / 100) * size;

  ctx.drawImage(img, dx, dy, drawW, drawH);

  const webp = canvas.toDataURL('image/webp', 0.84);
  if (webp.startsWith('data:image/webp') && webp.length <= MAX_STORED_AVATAR_DATA_URL_LEN) {
    return webp;
  }
  const jpeg = canvas.toDataURL('image/jpeg', 0.82);
  if (jpeg.length > MAX_STORED_AVATAR_DATA_URL_LEN) {
    return canvas.toDataURL('image/jpeg', 0.65);
  }
  return jpeg;
}

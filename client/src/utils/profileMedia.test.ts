import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RD_AVATAR_PRESETS,
  clampAvatarCrop,
  getPresetAvatarDataUrl,
  resolveProfileAvatarSrc,
  validateAndSanitizeSvg,
  validateAvatarFileMeta,
  validateProfileFields,
} from './profileMedia';

test('RD_AVATAR_PRESETS provides 12 clean vector avatars across all 4 required styles', () => {
  assert.equal(RD_AVATAR_PRESETS.length, 12);
  const categories = new Set(RD_AVATAR_PRESETS.map((p) => p.category));
  assert.deepEqual([...categories].sort(), ['abstract', 'gaming', 'geometric', 'initials']);

  for (const preset of RD_AVATAR_PRESETS) {
    const dataUrl = getPresetAvatarDataUrl(preset.id, 'RD');
    assert.ok(dataUrl.startsWith('data:image/svg+xml;base64,'), `Expected base64 SVG for ${preset.id}`);
  }
});

test('validateAndSanitizeSvg blocks scripts, event handlers, foreignObject, external resources, and DOCTYPE', () => {
  const maliciousPayloads = [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle cx="10" cy="10" r="5"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body><img src=x onerror=alert(1)></body></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/track.png" width="50" height="50"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>',
    '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><text>&xxe;</text></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="https://evil.example/sprite.svg#x"/></svg>',
  ];

  for (const payload of maliciousPayloads) {
    const res = validateAndSanitizeSvg(payload);
    assert.equal(res.ok, false, `Expected malicious SVG to be blocked: ${payload}`);
  }

  const safeSvg = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#F16B36"/></svg>';
  const okRes = validateAndSanitizeSvg(safeSvg);
  assert.equal(okRes.ok, true);
  assert.ok(okRes.dataUrl?.startsWith('data:image/svg+xml;base64,'));
});

test('validateAvatarFileMeta enforces MIME allowlist and size caps', () => {
  assert.equal(validateAvatarFileMeta({ name: 'pic.png', type: 'image/png', size: 120000 }).ok, true);
  assert.equal(validateAvatarFileMeta({ name: 'badge.svg', type: 'image/svg+xml', size: 8000 }).ok, true);
  assert.equal(validateAvatarFileMeta({ name: 'huge.svg', type: 'image/svg+xml', size: 250000 }).ok, false);
  assert.equal(validateAvatarFileMeta({ name: 'doc.html', type: 'text/html', size: 400 }).ok, false);
  assert.equal(validateAvatarFileMeta({ name: 'huge.jpg', type: 'image/jpeg', size: 4 * 1024 * 1024 }).ok, false);
});

test('validateProfileFields and resolveProfileAvatarSrc validate user inputs and safe avatar schemes', () => {
  const invalid = validateProfileFields({ displayName: ' ', username: 'bad handle!', statusTag: 'a'.repeat(50) });
  assert.ok(invalid.displayName);
  assert.ok(invalid.username);
  assert.ok(invalid.statusTag);

  const valid = validateProfileFields({ displayName: 'RD Floor Manager', username: '@rd_captain', statusTag: 'On Shift' });
  assert.deepEqual(valid, {});

  assert.deepEqual(clampAvatarCrop({ zoom: 5, offsetX: -120, offsetY: 99 }), {
    zoom: 2.2,
    offsetX: -40,
    offsetY: 40,
  });

  // Never allow javascript: scheme in avatarDataUrl
  const blocked = resolveProfileAvatarSrc({
    avatarKind: 'custom',
    avatarPresetId: '',
    avatarDataUrl: 'javascript:alert(1)',
  });
  assert.equal(blocked, null);
});

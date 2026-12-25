export type AvatarLibraryPlatform =
  | 'All'
  | 'Xbox'
  | 'PlayStation'
  | 'Meta'
  | 'Microsoft'
  | 'Google'
  | 'Esports';

export interface CuratedGamerAvatar {
  readonly id: string;
  readonly name: string;
  readonly platform: Exclude<AvatarLibraryPlatform, 'All'>;
  readonly imageUrl: string;
  readonly accentHex: string;
  readonly tagline: string;
}

export const AVATAR_LIBRARY_PLATFORMS: readonly AvatarLibraryPlatform[] = [
  'All',
  'Xbox',
  'PlayStation',
  'Meta',
  'Microsoft',
  'Google',
  'Esports',
];

export const CURATED_GAMER_AVATARS: readonly CuratedGamerAvatar[] = [
  {
    id: 'meta-horizon',
    name: 'Horizon Runner',
    platform: 'Meta',
    imageUrl: '/assets/avatars/meta-horizon.jpg',
    accentHex: '#FFAA65',
    tagline: 'Meta 3D Glasses & Cap',
  },
  {
    id: 'meta-hoodie',
    name: 'Olive Strategist',
    platform: 'Meta',
    imageUrl: '/assets/avatars/meta-hoodie.jpg',
    accentHex: '#A3E635',
    tagline: 'Meta 3D Studio Hoodie',
  },
  {
    id: 'xbox-striker',
    name: 'Xbox Striker',
    platform: 'Xbox',
    imageUrl: '/assets/avatars/xbox-striker.jpg',
    accentHex: '#22C55E',
    tagline: 'Emerald Tactical Headset',
  },
  {
    id: 'xbox-ranger',
    name: 'Xbox Ranger',
    platform: 'Xbox',
    imageUrl: '/assets/avatars/xbox-ranger.jpg',
    accentHex: '#10B981',
    tagline: 'Armored Emerald Visor',
  },
  {
    id: 'ps-pulse',
    name: 'PS5 Pulse',
    platform: 'PlayStation',
    imageUrl: '/assets/avatars/ps-pulse.jpg',
    accentHex: '#3B82F6',
    tagline: 'DualSense Studio Rider',
  },
  {
    id: 'ps-valkyrie',
    name: 'PS Valkyrie',
    platform: 'PlayStation',
    imageUrl: '/assets/avatars/ps-valkyrie.jpg',
    accentHex: '#60A5FA',
    tagline: 'Cobalt Arena Ace',
  },
  {
    id: 'fluent-pro',
    name: 'Fluent Squad',
    platform: 'Microsoft',
    imageUrl: '/assets/avatars/fluent-pro.jpg',
    accentHex: '#F97316',
    tagline: '3D Headset Tactician',
  },
  {
    id: 'pixel-spark',
    name: 'Play Fox',
    platform: 'Google',
    imageUrl: '/assets/avatars/pixel-spark.jpg',
    accentHex: '#FBBF24',
    tagline: 'Goggles Arcade Challenger',
  },
  {
    id: 'panda-chill',
    name: 'Chill Panda',
    platform: 'Google',
    imageUrl: '/assets/avatars/panda-chill.jpg',
    accentHex: '#F59E0B',
    tagline: 'Lounge Shades Vibe',
  },
  {
    id: 'crimson-ace',
    name: 'Arena Captain',
    platform: 'Esports',
    imageUrl: '/assets/avatars/crimson-ace.jpg',
    accentHex: '#F16B36',
    tagline: 'RD Championship Captain',
  },
];

export function filterCuratedAvatarsByPlatform(
  platform: AvatarLibraryPlatform,
): readonly CuratedGamerAvatar[] {
  if (platform === 'All') {
    return CURATED_GAMER_AVATARS;
  }
  return CURATED_GAMER_AVATARS.filter((avatar) => avatar.platform === platform);
}

import { Coffee, Cookie, Pizza, Sandwich, Utensils } from 'lucide-react';
import { GamingSetupIcon, resolveGamingPlatformKind } from '../gaming/GamingPlatformIcons.tsx';
import type { SessionFoodCategory } from '@rd-dashboard/shared';

interface FoodThumbProps {
  category?: SessionFoodCategory | string;
  name?: string;
  size?: 'sm' | 'md' | 'lg';
}

function resolveFoodVisual(category?: string, name?: string): {
  kind: 'beverage' | 'fries' | 'sandwich' | 'snack' | 'meal';
  bg: string;
  fg: string;
} {
  const haystack = `${category || ''} ${name || ''}`.toLowerCase();
  if (
    haystack.includes('beverage') ||
    haystack.includes('drink') ||
    haystack.includes('coffee') ||
    haystack.includes('shake') ||
    haystack.includes('tea') ||
    haystack.includes('cola') ||
    haystack.includes('mocha') ||
    haystack.includes('soda') ||
    haystack.includes('water')
  ) {
    return {
      kind: 'beverage',
      bg: 'linear-gradient(135deg, #FFF0E3 0%, #FFD5B6 100%)',
      fg: '#A93800',
    };
  }
  if (haystack.includes('pizza') || haystack.includes('slice')) {
    return {
      kind: 'meal',
      bg: 'linear-gradient(135deg, #FFE8D9 0%, #FFBE8F 100%)',
      fg: '#9C3200',
    };
  }
  if (
    haystack.includes('sandwich') ||
    haystack.includes('burger') ||
    haystack.includes('wrap') ||
    haystack.includes('roll') ||
    haystack.includes('maggi') ||
    haystack.includes('pasta')
  ) {
    return {
      kind: 'sandwich',
      bg: 'linear-gradient(135deg, #FFF3E6 0%, #FFCE9F 100%)',
      fg: '#8F3100',
    };
  }
  if (
    haystack.includes('fries') ||
    haystack.includes('nacho') ||
    haystack.includes('snack') ||
    haystack.includes('cookie') ||
    haystack.includes('chips')
  ) {
    return {
      kind: 'snack',
      bg: 'linear-gradient(135deg, #FFEDE0 0%, #FFC99E 100%)',
      fg: '#A93800',
    };
  }
  return {
    kind: 'fries',
    bg: 'linear-gradient(135deg, #FFF1E6 0%, #FFD5B6 100%)',
    fg: '#A93800',
  };
}

export function FoodOrderThumbnail({ category, name, size = 'md' }: FoodThumbProps) {
  const visual = resolveFoodVisual(category, name);
  const iconSize = size === 'sm' ? 16 : size === 'lg' ? 24 : 20;

  return (
    <span
      className={`rd-hist-food-thumb is-${size}`}
      style={{ background: visual.bg, color: visual.fg }}
      aria-hidden="true"
    >
      {visual.kind === 'beverage' ? (
        <Coffee size={iconSize} strokeWidth={2.1} />
      ) : visual.kind === 'meal' ? (
        <Pizza size={iconSize} strokeWidth={2.1} />
      ) : visual.kind === 'sandwich' ? (
        <Sandwich size={iconSize} strokeWidth={2.1} />
      ) : visual.kind === 'snack' ? (
        <Cookie size={iconSize} strokeWidth={2.1} />
      ) : (
        <Utensils size={iconSize} strokeWidth={2.1} />
      )}
    </span>
  );
}

interface StationEmblemProps {
  platform?: string;
  category?: string;
  tone?: 'dark' | 'light';
}

export function SessionStationEmblem({ platform, category, tone = 'dark' }: StationEmblemProps) {
  const kind = resolveGamingPlatformKind({ platform, category });

  return (
    <span className={`rd-hist-station-emblem is-${tone}`} aria-hidden="true">
      <GamingSetupIcon kind={kind} variant="glyph" size={19} />
    </span>
  );
}

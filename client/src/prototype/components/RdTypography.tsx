import type { ReactNode } from 'react';
import type { RdTypographyVariant } from '../tokens.ts';

export type RdTypographyElement = 'h1' | 'h2' | 'h3' | 'h4' | 'p' | 'span' | 'div' | 'label';

export interface RdTypographyProps {
  variant?: RdTypographyVariant;
  as?: RdTypographyElement;
  tabular?: boolean;
  tone?: 'default' | 'muted' | 'inverse' | 'inverse-muted' | 'accent';
  className?: string;
  children: ReactNode;
}

const DEFAULT_ELEMENT_BY_VARIANT: Record<RdTypographyVariant, RdTypographyElement> = {
  'display-lg': 'h1',
  'display-lg-mobile': 'h1',
  'headline-lg': 'h2',
  'headline-lg-mobile': 'h2',
  'headline-md': 'h3',
  'title-lg': 'h3',
  'title-md': 'h4',
  'body-md': 'p',
  'body-sm': 'p',
  'label-lg': 'span',
  'label-sm': 'span',
  'mono-md': 'span',
};

export function RdTypography({
  variant = 'body-md',
  as,
  tabular = false,
  tone = 'default',
  className = '',
  children,
}: RdTypographyProps) {
  const Tag = as ?? DEFAULT_ELEMENT_BY_VARIANT[variant];
  const classes = [
    `rd-type-${variant}`,
    tabular ? 'rd-tabular' : '',
    tone !== 'default' ? `rd-tone-${tone}` : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return <Tag className={classes}>{children}</Tag>;
}

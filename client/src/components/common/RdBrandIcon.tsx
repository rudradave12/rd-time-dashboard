interface RdBrandIconProps {
  size?: number;
  className?: string;
  withOuterFrame?: boolean;
  glow?: boolean;
}

export function RdBrandIcon({ size = 24, className = '', withOuterFrame = true, glow = false }: RdBrandIconProps) {
  return (
    <picture style={{ display: 'inline-flex', verticalAlign: 'middle', flexShrink: 0 }}>
      <source srcSet="/logo-128.webp 1x, /logo.webp 2x" type="image/webp" />
      <img
        src="/logo.png"
        alt="RD DASHBOARD"
        width={size}
        height={size}
        decoding="async"
        className={`rd-brand-icon ${className}`}
        style={{
          display: 'inline-block',
          verticalAlign: 'middle',
          flexShrink: 0,
          borderRadius: withOuterFrame ? '8px' : '50%',
          border: withOuterFrame ? '1px solid rgba(255, 255, 255, 0.12)' : 'none',
          boxShadow: glow ? '0 0 12px rgba(168, 85, 247, 0.35)' : 'none',
          objectFit: 'cover',
          width: `${size}px`,
          height: `${size}px`,
        }}
      />
    </picture>
  );
}

interface RdBrandIconProps {
  size?: number;
  className?: string;
  withOuterFrame?: boolean;
  glow?: boolean;
}

export function RdBrandIcon({ size = 24, className = '', withOuterFrame = true, glow = false }: RdBrandIconProps) {
  return (
    <img
      src="/assets/rd-game-zone-logo.svg"
      alt="RD GAME ZONE"
      width={size}
      height={size}
      decoding="async"
      className={`rd-brand-icon ${className}`}
      style={{
        display: 'inline-block',
        verticalAlign: 'middle',
        flexShrink: 0,
        borderRadius: withOuterFrame ? '22%' : '22%',
        border: 'none',
        boxShadow: glow ? '0 0 12px rgba(241, 107, 54, 0.28)' : 'none',
        objectFit: 'contain',
        width: `${size}px`,
        height: `${size}px`,
      }}
    />
  );
}

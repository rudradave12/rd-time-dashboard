import { useEffect, useState } from 'react';
import {
  isWalletAvatarStorageRef,
  resolveWalletAvatarDisplayUrl,
} from '../../services/walletAvatarStorage.ts';
import { getMemberInitials } from '../../utils/digitalWalletModel.ts';

interface MemberAvatarProps {
  readonly name: string;
  readonly avatarUrl?: string | null;
  readonly size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  readonly className?: string;
}

const SIZE_CLASS: Record<NonNullable<MemberAvatarProps['size']>, string> = {
  xs: 'rd-dw-avatar-xs',
  sm: 'rd-dw-avatar-sm',
  md: 'rd-dw-avatar-md',
  lg: 'rd-dw-avatar-lg',
  xl: 'rd-dw-avatar-xl',
};

export function MemberAvatar({
  name,
  avatarUrl,
  size = 'md',
  className = '',
}: MemberAvatarProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    const trimmed = String(avatarUrl || '').trim();
    if (!trimmed || isWalletAvatarStorageRef(trimmed) || /^(blob:|data:)/i.test(trimmed)) {
      return null;
    }
    return trimmed;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const trimmed = String(avatarUrl || '').trim();
    setFailed(false);

    if (!trimmed || /^(data:|javascript:|vbscript:)/i.test(trimmed)) {
      setResolvedUrl(null);
      return () => {
        active = false;
      };
    }

    if (!isWalletAvatarStorageRef(trimmed)) {
      setResolvedUrl(trimmed);
      return () => {
        active = false;
      };
    }

    setResolvedUrl(null);
    void resolveWalletAvatarDisplayUrl(trimmed).then((url) => {
      if (active) {
        setResolvedUrl(url);
      }
    });

    return () => {
      active = false;
    };
  }, [avatarUrl]);

  const sizeClass = SIZE_CLASS[size];

  if (resolvedUrl && !failed) {
    return (
      <img
        src={resolvedUrl}
        alt={name}
        className={`rd-dw-avatar ${sizeClass} ${className}`.trim()}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span
      className={`rd-dw-avatar ${sizeClass} rd-dw-avatar-fallback ${className}`.trim()}
      aria-hidden="true"
    >
      {getMemberInitials(name)}
    </span>
  );
}

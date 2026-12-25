import type { WalletMemberStatus } from '@rd-dashboard/shared';
import { getMemberStatusMeta } from '../../utils/digitalWalletModel.ts';

interface MemberStatusBadgeProps {
  readonly status: WalletMemberStatus;
  readonly activeLabel?: string;
  readonly variant?: 'card' | 'pill';
}

export function MemberStatusBadge({
  status,
  activeLabel,
  variant = 'pill',
}: MemberStatusBadgeProps) {
  const meta = getMemberStatusMeta(status);
  const label = status === 'ACTIVE' && activeLabel ? activeLabel : meta.label;

  if (variant === 'card') {
    return <span className={`rd-dw-pass-badge is-${meta.tone}`}>{label}</span>;
  }

  return <span className={`rd-dw-status-pill is-${meta.tone}`}>{label}</span>;
}

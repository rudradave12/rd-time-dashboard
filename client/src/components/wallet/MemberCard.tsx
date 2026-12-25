import { ArrowUpRight } from 'lucide-react';
import type { WalletMemberPass } from '@rd-dashboard/shared';
import {
  formatMaskedMemberCard,
  formatMemberExpiry,
  formatMemberExpiryFull,
  formatWalletAmountWhole,
  getMemberWatermark,
  parseCardTheme,
} from '../../utils/digitalWalletModel.ts';
import { MemberAvatar } from './MemberAvatar.tsx';
import { MemberStatusBadge } from './MemberStatusBadge.tsx';

export function getWalletCardThemeClasses(rawTheme: WalletMemberPass['cardTheme']): {
  readonly cardClass: string;
  readonly wmClass: string;
} {
  switch (parseCardTheme(rawTheme)) {
    case 'sage':
      return { cardClass: 'rd-dw-card-sage', wmClass: 'rd-dw-wm-sage' };
    case 'soft_rose':
      return { cardClass: 'rd-dw-card-soft-rose', wmClass: 'rd-dw-wm-soft-rose' };
    case 'powder_blue':
      return { cardClass: 'rd-dw-card-powder-blue', wmClass: 'rd-dw-wm-powder-blue' };
    case 'warm_pearl':
      return { cardClass: 'rd-dw-card-warm-pearl', wmClass: 'rd-dw-wm-warm-pearl' };
    case 'muted_apricot':
      return { cardClass: 'rd-dw-card-muted-apricot', wmClass: 'rd-dw-wm-muted-apricot' };
    case 'deep_plum':
      return { cardClass: 'rd-dw-card-deep-plum', wmClass: 'rd-dw-wm-deep-plum' };
    case 'soft_mint':
      return { cardClass: 'rd-dw-card-soft-mint', wmClass: 'rd-dw-wm-soft-mint' };
    case 'lavender':
    default:
      return { cardClass: 'rd-dw-card-lavender', wmClass: 'rd-dw-wm-lavender' };
  }
}

interface MemberCardProps {
  readonly member: WalletMemberPass;
  readonly variant?: 'carousel' | 'directory' | 'preview';
  readonly onClick?: () => void;
  readonly testId?: string;
}

export function MemberCard({
  member,
  variant = 'carousel',
  onClick,
  testId,
}: MemberCardProps) {
  const themeClasses = getWalletCardThemeClasses(member.cardTheme);
  const parsedTheme = parseCardTheme(member.cardTheme);
  const maskedCard = formatMaskedMemberCard(member.cardLast4, member.memberCode);
  const isDirectory = variant === 'directory';
  const expiryShort = formatMemberExpiry(member.expiresAtIso);
  const expiryFull = formatMemberExpiryFull(member.expiresAtIso);

  const sizeClass =
    variant === 'directory'
      ? 'rd-dw-pass-card-full rd-dw-pass-card-stitch'
      : variant === 'preview'
        ? 'rd-dw-pass-card-preview'
        : '';

  const content = (
    <>
      <span className={`rd-dw-watermark ${themeClasses.wmClass}`} aria-hidden="true">
        {getMemberWatermark(member.fullName, member.memberCode)}
      </span>

      <div className="rd-dw-pass-top">
        <div className="rd-dw-pass-identity">
          <MemberAvatar
            name={member.fullName}
            avatarUrl={member.avatarUrl}
            size={isDirectory ? 'md' : 'sm'}
          />
          <div className="rd-dw-pass-name-wrap">
            <span className="rd-dw-pass-name">{member.fullName}</span>
            {member.gamerUsername ? (
              <span className="rd-dw-pass-handle">@{member.gamerUsername}</span>
            ) : null}
          </div>
        </div>

        <MemberStatusBadge
          status={member.status}
          activeLabel={variant === 'carousel' ? 'RD PASS' : 'RD GAME ZONE'}
          variant="card"
        />
      </div>

      <div className="rd-dw-pass-mid">
        <p className="rd-dw-pass-caption">{isDirectory ? 'Wallet Balance' : 'Balance'}</p>
        <p className="rd-dw-pass-balance">{formatWalletAmountWhole(member.balanceInr)}</p>
      </div>

      <div className="rd-dw-pass-foot">
        <span>{maskedCard}</span>
        {isDirectory ? (
          <span className="rd-dw-pass-exp-pill">
            <span>Exp {expiryFull}</span>
            <ArrowUpRight size={13} />
          </span>
        ) : (
          <span>{expiryShort}</span>
        )}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={`rd-dw-pass-card ${sizeClass} ${themeClasses.cardClass} is-interactive`.trim()}
        data-testid={testId ?? `dw-member-card-${member.memberCode}`}
        data-member-id={member.id}
        data-card-theme={parsedTheme}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={`rd-dw-pass-card ${sizeClass} ${themeClasses.cardClass}`.trim()}
      data-testid={testId ?? `dw-member-card-${member.memberCode}`}
      data-member-id={member.id}
      data-card-theme={parsedTheme}
    >
      {content}
    </div>
  );
}

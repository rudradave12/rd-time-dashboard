import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  Mail,
  ShieldCheck,
  Tv,
} from 'lucide-react';
import { RdBottomSheet } from '../components/RdBottomSheet.tsx';
import { RdButton } from '../components/RdButton.tsx';
import { RdEmblemFrame } from '../components/RdEmblemFrame.tsx';
import { RdGlassInput } from '../components/RdGlassInput.tsx';
import { RdIconButton } from '../components/RdIconButton.tsx';
import { RdTypography } from '../components/RdTypography.tsx';
import {
  LOGIN_HELP_TOPICS,
  LOGIN_TROUBLESHOOTING_STEPS,
  isValidEmailFormat,
  validateLoginCredentials,
  type LoginCredentials,
  type LoginSubmitResult,
} from '../authLogic.ts';

export interface LoginScreenProps {
  onBack: () => void;
  onSubmitCredentials: (
    credentials: LoginCredentials
  ) => Promise<LoginSubmitResult> | LoginSubmitResult;
  /**
   * Optional password recovery handler. "Forgot password?" is ONLY rendered
   * when wired to a real recovery workflow.
   */
  onRequestPasswordReset?: (
    email: string
  ) => Promise<{ ok: boolean; message: string }> | { ok: boolean; message: string };
  /**
   * Optional handler to open the public /display lobby TV screen from Login Help.
   */
  onOpenPublicDisplay?: () => void;
  externalError?: string | null;
  idPrefix?: string;
}

const HELP_ICONS = {
  'staff-account': ShieldCheck,
  'device-session': Clock,
  'lobby-display': Tv,
} as const;

export function LoginScreen({
  onBack,
  onSubmitCredentials,
  onRequestPasswordReset,
  onOpenPublicDisplay,
  externalError = null,
  idPrefix = 'rd-login',
}: LoginScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Frosted bottom sheets (Help always available; Forgot Password only if handler provided)
  const [activeSheet, setActiveSheet] = useState<'none' | 'help' | 'forgot'>('none');
  const [showTroubleshooting, setShowTroubleshooting] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetStatus, setResetStatus] = useState<string | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);

  const emailIsValid = isValidEmailFormat(email);
  const displayedError = formError ?? externalError;

  const handleCredentialsSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const validation = validateLoginCredentials(email, password);
    setEmailError(validation.emailError);
    setPasswordError(validation.passwordError);
    setFormError(null);

    if (!validation.valid) {
      return;
    }

    setSubmitting(true);
    try {
      const result = await onSubmitCredentials({
        email: email.trim(),
        password,
      });
      if (!result.ok) {
        setFormError(result.error ?? 'Secure sign-in could not be completed. Please try again.');
      }
    } catch (reason) {
      setFormError(
        reason instanceof Error
          ? reason.message
          : 'Secure sign-in could not be completed. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordReset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onRequestPasswordReset || resetSubmitting) return;
    if (!isValidEmailFormat(resetEmail)) {
      setResetStatus('Enter a valid staff email address to request a reset link.');
      return;
    }
    setResetSubmitting(true);
    try {
      const result = await onRequestPasswordReset(resetEmail.trim());
      setResetStatus(result.message);
    } catch (reason) {
      setResetStatus(
        reason instanceof Error
          ? reason.message
          : 'Could not send a password reset email. Please try again.'
      );
    } finally {
      setResetSubmitting(false);
    }
  };

  return (
    <section className="rd-auth-screen rd-login-screen" aria-label="Staff Log in">
      {/* Warm Orange-to-Apricot Layered Glassmorphism Backdrop */}
      <div className="rd-auth-backdrop-wash rd-login-backdrop-wash" aria-hidden="true" />
      <div className="rd-auth-orb rd-login-orb-top-right" aria-hidden="true" />
      <div className="rd-auth-orb rd-login-orb-bottom-left" aria-hidden="true" />

      {/* Top Navigation Bar */}
      <header className="rd-login-header">
        <RdIconButton label="Back to welcome screen" onClick={onBack}>
          <ArrowLeft size={19} />
        </RdIconButton>

        <RdTypography variant="title-md" as="span">
          Log in
        </RdTypography>

        <RdIconButton
          label="Login help"
          onClick={() => {
            setShowTroubleshooting(false);
            setActiveSheet('help');
          }}
        >
          <HelpCircle size={19} />
        </RdIconButton>
      </header>

      {/* Main Auth Body */}
      <div className="rd-login-main">
        {/* Compact 3D Emblem & Greeting */}
        <div className="rd-login-hero">
          <RdEmblemFrame
            size="sm"
            alt="RD Time 3D emblem"
          />
          <div className="rd-login-heading-group">
            <RdTypography variant="headline-lg-mobile" as="h1">
              Welcome back!
            </RdTypography>
            <RdTypography variant="body-md" tone="muted" as="p" className="rd-text-pretty">
              Sign in with your authorized RD staff email and password.
            </RdTypography>
          </div>
        </div>

        <form
          className="rd-login-form"
          onSubmit={handleCredentialsSubmit}
          noValidate
        >
          <RdGlassInput
            id={`${idPrefix}-email`}
            label="Staff email"
            hideLabel
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="Staff email"
            value={email}
            highlighted={emailIsValid}
            error={emailError}
            onChange={(event) => {
              setEmail(event.target.value);
              if (emailError) setEmailError(null);
              if (formError) setFormError(null);
            }}
            leadingIcon={<Mail size={18} />}
            trailingSlot={
              emailIsValid ? (
                <CheckCircle2
                  size={18}
                  className="rd-input-valid-icon"
                  aria-label="Valid email format"
                />
              ) : null
            }
          />

          <RdGlassInput
            id={`${idPrefix}-password`}
            label="Password"
            hideLabel
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Password"
            value={password}
            error={passwordError}
            onChange={(event) => {
              setPassword(event.target.value);
              if (passwordError) setPasswordError(null);
              if (formError) setFormError(null);
            }}
            leadingIcon={<Lock size={18} />}
            trailingSlot={
              <button
                type="button"
                className="rd-password-toggle-btn"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <Eye size={18} /> : <EyeOff size={18} />}
              </button>
            }
          />

          {onRequestPasswordReset && (
            <div className="rd-login-meta-row">
              <button
                type="button"
                className="rd-inline-text-link"
                onClick={() => {
                  setResetStatus(null);
                  setResetEmail(email.trim());
                  setActiveSheet('forgot');
                }}
              >
                Forgot password?
              </button>
            </div>
          )}

          {displayedError && (
            <div className="rd-auth-alert" role="alert">
              <RdTypography variant="body-sm">{displayedError}</RdTypography>
            </div>
          )}

          {/* Primary Login CTA (deep charcoal pill matching RD master design system) */}
          <button
            type="submit"
            className="rd-login-primary-cta"
            disabled={submitting}
          >
            <span>{submitting ? 'Verifying secure access…' : 'Log in'}</span>
            <ArrowRight size={18} aria-hidden="true" />
          </button>
        </form>
      </div>

      {/* Minimal Production-Aligned Footer Note */}
      <footer className="rd-login-footer">
        <div className="rd-login-security-note">
          <ShieldCheck size={15} className="rd-tone-accent" aria-hidden="true" />
          <RdTypography variant="body-sm" tone="muted" as="span">
            Secure staff session remembered on this device.
          </RdTypography>
        </div>
      </footer>

      {/* Staff Access Help Bottom Sheet */}
      <RdBottomSheet
        open={activeSheet === 'help'}
        title="Login Help"
        subtitle="RD Game Zone staff sign-in guide"
        onClose={() => setActiveSheet('none')}
      >
        <div className="rd-sheet-stack">
          {LOGIN_HELP_TOPICS.map((topic) => {
            const Icon = HELP_ICONS[topic.id as keyof typeof HELP_ICONS] ?? ShieldCheck;
            return (
              <div key={topic.id} className="rd-sheet-info-row">
                <Icon size={18} className="rd-tone-accent" aria-hidden="true" />
                <div>
                  <RdTypography variant="label-lg">{topic.title}</RdTypography>
                  <RdTypography variant="body-sm" tone="muted">
                    {topic.summary}
                  </RdTypography>
                </div>
              </div>
            );
          })}

          <div className="rd-help-disclosure">
            <button
              type="button"
              className="rd-help-disclosure-btn"
              aria-expanded={showTroubleshooting}
              onClick={() => setShowTroubleshooting((prev) => !prev)}
            >
              <RdTypography variant="label-sm" tone="accent" as="span">
                Troubleshooting sign-in issues
              </RdTypography>
              {showTroubleshooting ? (
                <ChevronUp size={16} className="rd-tone-accent" aria-hidden="true" />
              ) : (
                <ChevronDown size={16} className="rd-tone-accent" aria-hidden="true" />
              )}
            </button>
            {showTroubleshooting && (
              <ul className="rd-help-checklist">
                {LOGIN_TROUBLESHOOTING_STEPS.map((step) => (
                  <li key={step}>
                    <RdTypography variant="body-sm" tone="muted" as="span">
                      {step}
                    </RdTypography>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rd-sheet-actions">
            {onOpenPublicDisplay && (
              <RdButton
                variant="glass"
                fullWidth
                icon={<Tv size={16} />}
                onClick={() => {
                  setActiveSheet('none');
                  onOpenPublicDisplay();
                }}
              >
                Open Public Lobby TV (/display)
              </RdButton>
            )}
            <RdButton variant="primary" fullWidth onClick={() => setActiveSheet('none')}>
              Got It
            </RdButton>
          </div>
        </div>
      </RdBottomSheet>

      {/* Forgot Password Bottom Sheet — Only mounted when recovery workflow is wired */}
      {onRequestPasswordReset && (
        <RdBottomSheet
          open={activeSheet === 'forgot'}
          title="Reset Staff Password"
          subtitle="Account recovery"
          onClose={() => setActiveSheet('none')}
        >
          <form className="rd-sheet-stack" onSubmit={handlePasswordReset} noValidate>
            <RdGlassInput
              id={`${idPrefix}-reset-email`}
              label="Authorized staff email"
              type="email"
              placeholder="staff@rdgamezone.com"
              value={resetEmail}
              onChange={(event) => setResetEmail(event.target.value)}
              leadingIcon={<Mail size={17} />}
            />
            {resetStatus && (
              <div className="rd-sheet-demo-box" role="status">
                <RdTypography variant="body-sm">{resetStatus}</RdTypography>
              </div>
            )}
            <RdButton
              type="submit"
              variant="primary"
              fullWidth
              disabled={resetSubmitting}
            >
              {resetSubmitting ? 'Sending reset link…' : 'Send Reset Link'}
            </RdButton>
          </form>
        </RdBottomSheet>
      )}
    </section>
  );
}

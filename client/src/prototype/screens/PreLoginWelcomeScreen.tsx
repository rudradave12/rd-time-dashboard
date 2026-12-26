import { useRef, useState, type KeyboardEvent, type TouchEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { RdTypography } from '../components/RdTypography.tsx';
import { WELCOME_SLIDES, stepSlideIndex } from '../authLogic.ts';

export interface PreLoginWelcomeScreenProps {
  onSelectSignIn: () => void;
  initialSlide?: number;
}

export function PreLoginWelcomeScreen({
  onSelectSignIn,
  initialSlide = 0,
}: PreLoginWelcomeScreenProps) {
  const [slideIndex, setSlideIndex] = useState<number>(initialSlide);
  const touchStartX = useRef<number | null>(null);
  const currentSlide = WELCOME_SLIDES[slideIndex] ?? WELCOME_SLIDES[0];

  const handleTouchStart = (event: TouchEvent<HTMLElement>) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event: TouchEvent<HTMLElement>) => {
    if (touchStartX.current === null) return;
    const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
    const deltaX = endX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(deltaX) < 36) return;
    setSlideIndex((prev) => stepSlideIndex(prev, deltaX < 0 ? 1 : -1));
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setSlideIndex((prev) => stepSlideIndex(prev, 1));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setSlideIndex((prev) => stepSlideIndex(prev, -1));
    }
  };

  return (
    <section
      className="rd-auth-screen rd-welcome-screen"
      aria-label="Pre-Login Welcome"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Warm Orange-to-Apricot Layered Glassmorphism Backdrop */}
      <div className="rd-auth-backdrop-wash" aria-hidden="true" />
      <div className="rd-auth-orb rd-auth-orb-top-right" aria-hidden="true" />
      <div className="rd-auth-orb rd-auth-orb-bottom-left" aria-hidden="true" />

      {/* Top Brand Capsule */}
      <header className="rd-welcome-header">
        <div className="rd-brand-capsule">
          <span className="rd-brand-capsule-mark" aria-hidden="true" />
          <RdTypography variant="label-sm" as="span">
            RD GAME ZONE
          </RdTypography>
        </div>
      </header>

      {/* Center Hero Illustration & 3-Slide Carousel */}
      <div className="rd-welcome-main">
        <div className="rd-welcome-illustration-wrap">
          <img
            src="/assets/rd-signin-gaming-lounge.webp"
            alt="Modern matte-charcoal wireless gaming controller on a warm cream lounge desk"
            referrerPolicy="no-referrer"
            style={{
              width: '100%',
              maxWidth: '300px',
              aspectRatio: '4 / 3',
              objectFit: 'cover',
              borderRadius: '22px',
              border: '1px solid rgba(184, 134, 98, 0.22)',
              boxShadow: '0 14px 30px -18px rgba(84, 48, 28, 0.28)',
              display: 'block',
              margin: '0 auto',
            }}
          />
        </div>

        <div
          key={currentSlide.id}
          className="rd-welcome-copy"
          aria-live="polite"
        >
          <RdTypography
            variant="display-lg-mobile"
            as="h1"
            className="rd-text-balance"
          >
            {currentSlide.title}
          </RdTypography>
          <RdTypography
            variant="body-md"
            tone="muted"
            as="p"
            className="rd-text-pretty"
          >
            {currentSlide.subtitle}
          </RdTypography>
        </div>

        {/* 3-Dot Interactive Pagination (44x44px touch targets) */}
        <div
          role="tablist"
          aria-label="Welcome highlights"
          className="rd-welcome-dots"
          onKeyDown={handleTabKeyDown}
        >
          {WELCOME_SLIDES.map((slide, index) => {
            const isSelected = index === slideIndex;
            return (
              <button
                key={slide.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-label={slide.label}
                className="rd-welcome-dot-hit"
                onClick={() => setSlideIndex(index)}
              >
                <span
                  aria-hidden="true"
                  className={[
                    'rd-welcome-dot-pill',
                    isSelected ? 'is-active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Frosted CTA Dock — Single Production-Aligned Sign In Action */}
      <footer className="rd-welcome-footer">
        <div className="rd-welcome-cta-dock">
          <button
            type="button"
            className="rd-dual-pill-btn rd-dual-pill-primary rd-welcome-cta-btn"
            onClick={onSelectSignIn}
          >
            <span>Sign In</span>
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </div>
      </footer>
    </section>
  );
}

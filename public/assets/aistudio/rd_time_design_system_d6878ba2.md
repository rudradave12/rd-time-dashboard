---
name: "RD Time — Orange Glassmorphism Design System"
description: "Warm orange-led light glassmorphism design system for RD Time Dashboard, featuring frosted translucent surfaces, layered gradients, tabular timer typography, and high-contrast ink."
---

## Overview

RD Time Dashboard is a high-craft gaming-zone SaaS platform for managing live gaming stations, fixed and open timers, bookings, F&B ordering, POS billing, and business analytics. The interface blends **Warm Glassmorphism** with **Tactile SaaS Precision**: a sunlit warm cream canvas (`#FFF6EE`) layered with frosted white glass cards (`rgba(255,255,255,0.75)`), radiant orange-to-apricot gradients (`#F16B36`, `#FFAA65`, `#FFD5B6`), and crisp deep-ink typography (`#24232B`).

- **Primary Brand Identity:** Vibrant Orange (`#F16B36`) paired with Warm Orange (`#FFAA65`) and Apricot (`#FFD5B6`)—never purple, neon, or metallic gold.
- **Target Audience:** Gaming lounge operators, floor staff, and cashiers working in fast-paced mobile-first environments (`390x844` primary, tested at `360px` and `430px`) and desktop command centers.
- **Design Style:** Layered frosted-glass surfaces with fine semi-transparent borders, soft tinted ambient shadows, glossy specular highlights, and high-contrast tabular numerals for live timers and currency.

## Colors

The palette anchors on the user-specified orange and warm-cream brand tokens, paired with WCAG AA contrast-compliant semantic roles for text, interactive controls, and live operational states.

- **Brand Orange (`brand-orange`):** `#F16B36` — Primary gradient anchor, active indicators, progress rings, and accent highlights.
- **Warm Orange (`warm-orange`):** `#FFAA65` — Secondary gradient stop, warm ambient glow, and chart fills.
- **Apricot (`apricot`):** `#FFD5B6` — Soft tinted containers, pill highlights, and subtle surface warmth.
- **Primary (`light-primary`):** `#A93800` — High-contrast accessible orange for text links and solid interactive fills paired with `#FFFFFF` text.
- **Warm Canvas (`light-surface`):** `#FFF6EE` — Root page background.
- **Primary Ink (`light-on-surface`):** `#24232B` — Primary headings, tabular timers, and body copy.
- **Dark Sheet (`light-inverse-surface`):** `#24232B` — Overlapping high-contrast bottom sheet for live active sessions (inspired by the reference dark-sheet pattern) with `#FFF6EE` text.

```yaml
colors:
  brand-orange: "#F16B36"
  warm-orange: "#FFAA65"
  apricot: "#FFD5B6"
  success: "#15803D"
  on-success: "#FFFFFF"
  success-container: "#DCFCE7"
  on-success-container: "#14532D"
  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#78350F"
  light:
    primary: "#A93800"
    on-primary: "#FFFFFF"
    primary-container: "#F16B36"
    on-primary-container: "#24232B"
    secondary: "#8D4D36"
    on-secondary: "#FFFFFF"
    secondary-container: "#FFD5B6"
    on-secondary-container: "#24232B"
    tertiary: "#006780"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#DEF4FF"
    on-tertiary-container: "#00313F"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FFF6EE"
    on-background: "#24232B"
    surface: "#FFF6EE"
    surface-dim: "#F5DED6"
    surface-bright: "#FFFFFF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#FFF1EC"
    surface-container: "#FFE9E3"
    surface-container-high: "#FBE3DC"
    surface-container-highest: "#F5DED6"
    on-surface: "#24232B"
    surface-variant: "#FDDBD0"
    on-surface-variant: "#58423A"
    outline: "#8C7168"
    outline-variant: "#E0C0B5"
    inverse-surface: "#24232B"
    inverse-on-surface: "#FFF6EE"
    inverse-primary: "#FFAA65"
```

## Typography

**Mulish** (Geometric Sans) drives display headlines, KPI figures, and greeting titles with friendly modern authority. **Instrument Sans** (Neo Grotesque) handles UI labels, body copy, and navigation with crisp legibility at small mobile sizes. **Source Code Pro** formats station codes and receipt IDs. All timers, prices, and percentages use `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Mulish"
    fontSize: 36px
    fontWeight: 800
    lineHeight: 42px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Mulish"
    fontSize: 28px
    fontWeight: 800
    lineHeight: 34px
    letterSpacing: -0.4px
  headline-lg:
    fontFamily: "Mulish"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 34px
    letterSpacing: -0.3px
  headline-lg-mobile:
    fontFamily: "Mulish"
    fontSize: 22px
    fontWeight: 700
    lineHeight: 28px
    letterSpacing: -0.2px
  headline-md:
    fontFamily: "Mulish"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 26px
    letterSpacing: -0.1px
  title-lg:
    fontFamily: "Mulish"
    fontSize: 18px
    fontWeight: 700
    lineHeight: 24px
    letterSpacing: 0px
  title-md:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0.1px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.2px
  mono-md:
    fontFamily: "Source Code Pro"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0px
```

## Layout & Spacing

Mobile-first **Fluid Grid** targeting `390x844` (tested at `360px` and `430px`) with `16px` horizontal page padding (`page-margin`), `12px` card grid gaps, and `96px` bottom clearance for the floating frosted pill navigation bar. Desktop views expand to a 12-column grid with persistent sidebar navigation.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 24px
  page-margin: 16px
```

## Elevation & Depth

- **Translucent Glass Surfaces:** Primary cards use `rgba(255, 255, 255, 0.75)` with `backdrop-blur-md`, a `1px` semi-transparent white/apricot highlight border, and soft warm-tinted ambient shadows (`0 10px 30px -8px rgba(241, 107, 54, 0.12)`).
- **Layered Hero & Sheet Depth:** The upper dashboard header sits on a warm orange-apricot ambient gradient; the active sessions sheet rises from below in deep charcoal (`#24232B`) with subtle glass rows, creating unmistakable foreground/background separation.
- **Floating Navigation Dock:** A frosted pill bar (`backdrop-blur-xl`, `bg-light-surface-container-lowest/80`) hovers above the bottom safe area with a detached circular orange primary action button.
- **Readability Guardrail:** Never apply heavy blur over small text or dense numbers; keep text backgrounds at >= 75% opacity or dark `#24232B` so contrast stays crisp.

## Shapes

Generous, friendly SaaS curvature across all containers, pills, and controls.

```yaml
rounded:
  sm: 8px
  DEFAULT: 14px
  md: 18px
  lg: 24px
  xl: 32px
  full: 9999px
```

## Motion & Micro-interaction

Smooth, hardware-accelerated transitions (`transform`, `opacity`, `color` only). Timers always compute from real timestamps and never depend on animation frame rates. Respect `prefers-reduced-motion: reduce`.

```yaml
motion:
  press:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 240ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  progress-fill:
    duration: 500ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
```

## Voice & Content Strategy

- **Tone:** Crisp, operational, and calm—built for busy gaming-zone staff. No buzzwords or fluff.
- **Capitalisation:** Sentence case for greetings, banners, and list labels (`Active sessions`, `All stations online`); Title Case for screen titles and station names (`PS5 Lounge 01`).
- **Actions:** Verb-first labels (`Start Session`, `Extend +30m`, `Settle Bill`), never generic `OK` or `Submit`.
- **Numbers & Timers:** Always `tabular-nums`, `HH:MM:SS` for live timers, and consistent currency formatting (`₹` or `$` per store config; mock data uses `₹` or `$` consistently—using `$` for clean reference parity).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`

## Do's and Don'ts

- **Do** use translucent frosted-glass cards (`rgba(255,255,255,0.75)` + `backdrop-blur-md`) with fine highlight borders and warm orange gradients.
- **Do** use `tabular-nums` on every timer, KPI counter, and currency amount.
- **Don't** use purple, neon accents, or flat unstyled solid white boxes.
- **Don't** allow horizontal overflow on `360px`, `390px`, or `430px` viewports.

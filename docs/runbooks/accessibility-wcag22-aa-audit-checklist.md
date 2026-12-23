# Accessibility Manual Audit Checklist (WCAG 2.2 AA)

Automated Chromium checks verify structural ARIA roles, `Tab` focus cycling, and `Escape` dismissal across React, Vue, Svelte, Angular, and HTML hosts. **Pre-GA manual screen-reader and ergonomic sign-off remains required before removing `NOT RUN` status on external WCAG certification.**

## 1. Keyboard & Focus Management
- [ ] All interactive table controls, forms, custom adapters (`reka:select`, `bits:select`, `mat:select`, `mui:select`), and action buttons reachable solely via `Tab` / `Shift+Tab` / Arrow keys.
- [ ] `AccessibleModal` / `PortalModal` traps keyboard focus cleanly when open, increments stacking `z-index` across nested layers (`1300`, `1320`, ...), dismisses top layer only on `Escape`, and restores focus to the triggering element on close.
- [ ] No keyboard trap outside active modal dialogs.

## 2. Screen Reader & Semantic Structure
- [ ] Landmarks (`<aside aria-label="Primary navigation">`, `<main>`) and `aria-current="page"` announced properly across navigation transitions.
- [ ] Field labels (`<label for="...">`), required indicators, inline validation (`role="alert"`), and draft-conflict banners announce context clearly in NVDA / VoiceOver / Orca.
- [ ] Masked fields (`tax_id` -> `***-001`) omit raw sensitive values from DOM text and attributes for unauthorized roles.

## 3. Contrast, Zoom, Motion & RTL
- [ ] Text and focus ring contrast `>= 4.5:1` (normal text) and `>= 3:1` (UI components) across `@layer` stylesheets (`ps-base`, native packs, Material/MUI/Reka/Bits/PrimeVue overrides).
- [ ] Reflow tested cleanly at `200%`–`400%` zoom (`320 CSS px` mobile width) without horizontal clipping or overlapping portals.
- [ ] `prefers-reduced-motion: reduce` disables non-essential transitions; RTL locales (`ar-EG`) preserve layout polarity and canonical server-formatted numerals.

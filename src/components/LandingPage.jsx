import { useEffect, useState } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import CareLoopLogo from "./CareLoopLogo";
import LanguageSelect from "./LanguageSelect";

const walkthroughSteps = [
  {
    title: "Bring care details together",
    description: "Patient Guides can create a profile and keep relevant health information in one place.",
    label: "Patient profile",
    detail: "A clearer starting point for everyday care.",
    icon: "profile"
  },
  {
    title: "Keep medicines in view",
    description: "Review medicine schedules and stock, with reminder tools available when a patient enables them.",
    label: "Medicine schedule",
    detail: "Today's plan, easy to review.",
    icon: "medicine"
  },
  {
    title: "Share a useful summary",
    description: "Create a read-only medical QR handoff that expires automatically after 30 minutes.",
    label: "Medical QR handoff",
    detail: "A time-limited summary for a care team.",
    icon: "qr"
  }
];

const productViews = [
  { id: "overview", label: "Overview" },
  { id: "medicines", label: "Medicines" },
  { id: "handoff", label: "QR handoff" }
];

function LandingIcon({ name, className = "" }) {
  const paths = {
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.7-3.1 3.2-5 7-5s6.3 1.9 7 5" /></>,
    medicine: <><path d="M8 4.5a4.95 4.95 0 0 1 7 0l4.5 4.5a4.95 4.95 0 0 1-7 7L8 11.5a4.95 4.95 0 0 1 0-7Z" /><path d="m9.5 13 7-7" /></>,
    qr: <><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" /><path d="M14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2" /></>,
    review: <><path d="M7 3.5h8l4 4V20H7z" /><path d="M15 3.5V8h4M10 12h6M10 16h6" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>
  };

  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

function HeroPreview() {
  return (
    <div className="landing-hero-art" aria-label="Illustrative preview of CareLoop">
      <div className="landing-art-wash" aria-hidden="true" />
      <div className="landing-float-tag landing-float-tag-profile">
        <span className="landing-icon-circle"><LandingIcon name="profile" /></span>
        <span>Patient profile</span>
      </div>
      <div className="landing-float-tag landing-float-tag-reminders">
        <span className="landing-icon-circle"><LandingIcon name="medicine" /></span>
        <span>Medicine schedule</span>
      </div>
      <div className="landing-preview-window">
        <div className="landing-preview-topbar">
          <span className="landing-window-dots" aria-hidden="true"><i /><i /><i /></span>
          <span>CareLoop workspace</span>
          <span className="landing-preview-live"><i /> Organized care</span>
        </div>
        <div className="landing-preview-content">
          <div className="landing-preview-greeting">
            <div>
              <span className="landing-preview-kicker">ILLUSTRATIVE EXAMPLE</span>
              <h2>Today, at a glance</h2>
            </div>
            <span className="landing-demo-avatar" aria-hidden="true">M</span>
          </div>
          <div className="landing-preview-profile">
            <span className="landing-mini-avatar" aria-hidden="true">MK</span>
            <span><strong>Mira K.</strong><small>Example patient profile</small></span>
            <span className="landing-preview-chevron" aria-hidden="true">→</span>
          </div>
          <div className="landing-preview-schedule">
            <div className="landing-preview-section-title"><strong>Medicine schedule</strong><span>Today</span></div>
            <div className="landing-preview-dose">
              <span className="landing-dose-time">8:00</span>
              <span className="landing-dose-line" aria-hidden="true" />
              <span className="landing-dose-copy"><strong>Morning routine</strong><small>Example schedule</small></span>
              <span className="landing-dose-check" aria-label="Example status">✓</span>
            </div>
            <div className="landing-preview-dose">
              <span className="landing-dose-time">18:00</span>
              <span className="landing-dose-line" aria-hidden="true" />
              <span className="landing-dose-copy"><strong>Evening routine</strong><small>Example schedule</small></span>
              <span className="landing-dose-upcoming">Later</span>
            </div>
          </div>
          <div className="landing-preview-footer">
            <span><LandingIcon name="qr" /> Read-only handoff</span>
            <span>Expires in 30 min</span>
          </div>
        </div>
      </div>
      <p className="landing-art-caption">Illustrative interface · Fictional example data</p>
    </div>
  );
}

function StoryVisual() {
  return (
    <div className="landing-story-visual landing-reveal" data-landing-reveal>
      <div className="landing-scattered-items" aria-hidden="true">
        <span className="landing-scattered-item landing-scattered-one"><LandingIcon name="profile" /> Patient details</span>
        <span className="landing-scattered-item landing-scattered-two"><LandingIcon name="medicine" /> Medicine notes</span>
        <span className="landing-scattered-item landing-scattered-three"><LandingIcon name="review" /> Care tasks</span>
      </div>
      <div className="landing-story-core">
        <span className="landing-story-mark"><CareLoopLogo className="h-11 w-11 rounded-xl" /></span>
        <strong>CareLoop</strong>
        <span>One clearer place to begin</span>
      </div>
      <div className="landing-story-lines" aria-hidden="true"><i /><i /><i /></div>
      <div className="landing-story-result">
        <span className="landing-story-result-icon"><LandingIcon name="medicine" /></span>
        <span><strong>Care, in context</strong><small>Profiles · Medicines · Handoff</small></span>
        <span className="landing-story-result-check">✓</span>
      </div>
    </div>
  );
}

function StepPreview({ step }) {
  return (
    <div className="landing-step-preview">
      <div className="landing-step-preview-head">
        <span className="landing-step-icon"><LandingIcon name={step.icon} /></span>
        <span><small>CARELOOP WORKSPACE</small><strong>{step.label}</strong></span>
        <span className="landing-step-number">0{step.number}</span>
      </div>
      {step.number === 1 && (
        <div className="landing-step-profile">
          <span className="landing-mini-avatar">MK</span>
          <span><strong>Example patient</strong><small>Profile details in one view</small></span>
          <span className="landing-state-chip">Profile</span>
        </div>
      )}
      {step.number === 2 && (
        <div className="landing-step-medicine">
          <div><span className="landing-step-time">08:00</span><strong>Morning routine</strong><span className="landing-step-status">Scheduled</span></div>
          <div><span className="landing-step-time">18:00</span><strong>Evening routine</strong><span className="landing-step-status">Scheduled</span></div>
        </div>
      )}
      {step.number === 3 && (
        <div className="landing-step-handoff">
          <div className="landing-demo-qr" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></div>
          <span><strong>Read-only medical summary</strong><small>Secure handoff · Expires in 30 minutes</small></span>
        </div>
      )}
      <p className="landing-step-preview-note">{step.detail}</p>
    </div>
  );
}

function ProductPreview() {
  const [activeView, setActiveView] = useState("overview");
  const prefersReducedMotion = useReducedMotion();
  const activeTab = productViews.find((view) => view.id === activeView);

  return (
    <div className="landing-product-demo landing-reveal" data-landing-reveal>
      <div className="landing-demo-frame">
        <div className="landing-demo-sidebar" aria-hidden="true">
          <span className="landing-demo-brand"><CareLoopLogo className="h-8 w-8 rounded-lg" /><b>CareLoop</b></span>
          <span className={activeView === "overview" ? "is-current" : ""}><i /> Overview</span>
          <span className={activeView === "medicines" ? "is-current" : ""}><i /> Medicines</span>
          <span className={activeView === "handoff" ? "is-current" : ""}><i /> QR handoff</span>
        </div>
        <div className="landing-demo-main">
          <div className="landing-demo-toolbar">
            <span>Fictional demo workspace</span>
            <span className="landing-demo-toolbar-user">M</span>
          </div>
          <div className="landing-demo-tabs" role="group" aria-label="Choose a product preview">
            {productViews.map((view) => (
              <button
                type="button"
                key={view.id}
                aria-pressed={activeView === view.id}
                onClick={() => setActiveView(view.id)}
              >
                {view.label}
              </button>
            ))}
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <m.div
              key={activeView}
              className="landing-demo-panel"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.2, ease: [0.22, 0.61, 0.36, 1] }}
            >
              {activeView === "overview" && (
                <>
                  <p className="landing-demo-eyebrow">PATIENT CARE OVERVIEW</p>
                  <h3>Good morning, Mira</h3>
                  <p className="landing-demo-copy">A fictional example of the information a Patient Guide can organize.</p>
                  <div className="landing-demo-overview-row">
                    <span className="landing-demo-initials">MK</span>
                    <span><strong>Example profile</strong><small>Patient details and care notes</small></span>
                    <span className="landing-demo-arrow">→</span>
                  </div>
                  <div className="landing-demo-summary"><span><strong>2</strong><small>Example routines</small></span><span><strong>1</strong><small>Care profile</small></span></div>
                </>
              )}
              {activeView === "medicines" && (
                <>
                  <p className="landing-demo-eyebrow">MEDICINE SCHEDULE</p>
                  <h3>Today’s plan</h3>
                  <p className="landing-demo-copy">Example schedule details, ready to review in one place.</p>
                  <div className="landing-demo-list-row"><span className="landing-demo-clock">08:00</span><span><strong>Morning routine</strong><small>Example medicine schedule</small></span><span className="landing-demo-list-dot" /></div>
                  <div className="landing-demo-list-row"><span className="landing-demo-clock">18:00</span><span><strong>Evening routine</strong><small>Example medicine schedule</small></span><span className="landing-demo-list-dot is-muted" /></div>
                </>
              )}
              {activeView === "handoff" && (
                <>
                  <p className="landing-demo-eyebrow">MEDICAL QR HANDOFF</p>
                  <h3>Share a read-only summary</h3>
                  <p className="landing-demo-copy">A time-limited preview for a care team. This illustration is not scannable.</p>
                  <div className="landing-demo-qr-row"><div className="landing-demo-qr" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /><i /></div><span><strong>Read-only handoff</strong><small>Expires automatically after 30 minutes</small></span></div>
                </>
              )}
            </m.div>
          </AnimatePresence>
        </div>
      </div>
      <p className="landing-demo-caption">Illustrative preview · Fictional data · Not a live patient record</p>
    </div>
  );
}

export default function LandingPage({ onGetStarted, uiLanguage, onLanguageChange }) {
  const prefersReducedMotion = useReducedMotion();
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const step = { ...walkthroughSteps[activeStep], number: activeStep + 1 };

  useEffect(() => {
    const revealItems = document.querySelectorAll("[data-landing-reveal]");
    if (prefersReducedMotion || !("IntersectionObserver" in window)) {
      revealItems.forEach((item) => item.classList.add("is-visible"));
      return undefined;
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });
    revealItems.forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [prefersReducedMotion]);

  function scrollToSection(event, id) {
    event.preventDefault();
    setMenuOpen(false);
    document.getElementById(id)?.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "start"
    });
  }

  return (
    <div className="landing-page">
      <header className="landing-header">
        <div className="landing-nav">
          <a className="landing-brand" href="#landing-top" onClick={(event) => scrollToSection(event, "landing-top")} aria-label="CareLoop home">
            <CareLoopLogo className="h-10 w-10 rounded-xl" />
            <span>CareLoop</span>
          </a>
          <nav className="landing-desktop-links" aria-label="Main navigation">
            <a href="#how-it-works" onClick={(event) => scrollToSection(event, "how-it-works")}>How it works</a>
            <a href="#features" onClick={(event) => scrollToSection(event, "features")}>Features</a>
            <button type="button" className="landing-nav-login" onClick={onGetStarted}>Log in</button>
            <button
              type="button"
              className="landing-menu-toggle landing-desktop-options-toggle"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={menuOpen}
              aria-controls="landing-mobile-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <AnimatePresence mode="wait" initial={false}>
                <m.span
                  key={menuOpen ? "close" : "menu"}
                  className="landing-menu-icon"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 2 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -2 }}
                  transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
                >
                  <LandingIcon name={menuOpen ? "close" : "menu"} />
                </m.span>
              </AnimatePresence>
            </button>
            <button type="button" className="landing-button landing-button-primary landing-nav-primary" onClick={onGetStarted}>Get started</button>
          </nav>
          <div className="landing-mobile-actions">
            <button type="button" className="landing-button landing-button-primary landing-nav-primary" onClick={onGetStarted}>Get started</button>
            <button
              type="button"
              className="landing-menu-toggle"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={menuOpen}
              aria-controls="landing-mobile-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <AnimatePresence mode="wait" initial={false}>
                <m.span
                  key={menuOpen ? "close" : "menu"}
                  className="landing-menu-icon"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 2, filter: "blur(2px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -2, filter: "blur(2px)" }}
                  transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
                >
                  <LandingIcon name={menuOpen ? "close" : "menu"} />
                </m.span>
              </AnimatePresence>
            </button>
          </div>
        </div>
        <AnimatePresence initial={false}>
          {menuOpen && (
            <m.nav
              id="landing-mobile-menu"
              className="landing-mobile-menu"
              aria-label="Navigation and language options"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.18 }}
            >
              <LanguageSelect value={uiLanguage} onChange={onLanguageChange} className="landing-language-select" />
              <a href="#how-it-works" onClick={(event) => scrollToSection(event, "how-it-works")}>How it works</a>
              <a href="#features" onClick={(event) => scrollToSection(event, "features")}>Features</a>
              <button type="button" onClick={() => { setMenuOpen(false); onGetStarted(); }}>Log in</button>
            </m.nav>
          )}
        </AnimatePresence>
      </header>

      <main id="landing-top">
        <section className="landing-hero">
          <div className="landing-hero-inner">
            <m.div
              className="landing-hero-copy"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.5, ease: [0.22, 0.61, 0.36, 1] }}
            >
              <p className="landing-eyebrow"><span /> EVERYDAY CARE, MORE CONNECTED</p>
              <h1><span>Care, connected.</span><br /><em>Details, in one place.</em></h1>
              <p className="landing-hero-description">
                Keep patient profiles, medicine schedules and essential care tools together in a clearer experience for patients and their guides.
              </p>
              <div className="landing-hero-actions">
                <button type="button" className="landing-button landing-button-primary" onClick={onGetStarted}>
                  Get started <LandingIcon name="arrow" />
                </button>
                <a className="landing-button landing-button-secondary" href="#how-it-works" onClick={(event) => scrollToSection(event, "how-it-works")}>
                  Explore CareLoop
                </a>
              </div>
              <p className="landing-hero-note"><span aria-hidden="true">✳</span> A shared workspace for patients and Patient Guides</p>
            </m.div>
            <m.div
              className="landing-hero-visual-wrap"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 18, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.62, delay: prefersReducedMotion ? 0 : 0.08, ease: [0.22, 0.61, 0.36, 1] }}
            >
              <HeroPreview />
            </m.div>
          </div>
          <div className="landing-hero-foot" aria-hidden="true"><span>01</span><i /><span>CARE, MADE CLEARER</span></div>
        </section>

        <section className="landing-story landing-section" aria-labelledby="landing-story-title">
          <div className="landing-section-inner landing-story-grid">
            <div className="landing-story-copy landing-reveal" data-landing-reveal>
              <p className="landing-eyebrow">A LITTLE LESS SCATTERED</p>
              <h2 id="landing-story-title">When care details live everywhere, it’s harder to see the whole picture.</h2>
              <p>Patient information, medicine schedules and helpful tools can end up in different places. CareLoop brings core everyday tasks into one more organized workspace.</p>
              <a className="landing-inline-link" href="#how-it-works" onClick={(event) => scrollToSection(event, "how-it-works")}>
                See how CareLoop works <LandingIcon name="arrow" />
              </a>
            </div>
            <StoryVisual />
          </div>
        </section>

        <section id="how-it-works" className="landing-walkthrough landing-section" aria-labelledby="landing-walkthrough-title">
          <div className="landing-section-inner">
            <div className="landing-section-heading landing-reveal" data-landing-reveal>
              <p className="landing-eyebrow">A SIMPLE FLOW</p>
              <h2 id="landing-walkthrough-title">A clearer path through everyday care.</h2>
              <p>Move from a patient profile to a schedule, then share a focused summary when it’s useful.</p>
            </div>
            <div className="landing-walkthrough-layout">
              <div className="landing-step-list" role="group" aria-label="CareLoop workflow steps">
                {walkthroughSteps.map((item, index) => (
                  <button
                    type="button"
                    className={`landing-step-button${activeStep === index ? " is-active" : ""}`}
                    key={item.title}
                    onClick={() => setActiveStep(index)}
                    aria-pressed={activeStep === index}
                  >
                    {activeStep === index && <m.span className="landing-step-active-marker" layoutId="landing-step-marker" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                    <span className="landing-step-index">0{index + 1}</span>
                    <span className="landing-step-text"><strong>{item.title}</strong><small>{item.description}</small></span>
                    <span className="landing-step-arrow" aria-hidden="true">→</span>
                  </button>
                ))}
              </div>
              <div className="landing-step-stage" aria-live="polite">
                <AnimatePresence mode="wait" initial={false}>
                  <m.div
                    key={activeStep}
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                    transition={{ duration: prefersReducedMotion ? 0.01 : 0.2 }}
                  >
                    <StepPreview step={step} />
                  </m.div>
                </AnimatePresence>
                <span className="landing-stage-caption">An illustrative workflow · Features depend on account setup</span>
              </div>
            </div>
          </div>
        </section>

        <section id="features" className="landing-features landing-section" aria-labelledby="landing-features-title">
          <div className="landing-section-inner">
            <div className="landing-section-heading landing-reveal" data-landing-reveal>
              <p className="landing-eyebrow">TOOLS FOR THE EVERYDAY</p>
              <h2 id="landing-features-title">The essentials, thoughtfully brought together.</h2>
            </div>
            <div className="landing-feature-list">
              <article className="landing-feature-row landing-reveal" data-landing-reveal>
                <span className="landing-feature-icon"><LandingIcon name="profile" /></span>
                <div><h3>Patient profiles</h3><p>Patient Guides can organize profiles and relevant health details for the people in their care.</p></div>
                <span className="landing-feature-index">01</span>
              </article>
              <article className="landing-feature-row landing-reveal" data-landing-reveal>
                <span className="landing-feature-icon"><LandingIcon name="medicine" /></span>
                <div><h3>Medicine schedules</h3><p>Review medicine details, daily schedules and stock, with optional reminder tools.</p></div>
                <span className="landing-feature-index">02</span>
              </article>
              <article className="landing-feature-row landing-reveal" data-landing-reveal>
                <span className="landing-feature-icon"><LandingIcon name="review" /></span>
                <div><h3>Prescription helper</h3><p>Analyze prescription text or a clear photo, then review recognized details before adding medicines.</p></div>
                <span className="landing-feature-index">03</span>
              </article>
              <article className="landing-feature-row landing-reveal" data-landing-reveal>
                <span className="landing-feature-icon"><LandingIcon name="qr" /></span>
                <div><h3>Time-limited QR handoff</h3><p>Share a read-only medical summary with a care team. The signed link expires after 30 minutes.</p></div>
                <span className="landing-feature-index">04</span>
              </article>
            </div>
            <p className="landing-feature-note">CareLoop helps organize information; it does not replace a clinician’s advice.</p>
          </div>
        </section>

        <section className="landing-product-section landing-section" aria-labelledby="landing-product-title">
          <div className="landing-section-inner">
            <div className="landing-product-heading landing-reveal" data-landing-reveal>
              <div>
                <p className="landing-eyebrow">TAKE A CLOSER LOOK</p>
                <h2 id="landing-product-title">Get a feel for the workspace.</h2>
              </div>
              <p>Explore a fictional preview of the places where patient details, medicine schedules and QR handoffs come together.</p>
            </div>
            <ProductPreview />
          </div>
        </section>

        <section className="landing-why landing-section" aria-labelledby="landing-why-title">
          <div className="landing-section-inner landing-why-inner">
            <div className="landing-why-heading landing-reveal" data-landing-reveal>
              <p className="landing-eyebrow">WHY CARELOOP</p>
              <h2 id="landing-why-title">Useful tools should make care easier to follow.</h2>
              <p>CareLoop focuses on the everyday details patients and their guides need to organize, review and share.</p>
            </div>
            <ul className="landing-why-list">
              <li className="landing-reveal" data-landing-reveal>
                <span>01</span>
                <strong>Keep context together</strong>
                <p>Bring patient profiles and medicine schedules into one workspace.</p>
              </li>
              <li className="landing-reveal" data-landing-reveal>
                <span>02</span>
                <strong>Review before you rely</strong>
                <p>Check details recognized by the prescription helper before adding them.</p>
              </li>
              <li className="landing-reveal" data-landing-reveal>
                <span>03</span>
                <strong>Share only when needed</strong>
                <p>Use a read-only medical summary with a QR link that expires after 30 minutes.</p>
              </li>
            </ul>
          </div>
        </section>

        <section className="landing-final-cta">
          <div className="landing-final-inner landing-reveal" data-landing-reveal>
            <span className="landing-cta-flower" aria-hidden="true">✳</span>
            <p className="landing-eyebrow">A MORE ORGANIZED WAY TO CARE</p>
            <h2>Keep the details in the loop.</h2>
            <p>Bring everyday care information into one thoughtful workspace for patients and their guides.</p>
            <button type="button" className="landing-button landing-button-light" onClick={onGetStarted}>
              Get started <LandingIcon name="arrow" />
            </button>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <a className="landing-brand" href="#landing-top" onClick={(event) => scrollToSection(event, "landing-top")} aria-label="CareLoop home">
          <CareLoopLogo className="h-9 w-9 rounded-xl" />
          <span>CareLoop</span>
        </a>
        <p>CareLoop organizes care information. It does not provide emergency services or replace professional medical advice.</p>
        <button type="button" onClick={onGetStarted}>Log in</button>
      </footer>
    </div>
  );
}

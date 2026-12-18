import { useId, useState } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";

const panelTransition = { duration: 0.24, ease: [0.22, 0.61, 0.36, 1] };
export const modalMotion = {
  overlayTransition: { duration: 0.18, ease: "easeOut" },
  panelTransition,
  panelInitial: { opacity: 0, scale: 0.96, y: 12 },
  panelEnter: { opacity: 1, scale: 1, y: 0 },
  panelExit: { opacity: 0, scale: 0.98, y: 6 }
};

export function MotionDialog({
  children,
  className,
  panelClassName,
  overlayProps = {},
  panelProps = {}
}) {
  const reduceMotion = useReducedMotion();

  return (
    <m.div
      {...overlayProps}
      role={overlayProps.role || "presentation"}
      className={`care-modal-overlay ${className || ""}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0.12 : modalMotion.overlayTransition.duration, ease: modalMotion.overlayTransition.ease }}
    >
      <m.section
        {...panelProps}
        className={`care-modal-panel ${panelClassName || ""}`}
        layout
        initial={reduceMotion ? { opacity: 0 } : modalMotion.panelInitial}
        animate={reduceMotion ? { opacity: 1 } : modalMotion.panelEnter}
        exit={reduceMotion ? { opacity: 0 } : modalMotion.panelExit}
        transition={{ duration: reduceMotion ? 0.12 : modalMotion.panelTransition.duration, ease: modalMotion.panelTransition.ease }}
      >
        {children}
      </m.section>
    </m.div>
  );
}

export function MotionPopover({ children, className = "", id }) {
  const reduceMotion = useReducedMotion();

  return (
    <m.div
      id={id}
      className={className}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 8 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 4 }}
      transition={{ duration: reduceMotion ? 0.12 : panelTransition.duration, ease: panelTransition.ease }}
    >
      {children}
    </m.div>
  );
}

export function MotionFeedback({ children, className = "", ...props }) {
  const reduceMotion = useReducedMotion();

  return (
    <m.div
      {...props}
      className={className}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.99 }}
      transition={{ duration: reduceMotion ? 0.12 : 0.18, ease: [0.22, 0.61, 0.36, 1] }}
    >
      {children}
    </m.div>
  );
}

export function MotionDisclosure({ summary, children, className = "" }) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const reduceMotion = useReducedMotion();

  return (
    <m.div layout className={`motion-disclosure ${className}`}>
      <button
        type="button"
        className="motion-disclosure-trigger"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{summary}</span>
        <AnimatePresence mode="wait" initial={false}>
          <m.span
            key={open ? "collapse" : "expand"}
            aria-hidden="true"
            className="motion-disclosure-icon"
            initial={reduceMotion ? false : { opacity: 0, filter: "blur(4px)", y: 2 }}
            animate={{ opacity: 1, filter: "blur(0px)", y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(4px)", y: -2 }}
            transition={{ duration: reduceMotion ? 0.01 : 0.14, ease: "easeOut" }}
          >
            {open ? "−" : "+"}
          </m.span>
        </AnimatePresence>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div
            id={contentId}
            key="content"
            className="motion-disclosure-content"
            initial={reduceMotion ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reduceMotion
              ? { duration: 0.01 }
              : { height: { type: "spring", stiffness: 360, damping: 34 }, opacity: { duration: 0.14 } }}
          >
            <div>{children}</div>
          </m.div>
        )}
      </AnimatePresence>
    </m.div>
  );
}

export function MotionSuccessPulse({ children, className = "" }) {
  const reduceMotion = useReducedMotion();

  return (
    <m.div
      className={className}
      initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.98 }}
      animate={reduceMotion ? { opacity: 1 } : {
        opacity: 1,
        scale: [0.98, 1.025, 1],
        boxShadow: [
          "0 0 0 0 rgba(87, 128, 96, 0)",
          "0 0 0 7px rgba(87, 128, 96, 0.2)",
          "0 0 0 0 rgba(87, 128, 96, 0)"
        ]
      }}
      transition={{ duration: reduceMotion ? 0.12 : 0.62, ease: "easeOut" }}
    >
      {children}
    </m.div>
  );
}

export function ProgressSpinner({ className = "" }) {
  return <span className={`care-spinner ${className}`} aria-hidden="true" />;
}

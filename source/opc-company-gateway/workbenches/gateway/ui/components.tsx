import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { Badge, Button, EmptyState, IconButton, Spinner } from "@prismshadow/penguin-ui";
import type { Tone } from "./format.js";

export function Panel({
  title,
  description,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`agw-panel${className ? ` ${className}` : ""}`}>
      {(title || action) && (
        <header className="agw-panel-head">
          <div>
            {title && <h2 className="agw-panel-title">{title}</h2>}
            {description && <p className="agw-panel-desc">{description}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  foot,
  onSelect,
  active,
}: {
  label: string;
  value: ReactNode;
  foot?: ReactNode;
  onSelect?: () => void;
  active?: boolean;
}) {
  const body = (
    <>
      <span className="agw-stat-label">{label}</span>
      <span className="agw-stat-value">{value}</span>
      {foot && <span className="agw-stat-foot">{foot}</span>}
    </>
  );
  if (!onSelect) return <div className="agw-stat">{body}</div>;
  return (
    <button
      type="button"
      className={`agw-stat agw-stat-action${active ? " is-active" : ""}`}
      onClick={onSelect}
    >
      {body}
    </button>
  );
}

export function Dot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  return <span className={`agw-dot agw-dot-${tone}${pulse ? " is-pulse" : ""}`} aria-hidden="true" />;
}

export function StatusBadge({ tone, label }: { tone: Tone; label: string }) {
  return (
    <Badge tone={tone} variant="soft" size="sm">
      {label}
    </Badge>
  );
}

/** The heartbeat rail: one tick per recent beat, fading with age. The newest is on the right. */
export function HeartRail({
  beats,
  online,
  offlineAfterSeconds,
}: {
  beats: string[];
  online: boolean;
  offlineAfterSeconds: number;
}) {
  const slots = 12;
  const now = Date.now();
  const recent = beats.slice(-slots);
  const ticks: number[] = [];
  for (let i = 0; i < slots; i += 1) {
    const index = recent.length - slots + i;
    const iso = index >= 0 ? recent[index] : null;
    if (!iso) {
      ticks.push(0);
      continue;
    }
    const age = now - Date.parse(iso);
    const window = Math.max(60_000, offlineAfterSeconds * 1000);
    const strength = 1 - Math.min(1, Math.max(0, age / window));
    ticks.push(0.35 + strength * 0.65);
  }
  return (
    <span className={`agw-heart${online ? "" : " is-offline"}`} title={`最近 ${recent.length} 次心跳`}>
      {ticks.map((strength, index) => (
        <span
          key={index}
          className="agw-heart-tick"
          style={{ opacity: strength === 0 ? 0.16 : strength }}
          aria-hidden="true"
        />
      ))}
      <span className="agw-visually-hidden">
        {online ? "在线" : "离线"}，最近 {recent.length} 次心跳
      </span>
    </span>
  );
}

export function Tag({ children, tone }: { children: ReactNode; tone?: Tone }) {
  return <span className={`agw-tag${tone ? ` agw-tag-${tone}` : ""}`}>{children}</span>;
}

/** A one-line filter row: the console's own chips, so each count stays beside its label. */
export function FilterChips<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
  label: string;
}) {
  return (
    <div className="agw-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`agw-chip${value === option.value ? " is-active" : ""}`}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {typeof option.count === "number" && <span className="agw-chip-count">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ value, label = "复制" }: { value: string; label?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async (): Promise<void> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        setState("done");
        return;
      }
      throw new Error("no clipboard");
    } catch {
      setState("failed");
    }
  };
  return (
    <Button
      type="button"
      size="xs"
      variant="secondary"
      onClick={() => void copy()}
      aria-live="polite"
    >
      {state === "done" ? "已复制" : state === "failed" ? "复制失败，请手动选择" : label}
    </Button>
  );
}

export function CopyField({
  label,
  value,
  hint,
  mono = true,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="agw-copyfield">
      <div className="agw-copyfield-label">
        <span>{label}</span>
        <CopyButton value={value} />
      </div>
      <code className={mono ? "agw-mono agw-copyfield-value" : "agw-copyfield-value"}>{value}</code>
      {hint && <p className="agw-hint">{hint}</p>}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="agw-field">
      <label className="agw-field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="agw-field-error" role="alert">
          {error}
        </p>
      ) : (
        hint && <p className="agw-hint">{hint}</p>
      )}
    </div>
  );
}

/** Focus moves into the panel, stays there while it is open, and goes back to where it came from. Escape closes. */
/** Sheets lie on the whole window, whatever card or glass panel opened them. */
export const Layer = ({ children }: { children: ReactNode }) => createPortal(children, document.querySelector(".agw-shell") ?? document.body);

export function useModal(onClose: () => void, open = true): RefObject<HTMLDivElement | null> {
  const panel = useRef<HTMLDivElement | null>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    const inside = (): HTMLElement[] => [...(panel.current?.querySelectorAll<HTMLElement>("button,[href],input,select,textarea,summary,[tabindex]:not([tabindex='-1'])") ?? [])]
      .filter((e) => !e.hasAttribute("disabled") && e.offsetWidth > 0);
    // At once: whoever types straight after opening must not lose the first letters.
    if (!panel.current?.contains(document.activeElement)) (panel.current?.querySelector<HTMLElement>("input:not([type=checkbox]),textarea,select") ?? inside()[0] ?? panel.current)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent): void => {
      // A sheet above this one has the keyboard.
      const top = [...document.querySelectorAll("[aria-modal=true]")].at(-1);
      if (top && top !== panel.current) return;
      if (event.key === "Escape") { event.stopPropagation(); close.current(); }
      if (event.key !== "Tab") return;
      const all = inside(), first = all[0], last = all.at(-1), now = document.activeElement;
      if (!first || !last) return;
      if (event.shiftKey ? now === first || !panel.current?.contains(now) : now === last || !panel.current?.contains(now)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
    };
  }, [open]);
  return panel;
}

/** A right-hand detail panel. Escape and the backdrop close it; focus moves in and comes back. */
export function Drawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panelRef = useModal(onClose, open);
  const titleId = useId();

  if (!open) return null;
  return (
    <Layer><div
      className="agw-drawer-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="agw-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={panelRef}
      >
        <header className="agw-drawer-head">
          <div>
            <h2 id={titleId} className="agw-drawer-title">
              {title}
            </h2>
            {subtitle && <p className="agw-drawer-subtitle">{subtitle}</p>}
          </div>
          <IconButton label="关闭" size="sm" variant="ghost" onClick={onClose}>
            <CloseGlyph />
          </IconButton>
        </header>
        <div className="agw-drawer-body">{children}</div>
        {footer && <footer className="agw-drawer-foot">{footer}</footer>}
      </div>
    </div></Layer>
  );
}

/** A centred dialog with the console's own scrim, so the page behind reads as out of play. */
export function Dialog({
  open,
  title,
  description,
  size = "md",
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  size?: "sm" | "md";
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panelRef = useModal(onClose, open);
  const titleId = useId();

  if (!open) return null;
  return (
    <Layer><div
      className="agw-dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`agw-dialog${size === "sm" ? " is-sm" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="agw-dialog-head">
          <div>
            <h2 id={titleId} className="agw-dialog-title">
              {title}
            </h2>
            {description && <p className="agw-dialog-desc">{description}</p>}
          </div>
          <IconButton label="关闭" size="sm" variant="ghost" onClick={onClose}>
            <CloseGlyph />
          </IconButton>
        </header>
        <div className="agw-dialog-body">{children}</div>
        {footer && <footer className="agw-dialog-foot">{footer}</footer>}
      </div>
    </div></Layer>
  );
}

export function CloseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function Confirm({
  open,
  title,
  description,
  confirmLabel,
  confirmVariant = "primary",
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  confirmVariant?: "primary" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={title}
      size="sm"
      onClose={onClose}
      footer={
        <div className="agw-modal-foot">
          <Button variant="ghost" onClick={onClose} type="button">
            取消
          </Button>
          <Button variant={confirmVariant} onClick={onConfirm} loading={busy} type="button">
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <p className="agw-modal-text">{description}</p>
    </Dialog>
  );
}

export function Loading({ label = "加载中" }: { label?: string }) {
  return (
    <div className="agw-loading">
      <Spinner label={label} />
      <span>{label}</span>
    </div>
  );
}

export function Failure({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <EmptyState
      title="没能拿到数据"
      description={message}
      action={
        onRetry ? (
          <Button variant="secondary" onClick={onRetry} type="button">
            重试
          </Button>
        ) : undefined
      }
      dashed
    />
  );
}

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <EmptyState title={title} description={description} action={action} dashed />;
}

export function KeyValue({ rows }: { rows: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="agw-kv">
      {rows.map(([key, value], index) => (
        <div className="agw-kv-row" key={index}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Re-renders the console once a minute so "3 分钟前" stays true. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

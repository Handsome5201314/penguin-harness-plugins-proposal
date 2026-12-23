/**
 * The page's own building blocks: a ruled section, a flat statistic, the portfolio rail, and the
 * small marks that carry status as a shape and a word — never as colour alone.
 */
import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { Badge, Button, Modal, Spinner } from "@prismshadow/penguin-ui";
import { ApiError } from "./api.js";
import { COLUMN_LABEL, HEALTH_LABEL, TONE } from "./format.js";
import type { Tone } from "./format.js";
import type { Health } from "./types.js";

export const TONE_OF: Record<Tone, "neutral" | "attention" | "success" | "danger" | "done"> = {
  neutral: "neutral",
  attention: "attention",
  success: "success",
  danger: "danger",
  done: "done",
};

/** A titled block on the page: a hairline above, the title, the controls at the end. */
export function Section({
  title,
  description,
  actions,
  children,
  level = 2,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  level?: 2 | 3;
  id?: string;
}) {
  return (
    <section className="pm-section" id={id}>
      <header className="pm-section-head">
        <div>
          {level === 2 ? <h2 className="pm-h2">{title}</h2> : <h3 className="pm-h3">{title}</h3>}
          {description ? <p className="pm-caption">{description}</p> : null}
        </div>
        {actions ? <div className="pm-section-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** One reading. Not a card: a label, a number and the thing it is measured against. */
export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  onClick,
  strong,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  onClick?: () => void;
  strong?: boolean;
}) {
  const body = (
    <>
      <span className="pm-stat-label">{label}</span>
      <span className={`pm-stat-value${strong ? " is-strong" : ""}`} data-tone={tone}>
        {value}
      </span>
      {hint ? <span className="pm-stat-hint">{hint}</span> : null}
    </>
  );
  if (!onClick) return <div className="pm-stat">{body}</div>;
  return (
    <button type="button" className="pm-stat is-clickable" onClick={onClick}>
      {body}
    </button>
  );
}

export function StatRow({ children }: { children: ReactNode }) {
  return <div className="pm-stat-row">{children}</div>;
}

/**
 * The portfolio rail: one project as one bar, its width split by where its tasks stand. The
 * signature mark of this app — a company reads its portfolio the way it reads a stacked bar.
 */
export function Rail({
  segments,
  width = "100%",
  height = 6,
  empty,
}: {
  segments: Array<{ key: string; share: number }>;
  width?: number | string;
  height?: number;
  empty?: string;
}) {
  if (segments.length === 0) {
    return (
      <span className="pm-rail is-empty" style={{ width, height }} title={empty ?? "还没有任务"}>
        <span className="pm-rail-none" />
      </span>
    );
  }
  return (
    <span className="pm-rail" style={{ width, height }} aria-hidden="true">
      {segments.map((segment) => (
        <span key={segment.key} className="pm-rail-seg" data-kind={segment.key} style={{ width: `${segment.share * 100}%` }} />
      ))}
    </span>
  );
}

export function StatusPill({ status, label, tone }: { status: string; label?: string; tone: Tone }) {
  return (
    <Badge tone={TONE_OF[tone]} variant="soft" size="sm" tooltip={status}>
      {label ?? status}
    </Badge>
  );
}

export function HealthMark({ health }: { health: Health }) {
  const tone: Tone = health === "on_track" ? "success" : health === "at_risk" ? "attention" : health === "off_track" ? "danger" : "neutral";
  return (
    <span className="pm-health" data-tone={tone}>
      <span className="pm-health-dot" />
      {HEALTH_LABEL[health]}
    </span>
  );
}

export function Avatar({ name, tone = "neutral" }: { name: string; tone?: Tone }) {
  const text = name.trim();
  const mark = !text ? "?" : /^[\x00-\x7F]+$/.test(text) ? text.slice(0, 2).toUpperCase() : text.slice(0, 1);
  return (
    <span className="pm-avatar" data-tone={tone} aria-hidden="true">
      {mark}
    </span>
  );
}

export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pm-meta">
      <span className="pm-meta-label">{label}</span>
      <span className="pm-meta-value">{children}</span>
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="pm-loading">
      <Spinner label={label} />
      <span className="pm-caption">{label}</span>
    </div>
  );
}

export function ErrorPanel({ message, hint, onRetry }: { message: string; hint?: string | null; onRetry?: () => void }) {
  return (
    <div className="pm-error">
      <p className="pm-error-title">没能读到数据</p>
      <p className="pm-caption">{message}</p>
      {hint ? <p className="pm-caption">建议：{hint}</p> : null}
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          重试
        </Button>
      ) : null}
    </div>
  );
}

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="pm-empty">
      <p className="pm-empty-title">{title}</p>
      {description ? <p className="pm-caption">{description}</p> : null}
      {action}
    </div>
  );
}

/** A destructive or irreversible action asks here, in the app's own dialog. */
export function Confirm({
  open,
  title,
  body,
  confirmLabel = "确认",
  onCancel,
  onConfirm,
  busy,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={onConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="pm-body-text">{body}</div>
    </Modal>
  );
}

/** One write, with the busy flag, the refusal message and the refresh in one place. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (work: () => Promise<unknown>, onDone?: () => void | Promise<void>) => {
    setBusy(true);
    try {
      await work();
      if (onDone) await onDone();
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.hint ? `${err.message}（${err.hint}）` : err.message;
  return err instanceof Error ? err.message : String(err);
}

export function ColumnMark({ column }: { column: string }) {
  return (
    <span className="pm-column-mark" data-column={column}>
      {COLUMN_LABEL[column] ?? column}
    </span>
  );
}

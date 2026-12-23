/** 两边页面共用的小部件与时间格式。 */
import type { ReactNode } from "react";
import type { SyncState } from "./project-models.js";

/* ------------------------------------------------------------------ icons */

export type IconName =
  | "overview"
  | "models"
  | "accounts"
  | "checkin"
  | "settings"
  | "quota"
  | "refresh"
  | "sync"
  | "plus"
  | "lock"
  | "image"
  | "eye"
  | "clock"
  | "bolt"
  | "off"
  | "trash"
  | "edit"
  | "check"
  | "alert"
  | "arrow";

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "models":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="5" height="5" rx="1.2" />
          <rect x="9" y="2" width="5" height="5" rx="1.2" />
          <rect x="2" y="9" width="5" height="5" rx="1.2" />
          <rect x="9" y="9" width="5" height="5" rx="1.2" />
        </svg>
      );
    case "accounts":
      return (
        <svg {...common}>
          <circle cx="6" cy="5.2" r="2.3" />
          <path d="M2.2 13c.4-2.3 1.9-3.8 3.8-3.8s3.4 1.5 3.8 3.8" />
          <circle cx="11.4" cy="6.3" r="1.7" />
          <path d="M10.4 13c.2-1.5 1-2.7 2.2-2.9" />
        </svg>
      );
    case "checkin":
      return (
        <svg {...common}>
          <rect x="2" y="3" width="12" height="11" rx="2" />
          <path d="M2 6.4h12M5 1.8v2.6M11 1.8v2.6M5.2 10.6l1.8 1.8 3.6-3.8" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <path d="M2 4h12M2 8h12M2 12h12" />
          <circle cx="5" cy="4" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="10.8" cy="8" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="6.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...common}>
          <path d="M13 7.4A5.2 5.2 0 1 0 11.5 11" />
          <path d="M13 2.8v4.6H8.4" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M8 3v10M3 8h10" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="3.2" y="7" width="9.6" height="6.8" rx="2" />
          <path d="M5.6 7V5.3a2.4 2.4 0 0 1 4.8 0V7" />
        </svg>
      );
    case "image":
      return (
        <svg {...common}>
          <rect x="2" y="3" width="12" height="10" rx="2" />
          <circle cx="5.6" cy="6.4" r="1.2" fill="currentColor" stroke="none" />
          <path d="M2.6 11.8l3.2-3 2.6 2.4 2.2-2 2.8 3" />
        </svg>
      );
    case "trash":
      return (
        <svg {...common}>
          <path d="M3 5h10M6 5V3.4h4V5M4.6 5l.7 8h5.4l.7-8" />
        </svg>
      );
    case "edit":
      return (
        <svg {...common}>
          <path d="M3 13l.7-2.8L10.6 3.3l2.1 2.1-6.9 6.9z" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="M3 8.4l3.2 3.2L13 4.6" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <path d="M8 2.5l6 11H2z" />
          <path d="M8 6.4v3.4M8 12h.01" />
        </svg>
      );
    case "arrow":
      return (
        <svg {...common}>
          <path d="M3 8h10M10 4.5L13.5 8 10 11.5" />
        </svg>
      );
    case "overview":
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <path d="M2 6h12M5 4.2h.01M7 4.2h.01" />
        </svg>
      );
    case "quota":
      return (
        <svg {...common}>
          <path d="M2.5 12.5a5.5 5.5 0 1 1 11 0" />
          <path d="M8 9.5l2.6-3.2" />
          <circle cx="8" cy="10" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "sync":
      return (
        <svg {...common}>
          <path d="M2.5 6.5h9.5M9.5 4l2.5 2.5L9.5 9" />
          <path d="M13.5 9.5H4M6.5 7l-2.5 2.5L6.5 12" />
        </svg>
      );
    case "off":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M4.2 4.2l7.6 7.6" />
        </svg>
      );
    case "eye":
      return (
        <svg {...common}>
          <path d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4-6.2-4-6.2-4z" />
          <circle cx="8" cy="8" r="1.8" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 4.8V8l2.2 1.4" />
        </svg>
      );
    case "bolt":
      return (
        <svg {...common}>
          <path d="M9 1.8L3.6 9h3.8L7 14.2 12.4 7H8.6z" />
        </svg>
      );
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ helpers */

export function fmtTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/* ------------------------------------------------------------------ status bits */

export type Tone = "ok" | "muted" | "warn" | "danger";

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="wb-badge" data-tone={tone}>
      <span className="wb-badge-mark" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Callout({
  tone,
  icon,
  title,
  children,
  action,
}: {
  tone: Tone | "info";
  icon?: IconName;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="wb-callout" data-tone={tone} role="status">
      {icon ? (
        <span className="wb-callout-icon" aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
      ) : null}
      <div className="wb-callout-body">
        {title ? <div className="wb-callout-title">{title}</div> : null}
        {children ? <div className="wb-callout-text">{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

/** 最近一次「同步到模型库」的结果；还没同步过就不占地方。 */
export function SyncNotice({ sync }: { sync: SyncState }) {
  if (sync.state === "idle") return null;
  if (sync.state === "error") {
    return (
      <Callout tone="danger" icon="alert" title="同步到模型库失败">
        {sync.message}
      </Callout>
    );
  }
  return (
    <Callout tone={sync.state === "done" ? "ok" : "info"} icon={sync.state === "done" ? "check" : "sync"}>
      {sync.message}
    </Callout>
  );
}

export function EmptyState({ icon, title, children, action }: { icon: IconName; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="wb-empty">
      <span className="wb-empty-icon" aria-hidden="true">
        <Icon name={icon} size={22} />
      </span>
      <div className="wb-empty-title">{title}</div>
      <div className="wb-empty-text">{children}</div>
      {action ? <div className="wb-empty-actions">{action}</div> : null}
    </div>
  );
}

/** 一侧的数据还没到，或者读不到：说清原因并给重试，另一侧不受影响。 */
export function EngineWaiting({
  name,
  failure,
  loading,
  advice,
  onRetry,
}: {
  name: string;
  failure: string | null;
  loading: boolean;
  advice: string;
  onRetry: () => void;
}) {
  if (loading || !failure) {
    return (
      <div className="wb-page">
        <div className="wb-boot" role="status">
          <span className="wb-boot-title">{name}</span>
          <span className="wb-muted-line">正在读取状态…</span>
        </div>
      </div>
    );
  }
  return (
    <div className="wb-page">
      <EmptyState
        icon="alert"
        title={`读不到 ${name} 的状态`}
        action={
          <button type="button" className="wb-btn wb-btn-primary" onClick={onRetry}>
            <Icon name="refresh" size={14} />
            重试
          </button>
        }
      >
        <span className="wb-engine-reason" role="alert">
          {failure}
        </span>
        {advice}
      </EmptyState>
    </div>
  );
}

/* ------------------------------------------------------------------ lists */

export function KvCard({ rows }: { rows: Array<{ label: string; value: ReactNode; mono?: boolean }> }) {
  return (
    <dl className="wb-kv-card">
      {rows.map((row) => (
        <div key={row.label} className="wb-kv-row">
          <dt className="wb-kv-k">{row.label}</dt>
          <dd className={`wb-kv-v${row.mono ? " wb-mono" : ""}`}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface LogRow {
  id: string;
  at: string;
  level: "info" | "success" | "warn" | "error";
  tag: string;
  text: string;
  owner?: string | null;
}

export function LogList({ rows, empty }: { rows: LogRow[]; empty: string }) {
  if (rows.length === 0) return <div className="wb-muted-panel">{empty}</div>;
  return (
    <ul className="wb-log-list">
      {rows.map((row) => (
        <li key={row.id} className="wb-log-item" data-level={row.level}>
          <span className="wb-log-time wb-mono">{fmtTime(row.at)}</span>
          <span className="wb-log-level">{row.tag}</span>
          <span className="wb-log-text">{row.text}</span>
          {row.owner ? <span className="wb-log-account">{row.owner}</span> : null}
        </li>
      ))}
    </ul>
  );
}

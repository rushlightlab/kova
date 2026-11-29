import type { ReactNode } from "react";

/** Bordered card with an icon title row, used by the System settings sections. */
export function SystemCard({
  icon,
  title,
  badge,
  action,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2 font-display text-sm font-bold">
          {icon}
          <span className="truncate">{title}</span>
          {badge}
        </div>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

import type { ReactNode } from 'react'

/**
 * Deliberately small primitives rather than a component library — this app has
 * about a dozen distinct controls. `npx shadcn@latest init` drops in cleanly
 * later if the UI outgrows these.
 */

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-1)] p-5 ${className}`}>
      {children}
    </div>
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled,
  type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'danger' | 'ghost'
  disabled?: boolean
  type?: 'button' | 'submit'
}) {
  const styles: Record<string, string> = {
    default: 'bg-[var(--color-surface-2)] hover:bg-[#26263280] border-[var(--color-line)]',
    primary: 'bg-[var(--color-accent)] hover:bg-[#4752c4] border-transparent text-white',
    danger: 'bg-transparent hover:bg-[#3a1d1d] border-[#5c2b2b] text-[#f0a1a1]',
    ghost: 'bg-transparent hover:bg-[var(--color-surface-2)] border-transparent',
  }
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles[variant]}`}
    >
      {children}
    </button>
  )
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium tracking-wide text-[var(--color-ink-dim)] uppercase">
        {label}
      </span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-[var(--color-ink-dim)]">{hint}</span> : null}
    </label>
  )
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)] ${props.className ?? ''}`}
    />
  )
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--color-accent)] ${props.className ?? ''}`}
    />
  )
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)] ${props.className ?? ''}`}
    />
  )
}

export function StatusDot({ ok }: { ok: boolean | null }) {
  const color = ok === null ? '#6b6b78' : ok ? '#3ba55d' : '#ed4245'
  const title = ok === null ? 'Never tested' : ok ? 'Last test passed' : 'Last test failed'
  return <span title={title} className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color }} />
}

export function Banner({ kind, children }: { kind: 'error' | 'ok' | 'warn'; children: ReactNode }) {
  const styles = {
    error: 'border-[#5c2b2b] bg-[#2a1616] text-[#f0a1a1]',
    ok: 'border-[#2b5c3a] bg-[#16281c] text-[#a1f0b8]',
    warn: 'border-[#5c4d2b] bg-[#282316] text-[#f0dda1]',
  }[kind]
  return <div className={`rounded-lg border px-3 py-2 text-sm ${styles}`}>{children}</div>
}

export function Spinner() {
  return (
    <span className="inline-block size-4 animate-spin rounded-full border-2 border-[var(--color-line)] border-t-[var(--color-accent)]" />
  )
}

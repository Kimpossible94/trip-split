import type { ButtonHTMLAttributes, ReactNode } from 'react'

export const inputCls =
  'w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-base outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-600/20'

export function Page({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-slate-50">{children}</div>
}

export function TopBar({ title, left, right }: { title: ReactNode; left?: ReactNode; right?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b border-slate-200 bg-white/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur">
      <div className="flex min-w-10 justify-start">{left}</div>
      <h1 className="flex-1 truncate text-center text-base font-semibold">{title}</h1>
      <div className="flex min-w-10 justify-end">{right}</div>
    </header>
  )
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'dangerSolid' | 'outline' }

export function Button({ variant = 'primary', className = '', ...p }: BtnProps) {
  const v = {
    primary: 'bg-teal-700 text-white active:bg-teal-800 disabled:bg-slate-300',
    outline: 'border border-slate-300 bg-white text-slate-800 active:bg-slate-100',
    ghost: 'text-teal-700 active:bg-teal-50',
    danger: 'border border-red-200 bg-white text-red-600 active:bg-red-50',
    dangerSolid: 'bg-red-600 text-white active:bg-red-700 disabled:bg-slate-300',
  }[variant]
  return (
    <button
      type="button"
      className={`rounded-2xl px-4 py-3.5 text-base font-semibold transition disabled:cursor-not-allowed ${v} ${className}`}
      {...p}
    />
  )
}

export function Chip({
  active,
  onClick,
  children,
  size = 'md',
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  size?: 'sm' | 'md'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border font-medium transition ${size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-2 text-sm'} ${
        active ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-200 bg-white text-slate-500'
      }`}
    >
      {children}
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="flex rounded-2xl bg-slate-100 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={`flex-1 rounded-xl py-2.5 text-sm font-semibold transition ${
            value === o.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-slate-500">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  )
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-900/5 ${className}`}>{children}</section>
}

/** 카드 안 제목 줄 (오른쪽에 보조 동작) */
export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-slate-500">{children}</h2>
      {right}
    </div>
  )
}

/** 큰 금액 숫자 (자리 맞춤 숫자) */
export function Amount({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`font-bold tracking-tight tabular-nums ${className}`}>{children}</span>
}

export function Loading() {
  return <div className="p-10 text-center text-slate-500">불러오는 중…</div>
}

export default function HomePage() {
  return (
    <main className="min-h-dvh flex items-center justify-center bg-[var(--bg-base)] p-6">
      <div className="max-w-md w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6">
        <p className="font-mono text-xs text-[var(--text-muted)] uppercase tracking-wider">
          rag-why · boilerplate ready
        </p>
        <h1 className="mt-2 text-xl font-semibold text-[var(--text-primary)]">
          ViralLens Document Chat
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-[var(--text-secondary)]">
          Monorepo boilerplate initialized (`@rag/web`, `@rag/api`, `@rag/shared`). Ready to begin Unit 01 when instructed.
        </p>
      </div>
    </main>
  );
}

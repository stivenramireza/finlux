/**
 * Loading / undetermined state (Req 1.4): a skeleton that mirrors `ChatShell`
 * while the session is read, so the layout doesn't jump when the chat appears.
 */
function Block({ className }: { className: string }) {
  return (
    <div
      className={`bg-foreground/10 animate-pulse motion-reduce:animate-none ${className}`}
    />
  );
}

export function LoadingCard() {
  return (
    <main className="flex flex-1 items-stretch justify-center p-4 sm:p-6">
      <p role="status" className="sr-only">
        Cargando Finlux…
      </p>

      <div
        aria-hidden="true"
        className="border-brand/50 bg-background shadow-brand/5 flex h-full max-h-[calc(100dvh-2rem)] min-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border shadow-lg sm:max-h-[calc(100dvh-3rem)] sm:min-h-[calc(100dvh-3rem)]"
      >
        {/* Header */}
        <div className="border-brand/20 bg-surface/70 flex items-center gap-3.5 border-b px-5 py-4 sm:px-6">
          <Block className="h-10 w-10 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Block className="h-4 w-24 rounded-full" />
            <Block className="h-3 w-3/4 rounded-full" />
          </div>
          <Block className="h-9 w-28 shrink-0 rounded-full" />
        </div>

        {/* Messages */}
        <div className="flex flex-1 flex-col gap-4 overflow-hidden px-4 py-6 sm:gap-5 sm:px-6">
          <Block className="h-16 w-3/4 rounded-2xl rounded-bl-md" />
          <Block className="h-11 w-1/2 self-end rounded-2xl rounded-br-md" />
          <Block className="h-24 w-4/5 rounded-2xl rounded-bl-md" />
          <Block className="h-11 w-2/5 self-end rounded-2xl rounded-br-md" />
        </div>

        {/* Input */}
        <div className="border-brand/20 bg-surface/70 border-t px-4 py-4 sm:px-6">
          <div className="border-brand/30 bg-background flex items-center gap-2 rounded-full border py-1.5 pr-1.5 pl-5">
            <Block className="h-3 w-1/2 rounded-full" />
            <Block className="ml-auto h-10 w-10 shrink-0 rounded-full" />
          </div>
        </div>
      </div>
    </main>
  );
}

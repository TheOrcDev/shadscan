"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <button onClick={reset} type="button">
        Try again
      </button>
    </main>
  );
}

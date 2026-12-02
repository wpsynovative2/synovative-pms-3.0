"use client";

import { LoadingScreen } from "@/components/ui/loader";
import type { Scope } from "@/lib/data/db";
import { useStore } from "@/lib/store";

/**
 * Holds a module back until what it lists has been downloaded. Its data is only
 * read once the module is opened, and until then an empty list would read as
 * "nothing here" - and anything worked out on the first render would be wrong.
 */
export function ScopeGate({
  scopes,
  children,
}: {
  scopes: readonly Scope[];
  children: React.ReactNode;
}) {
  const { scopesReady } = useStore();
  return scopesReady(scopes) ? children : <LoadingScreen />;
}

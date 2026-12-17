import { writable } from "svelte/store";
import { authSession } from "$lib/stores/auth";

export const pendingProposalsCount = writable(0);

let trackedOwnerId: number | null = null;

authSession.subscribe((session) => {
  if (session.kind === "expired") return;
  const nextOwnerId =
    session.kind === "authenticated" ? session.profile.id : null;
  if (nextOwnerId !== trackedOwnerId) {
    trackedOwnerId = nextOwnerId;
    pendingProposalsCount.set(0);
  }
});

export function setPendingProposalsCount(count: number): void {
  pendingProposalsCount.set(Math.max(0, Math.floor(count)));
}

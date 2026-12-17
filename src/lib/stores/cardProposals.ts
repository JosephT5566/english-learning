import { writable } from "svelte/store";
import { authSession } from "$lib/stores/auth";

export const pendingProposalsCount = writable(0);

let trackedOwnerId: number | null = null;
let countRevision = 0;

authSession.subscribe((session) => {
  if (session.kind === "expired") return;
  const nextOwnerId =
    session.kind === "authenticated" ? session.profile.id : null;
  if (nextOwnerId !== trackedOwnerId) {
    trackedOwnerId = nextOwnerId;
    countRevision++;
    pendingProposalsCount.set(0);
  }
});

export function getPendingProposalsCountRevision(): number {
  return countRevision;
}

export function setPendingProposalsCount(
  count: number,
  expectedRevision?: number,
): void {
  if (expectedRevision !== undefined && expectedRevision !== countRevision) {
    return;
  }
  countRevision++;
  pendingProposalsCount.set(Math.max(0, Math.floor(count)));
}

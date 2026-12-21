/**
 * Per-call card-release registry (D-165): lets CardStack deliver "Got it" actions to whichever
 * session owns the active call (SharedCallScreen or dev MockCallScreen) without changing call.tsx.
 */
type ReleaseHandler = (cardId: string) => boolean;

const handlers = new Map<string, ReleaseHandler>();

/** Registers a "Got it" handler for `callId` and returns a cleanup that removes only this handler. */
export function registerCardRelease(callId: string, fn: ReleaseHandler): () => void {
  handlers.set(callId, fn);
  return () => {
    if (handlers.get(callId) === fn) handlers.delete(callId);
  };
}

/** Triggers the registered "Got it" handler for `callId`, if any. */
export function triggerCardRelease(callId: string, cardId: string): boolean {
  return handlers.get(callId)?.(cardId) ?? false;
}

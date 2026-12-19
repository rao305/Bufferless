export interface MediaSupportScope {
  MediaSource?: unknown;
  ManagedMediaSource?: unknown;
  WebKitMediaSource?: unknown;
}

function isConstructor(value: unknown): boolean {
  return typeof value === "function";
}

/**
 * Adaptive playback needs Media Source Extensions, or ManagedMediaSource on
 * iPhone (iOS 17.1 and later). WebKitMediaSource covers older Safari builds.
 */
export function supportsAdaptivePlayback(
  scope: MediaSupportScope = globalThis as MediaSupportScope,
): boolean {
  return (
    isConstructor(scope.MediaSource) ||
    isConstructor(scope.ManagedMediaSource) ||
    isConstructor(scope.WebKitMediaSource)
  );
}

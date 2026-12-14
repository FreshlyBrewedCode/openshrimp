import type { ReleaseChannel } from "@openshrimp/protocol";

/**
 * **The channel rule**, in one place (#237): an index (and its firmware) on `index` may be used
 * by a hub that follows `setting` now. A stable release is for every hub; a pre-release only for
 * a hub on the pre-release channel at the moment of use (a switch back to stable ends that, also
 * for what was found or approved before it).
 */
export const channelAllows = (setting: ReleaseChannel, index: ReleaseChannel): boolean =>
  index === "stable" || setting === "prerelease";

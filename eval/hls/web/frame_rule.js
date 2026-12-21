// Which presented frame counts as "the frame at the cited moment".
// A frame counts when it is presented after the seek call, its media time is within [target - 0.5 s, target + 1.5 s], and either the video element
// reports `seeking` or the target is at most 0.5 s (a seek to the position the player is already at fires no `seeking` event).
// The upper bound matters for a seek issued into a session that is already playing: a frame from the old position must not count.
(function (root) {
  function isTargetFrame(mediaTime, target, seeking) {
    if (target === null || target === undefined) return false;
    if (!(seeking || target <= 0.5)) return false;
    return mediaTime >= target - 0.5 && mediaTime <= target + 1.5;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { isTargetFrame };
  else root.frameRule = { isTargetFrame };
})(typeof window !== 'undefined' ? window : globalThis);

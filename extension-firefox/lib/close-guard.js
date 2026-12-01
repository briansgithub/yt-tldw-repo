/* Two-tap guard for the in-player "close tab" button (GPL-3.0). The first tap arms it, a second tap
 * within the window closes; the armed state lapses by itself so a stray tap never closes anything. */
(function (root) {
  function createCloseGuard({ windowMs = 2500, now = () => Date.now() } = {}) {
    let armedAt = null;
    const isArmed = () => armedAt !== null && now() - armedAt <= windowMs;
    return {
      isArmed,
      /** "arm" on the first tap (or after the window lapsed), "close" on a second tap inside the window. */
      tap() {
        if (isArmed()) {
          armedAt = null;
          return "close";
        }
        armedAt = now();
        return "arm";
      },
      reset() {
        armedAt = null;
      },
    };
  }
  const api = { createCloseGuard };
  root.YtTldwCloseGuard = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);

/**
 * Sliding-window limiter for one kind of event on ONE socket. Lives in the connection's closure,
 * so there is nothing to share, sweep or clean up. For cheap abuse control only (typing,
 * reactions); message sends use the per-user limiter in services/chatSafety.js.
 */
function createSocketEventLimiter({ max, windowMs, now = Date.now }) {
  let times = [];
  return function allow() {
    const t = now();
    times = times.filter((x) => t - x < windowMs);
    if (times.length >= max) return false;
    times.push(t);
    return true;
  };
}

module.exports = { createSocketEventLimiter };

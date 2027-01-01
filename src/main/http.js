'use strict';
// Sending a request to Mana Pool or Scryfall, with the retry rules both share.

// Retry-After is either seconds or an HTTP date; capped so a bad header can't stall the app.
function retryAfterMs(res) {
  const v = res.headers?.get?.('retry-after');
  if (!v) return null;
  const secs = Number(v), ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(v) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60_000) : null;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Calls send() until the answer is not one of the `retryOn` statuses, or the retries run out, and returns the last
// response; the caller decides what a bad status means. Waits for Retry-After, else 1 s, 2 s, 4 s…
// `service` names who could not be reached in the error shown to the user.
async function sendWithRetry(send, { service, retryOn = [429], maxRetries = 5, onRetry, sleep = pause }) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await send(); }
    catch (err) {
      const why = (err.cause && (err.cause.code || err.cause.message)) || err.message;
      throw new Error(`Couldn't reach ${service} (${why}). Check your internet connection and try again.`, { cause: err });
    }
    if (!retryOn.includes(res.status) || attempt >= maxRetries) return res;
    const delayMs = retryAfterMs(res) ?? 1000 * 2 ** attempt;
    onRetry?.({ status: res.status, attempt: attempt + 1, delayMs });
    await sleep(delayMs);
  }
}

module.exports = { sendWithRetry, pause };

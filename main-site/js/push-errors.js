// Works out which step of turning on device notifications went wrong, so the
// alerts panel (js/alerts.js) can show a message that fits instead of one
// catch-all text. Pure functions with no browser APIs, so tests/push-errors.test.js
// can run them under Node.
//
// The steps, and the alerts.problem.<suffix> key each one maps to:
//   worker     the service worker never became ready (blocked in a private window, or
//              its install failed, for example on a weak connection)
//   subscribe  the browser's pushManager.subscribe() rejected
//   refused    the server answered 400 bad_subscription: it does not accept this
//              browser's subscription (for example an unknown push service)
//   rate       the server answered 429
//   failed     anything else: the server or the network could not be reached, or a 5xx

// The stage names a failure can carry in its "stage" property.
export const PUSH_STAGES = Object.freeze({
  worker: 'worker',
  subscribe: 'subscribe',
  refused: 'refused',
});

// The error code api/devices/[id].js answers (with a 400) when it can't accept a
// push subscription. Other 400 codes (a bad prefs field, an unreadable body) are
// not about the subscription.
export const REFUSED_SUBSCRIPTION_CODE = 'bad_subscription';

// DOMException names from pushManager.subscribe() that an old subscription can
// cause (one made with another server key). Unsubscribing and trying once more
// usually fixes them.
const RETRYABLE_SUBSCRIBE_ERRORS = ['InvalidStateError', 'AbortError'];

// Makes an Error that records the stage it failed at and keeps the browser's
// original error as its cause, with that error's name and message in the text
// so the console shows them.
export function stageError(stage, cause) {
  let causeName = 'Error';
  let causeMessage = '';
  if (cause && typeof cause === 'object') {
    if (cause.name) {
      causeName = String(cause.name);
    }
    if (cause.message) {
      causeMessage = String(cause.message);
    }
  } else if (cause !== undefined) {
    causeMessage = String(cause);
  }
  const error = new Error(`${stage} failed: ${causeName}: ${causeMessage}`, { cause });
  error.stage = stage;
  error.causeName = causeName;
  return error;
}

// True when a pushManager.subscribe() failure is worth one more try after the
// old subscription is dropped.
export function isRetryableSubscribeError(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  return RETRYABLE_SUBSCRIBE_ERRORS.includes(error.name);
}

// True when an HTTP error from the device PUT says the server refused the push
// subscription itself, rather than the prefs or the body.
export function isRefusedSubscription(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  if (error.status !== 400) {
    return false;
  }
  return error.message === REFUSED_SUBSCRIPTION_CODE;
}

// The alerts.problem.<suffix> suffix for an error thrown while turning on or
// syncing notifications. Failures at a known step carry "stage" (set by stageError,
// or by putDevice in alerts.js for a refused subscription); HTTP errors carry
// "status" (set by api() in alerts.js).
export function pushProblemSuffix(error) {
  if (!error || typeof error !== 'object') {
    return 'failed';
  }
  if (error.stage === PUSH_STAGES.worker) {
    return 'worker';
  }
  if (error.stage === PUSH_STAGES.subscribe) {
    return 'subscribe';
  }
  if (error.stage === PUSH_STAGES.refused) {
    return 'refused';
  }
  if (error.status === 429) {
    return 'rate';
  }
  return 'failed';
}

// A one-line description of an error for console.warn: its name, its message,
// and the name and message of its cause when it has one.
export function describeError(error) {
  if (!error || typeof error !== 'object') {
    return String(error);
  }
  let text = `${valueText(error.name, 'Error')}: ${valueText(error.message, '')}`;
  if (typeof error.status === 'number') {
    text = `${text} (HTTP ${error.status})`;
  }
  const cause = error.cause;
  if (cause && typeof cause === 'object') {
    text = `${text}; cause ${valueText(cause.name, 'Error')}: ${valueText(cause.message, '')}`;
  }
  return text;
}

// The text of a value, or the fallback when the value is empty or missing.
function valueText(value, fallback) {
  if (value) {
    return String(value);
  }
  return fallback;
}

// Tests for js/push-errors.js: which alerts.problem message a failure while
// turning on device notifications gets, and which subscribe errors are retried.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PUSH_STAGES, REFUSED_SUBSCRIPTION_CODE, stageError, isRetryableSubscribeError, isRefusedSubscription, pushProblemSuffix, describeError } from '../js/push-errors.js';

// An error shaped like the ones api() in js/alerts.js throws for an HTTP answer.
function httpError(status) {
  const error = new Error(`the server replied ${status}`);
  error.status = status;
  return error;
}

// An error shaped like a DOMException from pushManager.subscribe().
function browserError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

test('HTTP answers map to rate or failed', () => {
  assert.equal(pushProblemSuffix(httpError(429)), 'rate');
  assert.equal(pushProblemSuffix(httpError(500)), 'failed');
  assert.equal(pushProblemSuffix(httpError(503)), 'failed');
  assert.equal(pushProblemSuffix(httpError(404)), 'failed');
  // A 400 from another action (a test message, a Telegram link) is not about the subscription.
  assert.equal(pushProblemSuffix(httpError(400)), 'failed');
});

test('a 400 marked as a refused subscription gets its own message', () => {
  const error = httpError(400);
  error.stage = PUSH_STAGES.refused;
  assert.equal(pushProblemSuffix(error), 'refused');
});

// An error shaped like the ones api() in js/alerts.js throws when the server answers
// with an error code in its JSON body.
function codedHttpError(status, code) {
  const error = new Error(code);
  error.status = status;
  return error;
}

test('only a 400 bad_subscription counts as the server refusing the subscription', () => {
  assert.equal(REFUSED_SUBSCRIPTION_CODE, 'bad_subscription');
  assert.equal(isRefusedSubscription(codedHttpError(400, 'bad_subscription')), true);
  // A bad prefs field, an unreadable body or a bad device id is not about the subscription.
  assert.equal(isRefusedSubscription(codedHttpError(400, 'invalid')), false);
  assert.equal(isRefusedSubscription(codedHttpError(400, 'bad_request')), false);
  assert.equal(isRefusedSubscription(codedHttpError(400, 'bad_device')), false);
  assert.equal(isRefusedSubscription(httpError(400)), false);
  assert.equal(isRefusedSubscription(codedHttpError(500, 'bad_subscription')), false);
  assert.equal(isRefusedSubscription(new TypeError('NetworkError when attempting to fetch resource.')), false);
  assert.equal(isRefusedSubscription(null), false);
});

test('browser-side stages map to their own messages', () => {
  assert.equal(pushProblemSuffix(stageError(PUSH_STAGES.worker, new Error('not ready'))), 'worker');
  for (const name of ['AbortError', 'NotAllowedError', 'InvalidStateError', 'NotSupportedError']) {
    assert.equal(pushProblemSuffix(stageError(PUSH_STAGES.subscribe, browserError(name, 'no'))), 'subscribe');
  }
});

test('a network failure or anything unknown stays the generic message', () => {
  assert.equal(pushProblemSuffix(new TypeError('NetworkError when attempting to fetch resource.')), 'failed');
  assert.equal(pushProblemSuffix(new Error('no push key')), 'failed');
  assert.equal(pushProblemSuffix(null), 'failed');
  assert.equal(pushProblemSuffix(undefined), 'failed');
  assert.equal(pushProblemSuffix('text'), 'failed');
});

test('stageError keeps the stage, the cause and its name and message', () => {
  const cause = browserError('AbortError', 'Error retrieving push subscription.');
  const error = stageError(PUSH_STAGES.subscribe, cause);
  assert.equal(error.stage, 'subscribe');
  assert.equal(error.cause, cause);
  assert.equal(error.causeName, 'AbortError');
  assert.match(error.message, /AbortError: Error retrieving push subscription\./);
  assert.equal(stageError(PUSH_STAGES.worker, undefined).causeName, 'Error');
});

test('only InvalidStateError and AbortError are retried', () => {
  assert.equal(isRetryableSubscribeError(browserError('InvalidStateError', '')), true);
  assert.equal(isRetryableSubscribeError(browserError('AbortError', '')), true);
  assert.equal(isRetryableSubscribeError(browserError('NotAllowedError', '')), false);
  assert.equal(isRetryableSubscribeError(browserError('NotSupportedError', '')), false);
  assert.equal(isRetryableSubscribeError(null), false);
  assert.equal(isRetryableSubscribeError(undefined), false);
});

test('describeError names the error, its HTTP status and its cause', () => {
  assert.equal(describeError(httpError(400)), 'Error: the server replied 400 (HTTP 400)');
  const wrapped = stageError(PUSH_STAGES.subscribe, browserError('NotAllowedError', 'Permission denied'));
  assert.match(describeError(wrapped), /cause NotAllowedError: Permission denied$/);
  assert.equal(describeError(null), 'null');
});

test('every suffix the classifier can return has a message in every locale', () => {
  const suffixes = ['worker', 'subscribe', 'refused', 'rate', 'failed'];
  for (const locale of ['en', 'zh', 'ms', 'ta', 'tl', 'id']) {
    const fileUrl = new URL(`../assets/i18n/${locale}.json`, import.meta.url);
    const messages = JSON.parse(readFileSync(fileUrl, 'utf8'));
    for (const suffix of suffixes) {
      const text = messages[`alerts.problem.${suffix}`];
      assert.equal(typeof text, 'string', `${locale} alerts.problem.${suffix}`);
      assert.ok(text.length > 0);
      assert.ok(!text.includes('\u2014'), `${locale} alerts.problem.${suffix} has an em dash`);
    }
  }
});

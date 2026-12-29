import test from 'node:test';
import assert from 'node:assert/strict';
import { isGuestParticipant, participantProfileHref } from './participantProfile.ts';

test('a registered player opens their profile', () => {
    assert.equal(isGuestParticipant('user_1'), false);
    assert.equal(participantProfileHref('user_1'), '/user/user_1');
});

test('a guest seat has no profile route', () => {
    assert.equal(isGuestParticipant('guest:seat1'), true);
    assert.equal(participantProfileHref('guest:seat1'), null);
});

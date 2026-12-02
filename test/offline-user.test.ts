import test from 'node:test';
import assert from 'node:assert/strict';
import { offlineUser } from '../packages/vm/src/offline/user.ts';

test('offline URL user fields decode independently and retain guest defaults', () => {
  assert.equal(offlineUser(''), null);
  assert.equal(offlineUser('?other=1'), null);
  assert.deepEqual(offlineUser('?username=alice%2B1&nickname=%ED%95%9C%EA%B8%80+%EB%B3%84%EB%AA%85'),
    { id: 'alice+1', nickname: '한글 별명' });
  assert.deepEqual(offlineUser('?username=user'), { id: 'user', nickname: ' ' });
  assert.deepEqual(offlineUser('?nickname=%EC%9D%B4%EB%A6%84'), { id: ' ', nickname: '이름' });
  assert.deepEqual(offlineUser('?username=&nickname='), { id: '', nickname: '' });
});

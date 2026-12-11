import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseSmartRouteGroup, formatHomeGroupName } from '../../src/utils/home-route-group.ts'

const overseas = { name: '🔰国外流量', now: 'DE/德国 01 - AI/Media' }
const other = { name: '⚓其他流量', now: overseas.name }
const domestic = { name: '🎯国内流量' }
const groups = [other, domestic, overseas]

test('rule mode opens the overseas selector even when MATCH points to its parent', () => {
  for (const order of [groups, [...groups].reverse(), [domestic, overseas, other]]) {
    assert.equal(chooseSmartRouteGroup(order, null, null), overseas)
  }
})

test('accepts an icon or undecorated exact title and never matches by substring', () => {
  for (const name of ['国外流量', '🌐 国外流量', '🛡️ 国外流量', ' 🔰 国外流量 ']) {
    const exact = { name }
    assert.equal(chooseSmartRouteGroup([other, { name: '国外流量备用' }, { name: '其他国外流量' }, exact], null, null), exact)
    assert.equal(chooseSmartRouteGroup([exact, overseas], null, null), overseas)
  }
  assert.equal(formatHomeGroupName('国外流量', [{ name: '国外流量' }]), overseas.name)
  assert.equal(formatHomeGroupName('国外流量', [...groups, { name: '国外流量' }]), '国外流量')
  assert.equal(formatHomeGroupName(overseas.name, groups), overseas.name)
  assert.equal(formatHomeGroupName('🌐 国外流量', groups), '🌐 国外流量')
})

test('recovers from a cached beta.3 catch-all but honors an explicit pick of the same group', () => {
  assert.equal(chooseSmartRouteGroup(groups, null, other.name), overseas)
  assert.equal(chooseSmartRouteGroup(groups, other.name, other.name), other)
  assert.equal(chooseSmartRouteGroup(groups, null, domestic.name), domestic)
  assert.equal(chooseSmartRouteGroup(groups, domestic.name, other.name), domestic)
})

test('removed groups and partial snapshots cannot pin an automatic choice', () => {
  assert.equal(chooseSmartRouteGroup([], null, null), undefined)
  assert.equal(chooseSmartRouteGroup([other], null, null), other)
  assert.equal(chooseSmartRouteGroup(groups, '已删除', null), overseas)
  assert.equal(chooseSmartRouteGroup(groups, null, '已删除'), overseas)
  assert.equal(chooseSmartRouteGroup(groups, '已删除', domestic.name), overseas)
  assert.equal(chooseSmartRouteGroup([domestic, other], null, null), domestic)
  assert.equal(chooseSmartRouteGroup([domestic, other], null, other.name), other)
})

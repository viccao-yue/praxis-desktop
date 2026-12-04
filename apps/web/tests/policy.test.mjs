/**
 * Authorization rules, without a server in the way.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ORGANIZATION_ENDPOINTS,
  SETTINGS_WRITE_METHODS,
  SINGLE_WORKSPACE_ENDPOINTS,
  assertAdministrator,
  assertCanManageMember,
  assertCanReadMember,
  assertOwner,
  denialOf,
  isOrganizationEndpoint,
  isOrganizationSettingsNamespace,
  rpcEndpointOf,
} from '../src/policy.mjs'

const account = (id, role) => ({ id, role, name: id, state: 'active' })
const ROLES = ['member', 'admin', 'owner']

test('an RPC endpoint is visible on the request line', () => {
  assert.equal(rpcEndpointOf('/api/credentials/set'), 'credentials/set')
  assert.equal(rpcEndpointOf('/api/session/list'), 'session/list')
  assert.equal(rpcEndpointOf('/api/remote.mux'), undefined)
  assert.equal(rpcEndpointOf('/api/'), undefined)
  assert.equal(rpcEndpointOf('/assets/app.js'), undefined)
  assert.equal(rpcEndpointOf(undefined), undefined)
})

test('no Web user may register a second workspace, whatever their role', () => {
  // One workspace per member: the Host makes it, and a workspace here is a
  // directory on the server, so "add one" has no meaning this shell can honour.
  for (const endpoint of SINGLE_WORKSPACE_ENDPOINTS) {
    for (const role of ROLES) assert.equal(denialOf(role, endpoint, undefined), 'single-workspace', `${role} ${endpoint}`)
  }
  // Everything the one workspace needs still works.
  for (const endpoint of ['workspace/initializeDefault', 'workspace/follow', 'workspace/rename', 'workspace/pinSession']) {
    for (const role of ROLES) assert.equal(denialOf(role, endpoint, undefined), undefined, `${role} ${endpoint}`)
  }
})

test('the instance control plane is closed to every role', () => {
  for (const endpoint of [
    'credentials/set',
    'credentials/unset',
    'llm/listConfigurableProviders',
  ]) {
    for (const role of ROLES) assert.notEqual(denialOf(role, endpoint), undefined, `${role} ${endpoint}`)
  }
  assert.equal(ORGANIZATION_ENDPOINTS.length, 2)
})

test('plugins belong to everybody now: DSH owns the surface, not the door', () => {
  // `docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`: one shared profile, and every member may
  // install, remove and configure through the official plugin page and the market.
  for (const endpoint of [
    'pluginManager/installBundle',
    'pluginManager/removeBundle',
    'pluginManager/listBundles',
    'pluginMarket/search',
    'pluginMarket/setIndexes',
  ]) {
    for (const role of ROLES) assert.equal(denialOf(role, endpoint), undefined, `${role} ${endpoint}`)
  }
})

test('reading whether a key is configured is not writing one', () => {
  for (const role of ROLES) {
    assert.equal(denialOf(role, 'credentials/describe'), undefined, role)
    assert.notEqual(denialOf(role, 'credentials/set'), undefined, role)
    assert.notEqual(denialOf(role, 'credentials/unset'), undefined, role)
  }
})

test('a member loses the developer and account surfaces an administrator keeps', () => {
  for (const endpoint of ['dynamicCordisRunner/invoke', 'dynamicCordisRunner/inventory', 'account/startSignIn', 'account/getNotifications']) {
    assert.notEqual(denialOf('member', endpoint), undefined, endpoint)
    assert.equal(denialOf('admin', endpoint), undefined, endpoint)
    assert.equal(denialOf('owner', endpoint), undefined, endpoint)
  }
})

test('the denylist names namespaces, not prefixes of them', () => {
  assert.notEqual(denialOf('member', 'account/signOut'), undefined)
  assert.equal(denialOf('member', 'accounts/list'), undefined)
})

test('everyone keeps the ordinary interface', () => {
  for (const endpoint of [
    'session/list',
    'session/prompt',
    'session/modelCatalog',
    'session/selectModel',
    'settings/describe',
    'skills/list',
    'workspace/list',
    'llm/listProviders',
    'pluginInventory/list',
    'toolResults/watch',
    'liveshareShares/list',
  ]) {
    for (const role of ROLES) assert.equal(denialOf(role, endpoint), undefined, `${role} ${endpoint}`)
  }
})

test('a settings write is judged by the namespace it writes, for every role', () => {
  for (const role of ROLES) {
    for (const method of SETTINGS_WRITE_METHODS) {
      assert.equal(denialOf(role, `settings/${method}`, { ns: 'llm-pi-ai' }), 'organization-owned-settings', `${role} ${method}`)
      assert.equal(denialOf(role, `settings/${method}`, { ns: 'agent-default-model' }), 'organization-owned-settings', `${role} ${method}`)
      assert.equal(denialOf(role, `settings/${method}`, { ns: 'credentials' }), 'organization-owned-settings', `${role} ${method}`)
      // Preferences are personal, whatever the role.
      assert.equal(denialOf(role, `settings/${method}`, { ns: 'ui-theme' }), undefined, `${role} ${method}`)
      assert.equal(denialOf(role, `settings/${method}`, { ns: 'ui-shortcuts' }), undefined, `${role} ${method}`)
    }
  }
  // Reading the configuration is not writing it.
  assert.equal(denialOf('member', 'settings/describe', { ns: 'llm-pi-ai' }), undefined)
})

test('an unreadable settings write fails closed', () => {
  assert.equal(denialOf('owner', 'settings/mutate', undefined), 'unreadable-settings-write')
  assert.equal(denialOf('admin', 'settings/replace', {}), 'unreadable-settings-write')
  assert.equal(denialOf('member', 'settings/update', { ns: '' }), 'unreadable-settings-write')
})

test('the organization owns the provider namespaces and only those', () => {
  assert.equal(isOrganizationSettingsNamespace('llm-pi-ai'), true)
  assert.equal(isOrganizationSettingsNamespace('llm-deepseek'), true)
  assert.equal(isOrganizationSettingsNamespace('agent-default-model'), true)
  assert.equal(isOrganizationSettingsNamespace('ui-settings-general'), false)
  assert.equal(isOrganizationSettingsNamespace(undefined), false)
})

test('the endpoint predicate answers for whole namespaces only', () => {
  assert.equal(isOrganizationEndpoint('credentials/set'), true)
  assert.equal(isOrganizationEndpoint('session/list'), false)
  // A settings write depends on which namespace it writes, so the endpoint alone
  // is not the deciding question.
  assert.equal(isOrganizationEndpoint('settings/mutate'), false)
})

test('administration needs an administrator', () => {
  assert.throws(() => assertAdministrator(undefined), /sign in first/)
  assert.throws(() => assertAdministrator(account('carol', 'member')), /for administrators/)
  assert.equal(assertAdministrator(account('bob', 'admin')).id, 'bob')
  assert.equal(assertAdministrator(account('alice', 'owner')).id, 'alice')
})

test('only the owner may do owner things', () => {
  assert.throws(() => assertOwner(account('bob', 'admin')), /only the owner/)
  assert.equal(assertOwner(account('alice', 'owner')).id, 'alice')
})

test('nobody acts on themselves', () => {
  assert.throws(() => assertCanManageMember(account('bob', 'admin'), account('bob', 'admin')), /manage itself/)
  assert.throws(() => assertCanManageMember(account('alice', 'owner'), account('alice', 'owner')), /manage itself/)
})

test('an administrator outranks only their juniors', () => {
  const admin = account('bob', 'admin')
  assert.equal(assertCanManageMember(admin, account('carol', 'member')).id, 'bob')
  assert.throws(() => assertCanManageMember(admin, account('dave', 'admin')), /another admin/)
  assert.throws(() => assertCanManageMember(admin, account('alice', 'owner')), /not a member-management target/)
})

test('the owner manages everyone but themselves', () => {
  const owner = account('alice', 'owner')
  assert.equal(assertCanManageMember(owner, account('bob', 'admin')).id, 'alice')
  assert.equal(assertCanManageMember(owner, account('carol', 'member')).id, 'alice')
  assert.throws(() => assertCanManageMember(owner, account('alice', 'owner')), /manage itself/)
})

test('a plain member manages nobody', () => {
  assert.throws(() => assertCanManageMember(account('carol', 'member'), account('dave', 'member')), /for administrators/)
})

test('reading a record follows the same shape, plus yourself', () => {
  const carol = account('carol', 'member')
  assert.equal(assertCanReadMember(carol, carol).id, 'carol')
  assert.throws(() => assertCanReadMember(carol, account('dave', 'member')), /cannot read another member/)
  assert.equal(assertCanReadMember(account('bob', 'admin'), carol).id, 'bob')
  assert.throws(() => assertCanReadMember(account('bob', 'admin'), account('dave', 'admin')), /cannot read another member/)
  assert.equal(assertCanReadMember(account('alice', 'owner'), account('bob', 'admin')).id, 'alice')
})

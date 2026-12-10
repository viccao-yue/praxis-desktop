# praxis Web

One praxis Web deployment **is** one organization. Inside it, every member is a
separate operating-system process with their own `DSH_HOME`, so sessions, files,
attachments, credentials and logs never meet.

```
<instance>/
├── instance.json          the roster: members, roles, states, the single owner
├── models.yml             the organization's model policy
├── credentials.yaml       the organization's one credential store
├── audit.jsonl            what administrators did to the organization
├── logs/<member>.log      that member host's own output
└── members/<member>/home  that member's whole DSH_HOME
```

## One execution model, repeated

The isolation unit is always "a process plus a `DSH_HOME`". Desktop runs exactly
one of them for its single user; Web runs one per member behind a front door.
Only two things differ between the shells: how many, and who proves identity.

| Layer | Owner | Isolation |
|---|---|---|
| organization | this deployment | exactly one; there is no multi-organization mode |
| member | one Host process + one `DSH_HOME` | separate processes and directories — **not** OS-level isolation (below) |
| shared | plugin composition and model policy | one source projected into each host |

> **Say this precisely.** Every member's Host runs on the same server under the same
> operating-system account; only `DSH_HOME` differs. So "the product offers no way to
> read another member's sessions" is true, and so is "a member who starts a shell in
> their own Host can read the other members' homes". A deployment that needs more must
> give each member their own OS account or container.
>
> The same physics applies to files: a member's browser cannot reach their own disk.
> A workspace is always a directory **on the server**, and upload is the only bridge.

The plugin set is **organization-provided**, not organization-controlled: a member
owns a process with shell access, so a member can install into their own profile.
What the organization guarantees is one validated composition and one upgrade path.

## Roles

| | member | admin | owner |
|---|---|---|---|
| the official UI, own sessions, own files | ✅ | ✅ | ✅ |
| member list | ✅ | ✅ | ✅ |
| create/rename/suspend/delete members | ❌ | only `member` | everyone but self |
| reset a member's password | ❌ | only `member` | everyone but self |
| model policy and keys | ❌ | ✅ (in `/admin`) | ✅ (in `/admin`) |
| transfer ownership | ❌ | ❌ | ✅ |
| read anyone else's sessions | ❌ | ❌ | ❌ |

There is exactly one owner. Ownership never appears as a grantable role: it moves
only by an explicit transfer, which demotes the previous owner to admin in the same
write. Nobody acts on their own account, and nobody outranks their peer — those are
`409 self-action-forbidden` and `409 peer-action-forbidden`, not a hidden button.

## Where authorization actually happens

The front door. Not because it is tidier, but because it is the only place that can:

> A member owns their own Host process, so *inside* that process they are the
> owner. No DSH-side policy can stop a member from editing "their" model settings,
> because those settings are that process's.

The line is drawn at **ownership**, and it is the same line for every role. A
member's own sessions, workspaces and terminal are theirs and stay writable, and so
is the organization's one profile — plugins, MCP servers and plugin configuration,
because there is exactly one composition and everybody shares it. What the
organization owns and nobody may rewrite from DSH is refused at the door with `403
forbidden-endpoint`, and the Host never sees the request:

| refused | for whom | why |
|---|---|---|
| `credentials/set` · `credentials/unset` | everyone | one credential store; a write changes every member's key resolution at once |
| `settings/mutate` · `replace` · `update` with `ns` in `llm*` / `agent-default-model` / `credentials` | everyone | that is the provider configuration and the default model |
| `llm/listConfigurableProviders` | everyone | it edits provider configuration |
| `dynamicCordisRunner/*` · `account/*` | `member` | the developer inspector and the desktop account surface |

`pluginManager/*` and `pluginMarket/*` used to be refused for everyone. They are not
any more: one shared profile means one composition, and installing, removing and
configuring a plugin is everybody's work in DSH's own plugin page and plugin market
(`docs/adr/batch1/B1-005：一份共享profile，每人一份门层.md`).

`credentials/describe` stays open: it answers "is a key configured", which cannot
change anything and which the official interface asks while rendering. A settings
write the door cannot attribute is refused too — failing closed there costs nobody
anything they are entitled to.

**Why the owner is walled too.** Configuration that belongs to the instance has
exactly one home: `/admin`. A model added inside DSH would live in the one shared
profile, would be the same for everybody, and would be overwritten by the next
projection — so the model settings page is absent and the writes are refused. The
policy is also projected into a door layer that the loader applies *above* the
shared profile, so a member writing provider rows into the profile by hand still
changes nobody's model.

**Absence, not disabled.** The panels the shell cannot honour are switched off in
the door layer, so nobody meets a refused call in the first place: the Models
settings page, the desktop account surfaces and the Cordis inspector (for plain
members) are absent. The plugin manager and the plugin settings page are the
opposite — they are how everybody works, so they stay. That is why a promotion or a
demotion is a composition change that replaces the member's Host.

## Who am I, and how do I leave

The official shell's account area is the DeepSeek account — the official API — and
says nothing about being a member of this organization. So the identity card is a
kaiwu client plugin in a real sidebar slot
(`packages/bundle/src/client/harness/`), fed by the door's `/whoami`:

```
xiaochen  member  退出          ← footer; 管理 replaces 退出's slot for owner/admin
```

The door authors **nothing** in the forwarded document: what a member receives is
the bytes the Host sent. The card shows the account name, because the roster has
exactly one identity field — there is no display name beside it.

## What it does

Three jobs:

1. **Identity** — `/login`, `/password` (first-time set-up or change), `/logout`,
   `/whoami`, `/health`. There is no `/setup`: the first owner is seeded by the
   process (below), never handed out by a page.
2. **Administration** — `/admin` (the console) and `/admin/*` (its API), answered
   from the roster's roles. These routes exist on the front door alone, so a member
   does not meet a disabled control — they meet a namespace that is not there.
3. **Routing** — resolve the member from the front door's own cookie, ensure that
   member's Host is running, then forward HTTP *and the WebSocket upgrade*. The
   official client keeps its whole live channel on one socket, so the upgrade is
   not optional.

Three request headers are rewritten on the way through: `host` and `origin` become
the member host's own loopback origin, and `cookie` becomes that host's own
sign-in credential. The member cookie never reaches a Host process; a Host process
never learns which browser is behind the door. Member host ports bind loopback and
are never published.

## Run it

```bash
pnpm --filter workdsh-web start          # or: node apps/web/scripts/start.mjs
```

Open `http://127.0.0.1:39077/`.

At the repository root, `启动网页版.bat` (Windows) and `start-web.sh` (macOS/Linux) do the
same from one click: they check Node and pnpm, run `pnpm install --frozen-lockfile`, sync
the installation root with the sources (`pnpm runtime`, only what changed), then start this
door and open the browser (press Ctrl+C once to stop cleanly). `启动网页版.bat check` only checks the environment; `start-web.sh desktop`
launches the Electron shell instead. The shell script is written but has not been exercised on a macOS host yet;
until it is, use the manual commands above there.

- **First start** — the roster is empty, so the process seeds an `owner` account, prints
  its one-time password and writes it to `<instance>/bootstrap.txt` (`0600`). Signing in
  with it lands on `/password` and nothing else opens until a password is set; setting
  one spends the credential and deletes the file. Nobody can claim ownership by reaching
  the page first.
- **Every later start** — `/login` takes an account name and a password; it lists nobody.
  An owner or admin adds a member in `/admin` with just a name and a role, and the system
  answers with a one-time password shown exactly once.
- **Lost or expired** — `node apps/web/scripts/start.mjs --rotate-owner-otp` re-issues the
  owner's; anybody else gets theirs re-issued from the console's member row.
  See `docs/adr/batch1/B1-008：一次性口令加进程播种owner.md`.

Options: `--port`, `--bind`, `--instance <dir>`, `--installation <dir>` (the directory
member hosts boot from — the one the Desktop build produces, holding
`profile-installation.json`), `--idle <minutes>` (0 = never reap), `--host-port <n>`
(first loopback port a member host may use; busy ports are skipped). Every member host
mounts the whole composition from that one installation and keeps no dependencies of
its own, so adding a member costs no disk. The first request from a member starts their
host — tens of seconds while it mounts every plugin; after that it is warm until the
idle timeout.

Two instances on one machine are fine: member host ports are probed before use, so a
leftover host from another deployment cannot make a new one fail to boot.

## Configure a model (owner or admin)

Members cannot enter a company key, and nobody configures models inside DSH — that is
the point. The organization does it once, in `/admin` → 模型:

1. Add the `deepseek` route (the built-in catalog supplies its endpoint and models)
   or describe your own route with `api` + `baseURL` + model ids.
2. Set the key. It is written to `<instance>/credentials.yaml`; the member homes
   only ever see the *reference name*.
3. Set the default model, so a new conversation starts on something routable.

The policy is projected as loader patch rows into every member profile
(`llm-pi-ai` for the routes, `agent-default-model` for the default), so a change is
a deployment change: running member hosts are replaced once they are idle. Keys are
different — the credential store reloads itself, so a rotation applies to the next
request without restarting anyone.

## Switch off a heavy community plugin

Every member host mounts the whole composition: the official bundles, the kaiwu
features and the community catalog. The catalog is the part a small machine may not
be able to carry — `/admin` → **能力** lists it and each package can be switched off
for the organization. Switching one off rewrites every member's bundle list, so
running hosts are replaced once they are idle.

Only the catalog is switchable. The official bundles and the kaiwu features are the
product, not a valve; a deployment that wants less builds a smaller installation. The
first owner run records the composition in `instance.json` (`capabilities`), and
`/health` reports the recorded set next to the effective one, so a composition that
later shrank shows up as drift instead of as a member's missing feature.

## What you get in the UI

The official Web UI, with exactly one Web-specific narrowing: **a member has one
workspace.**

The reason is physical — the Host runs on a server, so "add a workspace" could only
mean "register another directory on the machine every member shares". So:

- the door refuses `workspace/create` for every role (`403`), and the sidebar's entry
  for it is hidden;
- each member's default workspace lives in their own home, and the session list sits
  directly in the sidebar with no `工作区` grouping header;
- session search is still there (the official field, still `Control+Alt+K`).

One process per member is still the whole point: nothing about the official client has
to be shimmed.

One more official entry is closed because it is meaningless here: `open-in-app` hands a
path to "the machine's applications", and that machine is the server.

What a member will *not* find is a working 设置 → 模型 page: it is not part of their
process at all. That is the intended behaviour, not a bug.

## Shared organization state

- `models.yml` is one policy; it is rendered into every member profile's patch
  chain, so all members route the same providers with the organization's default.
- `credentials.yaml` is one file; every member profile's `credentials` entry points
  at it, so rotating a key is one write.
- Both are outside the revision on purpose when a host writes them, and inside it
  when the organization changes them: the revision is computed from *the text the
  deployment would write*, never from a file a member host may have rewritten.
  That distinction is what stopped a key save from restarting the host mid-request.

## Operations outside the browser

Three paths exist only on the server, on purpose:

1. **Rebuild the owner** when the only owner account is lost — edit
   `<instance>/instance.json` (change a member's `role` to `owner`, set a new
   `secretHash` via `hashSecret`, or delete the file entirely to re-run the first-run
   page) and restart. Every such act is a host-access act and must be logged by
   whoever performs it.
2. **Install or remove plugins** and restart the instance: a plugin upgrade changes
   the composition, and the revision restarts every member host as it goes idle.
3. **Export or migrate a member home**: `members/<id>/home` is a complete `DSH_HOME`;
   copy it while that member's host is stopped.

## Test

```bash
pnpm --filter workdsh-web test                                  # unit + control plane
WORKDSH_WEB_ACCEPTANCE=1 node --test apps/web/tests/acceptance.test.mjs
```

The acceptance run boots a real instance and asserts, among others: a fresh
instance asks for an owner exactly once; a member cannot reach the organization's
write surfaces and the Host never sees the refusal; a member keeps their own
settings namespace while losing the organization's; an administrator can reach both;
the hierarchy refuses self, peers and juniors; suspension ends the process and the
cookie; ownership transfer removes the old owner's owner-only routes; every
administrative act is audited without a secret; two members run two Host processes
on distinct loopback ports, each seeing only their own sessions; the WebSocket mux
upgrades through the door; the organization's model route is routable for a member
and offers the configured model; a model policy change replaces the member hosts;
and an idle host is reaped.

Set `WORKDSH_WEB_ACCEPTANCE_KEY=<deepseek key>` as well and it also sends one real
prompt and waits for the model's answer.

## Not done yet

- Self-service password change. Only an administrator above you can reset your
  password, because the capability table has no "own account" column yet.
- Object-level grants on shared objects (`read ⊂ edit ⊂ manage`) and a skills panel
  are specified but not implemented; the roster, roles, states and the model cell
  are.
- Forwarding model traffic through the backend with a per-member token would keep
  the company key out of every member's credential resolution entirely; today the
  key lives in one file that every member host can read as its own credential store.
- An idle host is stopped and forgotten; there is no warm pool, so the first request
  after a reap pays the cold start again.
- Cross-member features (shared library, team projects) are backend work; they cannot
  ride on a shared `DSH_HOME` any more.
- A member host does not mount the Electron-backed rows (computer use, browser use,
  workspace dependencies): they are inserted by a Desktop-only bundle patch, so those
  tools are absent in Web today.

/**
 * Pure group operations, callable without React.
 *
 * Each function accepts a SignerInterface (from @cloistr/auth/core) and a
 * RelayClient. The React hooks in useGroupActions and useGroupAdmin provide
 * NDK-backed implementations; a headless caller provides its own.
 */

import type { Event } from 'nostr-tools';
import { publishOrThrow, signAndPublish, type SignerInterface, type RelayClient } from '../headless';
import type { AdminPermission } from '@/types/groups';
import {
  GROUP_METADATA_KIND,
  GROUP_ADMINS_KIND,
  GROUP_MEMBERS_KIND,
  GROUP_JOIN_REQUEST_KIND,
  GROUP_LEAVE_REQUEST_KIND,
} from '@/types/groups';
import { buildGroupIdentifier, buildTransferTags, carriedTags, isAboutProject } from './ownership';
import { buildAdminTags } from './permissions';
import { hasFirstRecord, withFirstRecord } from './firstRecord';
import { resolveTrustedWriters, authoritativeMembers, authoritativeMetadata } from './trustedWriters';
import {
  membersAfterAdd,
  membersAfterRemove,
  buildMemberTags,
  REFUSAL_MESSAGE,
  type MemberRead,
  type EditRefusal,
  type EditResult as MemberEdit,
} from './membershipEdits';

export interface CreateGroupOptions {
  name: string;
  description?: string;
  picture?: string;
  isPublic?: boolean;
  isOpen?: boolean;
}

export interface GroupMetadataEdit {
  name?: string;
  about?: string;
  picture?: string;
  /** Listed under Browse groups, or not. Hides nothing else. Left out: as it was. */
  isPublic?: boolean;
}

export async function joinGroup(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
  message?: string,
): Promise<void> {
  await signAndPublish(signer, relay, {
    kind: GROUP_JOIN_REQUEST_KIND,
    content: message || '',
    tags: [['h', groupId]],
  });
}

export async function leaveGroup(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
): Promise<void> {
  await signAndPublish(signer, relay, {
    kind: GROUP_LEAVE_REQUEST_KIND,
    content: '',
    tags: [['h', groupId]],
  });
}

export type GroupCreateStep = 'metadata' | 'admins' | 'members';

/**
 * A group creation in progress. Creating a group is three publishes, and
 * Nostr cannot make them atomic, so the caller keeps this across a failure
 * and passes it back to finish the same group rather than mint a second one.
 */
export interface PendingGroup {
  readonly identifier: string;
  /** The key the group was begun under; only that key can finish it. */
  readonly owner: string;
  /**
   * Steps a relay accepted. The binding is readonly; the set is not:
   * createGroup adds to it as each step lands, so the caller's copy stays current.
   */
  readonly published: Set<GroupCreateStep>;
}

/** Mint the identifier before anything is published. */
export async function beginGroupCreation(
  signer: SignerInterface,
  name: string,
): Promise<PendingGroup> {
  const owner = await signer.getPublicKey();
  return { identifier: buildGroupIdentifier(name, owner), owner, published: new Set() };
}

/**
 * Create a group, or finish one a previous attempt left partly published.
 *
 * Without `pending` this begins a fresh group, and a failure partway loses
 * its identifier: hold a PendingGroup from beginGroupCreation when a retry is
 * possible. With it, only steps not yet in `pending.published` are sent. A
 * step that timed out is not recorded and is sent again; that is safe because
 * all three kinds are addressable, so the relay keeps one copy per group.
 *
 * A resume does not read the group first. The admins and members steps carry
 * only the creator, so if someone else published a member list for this
 * identifier between attempts, finishing would replace it. Accepted: it needs
 * someone else to find a half-made group and edit its member list in the gap
 * before the creator's retry.
 */
export async function createGroup(
  signer: SignerInterface,
  relay: RelayClient,
  options: CreateGroupOptions,
  pending?: PendingGroup,
): Promise<string> {
  const group = pending ?? (await beginGroupCreation(signer, options.name));
  const pubkey = await signer.getPublicKey();
  if (pubkey !== group.owner) {
    throw new Error('This group was started under a different key. Switch back to it to finish creating the group.');
  }

  const { identifier } = group;
  const { name, description, picture, isPublic = true, isOpen = false } = options;

  const metadataTags: string[][] = [
    ['d', identifier],
    ['name', name],
  ];
  if (description) metadataTags.push(['about', description]);
  if (picture) metadataTags.push(['picture', picture]);
  metadataTags.push([isPublic ? 'public' : 'private']);
  metadataTags.push([isOpen ? 'open' : 'closed']);
  // Every later edit carries it on. Projects without it are from before 2027-01-02,
  // when their messages also went to other relays (projectRelays.ts).
  metadataTags.push(['created', String(Math.floor(Date.now() / 1000))]);

  const steps: Array<[GroupCreateStep, EventTemplate]> = [
    ['metadata', { kind: GROUP_METADATA_KIND, content: description || '', tags: metadataTags }],
    ['admins', creationAdminsTemplate(identifier, pubkey)],
    ['members', creationMembersTemplate(identifier, pubkey)],
  ];

  for (const [step, template] of steps) {
    if (group.published.has(step)) continue;
    await signAndPublish(signer, relay, template);
    group.published.add(step);
  }

  return identifier;
}

type EventTemplate = { kind: number; content: string; tags: string[][] };

/** The kind:39001 creation publishes: the creator, with every permission. */
export function creationAdminsTemplate(identifier: string, owner: string): EventTemplate {
  return {
    kind: GROUP_ADMINS_KIND,
    content: '',
    tags: [
      ['d', identifier],
      ['p', owner, 'add-user', 'remove-user', 'edit-metadata', 'delete-event', 'add-permission', 'remove-permission'],
    ],
  };
}

/** The kind:39002 creation publishes: the creator alone. */
export function creationMembersTemplate(identifier: string, owner: string): EventTemplate {
  return {
    kind: GROUP_MEMBERS_KIND,
    content: '',
    tags: [
      ['d', identifier],
      ['p', owner],
    ],
  };
}

// --- Read operations ---

/** Some of the user's own relays gave no answer. Names each, and what to do. */
export class RelaysSilent extends Error {
  constructor(readonly relays: string[]) {
    super(
      `No answer from ${relays.join(', ')}. Try again later, or remove ${relays.length > 1 ? 'them' : 'it'} from your relay list in your profile if ${relays.length > 1 ? 'they are' : 'it is'} gone.`,
    );
  }
}

/** The same, before the first change to a project Cloistr's relay never had. */
class NotAllAnswered extends RelaysSilent {
  constructor(relays: string[]) {
    super(relays);
    this.message = `Cloistr's relay does not have this project yet. This change would take it there, and for that all your relays have to answer, or people added last could be lost. ${this.message} Nothing was changed.`;
  }
}

/**
 * The group's events, for an edit. Throws when no relay answered: a plain fetch
 * comes back empty then too, and an edit built on that replaces a whole list.
 * `everyRelay`: throws unless each of the user's relays answered.
 */
async function readForEdit(relay: RelayClient, groupId: string, kinds: number[], everyRelay: boolean) {
  const filter = { kinds, '#d': [groupId] };
  if (everyRelay && relay.readEvery) {
    const { events, unanswered } = await relay.readEvery(filter);
    if (unanswered.length > 0) throw new RelaysSilent(unanswered);
    return events;
  }
  if (!relay.read) return relay.fetch(filter);
  const { events, answeredBy } = await relay.read(filter);
  if (answeredBy === 0) throw new Error('No relay answered.');
  return events;
}

type TrustEvents = Parameters<typeof resolveTrustedWriters>[1];

/**
 * A project as an edit needs it: every event for its id, and who may write
 * what. Throws when it could not be read. A project being edited always has a
 * 39000; finding none means the read did not reach it, not that it is empty, and
 * an edit built on that would replace a whole list (sweep #7).
 */
async function loadProject(relay: RelayClient, groupId: string, everyRelay = false, editing: number[] = []) {
  const kinds = [GROUP_METADATA_KIND, GROUP_ADMINS_KIND, GROUP_MEMBERS_KIND];
  // Both at once: an edit should not wait for the same relay twice.
  const reading = readForEdit(relay, groupId, kinds, everyRelay);
  const asked = editing.length > 0 && relay.atHome ? relay.atHome({ kinds, '#d': [groupId] }) : null;
  // Either may fail while the other is waited for.
  for (const question of [reading, asked]) question?.catch(() => {});
  if (everyRelay) await reading; // names who did not answer
  const home = asked && (await asked).filter((e) => isAboutProject(groupId, e));
  // Never there, so today's state is on some other relay, maybe a slow one. The
  // change takes it to ours, where it counts from then on: only from all of them.
  const notOurs = home && !everyRelay && relay.readEvery && !home.some((e) => e.kind === GROUP_METADATA_KIND);
  const own = notOurs
    ? await readForEdit(relay, groupId, kinds, true).catch((e: unknown) => {
        throw e instanceof RelaysSilent ? new NotAllAnswered(e.relays) : e;
      })
    : await reading;
  const { events, found, homeSilent } = await withFirstRecord(groupId, own, relay.readHome, (e) => e);
  // Safe cast: these read only kind, pubkey, tags, created_at and id.
  const trust = events as unknown as TrustEvents;
  const writers = resolveTrustedWriters(groupId, trust);
  if (writers.status === 'unread') {
    // Only when every relay said so is it missing rather than late.
    if (homeSilent) throw new ProjectUnreadable('home-silent');
    const { events: all, unanswered } = relay.readEvery
      ? await relay.readEvery({ kinds: [GROUP_METADATA_KIND], '#d': [groupId] })
      : { events: [], unanswered: ['unknown'] };
    throw new ProjectUnreadable(unanswered.length > 0 || hasFirstRecord(groupId, all) ? 'read-failed' : 'no-first-record');
  }
  if (!events.some((e) => e.kind === GROUP_METADATA_KIND)) throw new ProjectUnreadable('read-failed');
  const toMove = home ? missingAtHome(home, events, writers, editing) : [];
  return { events, trust, writers, found, toMove };
}

/**
 * Projects are written to Cloistr's relay alone, so what others have may be old.
 *
 * It holds the project's details but not the list being changed: that list is lost
 * there or held back, and an older one from elsewhere must not take its place.
 * It does not have the details: the project was never there, and what the others
 * have is all there is. Returned then, to be taken along before the first change,
 * or the next one would find half a project.
 */
function missingAtHome(
  home: Event[],
  events: Awaited<ReturnType<typeof readForEdit>>,
  writers: ReturnType<typeof resolveTrustedWriters>,
  editing: number[],
) {
  const holds = (kind: number) => home.some((e) => e.kind === kind);
  if (!holds(GROUP_METADATA_KIND)) {
    if (writers.status !== 'resolved') return [];
    // Anybody can have put a list for this id on another relay, and ours would refuse it.
    const counts = (e: { kind?: number; pubkey: string }) =>
      e.pubkey === writers.owner ||
      writers.pastEras.some((era) => era.owner === e.pubkey || (e.kind === GROUP_MEMBERS_KIND && era.memberWriters.has(e.pubkey))) ||
      (e.kind === GROUP_METADATA_KIND && writers.metadataWriters.has(e.pubkey)) ||
      (e.kind === GROUP_MEMBERS_KIND && writers.memberWriters.has(e.pubkey));
    return events.filter((e) => counts(e) && !home.some((h) => h.id === e.id)).map((event) => ({ event, needed: !editing.includes(event.kind) || event.kind === GROUP_METADATA_KIND }));
  }
  if (editing.some((kind) => !holds(kind) && events.some((e) => e.kind === kind))) throw new ProjectUnreadable('list-missing');
  return [];
}

class ProjectUnreadable extends Error {
  constructor(readonly refusal: 'read-failed' | 'no-first-record' | 'home-silent' | 'list-missing') {
    super(REFUSAL_MESSAGE[refusal]);
  }
}
const refusalOf = (e: unknown) => (e instanceof ProjectUnreadable ? e.refusal : 'read-failed');
/** In words a user can act on. */
const messageOf = (e: unknown) => (e instanceof NotAllAnswered ? e.message : REFUSAL_MESSAGE[refusalOf(e)]);

/**
 * Put the creator's event on the user's relays when only Space's relay had it,
 * so that everyone reading there can open the project. It is signed by its
 * author; anyone may pass it on. Only from an edit, never from looking: this
 * copies a project's name to more relays, as the edit itself is about to.
 */
async function passOnFirstRecord(relay: RelayClient, { found, toMove }: Project) {
  // The details first: who may write the lists follows from them.
  const order = [...toMove].sort((a, b) => a.event.kind - b.event.kind || a.event.created_at - b.event.created_at);
  for (const { event, needed } of order) {
    // The list being changed is about to be written anew anyway.
    await publishOrThrow(relay, event).catch((e: unknown) => {
      if (needed) throw e;
    });
  }
  if (found && !order.some(({ event }) => event.id === found.id)) await relay.publish(found).catch(() => 0);
}
type Project = Awaited<ReturnType<typeof loadProject>>;

/** The date an edit must beat to count: the hand-over, and what it replaces. */
function supersedes({ events, writers }: Project, kind: number): number {
  if (writers.status !== 'resolved') return 0;
  const allowed = kind === GROUP_METADATA_KIND ? writers.metadataWriters : writers.memberWriters;
  const dates = events.filter((e) => e.kind === kind && allowed.has(e.pubkey)).map((e) => e.created_at);
  return Math.max(writers.since, 0, ...dates);
}

const newest = (events: Project['events'], kind: number) =>
  events.filter((e) => e.kind === kind).sort((a, b) => b.created_at - a.created_at)[0];

function membersOf({ events, trust, writers }: Project): MemberRead {
  // No member list from a trusted writer is "could not tell", not "nobody".
  // Right after a transfer that is the previous owner's list, still in force.
  const members =
    writers.status === 'resolved'
      ? (authoritativeMembers(writers, trust) ?? [])
      : (newest(events, GROUP_MEMBERS_KIND)?.tags.filter((t) => t[0] === 'p' && t[1]).map((t) => t[1]) ?? []);
  return { ok: members.length > 0, members };
}

export async function readGroupMembers(relay: RelayClient, groupId: string): Promise<MemberRead> {
  try {
    return membersOf(await loadProject(relay, groupId));
  } catch {
    return { ok: false, members: [] };
  }
}

async function editMembers(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
  edit: (read: MemberRead) => MemberEdit,
): Promise<{ ok: true } | { ok: false; reason: EditRefusal; message?: string }> {
  let project: Project;
  try {
    project = await loadProject(relay, groupId, false, [GROUP_MEMBERS_KIND]);
  } catch (e) {
    return { ok: false, reason: refusalOf(e), ...(e instanceof NotAllAnswered ? { message: e.message } : {}) };
  }
  const result = edit(membersOf(project));
  if (!result.ok) return result;
  // Readers ignore a list by anyone else, so it would only look saved.
  const { writers } = project;
  if (writers.status === 'resolved' && !writers.memberWriters.has(await signer.getPublicKey())) {
    return { ok: false, reason: 'not-allowed' };
  }
  // They would still own it and not be in it.
  if (writers.status === 'resolved' && membersOf(project).members.includes(writers.owner) && !result.members.includes(writers.owner)) {
    return { ok: false, reason: 'is-owner' };
  }
  await passOnFirstRecord(relay, project);
  await signAndPublish(signer, relay, {
    kind: GROUP_MEMBERS_KIND,
    content: '',
    tags: buildMemberTags(groupId, result.members),
    after: supersedes(project, GROUP_MEMBERS_KIND),
  });
  return { ok: true };
}

export const addGroupMember = (signer: SignerInterface, relay: RelayClient, groupId: string, pubkey: string) =>
  editMembers(signer, relay, groupId, (read) => membersAfterAdd(read, pubkey));

export const removeGroupMember = (signer: SignerInterface, relay: RelayClient, groupId: string, pubkey: string) =>
  editMembers(signer, relay, groupId, (read) => membersAfterRemove(read, pubkey));

interface AdminRead {
  ok: boolean;
  entries: { pubkey: string; permissions: AdminPermission[] }[];
  ownerPubkey?: string;
}

function adminsOf({ events, writers }: Project): AdminRead {
  if (writers.status === 'resolved') {
    // Only the owner writes 39001, and creating a project writes the first one.
    // A new owner has none yet, and starts as the only admin; seeing the previous
    // owner's shows that the lists were read.
    const seen = events.some(
      (e) => e.kind === GROUP_ADMINS_KIND && (e.pubkey === writers.owner || writers.pastEras.some((era) => era.owner === e.pubkey)),
    );
    return seen ? { ok: true, entries: writers.admins, ownerPubkey: writers.owner } : { ok: false, entries: [] };
  }
  const latest = newest(events, GROUP_ADMINS_KIND);
  if (!latest) return { ok: false, entries: [] };
  return {
    ok: true,
    entries: latest.tags
      .filter((t) => t[0] === 'p' && t[1])
      .map((t) => ({ pubkey: t[1], permissions: t.slice(2) as AdminPermission[] })),
  };
}

export async function readGroupAdmins(relay: RelayClient, groupId: string): Promise<AdminRead> {
  try {
    return adminsOf(await loadProject(relay, groupId));
  } catch {
    return { ok: false, entries: [] };
  }
}

export async function setGroupPermissions(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
  pubkey: string,
  permissions: AdminPermission[],
): Promise<{ ok: boolean; reason?: string }> {
  const project = await loadProject(relay, groupId, false, [GROUP_ADMINS_KIND]).catch(messageOf);
  if (typeof project === 'string') return { ok: false, reason: project };
  const read = adminsOf(project);
  if (!read.ok) {
    return { ok: false, reason: REFUSAL_MESSAGE['read-failed'] };
  }
  if (read.ownerPubkey && read.ownerPubkey !== (await signer.getPublicKey())) {
    return { ok: false, reason: REFUSAL_MESSAGE['not-allowed'] };
  }

  await passOnFirstRecord(relay, project);
  const others = read.entries.filter((e) => e.pubkey !== pubkey);
  await signAndPublish(signer, relay, {
    kind: GROUP_ADMINS_KIND,
    content: '',
    tags: buildAdminTags(groupId, [...others, { pubkey, permissions }]),
    after: supersedes(project, GROUP_ADMINS_KIND),
  });
  return { ok: true };
}

type Resolved = Extract<Project['writers'], { status: 'resolved' }>;

/**
 * The owner has owned this project before, so their one kind:39000 is the event
 * that first handed it on, and the only record of whoever had it since. Once it
 * is replaced their old lists count again: people removed meanwhile would be
 * back. writeOwnLists first.
 */
const wasMineBefore = (writers: Resolved) => writers.pastEras.some((era) => era.owner === writers.owner);

/**
 * Publish the lists now in force as the owner's own, unless they already have
 * both from their time. Returns a date no earlier than theirs, or null when the
 * lists in force could not be told.
 */
async function writeOwnLists(signer: SignerInterface, relay: RelayClient, groupId: string, project: Project): Promise<number | null> {
  const { events, writers } = project;
  if (writers.status !== 'resolved') return null;
  const own = (kind: number) => events.some((e) => e.kind === kind && e.pubkey === writers.owner && e.created_at > writers.since);
  const members = membersOf(project);
  const admins = adminsOf(project);
  if (!members.ok || !admins.ok) return null;
  let latest = 0;
  // Both signed before either is sent. With the first of them our relay stops going
  // by the previous owner's lists, so a no to the second must come before that.
  const signed: Event[] = [];
  for (const [kind, tags] of [
    [GROUP_MEMBERS_KIND, buildMemberTags(groupId, members.members)],
    [GROUP_ADMINS_KIND, buildAdminTags(groupId, admins.entries)],
  ] as const) {
    const after = supersedes(project, kind);
    latest = Math.max(latest, after);
    if (own(kind)) continue;
    const created_at = Math.max(after + 1, Math.floor(Date.now() / 1000));
    signed.push(await signer.signEvent({ kind, content: '', tags, created_at, pubkey: writers.owner }));
    latest = Math.max(latest, created_at);
  }
  for (const event of signed) await publishOrThrow(relay, event);
  return latest;
}

/**
 * The new owner opens the project: write its lists as theirs. Until they do,
 * the previous owner's are in force, and someone who could write those then can
 * still slip in one dated just before the hand-over. Does nothing for anyone
 * else, or when it is already done. Reads every relay, since nobody is there to
 * notice a list built on half an answer.
 * Throws when it could not be done, so that it is said and tried again.
 */
export async function takeOverProject(signer: SignerInterface, relay: RelayClient, groupId: string): Promise<boolean> {
  const project = await loadProject(relay, groupId, true, [GROUP_MEMBERS_KIND, GROUP_ADMINS_KIND]);
  if (project.writers.status !== 'resolved' || project.writers.pastEras.length === 0) return false;
  if (project.writers.owner !== (await signer.getPublicKey())) return false;
  const { events, writers } = project;
  const done = [GROUP_MEMBERS_KIND, GROUP_ADMINS_KIND].every((kind) =>
    events.some((e) => e.kind === kind && e.pubkey === writers.owner && e.created_at > writers.since));
  if (done) return false;
  await passOnFirstRecord(relay, project);
  if ((await writeOwnLists(signer, relay, groupId, project)) === null) throw new ProjectUnreadable('read-failed');
  return true;
}

const UNREAD = { ok: false, reason: REFUSAL_MESSAGE['read-failed'] };

export async function updateGroupMetadata(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
  edit: GroupMetadataEdit,
): Promise<{ ok: boolean; reason?: string }> {
  if (!edit.name?.trim()) {
    return { ok: false, reason: 'A project needs a name. Nothing was changed.' };
  }

  // 39000 is addressable: this publish replaces the whole event. Build it on
  // the current one from someone allowed to write it, carrying every tag the
  // edit does not change (private/public, closed/open, ...). No such event
  // read: publish nothing (sweep #7).
  const project = await loadProject(relay, groupId, false, [GROUP_METADATA_KIND]).catch(messageOf);
  if (typeof project === 'string') return { ok: false, reason: project };
  if (project.writers.status !== 'resolved') return UNREAD;
  const { writers, trust } = project;
  const current = authoritativeMetadata(writers, trust);
  if (!current) return UNREAD;
  const me = await signer.getPublicKey();
  if (!writers.metadataWriters.has(me)) return { ok: false, reason: REFUSAL_MESSAGE['not-allowed'] };
  // A person has one kind:39000 per project, and an earlier owner's is the one
  // that handed it over: replacing it would make them the owner again.
  if (me !== writers.owner && writers.pastEras.some((era) => era.owner === me)) {
    return { ok: false, reason: 'You handed this project over. Ask its owner to change its details.' };
  }

  await passOnFirstRecord(relay, project);

  // A project handed back: this edit replaces the event that first handed it on.
  if (wasMineBefore(writers) && (await writeOwnLists(signer, relay, groupId, project)) === null) return UNREAD;

  const tags: string[][] = [['d', groupId], ...carriedTags(current.tags)];
  tags.push(['name', edit.name.trim()]);
  if (edit.isPublic !== undefined) {
    for (let i = tags.length - 1; i >= 0; i--) if (tags[i][0] === 'public' || tags[i][0] === 'private') tags.splice(i, 1);
    tags.push([edit.isPublic ? 'public' : 'private']);
  }
  if (edit.about?.trim()) tags.push(['about', edit.about.trim()]);
  if (edit.picture?.trim()) tags.push(['picture', edit.picture.trim()]);

  await signAndPublish(signer, relay, {
    kind: GROUP_METADATA_KIND,
    content: '',
    tags,
    after: supersedes(project, GROUP_METADATA_KIND),
  });
  return { ok: true };
}

/**
 * Hand the project to a member. Only its current owner can, and only when every
 * one of their relays answered: it cannot be taken back alone.
 */
export async function transferGroup(
  signer: SignerInterface,
  relay: RelayClient,
  groupId: string,
  successor: string,
): Promise<{ ok: boolean; reason?: string }> {
  const project = await loadProject(relay, groupId, true, [GROUP_METADATA_KIND, GROUP_MEMBERS_KIND]).catch((e: Error) => e.message);
  if (typeof project === 'string') {
    return { ok: false, reason: `Could not read the project from all your relays, so nothing was changed. ${project}` };
  }
  if (project.writers.status !== 'resolved') return UNREAD;
  const { writers, trust } = project;
  const current = authoritativeMetadata(writers, trust);
  const members = membersOf(project);
  if (!current || !members.ok) return UNREAD;
  if (writers.owner !== (await signer.getPublicKey())) return { ok: false, reason: REFUSAL_MESSAGE['not-allowed'] };
  if (successor === writers.owner) return { ok: false, reason: 'You already own this project.' };
  // Space finds a person's projects through the lists that name them.
  if (!members.members.includes(successor)) {
    return { ok: false, reason: 'Add them as a member first. Then hand the project over.' };
  }

  await passOnFirstRecord(relay, project);
  const lists = wasMineBefore(writers) ? await writeOwnLists(signer, relay, groupId, project) : 0;
  if (lists === null) return UNREAD;

  const tag = (name: string) => current.tags.find((t) => t[0] === name)?.[1];
  await signAndPublish(signer, relay, {
    kind: GROUP_METADATA_KIND,
    content: '',
    tags: [
      ...buildTransferTags(groupId, successor, { name: tag('name'), about: tag('about'), picture: tag('picture') }),
      ...carriedTags(current.tags),
    ],
    // Later than every list too: the era it ends must include them all.
    after: Math.max(lists, ...[GROUP_METADATA_KIND, GROUP_ADMINS_KIND, GROUP_MEMBERS_KIND].map((k) => supersedes(project, k))),
  });
  return { ok: true };
}

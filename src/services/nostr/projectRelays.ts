/**
 * @fileoverview What belongs to a project goes to Cloistr's relay and nowhere else.
 *
 * NDK, left to itself, sends an event to the author's public relays, to those of
 * everybody it tags, and to every relay connected at that moment. Until 2027-01-01
 * every project message went that way, in the clear, while Space read them from
 * its own relays only. NdkService applies these two rules to everything that
 * passes through it, so no caller can forget them.
 */

/** A project's details, admins, members and roles; asking to join, leaving. */
const PROJECT_KINDS = [39000, 39001, 39002, 39003, 9021, 9022];
const ABOUT_A_PROJECT = /^3900[0-3]:/;

/** Whether this event is part of a project: its own records, or anything that names one. */
export function belongsToProject(event: { kind?: number; tags?: string[][] }): boolean {
  if (event.kind !== undefined && PROJECT_KINDS.includes(event.kind)) return true;
  return (event.tags ?? []).some(([name, value]) => name === 'h' || ((name === 'a' || name === 'A') && ABOUT_A_PROJECT.test(value ?? '')));
}

/** Whether this asks for anything of a project, which only Cloistr's relay is sure to have. */
export function asksForProject(filters: object | object[]): boolean {
  return (Array.isArray(filters) ? filters : [filters]).some((filter: Record<string, unknown>) =>
    '#h' in filter || (filter.kinds as number[] | undefined)?.some((k) => PROJECT_KINDS.includes(k)) === true);
}

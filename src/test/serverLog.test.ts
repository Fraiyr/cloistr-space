/**
 * @fileoverview What the web server writes down about a visit: the kind of page
 * and how it went, never who asked or for what exactly. A project's or thread's
 * id beside an internet address would show who is in it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const template = readFileSync(resolve(__dirname, '../../nginx.conf.template'), 'utf8').replace(/^\s*#.*$/gm, '');
const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');

/** The map's rules, in order: nginx takes the first expression that matches. */
const rules = [...template.matchAll(/^\s*"~([^"]+)"\s+"([^"]+)";/gm)].map(([, re, to]) => ({ re: new RegExp(re), to }));
function route(uri: string): string {
  for (const { re, to } of rules) {
    const m = re.exec(uri);
    if (m) return to.replace(/\$(\w+)/g, (_, name: string) => m.groups?.[name] ?? '');
  }
  return '/:other';
}

describe('the web server log', () => {
  it('has only fields that say nothing about the visitor', () => {
    const format = /log_format space_route '([^']+)'/.exec(template)![1];
    expect(format.match(/\$\w+/g)).toEqual(['$time_iso8601', '$request_method', '$space_route', '$status', '$body_bytes_sent', '$request_time']);
    expect(template.match(/access_log [^;]+/g)).toEqual(['access_log /var/log/nginx/access.log space_route', 'access_log off', 'access_log off']);
    // An error line carries the visitor's address and the whole request.
    expect(template).toMatch(/error_log \S+ crit;/);
  });

  it.each([
    ['/projects/devs-aabb-0a0b', '/projects/:id'], ['/threads/nevent1abc?token=x', '/threads/:id'], ['/p/npub1abc', '/p/:id'], ['/e/note1abc', '/e/:id'], ['/t/topic', '/t/:id'],
    ['/projects?x=secret', '/projects'], ['/assets/index-abc.js', '/assets/:file'], ['/', '/'], ['/?q=secret', '/'], ['/private-name.pdf', '/:other'], ['/activityX/secret', '/:other'],
  ])('writes %s as %s', (uri, as) => expect(route(uri)).toBe(as));

  it('knows every page of the app', () => {
    const paths = [...app.matchAll(/path="\/?([a-z][^"]*)"/g)].map(([, p]) => p);
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) expect(route(`/${p.replace(/:\w+/, 'x1')}`), p).toBe(`/${p.replace(/:\w+/, ':id')}`);
  });
});

/**
 * @fileoverview A thread address that is not in the user's list.
 *
 * A public thread is looked up. Anything else ends on one plain page, the same
 * for a private thread the viewer cannot open and for an address that never
 * existed: saying which would confirm the thread is there.
 */

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { parseThreadId, publicThreadId, threadPath } from '@/services/threads/threadAddress';
import { usePublicThread } from '@/services/threads/usePublicThread';
import { useThreadKeysRestored } from '@/services/threads/useThreadKeyStore';
import { useThreadRows } from '@/services/threads/useThreadsList';
import { UnverifiableMembers } from '@/components/projects/ProjectNotices';
import { PublicThreadDetail } from './ThreadDetail';

/** Keys come back through the signer. Past this, stop saying "opening". */
export const ACCESS_WAIT_MS = 20_000;

/** Key by address. `searching`: the lists this address was looked for in are still loading. */
export function UnlistedThread({ address, searching }: { address: string; searching: boolean }) {
  const navigate = useNavigate();
  const target = parseThreadId(address);
  const { item, settled, members } = usePublicThread(target?.type === 'public' ? target.rootId : null);
  const keysRestored = useThreadKeysRestored();
  const { status } = useThreadRows();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), ACCESS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  if (item) {
    return (
      <div className="space-y-3">
        {members === 'unverifiable' && <UnverifiableMembers />}
        {(members === 'asking' || members === 'unknown') && (
          <p role="status" className="text-xs text-cloistr-light/60">
            {members === 'asking'
              ? 'Checking who is a member of this project…'
              : 'We cannot tell who is a member of this project, so posts by others are not marked.'}
          </p>
        )}
        <PublicThreadDetail
          item={item}
          onBack={() => navigate('/threads')}
          repliesState={settled ? 'ready' : 'loading'}
          path={threadPath(publicThreadId(item.thread.root, item.rootKind))}
        />
      </div>
    );
  }

  const known =
    target === null ||
    waited ||
    (target.type === 'public' ? settled : !searching && keysRestored && (status === 'ready' || status === 'failed'));
  if (!known) return <p className="text-sm text-cloistr-light/50">Opening thread…</p>;

  return (
    <div className="space-y-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-6 text-sm text-cloistr-light/70">
      <h1 className="text-base font-medium text-cloistr-light">This thread can&apos;t be opened</h1>
      <p>
        It may not exist, or you may not have access to it. If someone invited you, accept their invitation under Threads
        first.
      </p>
      <Link to="/threads" className="text-cloistr-primary underline hover:no-underline">
        Go to Threads
      </Link>
    </div>
  );
}

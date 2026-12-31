import { useCallback, useEffect, useState } from 'react';
import type { AssistantConnection } from '@waypoint/shared';
import { fetchAssistantConnections } from './assistant-api';
import { observeVisibility } from './visibility';

/** The person's connected assistants; `null` until they are known. Read again whenever the app
 *  comes back into view, because connecting finishes in the assistant's app, not here. */
export function useAssistantConnections() {
  const [connections, setConnections] = useState<AssistantConnection[] | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(
    () =>
      fetchAssistantConnections().then(
        (list) => {
          setConnections(list);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [],
  );

  useEffect(() => {
    void refresh();
    window.addEventListener('online', refresh);
    const stop = observeVisibility({ onResume: () => void refresh() });
    return () => {
      window.removeEventListener('online', refresh);
      stop();
    };
  }, [refresh]);

  return { connections, failed, refresh };
}

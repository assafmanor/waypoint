// The frame every assistant screen shares (ADR-0245): the settings screens' own header and
// body. With no children it says the screen is not ready, which is all four of them until
// their threads land. Nothing in the app links here yet.
import type { ReactNode } from 'react';
import { t } from '../../i18n/he';
import { assistantCopy } from '../../i18n/he-assistant';
import { useAppBack } from '../../state/nav-state';
import { EmptyState } from '../../ui/feedback';
import { NavArrow } from '../../ui/NavArrow';

export function AssistantScreen({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  const goBack = useAppBack();
  return (
    <div className="app">
      <header className="new-head">
        <div className="new-head-row">
          <button className="back" onClick={goBack} aria-label={t.shell.account.back}>
            <NavArrow variant="back" />
          </button>
          <div className="new-title">{title}</div>
        </div>
        {sub && <div className="set-sub">{sub}</div>}
      </header>
      <main className="set-body">
        {children ?? (
          <EmptyState title={assistantCopy.comingSoon.title} body={assistantCopy.comingSoon.body} />
        )}
      </main>
    </div>
  );
}
